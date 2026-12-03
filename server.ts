import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import dotenv from 'dotenv';
import express, { type NextFunction, type Request, type Response } from 'express';
import {
  AiOrchestrator,
  ContinuityUnavailableError,
  UserRateLimitError,
  clampRuntimeAiConfig,
} from './server/ai/orchestrator.ts';
import { normalizeLanguage, sanitizeText } from './server/ai/promptBuilder.ts';
import {
  DEFAULT_RUNTIME_AI_CONFIG,
  type AiProviderId,
  type RuntimeAiConfig,
  type StoryTurnBody,
} from './server/ai/types.ts';
import {
  FRIENDLY_STORY_NOTICES,
  sanitizeUserFacingStoryNotice,
} from './src/lib/storyContinuity.ts';

dotenv.config();

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const PORT = Number(process.env.PORT || 3000);
const IS_PROD = process.env.NODE_ENV === 'production';

const MAIN_ADMIN_EMAIL = 'prabhuaj8@gmail.com';

// Read Firebase projectId & firestoreDatabaseId from firebase-applet-config.json if present
let firebaseProjectId = process.env.FIREBASE_PROJECT_ID || '';
let firestoreDatabaseId = process.env.FIRESTORE_DATABASE_ID || '(default)';
try {
  const fbConfigPath = path.resolve(__dirname, 'firebase-applet-config.json');
  if (fs.existsSync(fbConfigPath)) {
    const parsed = JSON.parse(fs.readFileSync(fbConfigPath, 'utf-8')) as {
      projectId?: string;
      firestoreDatabaseId?: string;
    };
    if (parsed.projectId) {
      firebaseProjectId = parsed.projectId;
    }
    if (parsed.firestoreDatabaseId) {
      firestoreDatabaseId = parsed.firestoreDatabaseId;
    }
  }
} catch {
  // Ignore config read issues; will rely on env if needed
}

function getFirestoreRestBase(): string {
  if (!firebaseProjectId) return '';
  return `https://firestore.googleapis.com/v1/projects/${encodeURIComponent(firebaseProjectId)}/databases/${encodeURIComponent(firestoreDatabaseId)}/documents`;
}

type FirestoreFields = Record<string, Record<string, unknown>>;

async function fetchFirestoreDocWithToken(
  docPath: string,
  bearerToken?: string
): Promise<{ exists: boolean; fields?: FirestoreFields }> {
  const base = getFirestoreRestBase();
  if (!base) return { exists: false };
  try {
    const headers: Record<string, string> = {};
    if (bearerToken) {
      headers.Authorization = `Bearer ${bearerToken}`;
    }
    const resp = await fetch(`${base}/${docPath}`, {
      headers,
      signal: AbortSignal.timeout(2500),
    });
    if (resp.status === 404 || !resp.ok) {
      return { exists: false };
    }
    const json = (await resp.json()) as { fields?: FirestoreFields };
    return { exists: true, fields: json.fields };
  } catch {
    return { exists: false };
  }
}

function readFsString(fields: FirestoreFields | undefined, key: string): string | undefined {
  const raw = fields?.[key]?.stringValue;
  return typeof raw === 'string' ? raw : undefined;
}

function readFsBoolean(fields: FirestoreFields | undefined, key: string): boolean | undefined {
  const raw = fields?.[key]?.booleanValue;
  return typeof raw === 'boolean' ? raw : undefined;
}

function readFsNumber(fields: FirestoreFields | undefined, key: string): number | undefined {
  const field = fields?.[key];
  if (!field) return undefined;
  if (typeof field.integerValue === 'string' || typeof field.integerValue === 'number') {
    const num = Number(field.integerValue);
    return Number.isFinite(num) ? num : undefined;
  }
  if (typeof field.doubleValue === 'number') {
    return Number.isFinite(field.doubleValue) ? field.doubleValue : undefined;
  }
  return undefined;
}

// --- Lightweight Firebase ID Token Verifier using Google public x509 certificates ---
let cachedCerts: Record<string, string> = {};
let certsExpiresAt = 0;

