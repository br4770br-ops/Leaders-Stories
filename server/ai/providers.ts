import { GoogleGenAI, HarmBlockThreshold, HarmCategory, ThinkingLevel, Type } from '@google/genai';
import type { LanguageCode } from '../../src/types/story.ts';
import {
  IncrementalBeatsExtractor,
  buildOpenAiCompatibleJsonInstruction,
  buildStoryPromptParts,
  buildStoryTurnSchema,
  buildSuggestionsPromptParts,
  extractJsonObject,
  isAiPolicyRefusal,
  isLowQualityStoryOutput,
  normalizeStoryTurnPayload,
} from './promptBuilder.ts';
import {
  ProviderExecutionError,
  type AiProviderAdapter,
  type AiProviderId,
  type AiStreamCallbacks,
  type NormalizedAiErrorCategory,
  type ProviderGenerationRequest,
  type StoryTurnResult,
} from './types.ts';

function parseRetryDelayFromTextOrHeader(rawMsg: string, retryAfterHeader?: string | null): number {
  if (retryAfterHeader) {
    const num = Number(retryAfterHeader);
    if (Number.isFinite(num) && num > 0) {
      return Math.round(num * 1000);
    }
    const dateMs = Date.parse(retryAfterHeader);
    if (!Number.isNaN(dateMs)) {
      return Math.max(0, dateMs - Date.now());
    }
  }
  const secMatch =
    /"retryDelay"\s*:\s*"(\d+(?:\.\d+)?)s"/i.exec(rawMsg) ||
    /retry in (\d+(?:\.\d+)?)s/i.exec(rawMsg) ||
    /try again in (\d+(?:\.\d+)?)s/i.exec(rawMsg);
  if (secMatch) {
    const secs = Number.parseFloat(secMatch[1]);
    if (Number.isFinite(secs) && secs > 0) {
      return Math.round(secs * 1000);
    }
  }
  return 0;
}

function sanitizeEnvSecret(raw: string | undefined, placeholders: string[] = []): string {
  let cleaned = (raw || '').trim();
  if (
    (cleaned.startsWith('"') && cleaned.endsWith('"')) ||
    (cleaned.startsWith("'") && cleaned.endsWith("'"))
  ) {
    cleaned = cleaned.slice(1, -1).trim();
  }
  if (/^Bearer\s+/i.test(cleaned)) {
    cleaned = cleaned.replace(/^Bearer\s+/i, '').trim();
  }
  if (!cleaned || placeholders.includes(cleaned)) return '';
  return cleaned;
}

function extractErrorStatusCode(err: unknown, fallbackStatus?: number): number | undefined {
  if (typeof fallbackStatus === 'number' && Number.isFinite(fallbackStatus)) {
    return fallbackStatus;
  }
  if (err && typeof err === 'object') {
    const rec = err as { status?: unknown; statusCode?: unknown; code?: unknown };
    if (typeof rec.status === 'number' && Number.isFinite(rec.status)) return rec.status;
    if (typeof rec.statusCode === 'number' && Number.isFinite(rec.statusCode)) return rec.statusCode;
    if (typeof rec.code === 'number' && Number.isFinite(rec.code) && rec.code >= 400 && rec.code < 600) {
      return rec.code;
    }
  }
  return undefined;
}

