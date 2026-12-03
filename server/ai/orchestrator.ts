import {
  FRIENDLY_STORY_NOTICES,
  generateFallbackStoryTurn,
  generateFallbackSuggestions,
} from '../../src/lib/storyContinuity.ts';
import { normalizeLanguage, sanitizeText } from './promptBuilder.ts';
import { classifyProviderError, createDefaultProviderAdapters } from './providers.ts';
import {
  DEFAULT_RUNTIME_AI_CONFIG,
  ProviderExecutionError,
  type AiProviderAdapter,
  type AiProviderId,
  type AiStreamCallbacks,
  type NormalizedAiErrorCategory,
  type ProviderHealthSnapshot,
  type RuntimeAiConfig,
  type StoryTurnBody,
  type StoryTurnResult,
  type SuggestionsResult,
} from './types.ts';

interface ProviderRuntimeHealth {
  cooldownUntil: number;
  lastFailureCategory?: NormalizedAiErrorCategory;
  lastFailureAt?: number;
  lastSuccessAt?: number;
  consecutiveFailures: number;
}

interface CompletedDedupEntry {
  result: StoryTurnResult;
  expiresAt: number;
}

export class UserRateLimitError extends Error {
  constructor(message = 'You are sending messages too quickly. Please wait a few seconds and try again.') {
    super(message);
    this.name = 'UserRateLimitError';
  }
}

export class ContinuityUnavailableError extends Error {
  readonly code: string;
  constructor(message: string, code = 'AI_TEMPORARILY_UNAVAILABLE') {
    super(message);
    this.name = 'ContinuityUnavailableError';
    this.code = code;
  }
}

const TRANSIENT_RETRY_CATEGORIES = new Set<NormalizedAiErrorCategory>([
  'timeout',
  'server_error',
  'network_error',
  'invalid_response',
]);

export function clampRuntimeAiConfig(raw?: Partial<RuntimeAiConfig>): RuntimeAiConfig {
  const validProviders: AiProviderId[] = ['gemini', 'groq', 'openrouter', 'mistral', 'cloudflare'];
  const primaryProvider =
    raw?.primaryProvider && validProviders.includes(raw.primaryProvider)
      ? raw.primaryProvider
      : DEFAULT_RUNTIME_AI_CONFIG.primaryProvider;

  const secondaryProvider =
    raw?.secondaryProvider === 'none' ||
    (raw?.secondaryProvider && validProviders.includes(raw.secondaryProvider))
      ? raw.secondaryProvider
      : DEFAULT_RUNTIME_AI_CONFIG.secondaryProvider;

  return {
    primaryProvider,
    primaryModel:
      typeof raw?.primaryModel === 'string' && raw.primaryModel.trim()
        ? raw.primaryModel.trim().slice(0, 80)
        : DEFAULT_RUNTIME_AI_CONFIG.primaryModel,
    secondaryProvider,
    secondaryModel:
      typeof raw?.secondaryModel === 'string' && raw.secondaryModel.trim()
        ? raw.secondaryModel.trim().slice(0, 80)
        : DEFAULT_RUNTIME_AI_CONFIG.secondaryModel,
    primaryEnabled: raw?.primaryEnabled ?? DEFAULT_RUNTIME_AI_CONFIG.primaryEnabled,
    secondaryEnabled: raw?.secondaryEnabled ?? DEFAULT_RUNTIME_AI_CONFIG.secondaryEnabled,
    fallbackStoryModeEnabled:
      raw?.fallbackStoryModeEnabled ?? DEFAULT_RUNTIME_AI_CONFIG.fallbackStoryModeEnabled,
    maxOutputTokens: Math.min(
      1400,
      Math.max(200, Math.round(raw?.maxOutputTokens ?? DEFAULT_RUNTIME_AI_CONFIG.maxOutputTokens))
    ),
    retryLimit: Math.min(
      2,
      Math.max(0, Math.round(raw?.retryLimit ?? DEFAULT_RUNTIME_AI_CONFIG.retryLimit))
    ),
    timeoutMs: Math.min(
      25000,
      Math.max(4000, Math.round(raw?.timeoutMs ?? DEFAULT_RUNTIME_AI_CONFIG.timeoutMs))
    ),
    cooldownMs: Math.min(
      60 * 60_000,
      Math.max(30_000, Math.round(raw?.cooldownMs ?? DEFAULT_RUNTIME_AI_CONFIG.cooldownMs))
    ),
  };
}