async function getFirebasePublicCerts(): Promise<Record<string, string>> {
  if (Date.now() < certsExpiresAt && Object.keys(cachedCerts).length > 0) {
    return cachedCerts;
  }
  const resp = await fetch(
    'https://www.googleapis.com/robot/v1/metadata/x509/securetoken@system.gserviceaccount.com',
    { signal: AbortSignal.timeout(4000) }
  );
  if (!resp.ok) {
    throw new Error('Unable to fetch Firebase verification certificates');
  }
  const cacheControl = resp.headers.get('cache-control') || '';
  const maxAgeMatch = cacheControl.match(/max-age=(\d+)/);
  const maxAgeSec = maxAgeMatch ? Number(maxAgeMatch[1]) : 3600;
  cachedCerts = (await resp.json()) as Record<string, string>;
  certsExpiresAt = Date.now() + maxAgeSec * 1000;
  return cachedCerts;
}

function base64UrlToBuffer(str: string): Buffer {
  const padded = str.replace(/-/g, '+').replace(/_/g, '/');
  return Buffer.from(padded, 'base64');
}

export interface VerifiedFirebaseUser {
  uid: string;
  email?: string;
  emailVerified: boolean;
}

async function verifyFirebaseIdToken(token: string): Promise<VerifiedFirebaseUser> {
  const parts = token.split('.');
  if (parts.length !== 3) {
    throw new Error('Malformed token');
  }
  const [headerB64, payloadB64, signatureB64] = parts;
  const header = JSON.parse(base64UrlToBuffer(headerB64).toString('utf8')) as {
    alg?: string;
    kid?: string;
  };
  const payload = JSON.parse(base64UrlToBuffer(payloadB64).toString('utf8')) as {
    aud?: string;
    iss?: string;
    sub?: string;
    exp?: number;
    iat?: number;
    email?: string;
    email_verified?: boolean;
  };

  if (header.alg !== 'RS256' || !header.kid) {
    throw new Error('Invalid token algorithm');
  }
  const certs = await getFirebasePublicCerts();
  const cert = certs[header.kid];
  if (!cert) {
    throw new Error('Unknown signing key');
  }

  const verifier = crypto.createVerify('RSA-SHA256');
  verifier.update(`${headerB64}.${payloadB64}`);
  verifier.end();
  const validSig = verifier.verify(cert, base64UrlToBuffer(signatureB64));
  if (!validSig) {
    throw new Error('Invalid token signature');
  }

  const nowSec = Math.floor(Date.now() / 1000);
  if (!payload.exp || payload.exp < nowSec) {
    throw new Error('Session token expired');
  }
  if (firebaseProjectId) {
    if (payload.aud !== firebaseProjectId) {
      throw new Error('Token audience mismatch');
    }
    if (payload.iss !== `https://securetoken.google.com/${firebaseProjectId}`) {
      throw new Error('Token issuer mismatch');
    }
  }
  if (!payload.sub || typeof payload.sub !== 'string') {
    throw new Error('Missing user subject');
  }

  return {
    uid: payload.sub,
    email: payload.email,
    emailVerified: Boolean(payload.email_verified),
  };
}

interface AuthenticatedRequest extends Request {
  firebaseUser?: VerifiedFirebaseUser;
  firebaseToken?: string;
  runtimeAiConfig?: RuntimeAiConfig;
}

function isVerifiedMainAdmin(user?: VerifiedFirebaseUser): boolean {
  return Boolean(
    user &&
      user.emailVerified &&
      user.email &&
      user.email.trim().toLowerCase() === MAIN_ADMIN_EMAIL
  );
}

const USER_STATUS_TTL_MS = 20_000;
const BLOCKED_STATUS_TTL_MS = 10_000;
const SETTINGS_CACHE_TTL_MS = 10_000;

interface CachedUserStatus {
  blocked: boolean;
  reason?: string;
  expiresAt: number;
}

interface CachedAppSettings {
  maintenanceMode: boolean;
  maintenanceMessage: string;
  runtimeAiConfig: RuntimeAiConfig;
  expiresAt: number;
}

const userStatusCache = new Map<string, CachedUserStatus>();
let appSettingsCache: CachedAppSettings | null = null;

