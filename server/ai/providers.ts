import { GoogleGenAI, ThinkingLevel, Type } from '@google/genai';
import {
  IncrementalBeatsExtractor,
  buildOpenAiCompatibleJsonInstruction,
  buildStoryPromptParts,
  buildStoryTurnSchema,
  buildSuggestionsPromptParts,
  extractJsonObject,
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
    /api_key_invalid|invalid api key|invalid_api_key|unauthorized|authentication|permission_denied|forbidden/i.test(rawMsg)
  ) {
    category = 'auth_error';
  } else if (
    /GenerateRequestsPerDay|RequestsPerDay|PerDay|daily limit|daily request quota|neurons per day|tpd|rpd|retry in \d+h|free tier limit|insufficient_quota/i.test(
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
    /429|resource_exhausted|too many requests|rate limit|quota/i.test(rawMsg)
  ) {
    category = 'rate_limited';
  } else if (
    resolvedStatus === 404 ||
    /model_not_found|models\/[^\s]+ is not found|does not exist or you do not have access|not_found|"code"\s*:\s*404/i.test(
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

// --- 1. Primary Provider: Google Gemini (@google/genai, single configured server key) ---
export class GeminiProviderAdapter implements AiProviderAdapter {
  readonly id: AiProviderId = 'gemini';
  readonly label = 'Google Gemini';
  readonly defaultModel = 'gemini-4-hydrogen';
  readonly supportedModels = ['gemini-4-hydrogen', 'gemini-3.1-flash-lite'] as const;

  private cachedKey = '';
  private client: GoogleGenAI | null = null;

  private getApiKey(): string {
    return sanitizeEnvSecret(process.env.GEMINI_API_KEY || process.env.GOOGLE_API_KEY, [
      'MY_GEMINI_API_KEY',
    ]);
  }

  isConfigured(): boolean {
    return this.getApiKey().length > 0;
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

  private getClient(): GoogleGenAI {
    const apiKey = this.getApiKey();
    if (!apiKey) {
      throw new ProviderExecutionError({
        providerId: this.id,
        category: 'config_missing',
        message: 'Gemini API key is not configured.',
      });
    }
    if (!this.client || this.cachedKey !== apiKey) {
      this.cachedKey = apiKey;
      this.client = new GoogleGenAI({
        apiKey,
        httpOptions: {
          headers: {
            'User-Agent': 'aistudio-build',
          },
        },
      });
    }
    return this.client;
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
    const ai = this.getClient();
    const { model, thinkingLevel } = this.resolveModel(req.model);
    const {
      currentScene,
      castNames,
      isYoursCompanion,
      systemInstruction,
      prompt,
    } = buildStoryPromptParts(req.body);
    const responseSchema = buildStoryTurnSchema(castNames, isYoursCompanion);
    const { controller, cleanup, wasTimedOut } = await linkTimeoutAndParentAbort(
      req.abortSignal,
      req.timeoutMs
    );
    const extractor = new IncrementalBeatsExtractor(castNames);

    try {
      const config: Record<string, unknown> = {
        systemInstruction,
        responseMimeType: 'application/json',
        responseSchema,
        maxOutputTokens: req.maxOutputTokens,
        abortSignal: controller.signal,
      };
      if (thinkingLevel) {
        config.thinkingConfig = { thinkingLevel };
      }

      const stream = await ai.models.generateContentStream({
        model,
        contents: prompt,
        config,
      });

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
            callbacks.onBeat(item);
          }
          if (partial) {
            callbacks.onPartial(partial);
          }
        }
      } finally {
        void iterator.return?.(undefined).catch(() => {});
      }

      const payload = normalizeStoryTurnPayload(
        extractor.getFullText(),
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
      return {
        ...payload,
        responseSource: 'ai',
        providerUsed: this.id,
        modelUsed: model,
      };
    } catch (err) {
      const salvaged = extractor.getExtractedBeats();
      if (!wasTimedOut() && !req.abortSignal.aborted && salvaged.some((b) => b.type === 'dialogue')) {
        const partialPayload = normalizeStoryTurnPayload(
          extractor.getFullText(),
          currentScene,
          salvaged,
          { castNames, isYoursCompanion }
        );
        if (partialPayload.beats.length > 0) {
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
  }

  async generateStoryTurn(req: ProviderGenerationRequest): Promise<StoryTurnResult> {
    const ai = this.getClient();
    const { model, thinkingLevel } = this.resolveModel(req.model);
    const {
      currentScene,
      castNames,
      isYoursCompanion,
      systemInstruction,
      prompt,
    } = buildStoryPromptParts(req.body);
    const responseSchema = buildStoryTurnSchema(castNames, isYoursCompanion);
    const { controller, cleanup, wasTimedOut } = await linkTimeoutAndParentAbort(
      req.abortSignal,
      req.timeoutMs
    );

    try {
      const config: Record<string, unknown> = {
        systemInstruction,
        responseMimeType: 'application/json',
        responseSchema,
        maxOutputTokens: req.maxOutputTokens,
        abortSignal: controller.signal,
      };
      if (thinkingLevel) {
        config.thinkingConfig = { thinkingLevel };
      }

      const response = await ai.models.generateContent({
        model,
        contents: prompt,
        config,
      });

      const payload = normalizeStoryTurnPayload(response.text || '{}', currentScene, [], {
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
  }

  async generateSuggestions(req: ProviderGenerationRequest): Promise<string[]> {
    const ai = this.getClient();
    const { model, thinkingLevel } = this.resolveModel(req.model);
    const { systemInstruction, prompt } = buildSuggestionsPromptParts(req.body);
    const { controller, cleanup, wasTimedOut } = await linkTimeoutAndParentAbort(
      req.abortSignal,
      Math.min(req.timeoutMs, 12000)
    );

    try {
      const config: Record<string, unknown> = {
        systemInstruction,
        responseMimeType: 'application/json',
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
        config.thinkingConfig = { thinkingLevel };
      }
      const response = await ai.models.generateContent({
        model,
        contents: prompt,
        config,
      });
      const parsed = extractJsonObject(response.text || '{"suggestions":[]}') as {
        suggestions?: unknown[];
      };
      return Array.isArray(parsed.suggestions)
        ? parsed.suggestions.filter((s): s is string => typeof s === 'string' && s.trim().length > 0).slice(0, 4)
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
  }
}

// --- 2. Optional Secondary Provider: Groq Cloud Free-Tier API (OpenAI-compatible REST) ---
export class GroqProviderAdapter implements AiProviderAdapter {
  readonly id: AiProviderId = 'groq';
  readonly label = 'Groq Cloud';
  readonly defaultModel = 'llama-3.1-8b-instant';
  readonly supportedModels = [
    'llama-3.1-8b-instant',
    'llama-3.3-70b-versatile',
  ] as const;

  private static readonly ENDPOINT = 'https://api.groq.com/openai/v1/chat/completions';
  private static readonly MODELS_ENDPOINT = 'https://api.groq.com/openai/v1/models';
  private static readonly DISCOVERY_TTL_MS = 15 * 60_000;

  private discoveredModelCache: {
    keyMarker: string;
    models: string[];
    expiresAt: number;
  } | null = null;

  private getApiKey(): string {
    return sanitizeEnvSecret(process.env.GROQ_API_KEY, ['MY_GROQ_API_KEY']);
  }

  isConfigured(): boolean {
    return this.getApiKey().length > 0;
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
        'llama-3.1-8b-instant',
        'llama-3.3-70b-versatile',
        'meta-llama/llama-4-scout-17b-16e-instruct',
        'openai/gpt-oss-20b',
        'qwen/qwen3-32b',
        'gemma2-9b-it',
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

  private async invokeChatCompletion(params: {
    model: string;
    systemInstruction: string;
    userPrompt: string;
    maxTokens: number;
    timeoutMs: number;
    abortSignal: AbortSignal;
  }): Promise<string> {
    const apiKey = this.getApiKey();
    if (!apiKey) {
      throw new ProviderExecutionError({
        providerId: this.id,
        category: 'config_missing',
        message: 'GROQ_API_KEY is not configured.',
      });
    }

    const { controller, cleanup, wasTimedOut } = await linkTimeoutAndParentAbort(
      params.abortSignal,
      params.timeoutMs
    );

    try {
      const sendRequest = async (modelId: string, useJsonFormat: boolean) => {
        const bodyPayload: Record<string, unknown> = {
          model: modelId,
          messages: [
            { role: 'system', content: params.systemInstruction },
            { role: 'user', content: params.userPrompt },
          ],
          temperature: 0.78,
          max_tokens: params.maxTokens,
        };
        if (useJsonFormat) {
          bodyPayload.response_format = { type: 'json_object' };
        }
        return fetch(GroqProviderAdapter.ENDPOINT, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${apiKey}`,
          },
          body: JSON.stringify(bodyPayload),
          signal: controller.signal,
        });
      };

      const executeForModel = async (modelId: string) => {
        let resp = await sendRequest(modelId, true);
        let retryAfter = resp.headers.get('retry-after');
        if (!resp.ok && resp.status === 400) {
          const errText = await resp.text().catch(() => '');
          if (/json_validate_failed|failed_generation/i.test(errText)) {
            resp = await sendRequest(modelId, false);
            retryAfter = resp.headers.get('retry-after');
          } else {
            return { ok: false as const, status: resp.status, retryAfter, errText };
          }
        }
        if (!resp.ok) {
          const errText = await resp.text().catch(() => '');
          return { ok: false as const, status: resp.status, retryAfter, errText };
        }
        const json = (await resp.json()) as {
          choices?: { message?: { content?: string } }[];
        };
        return { ok: true as const, content: json.choices?.[0]?.message?.content || '' };
      };

      let outcome = await executeForModel(params.model);
      if (!outcome.ok && outcome.status === 404) {
        const discovered = await this.discoverAvailableChatModels(apiKey, controller.signal);
        const fallbackModel = discovered.find((m) => m !== params.model);
        if (fallbackModel) {
          outcome = await executeForModel(fallbackModel);
        }
      }

      if (!outcome.ok) {
        throw classifyProviderError(
          this.id,
          new Error(outcome.errText || `HTTP ${outcome.status}`),
          outcome.status,
          outcome.retryAfter
        );
      }

      return outcome.content;
    } catch (err) {
      if (wasTimedOut()) {
        throw new ProviderExecutionError({
          providerId: this.id,
          category: 'timeout',
          message: 'Groq request timed out.',
        });
      }
      throw classifyProviderError(this.id, err);
    } finally {
      cleanup();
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

    const rawText = await this.invokeChatCompletion({
      model,
      systemInstruction: buildOpenAiCompatibleJsonInstruction(systemInstruction, castNames, isYoursCompanion),
      userPrompt: prompt,
      maxTokens: req.maxOutputTokens,
      timeoutMs: req.timeoutMs,
      abortSignal: req.abortSignal,
    });

    const payload = normalizeStoryTurnPayload(rawText, currentScene, [], {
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
    return {
      ...payload,
      responseSource: 'ai',
      providerUsed: this.id,
      modelUsed: model,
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
    const rawText = await this.invokeChatCompletion({
      model,
      systemInstruction,
      userPrompt: prompt,
      maxTokens: 240,
      timeoutMs: Math.min(req.timeoutMs, 10000),
      abortSignal: req.abortSignal,
    });
    const parsed = extractJsonObject(rawText) as { suggestions?: unknown[] };
    return Array.isArray(parsed.suggestions)
      ? parsed.suggestions.filter((s): s is string => typeof s === 'string' && s.trim().length > 0).slice(0, 4)
      : [];
  }
}

// --- 3. Optional Secondary Provider: Cloudflare Workers AI REST API ---
export class CloudflareProviderAdapter implements AiProviderAdapter {
  readonly id: AiProviderId = 'cloudflare';
  readonly label = 'Cloudflare Workers AI';
  readonly defaultModel = '@cf/meta/llama-3.1-8b-instruct-fast';
  readonly supportedModels = [
    '@cf/meta/llama-3.1-8b-instruct-fast',
    '@cf/meta/llama-3.1-8b-instruct',
    '@cf/qwen/qwen2.5-7b-instruct-awq',
  ] as const;

  private getCredentials(): { accountId: string; apiToken: string } | null {
    const accountId = sanitizeEnvSecret(process.env.CLOUDFLARE_ACCOUNT_ID, [
      'MY_CLOUDFLARE_ACCOUNT_ID',
    ]);
    const apiToken = sanitizeEnvSecret(process.env.CLOUDFLARE_API_TOKEN, [
      'MY_CLOUDFLARE_API_TOKEN',
    ]);
    if (!accountId || !apiToken) return null;
    // Enforce strict hex/slug format to avoid path injection
    if (!/^[a-fA-F0-9_-]{12,64}$/.test(accountId)) {
      return null;
    }
    return { accountId, apiToken };
  }

  isConfigured(): boolean {
    return this.getCredentials() !== null;
  }

  private resolveModel(requestedModel: string): string {
    const candidate = (requestedModel || '').trim();
    if ((this.supportedModels as readonly string[]).includes(candidate)) {
      return candidate;
    }
    return this.defaultModel;
  }

  private async invokeWorkersAi(params: {
    model: string;
    systemInstruction: string;
    userPrompt: string;
    maxTokens: number;
    timeoutMs: number;
    abortSignal: AbortSignal;
  }): Promise<string> {
    const creds = this.getCredentials();
    if (!creds) {
      throw new ProviderExecutionError({
        providerId: this.id,
        category: 'config_missing',
        message: 'Cloudflare Workers AI credentials are not configured.',
      });
    }

    const { controller, cleanup, wasTimedOut } = await linkTimeoutAndParentAbort(
      params.abortSignal,
      params.timeoutMs
    );

    const url = `https://api.cloudflare.com/client/v4/accounts/${encodeURIComponent(creds.accountId)}/ai/run/${params.model}`;

    try {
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
          max_tokens: params.maxTokens,
          temperature: 0.75,
        }),
        signal: controller.signal,
      });

      const retryAfter = resp.headers.get('retry-after');
      if (!resp.ok) {
        const errText = await resp.text().catch(() => '');
        throw classifyProviderError(this.id, new Error(errText || `HTTP ${resp.status}`), resp.status, retryAfter);
      }

      const json = (await resp.json()) as {
        success?: boolean;
        result?: { response?: string };
        errors?: { message?: string }[];
      };
      if (json.success === false) {
        const msg = json.errors?.[0]?.message || 'Cloudflare Workers AI request failed';
        throw classifyProviderError(this.id, new Error(msg));
      }
      return json.result?.response || '';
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

    const rawText = await this.invokeWorkersAi({
      model,
      systemInstruction: buildOpenAiCompatibleJsonInstruction(systemInstruction, castNames, isYoursCompanion),
      userPrompt: prompt,
      maxTokens: req.maxOutputTokens,
      timeoutMs: req.timeoutMs,
      abortSignal: req.abortSignal,
    });

    const payload = normalizeStoryTurnPayload(rawText, currentScene, [], {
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
    return {
      ...payload,
      responseSource: 'ai',
      providerUsed: this.id,
      modelUsed: model,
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
    const rawText = await this.invokeWorkersAi({
      model,
      systemInstruction,
      userPrompt: prompt,
      maxTokens: 240,
      timeoutMs: Math.min(req.timeoutMs, 10000),
      abortSignal: req.abortSignal,
    });
    const parsed = extractJsonObject(rawText) as { suggestions?: unknown[] };
    return Array.isArray(parsed.suggestions)
      ? parsed.suggestions.filter((s): s is string => typeof s === 'string' && s.trim().length > 0).slice(0, 4)
      : [];
  }
}

export function createDefaultProviderAdapters(): Record<AiProviderId, AiProviderAdapter> {
  return {
    gemini: new GeminiProviderAdapter(),
    groq: new GroqProviderAdapter(),
    cloudflare: new CloudflareProviderAdapter(),
  };
}