export class AiOrchestrator {
  private readonly adapters: Record<AiProviderId, AiProviderAdapter>;
  private readonly now: () => number;
  private readonly healthMap = new Map<AiProviderId, ProviderRuntimeHealth>();
  private readonly modelCooldownMap = new Map<string, number>();
  private readonly inFlightMap = new Map<string, Promise<StoryTurnResult>>();
  private readonly completedMap = new Map<string, CompletedDedupEntry>();
  private readonly userRateMap = new Map<string, number[]>();

  private readonly rateLimitWindowMs: number;
  private readonly rateLimitMaxRequests: number;
  private readonly dedupTtlMs: number;

  constructor(options?: {
    adapters?: Partial<Record<AiProviderId, AiProviderAdapter>>;
    now?: () => number;
    rateLimitWindowMs?: number;
    rateLimitMaxRequests?: number;
    dedupTtlMs?: number;
  }) {
    const defaults = createDefaultProviderAdapters();
    this.adapters = {
      gemini: options?.adapters?.gemini || defaults.gemini,
      groq: options?.adapters?.groq || defaults.groq,
      openrouter: options?.adapters?.openrouter || defaults.openrouter,
      mistral: options?.adapters?.mistral || defaults.mistral,
      cloudflare: options?.adapters?.cloudflare || defaults.cloudflare,
    };
    this.now = options?.now || (() => Date.now());
    this.rateLimitWindowMs = options?.rateLimitWindowMs ?? 60_000;
    this.rateLimitMaxRequests = options?.rateLimitMaxRequests ?? 45;
    this.dedupTtlMs = options?.dedupTtlMs ?? 5 * 60_000;
  }

  private getHealth(id: AiProviderId): ProviderRuntimeHealth {
    let entry = this.healthMap.get(id);
    if (!entry) {
      entry = { cooldownUntil: 0, consecutiveFailures: 0 };
      this.healthMap.set(id, entry);
    }
    return entry;
  }

  private getModelKey(id: AiProviderId, model: string): string {
    return `${id}:${model}`;
  }

  private isModelCoolingDown(id: AiProviderId, model: string): boolean {
    const until = this.modelCooldownMap.get(this.getModelKey(id, model)) || 0;
    return this.now() < until;
  }

  private isCoolingDown(id: AiProviderId): boolean {
    return this.now() < this.getHealth(id).cooldownUntil;
  }

  private recordSuccess(id: AiProviderId, model?: string): void {
    const h = this.getHealth(id);
    h.cooldownUntil = 0;
    h.consecutiveFailures = 0;
    h.lastSuccessAt = this.now();
    h.lastFailureCategory = undefined;
    if (model) {
      this.modelCooldownMap.delete(this.getModelKey(id, model));
    }
  }

  private getCandidateModels(adapter: AiProviderAdapter, preferredModel: string): string[] {
    const supported = Array.isArray(adapter.supportedModels) ? [...adapter.supportedModels] : [];
    const trimmedPreferred = (preferredModel || '').trim();
    if (supported.length <= 1) {
      return [trimmedPreferred || adapter.defaultModel];
    }
    const primaryChoice = trimmedPreferred && supported.includes(trimmedPreferred)
      ? trimmedPreferred
      : adapter.defaultModel;
    return Array.from(new Set([primaryChoice, ...supported]));
  }