async function getUserBlockStatusCached(
  uid: string,
  bearerToken: string
): Promise<{ blocked: boolean; reason?: string }> {
  const now = Date.now();
  const cached = userStatusCache.get(uid);
  if (cached && now < cached.expiresAt) {
    return { blocked: cached.blocked, reason: cached.reason };
  }

  const [blockedDoc, userDoc] = await Promise.all([
    fetchFirestoreDocWithToken(`blockedUsers/${encodeURIComponent(uid)}`, bearerToken),
    fetchFirestoreDocWithToken(`users/${encodeURIComponent(uid)}`, bearerToken),
  ]);

  const userStatus = readFsString(userDoc.fields, 'status');
  const blocked = Boolean(blockedDoc.exists || userStatus === 'blocked');
  const reason = blocked
    ? readFsString(blockedDoc.fields, 'reason') ||
      readFsString(userDoc.fields, 'blockedReason') ||
      'Your account has been suspended by the administrator.'
    : undefined;

  if (userStatusCache.size > 5000) {
    userStatusCache.clear();
  }
  userStatusCache.set(uid, {
    blocked,
    reason,
    expiresAt: now + (blocked ? BLOCKED_STATUS_TTL_MS : USER_STATUS_TTL_MS),
  });
  return { blocked, reason };
}

async function getAppSettingsCached(forceRefresh = false): Promise<{
  maintenanceMode: boolean;
  maintenanceMessage: string;
  runtimeAiConfig: RuntimeAiConfig;
}> {
  const now = Date.now();
  if (!forceRefresh && appSettingsCache && now < appSettingsCache.expiresAt) {
    return {
      maintenanceMode: appSettingsCache.maintenanceMode,
      maintenanceMessage: appSettingsCache.maintenanceMessage,
      runtimeAiConfig: appSettingsCache.runtimeAiConfig,
    };
  }

  const settingsDoc = await fetchFirestoreDocWithToken('appConfig/settings');
  const fields = settingsDoc.fields;
  const maintenanceMode = Boolean(readFsBoolean(fields, 'maintenanceMode'));
  const maintenanceMessage =
    readFsString(fields, 'maintenanceMessage') ||
    'LEADERS STORIES is temporarily undergoing maintenance. Please check back shortly.';

  const cooldownMinutes = readFsNumber(fields, 'aiCooldownMinutes');
  const rawPrimaryModel = readFsString(fields, 'primaryAiModel');
  const normalizedPrimaryModel =
    rawPrimaryModel === 'gemini-3.1-flash-lite'
      ? DEFAULT_RUNTIME_AI_CONFIG.primaryModel
      : rawPrimaryModel;
  const rawSecondaryModel = readFsString(fields, 'secondaryAiModel');
  const normalizedSecondaryModel =
    rawSecondaryModel === 'llama-3.1-8b-instant'
      ? DEFAULT_RUNTIME_AI_CONFIG.secondaryModel
      : rawSecondaryModel;
  const runtimeAiConfig = clampRuntimeAiConfig({
    primaryProvider: readFsString(fields, 'primaryAiProvider') as AiProviderId | undefined,
    primaryModel: normalizedPrimaryModel,
    secondaryProvider: readFsString(fields, 'secondaryAiProvider') as 'none' | AiProviderId | undefined,
    secondaryModel: normalizedSecondaryModel,
    primaryEnabled: readFsBoolean(fields, 'primaryProviderEnabled'),
    secondaryEnabled: readFsBoolean(fields, 'secondaryProviderEnabled'),
    fallbackStoryModeEnabled: readFsBoolean(fields, 'fallbackStoryModeEnabled'),
    maxOutputTokens: readFsNumber(fields, 'aiMaxOutputTokens'),
    retryLimit: readFsNumber(fields, 'aiRetryLimit'),
    timeoutMs: readFsNumber(fields, 'aiTimeoutMs'),
    cooldownMs:
      typeof cooldownMinutes === 'number'
        ? cooldownMinutes * 60_000
        : DEFAULT_RUNTIME_AI_CONFIG.cooldownMs,
  });

  appSettingsCache = {
    maintenanceMode,
    maintenanceMessage,
    runtimeAiConfig,
    expiresAt: now + SETTINGS_CACHE_TTL_MS,
  };
  return { maintenanceMode, maintenanceMessage, runtimeAiConfig };
}