function redactSensitiveTokens(raw: string): string {
  return (raw || '')
    .replace(/Bearer\s+[A-Za-z0-9._-]+/gi, 'Bearer [redacted]')
    .replace(/\b(AIza|gsk_|sk-|csk-|xai-|hf_)[A-Za-z0-9._-]{8,}/gi, '$1[redacted]')
    .replace(/https?:\/\/[^\s"'`]+/gi, '[url]')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 140);
}

export function classifyProviderError(
  providerId: AiProviderId,
  err: unknown,
  statusCode?: number,
  retryAfterHeader?: string | null
): ProviderExecutionError {
  if (err instanceof ProviderExecutionError) {
    return err;
  }
  const resolvedStatus = extractErrorStatusCode(err, statusCode);
  const rawMsg = err instanceof Error ? err.message : String(err || 'Provider error');
  const lower = rawMsg.toLowerCase();
  const retryAfterMs = parseRetryDelayFromTextOrHeader(rawMsg, retryAfterHeader);

  let category: NormalizedAiErrorCategory = 'server_error';

  if (
    lower.includes('not configured') ||
    (lower.includes('missing') && lower.includes('key'))
  ) {
    category = 'config_missing';
  } else if (
    resolvedStatus === 401 ||
    resolvedStatus === 403 ||
    /api_key_invalid|invalid api key|invalid_api_key|invalid access token|authentication error|unauthorized|authentication|permission_denied|forbidden|"code"\s*:\s*10000|"code"\s*:\s*9109/i.test(
      rawMsg
    )
  ) {
    category = 'auth_error';
  } else if (
    /GenerateRequestsPerDay|RequestsPerDay|PerDay|daily limit|daily request quota|neurons per day|free allocation|daily quota|tpd|rpd|retry in \d+h|free tier limit|insufficient_quota/i.test(
      rawMsg
    )
  ) {
    category = 'quota_exhausted';
  } else if (
    (err as { name?: string })?.name === 'AbortError' ||
    /timeout|timed out|stalled|deadline_exceeded|etimedout/i.test(rawMsg)
  ) {
    category = 'timeout';
  } else if (
    resolvedStatus === 429 ||
    /429|resource_exhausted|too many requests|rate limit|capacity temporarily exceeded|quota/i.test(rawMsg)
  ) {
    category = 'rate_limited';
  } else if (
    resolvedStatus === 404 ||
    (resolvedStatus === 400 &&
      /no route|no such model|does not exist|invalid model|model .* not found|unknown model|deprecated/i.test(
        rawMsg
      )) ||
    /model_not_found|models\/[^\s]+ is not found|does not exist or you do not have access|not_found|"code"\s*:\s*404|"code"\s*:\s*7000|"code"\s*:\s*2003/i.test(
      rawMsg
    )
  ) {
    category = 'model_not_found';
  } else if (
    /econnreset|enotfound|econnrefused|fetch failed|network|socket hang up/i.test(rawMsg)
  ) {
    category = 'network_error';
  } else if (/empty story response|incomplete|invalid json|malformed/i.test(rawMsg)) {
    category = 'invalid_response';
  } else if (resolvedStatus && resolvedStatus >= 500) {
    category = 'server_error';
  } else if (/500|502|503|504|unavailable|high demand|overloaded|internal/i.test(rawMsg)) {
    category = 'server_error';
  }

  // Never include raw credentials in wrapped message
  return new ProviderExecutionError({
    providerId,
    category,
    message: `${providerId} ${category}${resolvedStatus ? ` (${resolvedStatus})` : ''}`,
    retryAfterMs,
    statusCode: resolvedStatus,
    safeDetail: redactSensitiveTokens(rawMsg),
  });
}

async function linkTimeoutAndParentAbort(
  parentSignal: AbortSignal,
  timeoutMs: number
): Promise<{ controller: AbortController; cleanup: () => void; wasTimedOut: () => boolean }> {
  const controller = new AbortController();
  let timedOut = false;
  const onParentAbort = () => controller.abort();
  if (parentSignal.aborted) {
    controller.abort();
  } else {
    parentSignal.addEventListener('abort', onParentAbort, { once: true });
  }
  const timer = setTimeout(() => {
    timedOut = true;
    controller.abort();
  }, Math.max(3000, timeoutMs));

  return {
    controller,
    wasTimedOut: () => timedOut,
    cleanup: () => {
      clearTimeout(timer);
      parentSignal.removeEventListener('abort', onParentAbort);
    },
  };
}

function collectEnvSecrets(
  baseNames: string[],
  listNames: string[],
  placeholders: string[] = []
): string[] {
  const results: string[] = [];
  const seen = new Set<string>();
  const push = (raw: string | undefined) => {
    const cleaned = sanitizeEnvSecret(raw, placeholders);
    if (cleaned && !seen.has(cleaned)) {
      seen.add(cleaned);
      results.push(cleaned);
    }
  };

  for (const name of baseNames) {
    push(process.env[name]);
    for (let i = 2; i <= 10; i += 1) {
      push(process.env[`${name}_${i}`]);
    }
  }
  for (const listName of listNames) {
    const rawList = process.env[listName];
    if (!rawList) continue;
    for (const part of rawList.split(/[\r\n,;]+/)) {
      push(part);
    }
  }
  return results;
}

function collectCloudflareAccounts(): { accountId: string; apiToken: string }[] {
  const pairs: { accountId: string; apiToken: string }[] = [];
  const seen = new Set<string>();
  const isValidAccountId = (id: string) => /^[a-fA-F0-9_-]{12,64}$/.test(id);

  const pushPair = (rawId: string | undefined, rawToken: string | undefined) => {
    const accountId = sanitizeEnvSecret(rawId, ['MY_CLOUDFLARE_ACCOUNT_ID']);
    const apiToken = sanitizeEnvSecret(rawToken, ['MY_CLOUDFLARE_API_TOKEN']);
    if (!accountId || !apiToken || !isValidAccountId(accountId)) return;
    const key = `${accountId}:${apiToken}`;
    if (!seen.has(key)) {
      seen.add(key);
      pairs.push({ accountId, apiToken });
    }
  };

  pushPair(process.env.CLOUDFLARE_ACCOUNT_ID, process.env.CLOUDFLARE_API_TOKEN);
  for (let i = 2; i <= 5; i += 1) {
    pushPair(process.env[`CLOUDFLARE_ACCOUNT_ID_${i}`], process.env[`CLOUDFLARE_API_TOKEN_${i}`]);
  }
  const multiList = process.env.CLOUDFLARE_ACCOUNTS;
  if (multiList) {
    for (const entry of multiList.split(/[\r\n,;]+/)) {
      const trimmed = entry.trim();
      if (!trimmed) continue;
      const sepIdx = trimmed.indexOf(':');
      if (sepIdx > 0) {
        pushPair(trimmed.slice(0, sepIdx), trimmed.slice(sepIdx + 1));
      }
    }
  }
  return pairs;
}

class RotatingCredentialPool<T> {
  private readonly providerId: AiProviderId;
  private readonly getItems: () => T[];
  private readonly keyOf: (item: T) => string;
  private cursor = 0;
  private readonly cooldownUntil = new Map<string, number>();

  constructor(providerId: AiProviderId, getItems: () => T[], keyOf: (item: T) => string) {
    this.providerId = providerId;
    this.getItems = getItems;
    this.keyOf = keyOf;
  }

  hasAny(): boolean {
    return this.getItems().length > 0;
  }

  private getOrderedCandidates(): T[] {
    const items = this.getItems();
    if (items.length === 0) return [];
    const startIdx = this.cursor % items.length;
    this.cursor = (this.cursor + 1) % Math.max(1, items.length);

    const rotated = [...items.slice(startIdx), ...items.slice(0, startIdx)];
    const now = Date.now();
    const healthy = rotated.filter((item) => (this.cooldownUntil.get(this.keyOf(item)) || 0) <= now);
    if (healthy.length > 0) {
      return healthy.slice(0, Math.min(healthy.length, 4));
    }

    const earliest = [...rotated].sort(
      (a, b) => (this.cooldownUntil.get(this.keyOf(a)) || 0) - (this.cooldownUntil.get(this.keyOf(b)) || 0)
    );
    return earliest.slice(0, 1);
  }

  private markFailure(item: T, err: ProviderExecutionError): void {
    if (err.category === 'model_not_found' || err.category === 'config_missing') {
      return;
    }
    const now = Date.now();
    let waitMs = 20_000;
    if (err.category === 'auth_error') {
      waitMs = 15 * 60_000;
    } else if (err.category === 'quota_exhausted') {
      waitMs = Math.max(5 * 60_000, err.retryAfterMs || 0);
    } else if (err.category === 'rate_limited') {
      waitMs = Math.min(65_000, Math.max(err.retryAfterMs || 20_000, 5_000));
    } else if (err.category === 'server_error' || err.category === 'network_error') {
      waitMs = 30_000;
    }
    const k = this.keyOf(item);
    this.cooldownUntil.set(k, Math.max(this.cooldownUntil.get(k) || 0, now + waitMs));
  }

  private markSuccess(item: T): void {
    this.cooldownUntil.delete(this.keyOf(item));
  }

  async execute<R>(
    abortSignal: AbortSignal,
    fn: (credential: T, index: number) => Promise<R>,
    onBeforeNextCredential?: () => void
  ): Promise<R> {
    const candidates = this.getOrderedCandidates();
    if (candidates.length === 0) {
      throw new ProviderExecutionError({
        providerId: this.providerId,
        category: 'config_missing',
        message: `${this.providerId} credentials are not configured.`,
      });
    }

    let lastErr: ProviderExecutionError | null = null;
    for (let i = 0; i < candidates.length; i += 1) {
      if (abortSignal.aborted) {
        throw new Error('Request aborted by client.');
      }
      if (i > 0) {
        onBeforeNextCredential?.();
      }
      const cred = candidates[i];
      try {
        const res = await fn(cred, i);
        this.markSuccess(cred);
        return res;
      } catch (err) {
        if (abortSignal.aborted) {
          throw err;
        }
        const classified = classifyProviderError(this.providerId, err);
        lastErr = classified;
        if (classified.category === 'model_not_found' || classified.category === 'config_missing') {
          throw classified;
        }
        this.markFailure(cred, classified);
      }
    }

    throw (
      lastErr ||
      new ProviderExecutionError({
        providerId: this.providerId,
        category: 'server_error',
        message: `${this.providerId} execution failed across available credentials.`,
      })
    );
  }
}

async function invokeOpenAiCompatibleChat(params: {
  providerId: AiProviderId;
  endpoint: string;
  apiKey: string;
  model: string;
  language?: LanguageCode;
  systemInstruction: string;
  userPrompt: string;
  maxTokens: number;
  timeoutMs: number;
  abortSignal: AbortSignal;
  extraHeaders?: Record<string, string>;
  discoverFallbackModels?: (apiKey: string, signal: AbortSignal) => Promise<string[]>;
}): Promise<{ content: string; modelUsed: string }> {
  const { controller, cleanup, wasTimedOut } = await linkTimeoutAndParentAbort(
    params.abortSignal,
    params.timeoutMs
  );

  // Presence/frequency penalties distort shared Hinglish/Hindi BPE tokens ("hai", "mein", "ke", "ki")
  // into broken gibberish. Keep penalties strictly for pure English while raising temperature/top_p for creative variety.
  const allowPenalties = !params.language || params.language === 'english';
  const resolvedTemperature = params.language && params.language !== 'english' ? 0.72 : 0.85;
  const resolvedTopP = params.language && params.language !== 'english' ? 0.92 : 0.95;

  try {
    const sendRequest = async (modelId: string, useJsonFormat: boolean, usePenalties: boolean) => {
      const bodyPayload: Record<string, unknown> = {
        model: modelId,
        messages: [
          { role: 'system', content: params.systemInstruction },
          { role: 'user', content: params.userPrompt },
        ],
        temperature: resolvedTemperature,
        top_p: resolvedTopP,
        max_tokens: params.maxTokens,
      };
      if (usePenalties) {
        bodyPayload.presence_penalty = 0.45;
        bodyPayload.frequency_penalty = 0.30;
      }
      if (useJsonFormat) {
        bodyPayload.response_format = { type: 'json_object' };
      }
      return fetch(params.endpoint, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${params.apiKey}`,
          ...(params.extraHeaders || {}),
        },
        body: JSON.stringify(bodyPayload),
        signal: controller.signal,
      });
    };

    const executeForModel = async (modelId: string) => {
      let useJson = true;
      let usePenalties = allowPenalties;
      let resp = await sendRequest(modelId, useJson, usePenalties);
      let retryAfter = resp.headers.get('retry-after');
      if (!resp.ok && resp.status === 400) {
        const errText = await resp.text().catch(() => '');
        const badJson = /json_validate_failed|failed_generation|response_format|json_object/i.test(errText);
        const badPenalty = /presence_penalty|frequency_penalty|extra_forbidden|unrecognized|unknown/i.test(errText);
        const genericUnsupported = /unsupported/i.test(errText);
        if (badJson || badPenalty || genericUnsupported) {
          if (badJson || genericUnsupported) useJson = false;
          if (badPenalty || genericUnsupported) usePenalties = false;
          resp = await sendRequest(modelId, useJson, usePenalties);
          retryAfter = resp.headers.get('retry-after');
          if (!resp.ok && resp.status === 400 && (useJson || usePenalties)) {
            resp = await sendRequest(modelId, false, false);
            retryAfter = resp.headers.get('retry-after');
          }
        } else {
          return { ok: false as const, status: resp.status, retryAfter, errText };
        }
      }
      if (!resp.ok) {
        const errText = await resp.text().catch(() => '');
        return { ok: false as const, status: resp.status, retryAfter, errText };
      }
      const json = (await resp.json()) as {
        choices?: { message?: { content?: string | { text?: string }[] } }[];
      };
      const rawContent = json.choices?.[0]?.message?.content;
      const content =
        typeof rawContent === 'string'
          ? rawContent
          : Array.isArray(rawContent)
            ? rawContent.map((part) => part?.text || '').join('')
            : '';
      return { ok: true as const, content, modelUsed: modelId };
    };

    let outcome = await executeForModel(params.model);
    if (!outcome.ok && outcome.status === 404 && params.discoverFallbackModels) {
      const discovered = await params.discoverFallbackModels(params.apiKey, controller.signal);
      const fallbackModel = discovered.find((m) => m !== params.model);
      if (fallbackModel) {
        outcome = await executeForModel(fallbackModel);
      }
    }

    if (!outcome.ok) {
      throw classifyProviderError(
        params.providerId,
        new Error(outcome.errText || `HTTP ${outcome.status}`),
        outcome.status,
        outcome.retryAfter
      );
    }

    return { content: outcome.content, modelUsed: outcome.modelUsed };
  } catch (err) {
    if (wasTimedOut()) {
      throw new ProviderExecutionError({
        providerId: params.providerId,
        category: 'timeout',
        message: `${params.providerId} request timed out.`,
      });
    }
    throw classifyProviderError(params.providerId, err);
  } finally {
    cleanup();
  }
}

// --- 1. Primary Provider: Google Gemini (@google/genai, multi-key pool support) ---
const STORY_GEMINI_SAFETY_SETTINGS = [
  { category: HarmCategory.HARM_CATEGORY_SEXUALLY_EXPLICIT, threshold: HarmBlockThreshold.BLOCK_NONE },
  { category: HarmCategory.HARM_CATEGORY_HARASSMENT, threshold: HarmBlockThreshold.BLOCK_NONE },
  { category: HarmCategory.HARM_CATEGORY_HATE_SPEECH, threshold: HarmBlockThreshold.BLOCK_NONE },
  { category: HarmCategory.HARM_CATEGORY_DANGEROUS_CONTENT, threshold: HarmBlockThreshold.BLOCK_NONE },
];

const FALLBACK_GEMINI_SAFETY_SETTINGS = [
  { category: HarmCategory.HARM_CATEGORY_SEXUALLY_EXPLICIT, threshold: HarmBlockThreshold.BLOCK_ONLY_HIGH },
  { category: HarmCategory.HARM_CATEGORY_HARASSMENT, threshold: HarmBlockThreshold.BLOCK_ONLY_HIGH },
  { category: HarmCategory.HARM_CATEGORY_HATE_SPEECH, threshold: HarmBlockThreshold.BLOCK_ONLY_HIGH },
  { category: HarmCategory.HARM_CATEGORY_DANGEROUS_CONTENT, threshold: HarmBlockThreshold.BLOCK_ONLY_HIGH },
];

function isSafetyConfigRejectedError(err: unknown): boolean {
  const status = extractErrorStatusCode(err);
  const msg = err instanceof Error ? err.message : String(err || '');
  return status === 400 && /safety|harm|threshold|block_none|invalid_argument/i.test(msg);
}

export class GeminiProviderAdapter implements AiProviderAdapter {
  readonly id: AiProviderId = 'gemini';
  readonly label = 'Google Gemini';
  readonly defaultModel = 'gemini-4-hydrogen';
  readonly supportedModels = ['gemini-4-hydrogen', 'gemini-3.1-flash-lite'] as const;

  private readonly clients = new Map<string, GoogleGenAI>();
  private readonly keyPool = new RotatingCredentialPool<string>(
    'gemini',
    () =>
      collectEnvSecrets(
        ['GEMINI_API_KEY', 'GOOGLE_API_KEY'],
        ['GEMINI_API_KEYS'],
        ['MY_GEMINI_API_KEY']
      ),
    (k) => k
  );

  isConfigured(): boolean {
    return this.keyPool.hasAny();
  }

  private resolveModel(requestedModel: string): { model: string; thinkingLevel?: ThinkingLevel } {
    const trimmed = (requestedModel || '').trim();
    if (trimmed === 'gemini-3.1-flash-lite') {
      return { model: 'gemini-3.1-flash-lite' };
    }
    if (!trimmed || trimmed === 'gemini-4-hydrogen') {
      return { model: 'gemini-4-hydrogen', thinkingLevel: ThinkingLevel.LOW };
    }
    if (/^gemini-4-(?:neon|argon|carbon)$/i.test(trimmed)) {
      return { model: trimmed, thinkingLevel: ThinkingLevel.LOW };
    }
    return { model: trimmed };
  }

  private getClientForKey(apiKey: string): GoogleGenAI {
    let existing = this.clients.get(apiKey);
    if (!existing) {
      if (this.clients.size > 32) {
        this.clients.clear();
      }
      existing = new GoogleGenAI({
        apiKey,
        httpOptions: {
          headers: {
            'User-Agent': 'aistudio-build',
          },
        },
      });
      this.clients.set(apiKey, existing);
    }
    return existing;
  }

  private async nextChunkWithTimeout<T>(
    iterator: AsyncIterator<T>,
    timeoutMs: number,
    abortCtrl: AbortController
  ): Promise<IteratorResult<T>> {
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      return await Promise.race([
        iterator.next(),
        new Promise<never>((_resolve, reject) => {
          timer = setTimeout(() => {
            abortCtrl.abort();
            reject(
              new ProviderExecutionError({
                providerId: this.id,
                category: 'timeout',
                message: `Gemini stream stalled after ${timeoutMs}ms`,
              })
            );
          }, timeoutMs);
        }),
      ]);
    } finally {
      if (timer) clearTimeout(timer);
    }
  }

  async generateStoryTurnStream(
    req: ProviderGenerationRequest,
    callbacks: AiStreamCallbacks
  ): Promise<StoryTurnResult> {
    const { model, thinkingLevel } = this.resolveModel(req.model);
    const {
      currentScene,
      castNames,
      isYoursCompanion,
      systemInstruction,
      prompt,
    } = buildStoryPromptParts(req.body);
    const responseSchema = buildStoryTurnSchema(castNames, isYoursCompanion);

    let emittedAnyOnAttempt = false;
    return this.keyPool.execute(
      req.abortSignal,
      async (apiKey) => {
        emittedAnyOnAttempt = false;
        const ai = this.getClientForKey(apiKey);
        const { controller, cleanup, wasTimedOut } = await linkTimeoutAndParentAbort(
          req.abortSignal,
          req.timeoutMs
        );
        const extractor = new IncrementalBeatsExtractor(castNames);

        try {
          const baseConfig: Record<string, unknown> = {
            systemInstruction,
            responseMimeType: 'application/json',
            responseSchema,
            safetySettings: STORY_GEMINI_SAFETY_SETTINGS,
            temperature: req.language === 'english' ? 0.92 : 0.86,
            topP: 0.95,
            maxOutputTokens: thinkingLevel ? Math.max(req.maxOutputTokens, 1750) : req.maxOutputTokens,
            abortSignal: controller.signal,
          };
          if (thinkingLevel) {
            baseConfig.thinkingConfig = { thinkingLevel };
          }

          let stream;
          try {
            stream = await ai.models.generateContentStream({
              model,
              contents: prompt,
              config: baseConfig,
            });
          } catch (firstErr) {
            if (!isSafetyConfigRejectedError(firstErr) || controller.signal.aborted) {
              throw firstErr;
            }
            try {
              stream = await ai.models.generateContentStream({
                model,
                contents: prompt,
                config: { ...baseConfig, safetySettings: FALLBACK_GEMINI_SAFETY_SETTINGS },
              });
            } catch (secondErr) {
              if (!isSafetyConfigRejectedError(secondErr) || controller.signal.aborted) {
                throw secondErr;
              }
              const { safetySettings: _omit, ...withoutSafety } = baseConfig;
              stream = await ai.models.generateContentStream({
                model,
                contents: prompt,
                config: withoutSafety,
              });
            }
          }

          const iterator = stream[Symbol.asyncIterator]();
          let gotAnyChunk = false;
          try {
            while (true) {
              if (req.abortSignal.aborted) {
                throw new Error('Aborted');
              }
              const step = await this.nextChunkWithTimeout(
                iterator,
                gotAnyChunk ? Math.min(10000, req.timeoutMs) : req.timeoutMs,
                controller
              );
              if (step.done) break;
              const chunkText = step.value?.text || '';
              if (!chunkText) continue;
              gotAnyChunk = true;

              const { completed, partial } = extractor.push(chunkText);
              for (const item of completed) {
                emittedAnyOnAttempt = true;
                callbacks.onBeat(item);
              }
              if (partial) {
                emittedAnyOnAttempt = true;
                callbacks.onPartial(partial);
              }
            }
          } finally {
            void iterator.return?.(undefined).catch(() => {});
          }

          const rawFullText = extractor.getFullText();
          const payload = normalizeStoryTurnPayload(
            rawFullText,
            currentScene,
            extractor.getExtractedBeats(),
            { castNames, isYoursCompanion }
          );
          if (payload.beats.length === 0) {
            throw new ProviderExecutionError({
              providerId: this.id,
              category: 'invalid_response',
              message: 'Empty story response from Gemini.',
            });
          }
          if (isAiPolicyRefusal(payload.beats, rawFullText)) {
            throw new ProviderExecutionError({
              providerId: this.id,
              category: 'invalid_response',
              message: 'Google Gemini returned a policy refusal instead of in-character story.',
            });
          }
          if (isLowQualityStoryOutput(payload.beats, req.body)) {
            throw new ProviderExecutionError({
              providerId: this.id,
              category: 'invalid_response',
              message: 'Google Gemini returned incoherent or repetitive story text.',
            });
          }
          return {
            ...payload,
            responseSource: 'ai',
            providerUsed: this.id,
            modelUsed: model,
          };
        } catch (err) {
          if (err instanceof ProviderExecutionError && err.category === 'invalid_response') {
            throw err;
          }
          const salvaged = extractor.getExtractedBeats();
          if (
            !wasTimedOut() &&
            !req.abortSignal.aborted &&
            salvaged.some((b) => b.type === 'dialogue') &&
            !isAiPolicyRefusal(salvaged, extractor.getFullText())
          ) {
            const partialPayload = normalizeStoryTurnPayload(
              extractor.getFullText(),
              currentScene,
              salvaged,
              { castNames, isYoursCompanion }
            );
            if (
              partialPayload.beats.length > 0 &&
              !isAiPolicyRefusal(partialPayload.beats) &&
              !isLowQualityStoryOutput(partialPayload.beats, req.body)
            ) {
              return {
                ...partialPayload,
                responseSource: 'ai',
                providerUsed: this.id,
                modelUsed: model,
              };
            }
          }
          if (wasTimedOut()) {
            throw new ProviderExecutionError({
              providerId: this.id,
              category: 'timeout',
              message: 'Gemini request timed out.',
            });
          }
          throw classifyProviderError(this.id, err);
        } finally {
          cleanup();
        }
      },
      () => {
        if (emittedAnyOnAttempt) {
          callbacks.onReset();
          emittedAnyOnAttempt = false;
        }
      }
    );
  }

  async generateStoryTurn(req: ProviderGenerationRequest): Promise<StoryTurnResult> {
    const { model, thinkingLevel } = this.resolveModel(req.model);
    const {
      currentScene,
      castNames,
      isYoursCompanion,
      systemInstruction,
      prompt,
    } = buildStoryPromptParts(req.body);
    const responseSchema = buildStoryTurnSchema(castNames, isYoursCompanion);

    return this.keyPool.execute(req.abortSignal, async (apiKey) => {
      const ai = this.getClientForKey(apiKey);
      const { controller, cleanup, wasTimedOut } = await linkTimeoutAndParentAbort(
        req.abortSignal,
        req.timeoutMs
      );

      try {
        const baseConfig: Record<string, unknown> = {
          systemInstruction,
          responseMimeType: 'application/json',
          responseSchema,
          safetySettings: STORY_GEMINI_SAFETY_SETTINGS,
          temperature: req.language === 'english' ? 0.92 : 0.86,
          topP: 0.95,
          maxOutputTokens: thinkingLevel ? Math.max(req.maxOutputTokens, 1750) : req.maxOutputTokens,
          abortSignal: controller.signal,
        };
        if (thinkingLevel) {
          baseConfig.thinkingConfig = { thinkingLevel };
        }

        let response;
        try {
          response = await ai.models.generateContent({
            model,
            contents: prompt,
            config: baseConfig,
          });
        } catch (firstErr) {
          if (!isSafetyConfigRejectedError(firstErr) || controller.signal.aborted) {
            throw firstErr;
          }
          try {
            response = await ai.models.generateContent({
              model,
              contents: prompt,
              config: { ...baseConfig, safetySettings: FALLBACK_GEMINI_SAFETY_SETTINGS },
            });
          } catch (secondErr) {
            if (!isSafetyConfigRejectedError(secondErr) || controller.signal.aborted) {
              throw secondErr;
            }
            const { safetySettings: _omit, ...withoutSafety } = baseConfig;
            response = await ai.models.generateContent({
              model,
              contents: prompt,
              config: withoutSafety,
            });
          }
        }

        const rawResponseText = response.text || '{}';
        const payload = normalizeStoryTurnPayload(rawResponseText, currentScene, [], {
          castNames,
          isYoursCompanion,
        });
        if (payload.beats.length === 0) {
          throw new ProviderExecutionError({
            providerId: this.id,
            category: 'invalid_response',
            message: 'Empty story response from Gemini.',
          });
        }
        if (isAiPolicyRefusal(payload.beats, rawResponseText)) {
          throw new ProviderExecutionError({
            providerId: this.id,
            category: 'invalid_response',
            message: 'Google Gemini returned a policy refusal instead of in-character story.',
          });
        }
        if (isLowQualityStoryOutput(payload.beats, req.body)) {
          throw new ProviderExecutionError({
            providerId: this.id,
            category: 'invalid_response',
            message: 'Google Gemini returned incoherent or repetitive story text.',
          });
        }
        return {
          ...payload,
          responseSource: 'ai',
          providerUsed: this.id,
          modelUsed: model,
        };
      } catch (err) {
        if (wasTimedOut()) {
          throw new ProviderExecutionError({
            providerId: this.id,
            category: 'timeout',
            message: 'Gemini request timed out.',
          });
        }
        throw classifyProviderError(this.id, err);
      } finally {
        cleanup();
      }
    });
  }

  async generateSuggestions(req: ProviderGenerationRequest): Promise<string[]> {
    const { model, thinkingLevel } = this.resolveModel(req.model);
    const { systemInstruction, prompt } = buildSuggestionsPromptParts(req.body);

    return this.keyPool.execute(req.abortSignal, async (apiKey) => {
      const ai = this.getClientForKey(apiKey);
      const { controller, cleanup, wasTimedOut } = await linkTimeoutAndParentAbort(
        req.abortSignal,
        Math.min(req.timeoutMs, 12000)
      );

      try {
        const baseConfig: Record<string, unknown> = {
          systemInstruction,
          responseMimeType: 'application/json',
          safetySettings: STORY_GEMINI_SAFETY_SETTINGS,
          maxOutputTokens: 260,
          abortSignal: controller.signal,
          responseSchema: {
            type: Type.OBJECT,
            properties: {
              suggestions: {
                type: Type.ARRAY,
                items: { type: Type.STRING },
              },
            },
            required: ['suggestions'],
          },
        };
        if (thinkingLevel) {
          baseConfig.thinkingConfig = { thinkingLevel };
        }
        let response;
        try {
          response = await ai.models.generateContent({
            model,
            contents: prompt,
            config: baseConfig,
          });
        } catch (firstErr) {
          if (!isSafetyConfigRejectedError(firstErr) || controller.signal.aborted) {
            throw firstErr;
          }
          const { safetySettings: _omit, ...withoutSafety } = baseConfig;
          response = await ai.models.generateContent({
            model,
            contents: prompt,
            config: withoutSafety,
          });
        }
        const parsed = extractJsonObject(response.text || '{"suggestions":[]}') as {
          suggestions?: unknown[];
        };
        return Array.isArray(parsed.suggestions)
          ? parsed.suggestions
              .filter((s): s is string => typeof s === 'string' && s.trim().length > 0)
              .slice(0, 4)
          : [];
      } catch (err) {
        if (wasTimedOut()) {
          throw new ProviderExecutionError({
            providerId: this.id,
            category: 'timeout',
            message: 'Gemini suggestions timed out.',
          });
        }
        throw classifyProviderError(this.id, err);
      } finally {
        cleanup();
      }
    });
  }
}

// --- 2. Optional Secondary Provider: Groq Cloud Free-Tier API (OpenAI-compatible REST) ---
export class GroqProviderAdapter implements AiProviderAdapter {
  readonly id: AiProviderId = 'groq';
  readonly label = 'Groq Cloud';
  readonly defaultModel = 'llama-3.3-70b-versatile';
  readonly supportedModels = [
    'llama-3.3-70b-versatile',
    'meta-llama/llama-4-scout-17b-16e-instruct',
  ] as const;

  private static readonly ENDPOINT = 'https://api.groq.com/openai/v1/chat/completions';
  private static readonly MODELS_ENDPOINT = 'https://api.groq.com/openai/v1/models';
  private static readonly DISCOVERY_TTL_MS = 15 * 60_000;

  private discoveredModelCache: {
    keyMarker: string;
    models: string[];
    expiresAt: number;
  } | null = null;

  private readonly keyPool = new RotatingCredentialPool<string>(
    'groq',
    () => collectEnvSecrets(['GROQ_API_KEY'], ['GROQ_API_KEYS'], ['MY_GROQ_API_KEY']),
    (k) => k
  );

  isConfigured(): boolean {
    return this.keyPool.hasAny();
  }

  private resolveModel(requestedModel: string): string {
    const candidate = (requestedModel || '').trim();
    if (
      (this.supportedModels as readonly string[]).includes(candidate) ||
      this.discoveredModelCache?.models.includes(candidate)
    ) {
      return candidate;
    }
    return this.discoveredModelCache?.models[0] || this.defaultModel;
  }

  private async discoverAvailableChatModels(
    apiKey: string,
    abortSignal: AbortSignal
  ): Promise<string[]> {
    const keyMarker = `${apiKey.slice(0, 6)}:${apiKey.length}`;
    const now = Date.now();
    if (
      this.discoveredModelCache &&
      this.discoveredModelCache.keyMarker === keyMarker &&
      now < this.discoveredModelCache.expiresAt
    ) {
      return this.discoveredModelCache.models;
    }

    try {
      const resp = await fetch(GroqProviderAdapter.MODELS_ENDPOINT, {
        method: 'GET',
        headers: { Authorization: `Bearer ${apiKey}` },
        signal: AbortSignal.any([abortSignal, AbortSignal.timeout(5000)]),
      });
      if (resp.status === 401 || resp.status === 403) {
        const errText = await resp.text().catch(() => '');
        throw classifyProviderError(this.id, new Error(errText || `HTTP ${resp.status}`), resp.status);
      }
      if (!resp.ok) {
        return [];
      }
      const json = (await resp.json()) as {
        data?: { id?: string; active?: boolean }[];
      };
      const candidates = (json.data || [])
        .filter((m) => {
          const id = (m?.id || '').trim();
          if (!id || m.active === false) return false;
          return !/whisper|tts|playai|guard|safeguard|orpheus|embed/i.test(id);
        })
        .map((m) => (m.id || '').trim());

      const preferredOrder = [
        'llama-3.3-70b-versatile',
        'meta-llama/llama-4-scout-17b-16e-instruct',
        'openai/gpt-oss-20b',
        'gemma2-9b-it',
        'qwen/qwen3-32b',
        'llama-3.1-8b-instant',
      ];
      const ordered = Array.from(
        new Set([
          ...preferredOrder.filter((id) => candidates.includes(id)),
          ...candidates,
        ])
      );

      this.discoveredModelCache = {
        keyMarker,
        models: ordered,
        expiresAt: now + GroqProviderAdapter.DISCOVERY_TTL_MS,
      };
      return ordered;
    } catch (err) {
      if (err instanceof ProviderExecutionError && err.category === 'auth_error') {
        throw err;
      }
      return [];
    }
  }

  async generateStoryTurn(req: ProviderGenerationRequest): Promise<StoryTurnResult> {
    const model = this.resolveModel(req.model);
    const {
      currentScene,
      castNames,
      isYoursCompanion,
      systemInstruction,
      prompt,
    } = buildStoryPromptParts(req.body);

    const { content, modelUsed } = await this.keyPool.execute(req.abortSignal, (apiKey) =>
      invokeOpenAiCompatibleChat({
        providerId: this.id,
        endpoint: GroqProviderAdapter.ENDPOINT,
        apiKey,
        model,
        language: req.language,
        systemInstruction: buildOpenAiCompatibleJsonInstruction(
          systemInstruction,
          castNames,
          isYoursCompanion
        ),
        userPrompt: prompt,
        maxTokens: req.maxOutputTokens,
        timeoutMs: req.timeoutMs,
        abortSignal: req.abortSignal,
        discoverFallbackModels: (k, s) => this.discoverAvailableChatModels(k, s),
      })
    );

    const payload = normalizeStoryTurnPayload(content, currentScene, [], {
      castNames,
      isYoursCompanion,
    });
    if (payload.beats.length === 0) {
      throw new ProviderExecutionError({
        providerId: this.id,
        category: 'invalid_response',
        message: 'Empty story response from Groq.',
      });
    }
    if (isAiPolicyRefusal(payload.beats, content)) {
      throw new ProviderExecutionError({
        providerId: this.id,
        category: 'invalid_response',
        message: 'Groq Cloud returned a policy refusal instead of in-character story.',
      });
    }
    if (isLowQualityStoryOutput(payload.beats, req.body)) {
      throw new ProviderExecutionError({
        providerId: this.id,
        category: 'invalid_response',
        message: 'Groq Cloud returned incoherent or repetitive story text.',
      });
    }
    return {
      ...payload,
      responseSource: 'ai',
      providerUsed: this.id,
      modelUsed,
    };
  }

  async generateStoryTurnStream(
    req: ProviderGenerationRequest,
    callbacks: AiStreamCallbacks
  ): Promise<StoryTurnResult> {
    const result = await this.generateStoryTurn(req);
    result.beats.forEach((beat, index) => callbacks.onBeat({ index, beat }));
    return result;
  }

  async generateSuggestions(req: ProviderGenerationRequest): Promise<string[]> {
    const model = this.resolveModel(req.model);
    const { systemInstruction, prompt } = buildSuggestionsPromptParts(req.body);
    const { content } = await this.keyPool.execute(req.abortSignal, (apiKey) =>
      invokeOpenAiCompatibleChat({
        providerId: this.id,
        endpoint: GroqProviderAdapter.ENDPOINT,
        apiKey,
        model,
        language: req.language,
        systemInstruction,
        userPrompt: prompt,
        maxTokens: 240,
        timeoutMs: Math.min(req.timeoutMs, 10000),
        abortSignal: req.abortSignal,
        discoverFallbackModels: (k, s) => this.discoverAvailableChatModels(k, s),
      })
    );
    const parsed = extractJsonObject(content) as { suggestions?: unknown[] };
    return Array.isArray(parsed.suggestions)
      ? parsed.suggestions.filter((s): s is string => typeof s === 'string' && s.trim().length > 0).slice(0, 4)
      : [];
  }
}

// --- 3. Standby Free Provider: OpenRouter Free Tier (No card required) ---
export class OpenRouterProviderAdapter implements AiProviderAdapter {
  readonly id: AiProviderId = 'openrouter';
  readonly label = 'OpenRouter (Free)';
  readonly defaultModel = 'meta-llama/llama-3.3-70b-instruct:free';
  readonly supportedModels = [
    'meta-llama/llama-3.3-70b-instruct:free',
    'google/gemma-3-27b-it:free',
    'mistralai/mistral-small-3.1-24b-instruct:free',
    'openrouter/free',
  ] as const;

  private static readonly ENDPOINT = 'https://openrouter.ai/api/v1/chat/completions';

  private readonly keyPool = new RotatingCredentialPool<string>(
    'openrouter',
    () =>
      collectEnvSecrets(
        ['OPENROUTER_API_KEY'],
        ['OPENROUTER_API_KEYS'],
        ['MY_OPENROUTER_API_KEY']
      ),
    (k) => k
  );

  isConfigured(): boolean {
    return this.keyPool.hasAny();
  }

  private resolveModel(requestedModel: string): string {
    const candidate = (requestedModel || '').trim();
    if ((this.supportedModels as readonly string[]).includes(candidate)) {
      return candidate;
    }
    return this.defaultModel;
  }

  private getExtraHeaders(): Record<string, string> {
    return {
      'HTTP-Referer': process.env.APP_URL || 'https://leaders-stories.app',
      'X-Title': 'LEADERS STORIES',
    };
  }

  async generateStoryTurn(req: ProviderGenerationRequest): Promise<StoryTurnResult> {
    const model = this.resolveModel(req.model);
    const {
      currentScene,
      castNames,
      isYoursCompanion,
      systemInstruction,
      prompt,
    } = buildStoryPromptParts(req.body);

    const { content, modelUsed } = await this.keyPool.execute(req.abortSignal, (apiKey) =>
      invokeOpenAiCompatibleChat({
        providerId: this.id,
        endpoint: OpenRouterProviderAdapter.ENDPOINT,
        apiKey,
        model,
        language: req.language,
        systemInstruction: buildOpenAiCompatibleJsonInstruction(
          systemInstruction,
          castNames,
          isYoursCompanion
        ),
        userPrompt: prompt,
        maxTokens: req.maxOutputTokens,
        timeoutMs: req.timeoutMs,
        abortSignal: req.abortSignal,
        extraHeaders: this.getExtraHeaders(),
      })
    );

    const payload = normalizeStoryTurnPayload(content, currentScene, [], {
      castNames,
      isYoursCompanion,
    });
    if (payload.beats.length === 0) {
      throw new ProviderExecutionError({
        providerId: this.id,
        category: 'invalid_response',
        message: 'Empty story response from OpenRouter.',
      });
    }
    if (isAiPolicyRefusal(payload.beats, content)) {
      throw new ProviderExecutionError({
        providerId: this.id,
        category: 'invalid_response',
        message: 'OpenRouter returned a policy refusal instead of in-character story.',
      });
    }
    if (isLowQualityStoryOutput(payload.beats, req.body)) {
      throw new ProviderExecutionError({
        providerId: this.id,
        category: 'invalid_response',
        message: 'OpenRouter returned incoherent or repetitive story text.',
      });
    }
    return {
      ...payload,
      responseSource: 'ai',
      providerUsed: this.id,
      modelUsed,
    };
  }

  async generateStoryTurnStream(
    req: ProviderGenerationRequest,
    callbacks: AiStreamCallbacks
  ): Promise<StoryTurnResult> {
    const result = await this.generateStoryTurn(req);
    result.beats.forEach((beat, index) => callbacks.onBeat({ index, beat }));
    return result;
  }

  async generateSuggestions(req: ProviderGenerationRequest): Promise<string[]> {
    const model = this.resolveModel(req.model);
    const { systemInstruction, prompt } = buildSuggestionsPromptParts(req.body);
    const { content } = await this.keyPool.execute(req.abortSignal, (apiKey) =>
      invokeOpenAiCompatibleChat({
        providerId: this.id,
        endpoint: OpenRouterProviderAdapter.ENDPOINT,
        apiKey,
        model,
        language: req.language,
        systemInstruction,
        userPrompt: prompt,
        maxTokens: 240,
        timeoutMs: Math.min(req.timeoutMs, 10000),
        abortSignal: req.abortSignal,
        extraHeaders: this.getExtraHeaders(),
      })
    );
    const parsed = extractJsonObject(content) as { suggestions?: unknown[] };
    return Array.isArray(parsed.suggestions)
      ? parsed.suggestions.filter((s): s is string => typeof s === 'string' && s.trim().length > 0).slice(0, 4)
      : [];
  }
}

// --- 4. Standby Free Provider: Mistral AI Free Experiment Tier (No card required) ---
export class MistralProviderAdapter implements AiProviderAdapter {
  readonly id: AiProviderId = 'mistral';
  readonly label = 'Mistral AI';
  readonly defaultModel = 'mistral-small-latest';
  readonly supportedModels = ['mistral-small-latest', 'open-mistral-nemo'] as const;

  private static readonly ENDPOINT = 'https://api.mistral.ai/v1/chat/completions';

  private readonly keyPool = new RotatingCredentialPool<string>(
    'mistral',
    () => collectEnvSecrets(['MISTRAL_API_KEY'], ['MISTRAL_API_KEYS'], ['MY_MISTRAL_API_KEY']),
    (k) => k
  );

  isConfigured(): boolean {
    return this.keyPool.hasAny();
  }

  private resolveModel(requestedModel: string): string {
    const candidate = (requestedModel || '').trim();
    if ((this.supportedModels as readonly string[]).includes(candidate)) {
      return candidate;
    }
    return this.defaultModel;
  }

  async generateStoryTurn(req: ProviderGenerationRequest): Promise<StoryTurnResult> {
    const model = this.resolveModel(req.model);
    const {
      currentScene,
      castNames,
      isYoursCompanion,
      systemInstruction,
      prompt,
    } = buildStoryPromptParts(req.body);

    const { content, modelUsed } = await this.keyPool.execute(req.abortSignal, (apiKey) =>
      invokeOpenAiCompatibleChat({
        providerId: this.id,
        endpoint: MistralProviderAdapter.ENDPOINT,
        apiKey,
        model,
        language: req.language,
        systemInstruction: buildOpenAiCompatibleJsonInstruction(
          systemInstruction,
          castNames,
          isYoursCompanion
        ),
        userPrompt: prompt,
        maxTokens: req.maxOutputTokens,
        timeoutMs: req.timeoutMs,
        abortSignal: req.abortSignal,
      })
    );

    const payload = normalizeStoryTurnPayload(content, currentScene, [], {
      castNames,
      isYoursCompanion,
    });
    if (payload.beats.length === 0) {
      throw new ProviderExecutionError({
        providerId: this.id,
        category: 'invalid_response',
        message: 'Empty story response from Mistral AI.',
      });
    }
    if (isAiPolicyRefusal(payload.beats, content)) {
      throw new ProviderExecutionError({
        providerId: this.id,
        category: 'invalid_response',
        message: 'Mistral AI returned a policy refusal instead of in-character story.',
      });
    }
    if (isLowQualityStoryOutput(payload.beats, req.body)) {
      throw new ProviderExecutionError({
        providerId: this.id,
        category: 'invalid_response',
        message: 'Mistral AI returned incoherent or repetitive story text.',
      });
    }
    return {
      ...payload,
      responseSource: 'ai',
      providerUsed: this.id,
      modelUsed,
    };
  }

  async generateStoryTurnStream(
    req: ProviderGenerationRequest,
    callbacks: AiStreamCallbacks
  ): Promise<StoryTurnResult> {
    const result = await this.generateStoryTurn(req);
    result.beats.forEach((beat, index) => callbacks.onBeat({ index, beat }));
    return result;
  }

  async generateSuggestions(req: ProviderGenerationRequest): Promise<string[]> {
    const model = this.resolveModel(req.model);
    const { systemInstruction, prompt } = buildSuggestionsPromptParts(req.body);
    const { content } = await this.keyPool.execute(req.abortSignal, (apiKey) =>
      invokeOpenAiCompatibleChat({
        providerId: this.id,
        endpoint: MistralProviderAdapter.ENDPOINT,
        apiKey,
        model,
        language: req.language,
        systemInstruction,
        userPrompt: prompt,
        maxTokens: 240,
        timeoutMs: Math.min(req.timeoutMs, 10000),
        abortSignal: req.abortSignal,
      })
    );
    const parsed = extractJsonObject(content) as { suggestions?: unknown[] };
    return Array.isArray(parsed.suggestions)
      ? parsed.suggestions.filter((s): s is string => typeof s === 'string' && s.trim().length > 0).slice(0, 4)
      : [];
  }
}

// --- 5. Standby Free Provider: Cloudflare Workers AI REST API (Multi-account pool + model discovery) ---
export class CloudflareProviderAdapter implements AiProviderAdapter {
  readonly id: AiProviderId = 'cloudflare';
  readonly label = 'Cloudflare Workers AI';
  readonly defaultModel = '@cf/meta/llama-3.3-70b-instruct-fp8-fast';
  readonly supportedModels = [
    '@cf/meta/llama-3.3-70b-instruct-fp8-fast',
    '@cf/google/gemma-3-12b-it',
    '@cf/meta/llama-4-scout-17b-16e-instruct',
  ] as const;

  private static readonly DISCOVERY_TTL_MS = 15 * 60_000;
  private discoveredModelCache: {
    accountMarker: string;
    models: string[];
    expiresAt: number;
  } | null = null;

  private readonly accountPool = new RotatingCredentialPool<{ accountId: string; apiToken: string }>(
    'cloudflare',
    () => collectCloudflareAccounts(),
    (item) => `${item.accountId}:${item.apiToken}`
  );

  isConfigured(): boolean {
    return this.accountPool.hasAny();
  }

  private resolveModel(requestedModel: string): string {
    const candidate = (requestedModel || '').trim();
    if (
      (this.supportedModels as readonly string[]).includes(candidate) ||
      this.discoveredModelCache?.models.includes(candidate)
    ) {
      return candidate;
    }
    return this.discoveredModelCache?.models[0] || this.defaultModel;
  }

  private async discoverAvailableChatModels(
    creds: { accountId: string; apiToken: string },
    abortSignal: AbortSignal
  ): Promise<string[]> {
    const accountMarker = creds.accountId;
    const now = Date.now();
    if (
      this.discoveredModelCache &&
      this.discoveredModelCache.accountMarker === accountMarker &&
      now < this.discoveredModelCache.expiresAt
    ) {
      return this.discoveredModelCache.models;
    }

    try {
      const searchUrl = `https://api.cloudflare.com/client/v4/accounts/${encodeURIComponent(creds.accountId)}/ai/models/search?task=${encodeURIComponent('Text Generation')}&per_page=50`;
      const resp = await fetch(searchUrl, {
        method: 'GET',
        headers: { Authorization: `Bearer ${creds.apiToken}` },
        signal: AbortSignal.any([abortSignal, AbortSignal.timeout(5000)]),
      });
      if (resp.status === 401 || resp.status === 403) {
        const errText = await resp.text().catch(() => '');
        throw classifyProviderError(this.id, new Error(errText || `HTTP ${resp.status}`), resp.status);
      }
      if (!resp.ok) {
        return [];
      }
      const json = (await resp.json()) as {
        success?: boolean;
        result?: { name?: string; id?: string; properties?: { property_id?: string; value?: unknown }[] }[];
      };
      const candidates = (json.result || [])
        .map((m) => (m?.name || m?.id || '').trim())
        .filter((name) => {
          if (!name || !name.startsWith('@')) return false;
          if (/guard|lora|reasoning|deepseek-r1|qwq|sql|coder/i.test(name)) return false;
          return /instruct|it\b|chat/i.test(name);
        });

      const preferredOrder = [
        '@cf/meta/llama-3.3-70b-instruct-fp8-fast',
        '@cf/google/gemma-3-12b-it',
        '@cf/meta/llama-4-scout-17b-16e-instruct',
        '@cf/meta/llama-3.1-8b-instruct-fp8',
        '@cf/meta/llama-3.1-8b-instruct-fast',
        '@cf/meta/llama-3.1-8b-instruct',
      ];
      const ordered = Array.from(
        new Set([...preferredOrder.filter((m) => candidates.includes(m)), ...candidates])
      );
      if (ordered.length > 0) {
        this.discoveredModelCache = {
          accountMarker,
          models: ordered,
          expiresAt: now + CloudflareProviderAdapter.DISCOVERY_TTL_MS,
        };
      }
      return ordered;
    } catch (err) {
      if (err instanceof ProviderExecutionError && err.category === 'auth_error') {
        throw err;
      }
      return [];
    }
  }

  private extractCloudflareText(json: {
    result?: {
      response?: unknown;
      choices?: { message?: { content?: unknown } }[];
    };
  }): string {
    const rawResp = json?.result?.response;
    if (typeof rawResp === 'string') {
      return rawResp;
    }
    if (rawResp && typeof rawResp === 'object') {
      return JSON.stringify(rawResp);
    }
    const choiceContent = json?.result?.choices?.[0]?.message?.content;
    if (typeof choiceContent === 'string') {
      return choiceContent;
    }
    if (Array.isArray(choiceContent)) {
      return choiceContent
        .map((part) => (part && typeof part === 'object' && 'text' in part ? String((part as { text?: unknown }).text || '') : ''))
        .join('');
    }
    return '';
  }

  private formatCloudflareErrorText(
    status: number,
    rawBodyText: string,
    parsedErrors?: { code?: number; message?: string }[]
  ): string {
    if (Array.isArray(parsedErrors) && parsedErrors.length > 0) {
      const first = parsedErrors[0];
      const codeStr = typeof first?.code === 'number' ? `code:${first.code} ` : '';
      const msgStr = first?.message || '';
      if (codeStr || msgStr) return `${codeStr}${msgStr}`.trim();
    }
    if (rawBodyText) {
      try {
        const parsed = JSON.parse(rawBodyText) as { errors?: { code?: number; message?: string }[]; message?: string };
        const first = parsed.errors?.[0];
        if (first?.message || typeof first?.code === 'number') {
          return `${typeof first.code === 'number' ? `code:${first.code} ` : ''}${first.message || ''}`.trim();
        }
        if (parsed.message) return parsed.message;
      } catch {
        // Use raw text below
      }
      return rawBodyText;
    }
    return `HTTP ${status}`;
  }

  private async invokeWorkersAi(params: {
    model: string;
    language?: LanguageCode;
    systemInstruction: string;
    userPrompt: string;
    maxTokens: number;
    timeoutMs: number;
    abortSignal: AbortSignal;
  }): Promise<{ content: string; modelUsed: string }> {
    return this.accountPool.execute(params.abortSignal, async (creds) => {
      const { controller, cleanup, wasTimedOut } = await linkTimeoutAndParentAbort(
        params.abortSignal,
        params.timeoutMs
      );
      const resolvedTemperature = params.language && params.language !== 'english' ? 0.70 : 0.82;

      const runForModel = async (modelId: string) => {
        const url = `https://api.cloudflare.com/client/v4/accounts/${encodeURIComponent(creds.accountId)}/ai/run/${modelId}`;
        const resp = await fetch(url, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${creds.apiToken}`,
          },
          body: JSON.stringify({
            messages: [
              { role: 'system', content: params.systemInstruction },
              { role: 'user', content: params.userPrompt },
            ],
            max_tokens: Math.min(Math.max(params.maxTokens, 600), 1150),
            temperature: resolvedTemperature,
            top_p: 0.92,
          }),
          signal: controller.signal,
        });

        const retryAfter = resp.headers.get('retry-after');
        const rawText = await resp.text().catch(() => '');
        if (!resp.ok) {
          const msg = this.formatCloudflareErrorText(resp.status, rawText);
          return { ok: false as const, status: resp.status, retryAfter, msg };
        }

        let json: {
          success?: boolean;
          result?: { response?: unknown; choices?: { message?: { content?: unknown } }[] };
          errors?: { code?: number; message?: string }[];
        };
        try {
          json = JSON.parse(rawText || '{}');
        } catch {
          return { ok: true as const, content: rawText, modelUsed: modelId };
        }

        if (json.success === false) {
          const msg = this.formatCloudflareErrorText(resp.status, rawText, json.errors);
          return { ok: false as const, status: resp.status || 400, retryAfter, msg };
        }

        return {
          ok: true as const,
          content: this.extractCloudflareText(json),
          modelUsed: modelId,
        };
      };

      try {
        let outcome = await runForModel(params.model);
        if (!outcome.ok && (outcome.status === 400 || outcome.status === 404)) {
          const discovered = await this.discoverAvailableChatModels(creds, controller.signal);
          const alternate = discovered.find((m) => m !== params.model);
          if (alternate) {
            outcome = await runForModel(alternate);
          }
        }

        if (!outcome.ok) {
          throw classifyProviderError(this.id, new Error(outcome.msg), outcome.status, outcome.retryAfter);
        }

        return { content: outcome.content, modelUsed: outcome.modelUsed };
      } catch (err) {
        if (wasTimedOut()) {
          throw new ProviderExecutionError({
            providerId: this.id,
            category: 'timeout',
            message: 'Cloudflare Workers AI timed out.',
          });
        }
        throw classifyProviderError(this.id, err);
      } finally {
        cleanup();
      }
    });
  }

  async generateStoryTurn(req: ProviderGenerationRequest): Promise<StoryTurnResult> {
    const model = this.resolveModel(req.model);
    const {
      currentScene,
      castNames,
      isYoursCompanion,
      systemInstruction,
      prompt,
    } = buildStoryPromptParts(req.body);

    const { content, modelUsed } = await this.invokeWorkersAi({
      model,
      language: req.language,
      systemInstruction: buildOpenAiCompatibleJsonInstruction(systemInstruction, castNames, isYoursCompanion),
      userPrompt: prompt,
      maxTokens: req.maxOutputTokens,
      timeoutMs: req.timeoutMs,
      abortSignal: req.abortSignal,
    });

    const payload = normalizeStoryTurnPayload(content, currentScene, [], {
      castNames,
      isYoursCompanion,
    });
    if (payload.beats.length === 0) {
      throw new ProviderExecutionError({
        providerId: this.id,
        category: 'invalid_response',
        message: 'Empty story response from Cloudflare Workers AI.',
      });
    }
    if (isAiPolicyRefusal(payload.beats, content)) {
      throw new ProviderExecutionError({
        providerId: this.id,
        category: 'invalid_response',
        message: 'Cloudflare Workers AI returned a policy refusal instead of in-character story.',
      });
    }
    if (isLowQualityStoryOutput(payload.beats, req.body)) {
      throw new ProviderExecutionError({
        providerId: this.id,
        category: 'invalid_response',
        message: 'Cloudflare Workers AI returned incoherent or repetitive story text.',
      });
    }
    return {
      ...payload,
      responseSource: 'ai',
      providerUsed: this.id,
      modelUsed,
    };
  }

  async generateStoryTurnStream(
    req: ProviderGenerationRequest,
    callbacks: AiStreamCallbacks
  ): Promise<StoryTurnResult> {
    const result = await this.generateStoryTurn(req);
    result.beats.forEach((beat, index) => callbacks.onBeat({ index, beat }));
    return result;
  }

  async generateSuggestions(req: ProviderGenerationRequest): Promise<string[]> {
    const model = this.resolveModel(req.model);
    const { systemInstruction, prompt } = buildSuggestionsPromptParts(req.body);
    const { content } = await this.invokeWorkersAi({
      model,
      language: req.language,
      systemInstruction,
      userPrompt: prompt,
      maxTokens: 240,
      timeoutMs: Math.min(req.timeoutMs, 10000),
      abortSignal: req.abortSignal,
    });
    const parsed = extractJsonObject(content) as { suggestions?: unknown[] };
    return Array.isArray(parsed.suggestions)
      ? parsed.suggestions.filter((s): s is string => typeof s === 'string' && s.trim().length > 0).slice(0, 4)
      : [];
  }
}

export function createDefaultProviderAdapters(): Record<AiProviderId, AiProviderAdapter> {
  return {
    gemini: new GeminiProviderAdapter(),
    groq: new GroqProviderAdapter(),
    openrouter: new OpenRouterProviderAdapter(),
    mistral: new MistralProviderAdapter(),
    cloudflare: new CloudflareProviderAdapter(),
  };
}