  private recordFailure(
    id: AiProviderId,
    err: ProviderExecutionError,
    config: RuntimeAiConfig,
    model?: string
  ): void {
    const h = this.getHealth(id);
    const now = this.now();
    h.consecutiveFailures += 1;
    h.lastFailureAt = now;
    h.lastFailureCategory = err.category;

    const adapter = this.adapters[id];
    const isPerModelQuotaProvider =
      id === 'gemini' ||
      id === 'groq' ||
      id === 'openrouter' ||
      id === 'mistral' ||
      id === 'cloudflare';
    const candidateModels = adapter ? this.getCandidateModels(adapter, model || adapter.defaultModel) : [];
    const hasHealthyAlternateModel =
      isPerModelQuotaProvider &&
      (err.category === 'quota_exhausted' ||
        err.category === 'rate_limited' ||
        err.category === 'model_not_found' ||
        err.category === 'server_error' ||
        err.category === 'timeout') &&
      candidateModels.some(
        (m) => m !== model && now >= (this.modelCooldownMap.get(this.getModelKey(id, m)) || 0)
      );

    let failUntil = 0;
    if (err.category === 'auth_error' || err.category === 'config_missing') {
      failUntil = now + Math.max(config.cooldownMs, 15 * 60_000);
      h.cooldownUntil = Math.max(h.cooldownUntil, failUntil);
      return;
    }

    if (err.category === 'model_not_found') {
      failUntil = now + Math.max(config.cooldownMs, 15 * 60_000);
    } else if (err.category === 'quota_exhausted') {
      failUntil = now + Math.max(config.cooldownMs, err.retryAfterMs);
    } else if (err.category === 'rate_limited') {
      const waitMs = Math.min(65_000, Math.max(err.retryAfterMs || 18_000, 5_000));
      failUntil = now + waitMs;
    } else if (err.category === 'timeout' || err.category === 'server_error' || err.category === 'network_error') {
      failUntil = h.consecutiveFailures >= 2 ? now + 30_000 : now + 20_000;
    }

    if (model && failUntil > 0) {
      const key = this.getModelKey(id, model);
      this.modelCooldownMap.set(key, Math.max(this.modelCooldownMap.get(key) || 0, failUntil));
    }

    if (!hasHealthyAlternateModel && failUntil > 0) {
      h.cooldownUntil = Math.max(h.cooldownUntil, failUntil);
    }
  }

  checkAndConsumeUserRateLimit(uid: string): void {
    const now = this.now();
    const cutoff = now - this.rateLimitWindowMs;
    if (this.userRateMap.size > 5000) {
      this.userRateMap.clear();
    }
    const existing = (this.userRateMap.get(uid) || []).filter((ts) => ts > cutoff);
    if (existing.length >= this.rateLimitMaxRequests) {
      this.userRateMap.set(uid, existing);
      throw new UserRateLimitError();
    }
    existing.push(now);
    this.userRateMap.set(uid, existing);
  }

  private buildExecutionPlan(config: RuntimeAiConfig): { id: AiProviderId; model: string }[] {
    const plan: { id: AiProviderId; model: string }[] = [];
    const seenTargets = new Set<string>();
    const seenProviders = new Set<AiProviderId>();

    const addProviderTargets = (id: AiProviderId, preferredModel: string) => {
      const adapter = this.adapters[id];
      if (!adapter?.isConfigured() || this.isCoolingDown(id)) return;
      seenProviders.add(id);
      for (const model of this.getCandidateModels(adapter, preferredModel)) {
        if (this.isModelCoolingDown(id, model)) continue;
        const targetKey = this.getModelKey(id, model);
        if (seenTargets.has(targetKey)) continue;
        plan.push({ id, model });
        seenTargets.add(targetKey);
      }
    };

    if (config.primaryEnabled) {
      addProviderTargets(
        config.primaryProvider,
        config.primaryModel || this.adapters[config.primaryProvider]?.defaultModel || ''
      );
    }

    if (
      config.secondaryEnabled &&
      config.secondaryProvider !== 'none' &&
      !seenProviders.has(config.secondaryProvider)
    ) {
      addProviderTargets(
        config.secondaryProvider,
        config.secondaryModel || this.adapters[config.secondaryProvider]?.defaultModel || ''
      );
    }

    // Automatically chain any other configured & healthy standby free-tier providers before falling back
    if (config.secondaryEnabled) {
      const allIds: AiProviderId[] = ['gemini', 'groq', 'openrouter', 'mistral', 'cloudflare'];
      for (const id of allIds) {
        if (seenProviders.has(id)) continue;
        addProviderTargets(id, this.adapters[id]?.defaultModel || '');
      }
    }

    return plan;
  }