async function requireAuth(req: AuthenticatedRequest, res: Response, next: NextFunction) {
  try {
    const authHeader = req.headers.authorization;
    if (!authHeader || !authHeader.startsWith('Bearer ')) {
      res.status(401).json({ error: 'Authentication required. Please sign in.' });
      return;
    }
    const token = authHeader.slice(7).trim();
    if (!token) {
      res.status(401).json({ error: 'Missing session token.' });
      return;
    }
    const verified = await verifyFirebaseIdToken(token);
    if (!verified.emailVerified) {
      res.status(403).json({ error: 'Please verify your email address before continuing.' });
      return;
    }

    const [blockState, settingsState] = await Promise.all([
      getUserBlockStatusCached(verified.uid, token),
      getAppSettingsCached(),
    ]);

    if (blockState.blocked) {
      res.status(403).json({
        error: `Account blocked: ${blockState.reason || 'Your account has been suspended by the administrator.'}`,
        code: 'ACCOUNT_BLOCKED',
      });
      return;
    }

    if (settingsState.maintenanceMode && !isVerifiedMainAdmin(verified)) {
      res.status(503).json({
        error: settingsState.maintenanceMessage,
        code: 'MAINTENANCE_MODE',
      });
      return;
    }

    req.firebaseUser = verified;
    req.firebaseToken = token;
    req.runtimeAiConfig = settingsState.runtimeAiConfig;
    next();
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Invalid session';
    res.status(401).json({ error: `Session verification failed: ${message}` });
  }
}

async function requireAdmin(req: AuthenticatedRequest, res: Response, next: NextFunction) {
  try {
    const authHeader = req.headers.authorization;
    if (!authHeader || !authHeader.startsWith('Bearer ')) {
      res.status(401).json({ error: 'Authentication required.' });
      return;
    }
    const token = authHeader.slice(7).trim();
    if (!token) {
      res.status(401).json({ error: 'Missing session token.' });
      return;
    }
    const verified = await verifyFirebaseIdToken(token);
    if (!isVerifiedMainAdmin(verified)) {
      res.status(403).json({ error: 'Unauthorized: Main Admin privileges required.' });
      return;
    }
    req.firebaseUser = verified;
    req.firebaseToken = token;
    next();
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Invalid session';
    res.status(401).json({ error: `Admin session verification failed: ${message}` });
  }
}

const aiOrchestrator = new AiOrchestrator();

function validateStoryTurnBody(body: StoryTurnBody): { ok: true } | { ok: false; error: string } {
  const title = sanitizeText(body?.story?.title, 140);
  const mode = body?.mode === 'continue' || body?.mode === 'regenerate' ? body.mode : 'reply';
  const userMessage = sanitizeText(body?.userMessage, 1500);
  if (!title || (mode === 'reply' && !userMessage)) {
    return { ok: false, error: 'Story context and user message are required.' };
  }
  return { ok: true };
}