  private buildFallbackTurn(body: StoryTurnBody, requestId?: string): StoryTurnResult {
    const language = normalizeLanguage(body?.language);
    const currentScene = sanitizeText(body?.currentScene, 220) || body?.story?.setting || 'Story Scene';
    const sceneIndex = Number.isFinite(body?.sceneIndex) ? Number(body.sceneIndex) : 0;
    const fallback = generateFallbackStoryTurn({
      story: body?.story || {},
      language,
      currentScene,
      sceneIndex,
      userMessage: sanitizeText(body?.userMessage, 1200),
      mode: body?.mode === 'continue' || body?.mode === 'regenerate' ? body.mode : 'reply',
      meters: body?.relationshipMeters || [],
      choicesMade: body?.choicesMade || [],
      storySummary: sanitizeText(body?.storySummary, 480),
      memories: Array.isArray(body?.memories) ? body.memories.slice(0, 10) : [],
      recentMessages: Array.isArray(body?.recentMessages) ? body.recentMessages : [],
      excludeTexts: Array.isArray(body?.excludeTexts)
        ? body.excludeTexts
            .filter((t): t is string => typeof t === 'string' && t.trim().length > 0)
            .map((t) => t.trim().slice(0, 300))
            .slice(0, 100)
        : [],
    });

    return {
      beats: fallback.beats,
      newCharacters: [],
      meterChanges: fallback.meterChanges,
      newScene: fallback.newScene,
      newMemory: fallback.newMemory,
      storyChoices: fallback.storyChoices,
      endingTriggered: '',
      responseSource: 'fallback',
      providerUsed: 'story_fallback',
      modelUsed: fallback.modelUsed,
      ...(requestId ? { requestId } : {}),
      fallbackReason: 'ai_temporarily_unavailable',
    };
  }

  private pruneExpiredDedup(): void {
    const now = this.now();
    if (this.completedMap.size > 1500) {
      for (const [k, entry] of this.completedMap.entries()) {
        if (entry.expiresAt <= now) {
          this.completedMap.delete(k);
        }
      }
      if (this.completedMap.size > 1500) {
        this.completedMap.clear();
      }
    }
  }

  async executeStoryTurn(params: {
    uid: string;
    body: StoryTurnBody;
    config?: Partial<RuntimeAiConfig>;
    abortSignal: AbortSignal;
    streamCallbacks?: AiStreamCallbacks;
    skipRateLimit?: boolean;
  }): Promise<StoryTurnResult> {
    const config = clampRuntimeAiConfig(params.config);
    const requestId = sanitizeText(params.body?.requestId, 128);
    const dedupKey = requestId ? `${params.uid}:${requestId}` : '';

    if (dedupKey) {
      this.pruneExpiredDedup();
      const cached = this.completedMap.get(dedupKey);
      if (cached && this.now() < cached.expiresAt) {
        if (params.streamCallbacks) {
          cached.result.beats.forEach((beat, index) => params.streamCallbacks?.onBeat({ index, beat }));
        }
        return { ...cached.result, deduplicated: true };
      }

      const inFlight = this.inFlightMap.get(dedupKey);
      if (inFlight) {
        const result = await inFlight;
        if (params.streamCallbacks) {
          result.beats.forEach((beat, index) => params.streamCallbacks?.onBeat({ index, beat }));
        }
        return { ...result, deduplicated: true };
      }
    }

    if (!params.skipRateLimit) {
      this.checkAndConsumeUserRateLimit(params.uid);
    }

    const workPromise = this.runTurnAcrossProviders({
      body: params.body,
      config,
      abortSignal: params.abortSignal,
      streamCallbacks: params.streamCallbacks,
      requestId,
    });

    if (dedupKey) {
      this.inFlightMap.set(dedupKey, workPromise);
    }

    try {
      const result = await workPromise;
      if (dedupKey && result.responseSource === 'ai') {
        this.completedMap.set(dedupKey, {
          result,
          expiresAt: this.now() + this.dedupTtlMs,
        });
      }
      return result;
    } finally {
      if (dedupKey) {
        this.inFlightMap.delete(dedupKey);
      }
    }
  }