async function startServer() {
  const app = express();
  app.set('trust proxy', 1);
  app.use(express.json({ limit: '1mb' }));

  app.get('/api/health', (_req, res) => {
    const snapshots = aiOrchestrator.getHealthSnapshots(DEFAULT_RUNTIME_AI_CONFIG);
    res.setHeader('Cache-Control', 'no-store');
    res.json({
      ok: true,
      hasGeminiKey: snapshots.find((s) => s.id === 'gemini')?.configured ?? false,
      hasGroqKey: snapshots.find((s) => s.id === 'groq')?.configured ?? false,
      hasOpenRouterKey: snapshots.find((s) => s.id === 'openrouter')?.configured ?? false,
      hasMistralKey: snapshots.find((s) => s.id === 'mistral')?.configured ?? false,
      hasCloudflareKey: snapshots.find((s) => s.id === 'cloudflare')?.configured ?? false,
      firebaseProjectId: firebaseProjectId || null,
    });
  });

  app.get('/api/admin/session', requireAdmin, (req: AuthenticatedRequest, res: Response) => {
    res.json({
      isAdmin: true,
      uid: req.firebaseUser?.uid,
      email: req.firebaseUser?.email,
      emailVerified: req.firebaseUser?.emailVerified,
      role: 'Main Admin',
    });
  });

  app.get('/api/admin/ai-status', requireAdmin, async (_req: AuthenticatedRequest, res: Response) => {
    try {
      const settings = await getAppSettingsCached(true);
      res.json({
        config: settings.runtimeAiConfig,
        snapshots: aiOrchestrator.getHealthSnapshots(settings.runtimeAiConfig),
        checkedAt: Date.now(),
      });
    } catch (err) {
      const message = err instanceof Error ? err.message : 'Unable to check AI status';
      res.status(500).json({ error: message });
    }
  });

  app.post('/api/admin/validate-user-action', requireAdmin, (req: AuthenticatedRequest, res: Response) => {
    const { targetUid, action } = (req.body || {}) as { targetUid?: string; action?: string };
    if (!targetUid || typeof targetUid !== 'string' || !/^[a-zA-Z0-9_-]{1,128}$/.test(targetUid)) {
      res.status(400).json({ error: 'Invalid target user ID.' });
      return;
    }
    if (targetUid === req.firebaseUser?.uid) {
      res.status(400).json({ error: 'Main Admin account cannot be blocked or demoted.' });
      return;
    }
    if (action !== 'block' && action !== 'unblock') {
      res.status(400).json({ error: 'Unsupported action.' });
      return;
    }
    userStatusCache.delete(targetUid);
    res.json({
      allowed: true,
      targetUid,
      action,
      verifiedBy: req.firebaseUser?.email,
    });
  });

  app.post('/api/story/turn-stream', requireAuth, async (req: AuthenticatedRequest, res: Response) => {
    const body = (req.body || {}) as StoryTurnBody;
    const validation = validateStoryTurnBody(body);
    if (!validation.ok) {
      res.status(400).json({ error: validation.error });
      return;
    }

    res.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
    res.setHeader('Cache-Control', 'no-cache, no-transform');
    res.setHeader('Connection', 'keep-alive');
    res.setHeader('X-Accel-Buffering', 'no');
    res.flushHeaders?.();

    const writeEvent = (event: string, data: unknown) => {
      if (res.writableEnded) return;
      res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
    };

    const writePing = () => {
      if (res.writableEnded) return;
      res.write(`: ping\n\n`);
    };

    const abortController = new AbortController();
    let clientClosed = false;
    const pingInterval = setInterval(writePing, 3000);
    res.on('close', () => {
      if (!res.writableEnded) {
        clientClosed = true;
        abortController.abort();
      }
      clearInterval(pingInterval);
    });

    try {
      const uid = req.firebaseUser?.uid || 'anonymous';
      const result = await aiOrchestrator.executeStoryTurn({
        uid,
        body: {
          ...body,
          language: normalizeLanguage(body.language),
        },
        config: req.runtimeAiConfig,
        abortSignal: abortController.signal,
        streamCallbacks: {
          onBeat: (item) => writeEvent('beat', item),
          onPartial: (item) => writeEvent('partial', item),
          onReset: () => writeEvent('reset', {}),
        },
      });

      if (!clientClosed && !res.writableEnded) {
        writeEvent('done', result);
        res.end();
      }
    } catch (err) {
      if (clientClosed || res.writableEnded) return;
      if (err instanceof UserRateLimitError) {
        writeEvent('error', {
          error: sanitizeUserFacingStoryNotice(err.message),
          code: 'USER_RATE_LIMITED',
        });
      } else if (err instanceof ContinuityUnavailableError) {
        writeEvent('error', {
          error: sanitizeUserFacingStoryNotice(err.message),
          code: err.code,
        });
      } else {
        console.error('Story stream error:', err instanceof Error ? err.message : 'Unknown error');
        writeEvent('error', {
          error: sanitizeUserFacingStoryNotice(err, FRIENDLY_STORY_NOTICES.storyModeContinuing),
          code: 'CONTINUITY_NOTICE',
        });
      }
      res.end();
    } finally {
      clearInterval(pingInterval);
    }
  });

  app.post('/api/story/turn', requireAuth, async (req: AuthenticatedRequest, res: Response) => {
    const body = (req.body || {}) as StoryTurnBody;
    const validation = validateStoryTurnBody(body);
    if (!validation.ok) {
      res.status(400).json({ error: validation.error });
      return;
    }

    const abortController = new AbortController();
    let clientClosed = false;
    res.on('close', () => {
      if (!res.writableEnded) {
        clientClosed = true;
        abortController.abort();
      }
    });

    try {
      const uid = req.firebaseUser?.uid || 'anonymous';
      const result = await aiOrchestrator.executeStoryTurn({
        uid,
        body: {
          ...body,
          language: normalizeLanguage(body.language),
        },
        config: req.runtimeAiConfig,
        abortSignal: abortController.signal,
      });

      if (!clientClosed) {
        res.json(result);
      }
    } catch (err) {
      if (clientClosed) return;
      if (err instanceof UserRateLimitError) {
        res.status(429).json({
          error: sanitizeUserFacingStoryNotice(err.message),
          code: 'USER_RATE_LIMITED',
        });
        return;
      }
      if (err instanceof ContinuityUnavailableError) {
        res.status(503).json({
          error: sanitizeUserFacingStoryNotice(err.message),
          code: err.code,
        });
        return;
      }
      console.error('Story turn error:', err instanceof Error ? err.message : 'Unknown error');
      res.status(503).json({
        error: sanitizeUserFacingStoryNotice(err, FRIENDLY_STORY_NOTICES.storyModeContinuing),
        code: 'CONTINUITY_NOTICE',
      });
    }
  });

  app.post('/api/story/suggestions', requireAuth, async (req: AuthenticatedRequest, res: Response) => {
    const body = (req.body || {}) as StoryTurnBody;
    if (!sanitizeText(body?.story?.title, 140)) {
      res.status(400).json({ error: 'Story context is required.' });
      return;
    }

    const abortController = new AbortController();
    let clientClosed = false;
    res.on('close', () => {
      if (!res.writableEnded) {
        clientClosed = true;
        abortController.abort();
      }
    });

    try {
      const uid = req.firebaseUser?.uid || 'anonymous';
      const result = await aiOrchestrator.generateSuggestions({
        uid,
        body: {
          ...body,
          language: normalizeLanguage(body.language),
        },
        config: req.runtimeAiConfig,
        abortSignal: abortController.signal,
      });
      if (!clientClosed) {
        res.json(result);
      }
    } catch (err) {
      if (clientClosed) return;
      if (err instanceof UserRateLimitError) {
        res.status(429).json({
          error: sanitizeUserFacingStoryNotice(err.message),
          code: 'USER_RATE_LIMITED',
        });
        return;
      }
      console.error('Suggestions error:', err instanceof Error ? err.message : 'Unknown error');
      res.status(503).json({
        error: sanitizeUserFacingStoryNotice(err, FRIENDLY_STORY_NOTICES.savedCanUseChoices),
      });
    }
  });

  app.all('/api/*', (_req, res) => {
    res.status(404).json({ error: 'API endpoint not found.' });
  });

  const httpServer = http.createServer(app);
  // Keep timeouts above Render/ALB proxy idle timeout (~60s) to prevent random 502s
  httpServer.keepAliveTimeout = 65_000;
  httpServer.headersTimeout = 66_000;

  if (!IS_PROD) {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: {
        middlewareMode: true,
        allowedHosts: true,
        ws: { server: httpServer },
        hmr: process.env.DISABLE_HMR === 'true' ? false : { server: httpServer },
      },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distDir = path.resolve(__dirname, 'dist');
    const indexHtmlPath = path.join(distDir, 'index.html');
    app.use(
      express.static(distDir, {
        maxAge: '30d',
        setHeaders: (res, filePath) => {
          if (
            filePath.endsWith('index.html') ||
            filePath.endsWith('sw.js') ||
            filePath.endsWith('registerSW.js') ||
            filePath.endsWith('manifest.webmanifest')
          ) {
            res.setHeader('Cache-Control', 'no-cache');
          } else if (filePath.includes(`${path.sep}assets${path.sep}`)) {
            res.setHeader('Cache-Control', 'public, max-age=31536000, immutable');
          }
        },
      })
    );
    app.get('*', (req, res) => {
      if (
        /\.(?:js|mjs|css|map|png|jpe?g|webp|gif|svg|ico|woff2?|json|webmanifest|txt|xml)$/i.test(
          req.path
        ) ||
        req.path.startsWith('/assets/') ||
        req.path.startsWith('/src/')
      ) {
        res.status(404).end();
        return;
      }
      if (!fs.existsSync(indexHtmlPath)) {
        res.status(503).send('Application build missing. Run npm run build first.');
        return;
      }
      res.setHeader('Cache-Control', 'no-cache');
      res.sendFile(indexHtmlPath);
    });
  }

  app.use((err: unknown, req: Request, res: Response, _next: NextFunction) => {
    console.error('Unhandled server error:', err instanceof Error ? err.message : 'Unknown');
    if (res.headersSent) return;
    if (req.path.startsWith('/api/')) {
      res.status(500).json({ error: 'Internal server error.' });
      return;
    }
    res.status(500).send('Something went wrong. Please refresh and try again.');
  });

  httpServer.listen(PORT, '0.0.0.0', () => {
    console.log(`LEADERS STORIES server running on http://0.0.0.0:${PORT}`);
  });
}

startServer().catch((err) => {
  console.error('Failed to start server:', err);
  process.exit(1);
});