  private async runTurnAcrossProviders(params: {
    body: StoryTurnBody;
    config: RuntimeAiConfig;
    abortSignal: AbortSignal;
    streamCallbacks?: AiStreamCallbacks;
    requestId?: string;
  }): Promise<StoryTurnResult> {
    const { body, config, abortSignal, streamCallbacks, requestId } = params;
    const language = normalizeLanguage(body?.language);
    const plan = this.buildExecutionPlan(config);

    let lastError: ProviderExecutionError | null = null;
    let emittedPreview = false;
    const failoverNotes: string[] = [];

    for (let targetIdx = 0; targetIdx < plan.length; targetIdx += 1) {
      const target = plan[targetIdx];
      const adapter = this.adapters[target.id];
      const hasSameProviderAlternate = plan
        .slice(targetIdx + 1)
        .some((nextTarget) => nextTarget.id === target.id);
      const hasOtherProviderAlternate = plan
        .slice(targetIdx + 1)
        .some((nextTarget) => nextTarget.id !== target.id);
      const maxAttempts = 1 + config.retryLimit;

      for (let attempt = 0; attempt < maxAttempts; attempt++) {
        if (abortSignal.aborted) {
          throw new Error('Request aborted by client.');
        }

        let attemptEmitted = false;
        const wrappedCallbacks: AiStreamCallbacks | undefined = streamCallbacks
          ? {
              onBeat: (item) => {
                attemptEmitted = true;
                emittedPreview = true;
                streamCallbacks.onBeat(item);
              },
              onPartial: (item) => {
                attemptEmitted = true;
                emittedPreview = true;
                streamCallbacks.onPartial(item);
              },
              onReset: () => streamCallbacks.onReset(),
            }
          : undefined;

        try {
          const reqPayload = {
            body,
            language,
            model: target.model,
            maxOutputTokens: config.maxOutputTokens,
            timeoutMs: config.timeoutMs,
            abortSignal,
          };

          const result = wrappedCallbacks
            ? await adapter.generateStoryTurnStream(reqPayload, wrappedCallbacks)
            : await adapter.generateStoryTurn(reqPayload);

          this.recordSuccess(target.id, target.model);
          if (failoverNotes.length > 0 && process.env.DEBUG_AI_FAILOVER === 'true') {
            console.info(
              `[AI Failover] ${result.providerUsed} (${result.modelUsed}) served turn after ${failoverNotes.join(' -> ')}`
            );
          }
          return {
            ...result,
            ...(requestId ? { requestId } : {}),
          };
        } catch (err) {
          if (abortSignal.aborted) {
            throw err;
          }
          const classified = classifyProviderError(target.id, err);
          lastError = classified;
          this.recordFailure(target.id, classified, config, target.model);
          const note = `${target.id} (${target.model}): ${classified.category}${classified.statusCode ? ` ${classified.statusCode}` : ''}`;
          failoverNotes.push(note);
          if (classified.category === 'auth_error') {
            const detailSuffix = classified.safeDetail ? ` - ${classified.safeDetail}` : '';
            console.warn(`[AI Continuity] ${note}${detailSuffix}`);
          }

          if (attemptEmitted && emittedPreview && streamCallbacks) {
            streamCallbacks.onReset();
            emittedPreview = false;
          }

          const skip503RetryForNextProvider =
            classified.category === 'server_error' && hasOtherProviderAlternate;
          const isPolicyRefusal = classified.message.toLowerCase().includes('policy refusal');

          const shouldRetrySameProvider =
            attempt + 1 < maxAttempts &&
            TRANSIENT_RETRY_CATEGORIES.has(classified.category) &&
            !isPolicyRefusal &&
            !hasSameProviderAlternate &&
            !skip503RetryForNextProvider;

          if (shouldRetrySameProvider) {
            await new Promise((resolve) => setTimeout(resolve, 250 * (attempt + 1)));
            continue;
          }
          break;
        }
      }
    }

    if (failoverNotes.length > 0) {
      console.warn(`[AI Continuity] All live providers unavailable (${failoverNotes.join(' | ')})`);
    }

    if (config.fallbackStoryModeEnabled) {
      if (emittedPreview && streamCallbacks) {
        streamCallbacks.onReset();
      }
      const fallbackTurn = this.buildFallbackTurn(body, requestId);
      if (streamCallbacks) {
        fallbackTurn.beats.forEach((beat, index) => streamCallbacks.onBeat({ index, beat }));
      }
      return fallbackTurn;
    }

    throw new ContinuityUnavailableError(
      lastError?.category === 'quota_exhausted' || lastError?.category === 'rate_limited'
        ? FRIENDLY_STORY_NOTICES.messageSavedWillResume
        : FRIENDLY_STORY_NOTICES.storyModeContinuing
    );
  }

  async generateSuggestions(params: {
    uid: string;
    body: StoryTurnBody;
    config?: Partial<RuntimeAiConfig>;
    abortSignal: AbortSignal;
  }): Promise<SuggestionsResult> {
    this.checkAndConsumeUserRateLimit(params.uid);
    const config = clampRuntimeAiConfig(params.config);
    const language = normalizeLanguage(params.body?.language);
    const rawPlan = this.buildExecutionPlan(config);
    // Reserve Primary daily quota strictly for live chat turns; only use secondary/standby providers for suggestion chips
    const plan = rawPlan.filter((p) => p.id !== config.primaryProvider);

    for (const target of plan) {
      if (params.abortSignal.aborted) {
        throw new Error('Request aborted');
      }
      const adapter = this.adapters[target.id];
      try {
        const list = await adapter.generateSuggestions({
          body: params.body,
          language,
          model: target.model,
          maxOutputTokens: 260,
          timeoutMs: Math.min(config.timeoutMs, 11000),
          abortSignal: params.abortSignal,
        });
        this.recordSuccess(target.id, target.model);
        if (list.length > 0) {
          return {
            suggestions: list,
            responseSource: 'ai',
            providerUsed: target.id,
          };
        }
      } catch (err) {
        if (params.abortSignal.aborted) throw err;
        const classified = classifyProviderError(target.id, err);
        this.recordFailure(target.id, classified, config, target.model);
      }
    }

    return {
      suggestions: generateFallbackSuggestions({
        story: params.body?.story || {},
        language,
        sceneIndex: params.body?.sceneIndex,
        currentScene: params.body?.currentScene,
        recentMessages: Array.isArray(params.body?.recentMessages) ? params.body.recentMessages : [],
        meters: Array.isArray(params.body?.relationshipMeters) ? params.body.relationshipMeters : [],
      }),
      responseSource: 'fallback',
      providerUsed: 'story_fallback',
    };
  }

  getHealthSnapshots(rawConfig?: Partial<RuntimeAiConfig>): ProviderHealthSnapshot[] {
    const config = clampRuntimeAiConfig(rawConfig);
    const now = this.now();
    const ids: AiProviderId[] = ['gemini', 'groq', 'openrouter', 'mistral', 'cloudflare'];

    return ids.map((id) => {
      const adapter = this.adapters[id];
      const health = this.getHealth(id);
      const configured = adapter.isConfigured();

      const isPrimary = config.primaryProvider === id;
      const isSecondary = config.secondaryProvider === id;
      const role: 'primary' | 'secondary' | 'standby' = isPrimary
        ? 'primary'
        : isSecondary
          ? 'secondary'
          : 'standby';

      const enabled = isPrimary
        ? config.primaryEnabled
        : config.secondaryEnabled;

      const model = isPrimary
        ? config.primaryModel
        : isSecondary
          ? config.secondaryModel
          : adapter.defaultModel;

      let state: ProviderHealthSnapshot['state'] = 'available';
      if (!configured) {
        state = 'not_configured';
      } else if (!enabled) {
        state = 'disabled';
      } else if (now < health.cooldownUntil) {
        if (health.lastFailureCategory === 'auth_error') state = 'auth_error';
        else if (health.lastFailureCategory === 'quota_exhausted') state = 'quota_exhausted';
        else state = 'cooling_down';
      }

      return {
        id,
        label: adapter.label,
        configured,
        enabled,
        role,
        model,
        state,
        cooldownUntil: now < health.cooldownUntil ? health.cooldownUntil : 0,
        lastFailureCategory: health.lastFailureCategory,
        lastFailureAt: health.lastFailureAt,
        lastSuccessAt: health.lastSuccessAt,
        consecutiveFailures: health.consecutiveFailures,
      };
    });
  }
}
