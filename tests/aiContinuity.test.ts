import assert from 'node:assert/strict';
import test from 'node:test';
import {
  AiOrchestrator,
  ContinuityUnavailableError,
  UserRateLimitError,
} from '../server/ai/orchestrator.ts';
import {
  buildStoryPromptParts,
  buildSuggestionsPromptParts,
  cleanCommonHinglishTypos,
  isAiPolicyRefusal,
  isLowQualityStoryOutput,
  normalizeStoryTurnPayload,
} from '../server/ai/promptBuilder.ts';
import { classifyProviderError, createDefaultProviderAdapters } from '../server/ai/providers.ts';
import {
  DEFAULT_RUNTIME_AI_CONFIG,
  ProviderExecutionError,
  type AiProviderAdapter,
  type AiProviderId,
  type StoryTurnBody,
  type StoryTurnResult,
} from '../server/ai/types.ts';
import {
  FRIENDLY_STORY_NOTICES,
  generateFallbackStoryTurn,
  generateFallbackSuggestions,
  rebuildCompactStorySummaryFromMessages,
  resolveConversationPreview,
  sanitizeUserFacingStoryNotice,
  updateCompactStorySummary,
} from '../src/lib/storyContinuity.ts';

function makeSampleBody(overrides?: Partial<StoryTurnBody>): StoryTurnBody {
  return {
    requestId: 'req_test_1',
    language: 'hinglish',
    currentScene: 'College Library Hallway',
    sceneIndex: 2,
    userMessage: 'Isha, main tumse sach kehna chahta hoon—sorry for yesterday.',
    story: {
      id: 'she-hates-me',
      title: 'She Hates Me',
      tagline: 'Cold glares hide unspoken warmth.',
      about: 'A tense campus rivalry slowly turning into reluctant trust.',
      setting: 'St. Xavier Campus Library',
      primaryCategory: 'Romance',
      tags: ['enemies-to-lovers', 'campus'],
      isYoursCompanion: false,
      characters: [
        {
          name: 'Isha Kapoor',
          age: '21',
          gender: 'Female',
          role: 'Academic Rival',
          personality: 'Guarded, sharp-tongued, secretly observant',
          speakingStyle: 'Short cutting remarks with hidden vulnerability',
          relationshipToUser: 'Rival',
        },
        {
          name: 'Kabir Mehta',
          age: '22',
          gender: 'Male',
          role: 'Best Friend',
          personality: 'Witty, loyal',
          speakingStyle: 'Playful Hinglish banter',
          relationshipToUser: 'Friend',
        },
      ],
    },
    relationshipMeters: [
      { id: 'trust', label: 'Trust', emoji: '🤝', value: 42, min: 0, max: 100 },
      { id: 'tension', label: 'Hate', emoji: '⚡', value: 65, min: 0, max: 100 },
    ],
    memories: [
      { summary: 'User defended Isha during seminar debate.', importance: 8 },
    ],
    recentMessages: [
      {
        role: 'story',
        beats: [
          { type: 'narration', text: 'Isha slams her notebook shut.' },
          { type: 'dialogue', speakerName: 'Isha Kapoor', text: 'Tumhein har jagah aana zaroori hai?' },
        ],
      },
      {
        role: 'user',
        userText: 'Bas ek minute meri baat sun lo.',
      },
    ],
    ...overrides,
  };
}

function makeFakeAdapter(
  id: AiProviderId,
  options?: {
    configured?: boolean;
    handler?: (callIndex: number) => Promise<StoryTurnResult>;
    suggestionsHandler?: () => Promise<string[]>;
  }
): AiProviderAdapter & { calls: number } {
  const adapter: AiProviderAdapter & { calls: number } = {
    id,
    label: id.toUpperCase(),
    defaultModel: `${id}-default`,
    supportedModels: [`${id}-default`],
    calls: 0,
    isConfigured: () => options?.configured ?? true,
    async generateStoryTurnStream(req, callbacks) {
      adapter.calls += 1;
      const defaultTurn: StoryTurnResult = {
        beats: [
          { type: 'narration', text: `${id} narrates the tense pause.` },
          {
            type: 'dialogue',
            speakerName: req.body.story?.characters?.[0]?.name || 'Isha Kapoor',
            text: `Reply from ${id} in ${req.language}.`,
          },
        ],
        newCharacters: [],
        meterChanges: [{ id: 'trust', delta: 3, reason: 'Honesty' }],
        newScene: 'Library Alcove',
        newMemory: { shouldSave: false },
        storyChoices: ['Step closer', 'Stay silent'],
        endingTriggered: '',
        responseSource: 'ai',
        providerUsed: id,
        modelUsed: req.model,
      };
      const result = options?.handler ? await options.handler(adapter.calls) : defaultTurn;
      result.beats.forEach((beat, index) => callbacks.onBeat({ index, beat }));
      return result;
    },
    async generateStoryTurn(req) {
      adapter.calls += 1;
      if (options?.handler) {
        return options.handler(adapter.calls);
      }
      const defaultJsonTurn: StoryTurnResult = {
        beats: [
          { type: 'narration', text: `${id} narrates cleanly.` },
          {
            type: 'dialogue',
            speakerName: req.body.story?.characters?.[0]?.name || 'Isha Kapoor',
            text: `Json reply from ${id}.`,
          },
        ],
        newCharacters: [],
        meterChanges: [],
        newScene: 'Library Alcove',
        newMemory: { shouldSave: false },
        storyChoices: ['Continue'],
        endingTriggered: '',
        responseSource: 'ai',
        providerUsed: id,
        modelUsed: req.model,
      };
      return defaultJsonTurn;
    },
    async generateSuggestions() {
      if (options?.suggestionsHandler) {
        return options.suggestionsHandler();
      }
      return [`Ask honestly via ${id}`, `Smile softly`];
    },
  };
  return adapter;
}

test('1. Primary AI provider executes normally and marks responseSource="ai"', async () => {
  const gemini = makeFakeAdapter('gemini');
  const groq = makeFakeAdapter('groq');
  const orchestrator = new AiOrchestrator({ adapters: { gemini, groq } });

  const result = await orchestrator.executeStoryTurn({
    uid: 'user_1',
    body: makeSampleBody(),
    abortSignal: new AbortController().signal,
  });

  assert.equal(result.responseSource, 'ai');
  assert.equal(result.providerUsed, 'gemini');
  assert.equal(gemini.calls, 1);
  assert.equal(groq.calls, 0);
  assert.ok(result.beats.some((b) => b.type === 'dialogue' && b.speakerName === 'Isha Kapoor'));
});

test('2. Primary daily quota exhaustion triggers automatic failover to Secondary and enters Primary cooldown', async () => {
  const gemini = makeFakeAdapter('gemini', {
    handler: async () => {
      throw new Error(
        '429 RESOURCE_EXHAUSTED Quota exceeded for GenerateRequestsPerDayPerProjectPerModel'
      );
    },
  });
  const groq = makeFakeAdapter('groq');
  const orchestrator = new AiOrchestrator({ adapters: { gemini, groq } });

  const first = await orchestrator.executeStoryTurn({
    uid: 'user_2',
    body: makeSampleBody({ requestId: 'req_quota_1' }),
    abortSignal: new AbortController().signal,
  });

  assert.equal(first.responseSource, 'ai');
  assert.equal(first.providerUsed, 'groq');
  assert.equal(gemini.calls, 1); // Non-transient quota error fails over without wasted retries
  assert.equal(groq.calls, 1);

  const snapshots = orchestrator.getHealthSnapshots();
  const geminiSnap = snapshots.find((s) => s.id === 'gemini');
  assert.equal(geminiSnap?.state, 'quota_exhausted');
});

test('3. Primary HTTP 429 rate_limited seamlessly fails over to Secondary', async () => {
  const classified = classifyProviderError('gemini', new Error('HTTP 429 Too Many Requests'), 429, '15');
  assert.equal(classified.category, 'rate_limited');
  assert.equal(classified.retryAfterMs, 15000);

  const gemini = makeFakeAdapter('gemini', {
    handler: async () => {
      throw classified;
    },
  });
  const cloudflare = makeFakeAdapter('cloudflare');
  const orchestrator = new AiOrchestrator({
    adapters: { gemini, cloudflare, groq: makeFakeAdapter('groq', { configured: false }) },
  });

  const result = await orchestrator.executeStoryTurn({
    uid: 'user_3',
    body: makeSampleBody({ requestId: 'req_429' }),
    config: { secondaryProvider: 'cloudflare', secondaryModel: '@cf/meta/llama-3.1-8b-instruct' },
    abortSignal: new AbortController().signal,
  });

  assert.equal(result.responseSource, 'ai');
  assert.equal(result.providerUsed, 'cloudflare');
});

test('4. Primary timeout performs bounded retry then switches cleanly to Secondary', async () => {
  const gemini = makeFakeAdapter('gemini', {
    handler: async () => {
      throw new ProviderExecutionError({
        providerId: 'gemini',
        category: 'timeout',
        message: 'gemini timeout',
      });
    },
  });
  const groq = makeFakeAdapter('groq');
  const orchestrator = new AiOrchestrator({ adapters: { gemini, groq } });

  const result = await orchestrator.executeStoryTurn({
    uid: 'user_4',
    body: makeSampleBody({ requestId: 'req_timeout' }),
    config: { retryLimit: 1 },
    abortSignal: new AbortController().signal,
  });

  assert.equal(gemini.calls, 2); // 1 initial + 1 bounded retry
  assert.equal(groq.calls, 1);
  assert.equal(result.responseSource, 'ai');
  assert.equal(result.providerUsed, 'groq');
});

test('5. Secondary handles subsequent turns directly while Primary is in cooldown, then Primary auto-recovers after cooldown', async () => {
  let fakeNow = 1_000_000;
  let geminiShouldFail = true;
  const gemini = makeFakeAdapter('gemini', {
    handler: async (callIndex) => {
      if (geminiShouldFail) {
        throw new ProviderExecutionError({
          providerId: 'gemini',
          category: 'quota_exhausted',
          message: 'gemini quota exhausted',
        });
      }
      return {
        beats: [{ type: 'dialogue', speakerName: 'Isha Kapoor', text: `Recovered #${callIndex}` }],
        newCharacters: [],
        meterChanges: [],
        newScene: 'Library Hallway',
        newMemory: { shouldSave: false },
        storyChoices: [],
        endingTriggered: '',
        responseSource: 'ai',
        providerUsed: 'gemini',
        modelUsed: 'gemini-3.1-flash-lite',
      };
    },
  });
  const groq = makeFakeAdapter('groq');

  const orchestrator = new AiOrchestrator({
    adapters: { gemini, groq },
    now: () => fakeNow,
  });

  // Turn 1: Primary fails -> Groq succeeds
  const t1 = await orchestrator.executeStoryTurn({
    uid: 'user_5',
    body: makeSampleBody({ requestId: 'req_rec_1' }),
    config: { cooldownMs: 120_000 },
    abortSignal: new AbortController().signal,
  });
  assert.equal(t1.providerUsed, 'groq');
  assert.equal(gemini.calls, 1);

  // Turn 2 (within cooldown): Primary is skipped entirely, Groq handles immediately
  fakeNow += 30_000;
  const t2 = await orchestrator.executeStoryTurn({
    uid: 'user_5',
    body: makeSampleBody({ requestId: 'req_rec_2' }),
    config: { cooldownMs: 120_000 },
    abortSignal: new AbortController().signal,
  });
  assert.equal(t2.providerUsed, 'groq');
  assert.equal(gemini.calls, 1);
  assert.equal(groq.calls, 2);

  // Turn 3 (cooldown expired & Gemini healthy again): Primary auto-recovers
  geminiShouldFail = false;
  fakeNow += 120_000;
  const t3 = await orchestrator.executeStoryTurn({
    uid: 'user_5',
    body: makeSampleBody({ requestId: 'req_rec_3' }),
    config: { cooldownMs: 120_000 },
    abortSignal: new AbortController().signal,
  });
  assert.equal(t3.responseSource, 'ai');
  assert.equal(t3.providerUsed, 'gemini');
  assert.equal(gemini.calls, 2);
});

test('6. All AI providers fail -> Story Fallback Mode continues honestly with responseSource="fallback"', async () => {
  const gemini = makeFakeAdapter('gemini', {
    handler: async () => {
      throw new Error('503 Service Unavailable');
    },
  });
  const groq = makeFakeAdapter('groq', {
    handler: async () => {
      throw new Error('429 rate limit exceeded');
    },
  });
  const orchestrator = new AiOrchestrator({
    adapters: {
      gemini,
      groq,
      cloudflare: makeFakeAdapter('cloudflare', { configured: false }),
    },
  });

  const streamedBeats: string[] = [];
  const result = await orchestrator.executeStoryTurn({
    uid: 'user_6',
    body: makeSampleBody({ requestId: 'req_fallback_all' }),
    config: { retryLimit: 0, fallbackStoryModeEnabled: true },
    abortSignal: new AbortController().signal,
    streamCallbacks: {
      onBeat: ({ beat }) => streamedBeats.push(beat.text),
      onPartial: () => {},
      onReset: () => {},
    },
  });

  assert.equal(result.responseSource, 'fallback');
  assert.equal(result.providerUsed, 'story_fallback');
  assert.ok(result.beats.length >= 2);
  assert.ok(streamedBeats.length >= 2);
  assert.ok(result.storyChoices.length >= 2);
  assert.ok(result.beats.some((b) => b.type === 'dialogue' && b.speakerName === 'Isha Kapoor'));
});

test('7. Story Fallback Mode respects languages, scene categories, and strict 1-on-1 isolation for Yours companions', () => {
  const emotionalTurn = generateFallbackStoryTurn({
    story: {
      id: 'yours-aanya',
      title: 'Aanya',
      isYoursCompanion: true,
      characters: [
        {
          name: 'Aanya',
          role: 'Late-Night Companion',
          personality: 'Warm, empathetic',
          speakingStyle: 'Soft Hinglish',
          relationshipToUser: 'Close companion',
        },
        {
          name: 'ThirdWheel',
          role: 'Extra',
          personality: 'Loud',
          speakingStyle: 'Casual',
          relationshipToUser: 'Stranger',
        },
      ],
    },
    language: 'hindi',
    currentScene: 'Balcony Rain',
    sceneIndex: 3,
    userMessage: 'Mujhe tumhari bahut yaad aa rahi hai, sorry',
    meters: [{ id: 'bond', value: 55, min: 0, max: 100 }],
  });

  assert.equal(emotionalTurn.responseSource, 'fallback');
  assert.equal(emotionalTurn.fallbackCategory, 'emotional');
  // Strict 1-on-1 isolation: ThirdWheel must NEVER speak in Yours mode
  assert.ok(emotionalTurn.beats.every((b) => b.type === 'narration' || b.speakerName === 'Aanya'));
  assert.ok(emotionalTurn.meterChanges.length > 0);
  // Output contains Devanagari Hindi text
  assert.match(emotionalTurn.beats[1].text, /[\u0900-\u097F]/);

  const conflictTurn = generateFallbackStoryTurn({
    story: makeSampleBody().story!,
    language: 'english',
    currentScene: 'Auditorium',
    sceneIndex: 4,
    userMessage: 'I hate this lie, leave right now!',
  });
  assert.equal(conflictTurn.fallbackCategory, 'conflict');
  assert.ok(conflictTurn.beats.some((b) => b.speakerName === 'Isha Kapoor'));
});

test('8. Compact storySummary preserves context within 480 chars and is injected into promptBuilder', () => {
  const body = makeSampleBody({
    storySummary: updateCompactStorySummary({
      currentScene: 'Campus Library Terrace',
      sceneIndex: 7,
      choicesMade: ['Stand up for Isha', 'Refuse to apologize'],
      memories: [{ summary: 'Isha lost her scholarship notes during rain.', importance: 9 }],
      userMessage: 'I kept your spare notes safe.',
      beats: [
        { type: 'narration', text: 'Isha stares at the folder.' },
        { type: 'dialogue', speakerName: 'Isha Kapoor', text: 'Tumne yeh sab mere liye sambhal ke rakha?' },
      ],
    }),
  });

  assert.ok(body.storySummary && body.storySummary.length <= 480);
  assert.ok(body.storySummary.includes('Scene 8:'));
  assert.ok(body.storySummary.includes('Isha Kapoor reacted:'));

  const parts = buildStoryPromptParts(body);
  assert.ok(parts.prompt.includes('STORY SUMMARY:'));
  assert.ok(parts.systemInstruction.includes('Isha Kapoor'));
});

test('9. Friendly error sanitization never leaks technical quota, HTTP 429, API keys, or billing strings', () => {
  const nastyErrors = [
    'Free AI daily limit reached for this key. Add a billing-enabled key or retry later.',
    '{"error":{"code":429,"message":"Quota exceeded for GenerateRequestsPerDayPerProjectPerModel"}}',
    'API_KEY_INVALID from generativelanguage.googleapis.com: check Settings > Secrets',
    'HTTP 503 internal provider overload on api.groq.com',
  ];

  for (const raw of nastyErrors) {
    const clean = sanitizeUserFacingStoryNotice(raw, FRIENDLY_STORY_NOTICES.storyModeContinuing);
    assert.ok(!/daily limit|billing-enabled|api_key|quota exceeded|429|503|groq\.com|googleapis/i.test(clean));
    assert.equal(clean, FRIENDLY_STORY_NOTICES.storyModeContinuing);
  }
});

test('10. Request deduplication prevents double execution on duplicate/concurrent submissions & enforces per-user rate limit', async () => {
  const gemini = makeFakeAdapter('gemini', {
    handler: async (callIndex) => {
      await new Promise((r) => setTimeout(r, 30));
      return {
        beats: [{ type: 'dialogue', speakerName: 'Isha Kapoor', text: `Unique response #${callIndex}` }],
        newCharacters: [],
        meterChanges: [],
        newScene: 'Hallway',
        newMemory: { shouldSave: false },
        storyChoices: [],
        endingTriggered: '',
        responseSource: 'ai',
        providerUsed: 'gemini',
        modelUsed: 'gemini-3.1-flash-lite',
      };
    },
  });

  const orchestrator = new AiOrchestrator({
    adapters: { gemini, groq: makeFakeAdapter('groq', { configured: false }) },
    rateLimitMaxRequests: 3,
    rateLimitWindowMs: 60_000,
  });

  const body = makeSampleBody({ requestId: 'dup_req_42' });
  const [r1, r2] = await Promise.all([
    orchestrator.executeStoryTurn({ uid: 'user_dedup', body, abortSignal: new AbortController().signal }),
    orchestrator.executeStoryTurn({ uid: 'user_dedup', body, abortSignal: new AbortController().signal }),
  ]);

  // Same requestId executed concurrently only calls Gemini ONCE
  assert.equal(gemini.calls, 1);
  assert.equal(r1.beats[0].text, r2.beats[0].text);
  assert.equal(r2.deduplicated, true);

  // Subsequent call with same requestId hits completed dedup cache
  const r3 = await orchestrator.executeStoryTurn({
    uid: 'user_dedup',
    body,
    abortSignal: new AbortController().signal,
  });
  assert.equal(gemini.calls, 1);
  assert.equal(r3.deduplicated, true);

  // Rate limit triggers cleanly after exceeding rateLimitMaxRequests
  await orchestrator.executeStoryTurn({
    uid: 'user_dedup',
    body: makeSampleBody({ requestId: 'rate_2' }),
    abortSignal: new AbortController().signal,
  });
  await orchestrator.executeStoryTurn({
    uid: 'user_dedup',
    body: makeSampleBody({ requestId: 'rate_3' }),
    abortSignal: new AbortController().signal,
  });
  await assert.rejects(
    () =>
      orchestrator.executeStoryTurn({
        uid: 'user_dedup',
        body: makeSampleBody({ requestId: 'rate_4' }),
        abortSignal: new AbortController().signal,
      }),
    UserRateLimitError
  );
});

test('11. Disabling fallbackStoryModeEnabled raises friendly ContinuityUnavailableError & suggestions always degrade gracefully', async () => {
  const gemini = makeFakeAdapter('gemini', {
    handler: async () => {
      throw new Error('503 unavailable');
    },
    suggestionsHandler: async () => {
      throw new Error('quota exceeded');
    },
  });
  const orchestrator = new AiOrchestrator({
    adapters: {
      gemini,
      groq: makeFakeAdapter('groq', { configured: false }),
      cloudflare: makeFakeAdapter('cloudflare', { configured: false }),
    },
  });

  await assert.rejects(
    () =>
      orchestrator.executeStoryTurn({
        uid: 'user_nofallback',
        body: makeSampleBody({ requestId: 'no_fb_1' }),
        config: { fallbackStoryModeEnabled: false, retryLimit: 0 },
        abortSignal: new AbortController().signal,
      }),
    ContinuityUnavailableError
  );

  const suggResult = await orchestrator.generateSuggestions({
    uid: 'user_nofallback',
    body: makeSampleBody(),
    abortSignal: new AbortController().signal,
  });
  assert.equal(suggResult.responseSource, 'fallback');
  assert.equal(suggResult.suggestions.length, 3);

  const localSugg = generateFallbackSuggestions({
    story: makeSampleBody().story!,
    language: 'hinglish',
    sceneIndex: 1,
  });
  assert.equal(localSugg.length, 3);
});

test('12. Sequential Story Continuity turns never repeat dialogue/narration lines or emit nested double quotes', async () => {
  const story = makeSampleBody().story!;
  const recentMessages: NonNullable<StoryTurnBody['recentMessages']> = [];
  const seenNarrations = new Set<string>();
  const seenDialogues = new Set<string>();

  const inputs = ['Chlo', 'Chlo', 'Haan', 'Ok', 'Kya hua?', 'Chlo', 'Theek hai'];
  for (let i = 0; i < inputs.length; i += 1) {
    const userMsg = inputs[i];
    recentMessages.push({ role: 'user', userText: userMsg });

    const turn = generateFallbackStoryTurn({
      story,
      language: 'hinglish',
      currentScene: 'College Library Hallway',
      sceneIndex: 7, // Even if caller stays on same sceneIndex, replies must not repeat!
      userMessage: userMsg,
      recentMessages,
    });

    const narration = turn.beats.find((b) => b.type === 'narration')?.text || '';
    const dialogue = turn.beats.find((b) => b.type === 'dialogue')?.text || '';

    assert.ok(narration.length > 10);
    assert.ok(dialogue.length > 10);
    assert.ok(!dialogue.includes('"'), `Dialogue should not echo nested double quotes: ${dialogue}`);
    assert.equal(seenNarrations.has(narration), false, `Repeated narration on turn ${i}: ${narration}`);
    assert.equal(seenDialogues.has(dialogue), false, `Repeated dialogue on turn ${i}: ${dialogue}`);

    seenNarrations.add(narration);
    seenDialogues.add(dialogue);
    recentMessages.push({ role: 'story', beats: turn.beats });
  }

  // Also verify via AiOrchestrator when all providers are exhausted across consecutive calls
  const exhaustedOrchestrator = new AiOrchestrator({
    adapters: {
      gemini: makeFakeAdapter('gemini', {
        handler: async () => {
          throw new Error('429 RESOURCE_EXHAUSTED');
        },
      }),
      groq: makeFakeAdapter('groq', { configured: false }),
      cloudflare: makeFakeAdapter('cloudflare', { configured: false }),
    },
  });

  const orchHistory: NonNullable<StoryTurnBody['recentMessages']> = [];
  const orchDialogues: string[] = [];
  for (let i = 0; i < 4; i += 1) {
    orchHistory.push({ role: 'user', userText: 'Chlo' });
    const res = await exhaustedOrchestrator.executeStoryTurn({
      uid: 'user_repeat_test',
      body: makeSampleBody({
        requestId: `req_repeat_${i}`,
        userMessage: 'Chlo',
        sceneIndex: 7 + i,
        recentMessages: orchHistory.slice(-8),
      }),
      abortSignal: new AbortController().signal,
    });
    const d = res.beats.find((b) => b.type === 'dialogue')?.text || '';
    assert.equal(orchDialogues.includes(d), false, `Orchestrator fallback repeated dialogue: ${d}`);
    orchDialogues.push(d);
    orchHistory.push({ role: 'story', beats: res.beats });
  }
});

test('13. Fallback mode answers direct threats ("Marunga tumhe") and user questions accurately instead of off-topic filler', () => {
  const story: NonNullable<StoryTurnBody['story']> = {
    id: 'ajnabi-raste',
    title: 'Ajnabi Raste, Alag Soch',
    setting: 'College Campus',
    primaryCategory: 'Romance',
    characters: [
      {
        name: 'Zoya',
        gender: 'Female',
        role: 'Conservative College Classmate & Project Partner',
        personality: 'Guarded, principled',
        speakingStyle: 'Composed Hinglish',
        relationshipToUser: 'Project Partner',
      },
    ],
  };

  const threatTurn = generateFallbackStoryTurn({
    story,
    language: 'hinglish',
    currentScene: 'College Campus',
    sceneIndex: 14,
    userMessage: 'Marunga tumhe',
    meters: [
      { id: 'trust', label: "Zoya's Trust", value: 39, min: 0, max: 100 },
      { id: 'affection', label: 'Quiet Affection', value: 20, min: 0, max: 100 },
    ],
  });
  assert.equal(threatTurn.fallbackCategory, 'conflict');
  const threatDialogue = threatTurn.beats.find((b) => b.type === 'dialogue')?.text || '';
  assert.match(threatDialogue.toLowerCase(), /(dhamki|haath|marunga|limit|tameez|darr)/);
  assert.ok(threatTurn.meterChanges.some((m) => m.id === 'trust' && m.delta < 0));

  const nameTurn = generateFallbackStoryTurn({
    story,
    language: 'hinglish',
    currentScene: 'College Library',
    sceneIndex: 2,
    userMessage: 'Tumhara naam kya hai',
  });
  assert.ok((nameTurn.beats.find((b) => b.type === 'dialogue')?.text || '').includes('Zoya'));

  const projectTurn = generateFallbackStoryTurn({
    story,
    language: 'hinglish',
    currentScene: 'College Library',
    sceneIndex: 3,
    userMessage: 'Project kab submit karna hai',
  });
  assert.match(
    (projectTurn.beats.find((b) => b.type === 'dialogue')?.text || '').toLowerCase(),
    /(project|padhai|kaam|hissa)/
  );

  const hangoutTurn = generateFallbackStoryTurn({
    story,
    language: 'hinglish',
    currentScene: 'College Gate',
    sceneIndex: 4,
    userMessage: 'Chai peene chalein kya',
  });
  assert.match(
    (hangoutTurn.beats.find((b) => b.type === 'dialogue')?.text || '').toLowerCase(),
    /(chai|coffee|break|canteen)/
  );
});

test('14. resolveConversationPreview never leaks "Narrator" as lastSpeaker and syncs user vs character turns consistently', () => {
  const trailingNarrationTurn = resolveConversationPreview({
    role: 'story',
    beats: [
      { type: 'dialogue', speakerName: 'Isha Kapoor', text: 'Wait outside after class.' },
      { type: 'narration', speakerName: 'Narrator', text: 'Isha turns away before you can reply.' },
    ],
    fallbackSpeaker: 'Isha Kapoor',
    fallbackText: 'Classroom',
  });
  assert.equal(trailingNarrationTurn.lastSpeaker, 'Isha Kapoor');
  assert.equal(trailingNarrationTurn.lastMessage, 'Wait outside after class.');

  const narrationOnlyTurn = resolveConversationPreview({
    role: 'story',
    beats: [{ type: 'narration', speakerName: 'Narrator', text: 'Rain taps against the library window.' }],
    fallbackSpeaker: 'Zoya',
    fallbackText: 'Library',
  });
  assert.equal(narrationOnlyTurn.lastSpeaker, 'Zoya');
  assert.equal(narrationOnlyTurn.lastMessage, 'Rain taps against the library window.');

  const userTurn = resolveConversationPreview({
    role: 'user',
    userText: 'Main library ke bahar wait kar raha hoon.',
    fallbackSpeaker: 'Zoya',
  });
  assert.equal(userTurn.lastSpeaker, 'You');
  assert.equal(userTurn.lastMessage, 'Main library ke bahar wait kar raha hoon.');
});

test('15. rebuildCompactStorySummaryFromMessages excludes rejected/undone turns and resets cleanly on opening turn', () => {
  const remainingOnlyOpening = rebuildCompactStorySummaryFromMessages({
    messages: [
      {
        role: 'story',
        sceneSummary: 'College Library',
        beats: [{ type: 'dialogue', speakerName: 'Isha Kapoor', text: 'Tum yahan kyun aaye?' }],
      },
    ],
    currentScene: 'College Library',
    sceneIndex: 0,
  });
  assert.equal(remainingOnlyOpening, '');

  const summaryWithoutRejectedTail = rebuildCompactStorySummaryFromMessages({
    messages: [
      {
        role: 'story',
        sceneSummary: 'College Library',
        beats: [{ type: 'dialogue', speakerName: 'Isha Kapoor', text: 'Tum yahan kyun aaye?' }],
      },
      { role: 'user', userText: 'Notes dene aaya tha.' },
      {
        role: 'story',
        sceneSummary: 'Study Table',
        beats: [{ type: 'dialogue', speakerName: 'Isha Kapoor', text: 'Chalo, table par rakh do.' }],
      },
    ],
    currentScene: 'Study Table',
    sceneIndex: 1,
    choicesMade: ['Offer notes calmly'],
  });
  assert.ok(summaryWithoutRejectedTail.includes('Notes dene aaya tha.'));
  assert.ok(summaryWithoutRejectedTail.includes('Chalo, table par rakh do.'));
  assert.ok(!summaryWithoutRejectedTail.includes('Rejected hallucinated line'));
});

test('16. promptBuilder deduplicates/prioritizes memories, avoids trailing duplicate user echo, and enforces anti-repetition', () => {
  const promptParts = buildStoryPromptParts(
    makeSampleBody({
      userMessage: 'Bas ek minute meri baat sun lo.',
      memories: [
        { summary: 'Minor tea preference', importance: 3 },
        { summary: 'User defended Isha during seminar debate.', importance: 9 },
        { summary: 'User defended Isha during seminar debate.', importance: 9 },
        { summary: 'Isha trusts nobody at campus yet.', importance: 7 },
        { summary: 'Rohan teased them yesterday.', importance: 5 },
      ],
      recentMessages: [
        {
          role: 'story',
          beats: [
            { type: 'narration', text: 'Isha slams her notebook shut.' },
            { type: 'dialogue', speakerName: 'Isha Kapoor', text: 'Tumhein har jagah aana zaroori hai?' },
          ],
        },
        {
          role: 'user',
          userText: 'Bas ek minute meri baat sun lo.',
        },
      ],
    })
  );

  // High-importance unique memories prioritized over minor importance=3 memory
  assert.ok(promptParts.prompt.includes('User defended Isha during seminar debate.'));
  assert.ok(promptParts.prompt.includes('Isha trusts nobody at campus yet.'));
  assert.ok(!promptParts.prompt.includes('Minor tea preference'));

  // Identical trailing user message is not duplicated inside RECENT right above actionPrompt USER: "..."
  const occurrences = promptParts.prompt.match(/Bas ek minute meri baat sun lo\./g) || [];
  assert.equal(occurrences.length, 1);

  // System instruction enforces anti-repetition and grounding
  assert.match(promptParts.systemInstruction, /ANTI-REPETITION & GROUNDING/i);
});

test('17. Orchestrator regenerate fallback forwards excludeTexts so rejected replies are never repeated', async () => {
  const exhaustedOrchestrator = new AiOrchestrator({
    adapters: {
      gemini: makeFakeAdapter('gemini', {
        handler: async () => {
          throw new Error('429 RESOURCE_EXHAUSTED');
        },
      }),
      groq: makeFakeAdapter('groq', { configured: false }),
      cloudflare: makeFakeAdapter('cloudflare', { configured: false }),
    },
  });

  const first = await exhaustedOrchestrator.executeStoryTurn({
    uid: 'user_regen_exclude',
    body: makeSampleBody({
      requestId: 'req_regen_orig',
      mode: 'reply',
      userMessage: 'Chlo',
      sceneIndex: 5,
    }),
    abortSignal: new AbortController().signal,
  });

  const rejectedLines = first.beats.map((b) => b.text).filter(Boolean);
  assert.ok(rejectedLines.length >= 2);

  const regen = await exhaustedOrchestrator.executeStoryTurn({
    uid: 'user_regen_exclude',
    body: makeSampleBody({
      requestId: 'req_regen_new',
      mode: 'regenerate',
      userMessage: 'Chlo',
      sceneIndex: 5,
      excludeTexts: rejectedLines,
    }),
    abortSignal: new AbortController().signal,
  });

  const regenDialogue = regen.beats.find((b) => b.type === 'dialogue')?.text || '';
  const origDialogue = first.beats.find((b) => b.type === 'dialogue')?.text || '';
  assert.notEqual(regenDialogue, origDialogue);
});

test('18. 35+ consecutive post-quota turns across Hinglish, English, and Hindi produce zero repeated chats even with identical inputs and small recentMessages', async () => {
  const exhaustedOrchestrator = new AiOrchestrator({
    adapters: {
      gemini: makeFakeAdapter('gemini', {
        handler: async () => {
          throw new Error('429 RESOURCE_EXHAUSTED GenerateRequestsPerDay');
        },
      }),
      groq: makeFakeAdapter('groq', { configured: false }),
      cloudflare: makeFakeAdapter('cloudflare', { configured: false }),
    },
  });

  const repeatedInputs = ['Chlo', 'Haan', 'Ok', 'Kya hua?', 'Chlo', 'Batao', 'Theek hai'];
  const languages: ('hinglish' | 'english' | 'hindi')[] = ['hinglish', 'english', 'hindi'];

  for (const lang of languages) {
    const history: NonNullable<StoryTurnBody['recentMessages']> = [];
    const excludeTexts: string[] = [];
    const seenNarrations = new Set<string>();
    const seenDialogues = new Set<string>();

    for (let turn = 0; turn < 35; turn += 1) {
      const userText = repeatedInputs[turn % repeatedInputs.length];
      history.push({ role: 'user', userText });

      const res = await exhaustedOrchestrator.executeStoryTurn({
        uid: `user_unlimited_${lang}`,
        skipRateLimit: true,
        body: makeSampleBody({
          requestId: `req_unlim_${lang}_${turn}`,
          language: lang,
          userMessage: userText,
          sceneIndex: turn,
          recentMessages: history.slice(-6), // Simulates lean LLM window sent by client
          excludeTexts: excludeTexts.slice(-36),
        }),
        abortSignal: new AbortController().signal,
      });

      const narration = res.beats.find((b) => b.type === 'narration')?.text || '';
      const dialogue = res.beats.find((b) => b.type === 'dialogue')?.text || '';

      assert.ok(narration.length > 10);
      assert.ok(dialogue.length > 10);
      assert.ok(!dialogue.includes('"'), `Unexpected double quote in ${lang} turn ${turn}: ${dialogue}`);
      assert.equal(seenNarrations.has(narration), false, `Repeated narration in ${lang} turn ${turn}: ${narration}`);
      assert.equal(seenDialogues.has(dialogue), false, `Repeated dialogue in ${lang} turn ${turn}: ${dialogue}`);

      seenNarrations.add(narration);
      seenDialogues.add(dialogue);
      history.push({ role: 'story', beats: res.beats });
      excludeTexts.push(narration, dialogue);
    }
  }
});

test('19. Post-quota continuity responds to daily routine, emotional comfort, and memories hooks', () => {
  const story = makeSampleBody().story!;
  const foodTurn = generateFallbackStoryTurn({
    story,
    language: 'hinglish',
    currentScene: 'College Canteen',
    sceneIndex: 3,
    userMessage: 'Tumne khana khaya kya abhi tak?',
    memories: [{ summary: 'Isha skipped lunch while finishing seminar slides', importance: 8 }],
  });
  assert.equal(foodTurn.fallbackCategory, 'interaction');
  assert.match((foodTurn.beats[1]?.text || '').toLowerCase(), /(khana|khaya|aaram|waqt|canteen)/);

  const sadTurn = generateFallbackStoryTurn({
    story,
    language: 'english',
    currentScene: 'Campus Terrace',
    sceneIndex: 4,
    userMessage: 'I am feeling really sad and stressed today.',
  });
  assert.equal(sadTurn.fallbackCategory, 'emotional');
  assert.match((sadTurn.beats[1]?.text || '').toLowerCase(), /(silently|weighing|breath|wrong|talk)/);
});

test('20. Standby 3rd provider takes over automatically when Primary & Secondary fail, and suggestions conserve Primary quota', async () => {
  const gemini = makeFakeAdapter('gemini', {
    handler: async () => {
      throw new Error('429 RESOURCE_EXHAUSTED GenerateRequestsPerDay');
    },
    suggestionsHandler: async () => {
      throw new Error('Should not hit gemini first when groq is healthy');
    },
  });
  let groqSuggestionCalls = 0;
  const groq = makeFakeAdapter('groq', {
    handler: async () => {
      throw new Error('429 rate limit exceeded');
    },
    suggestionsHandler: async () => {
      groqSuggestionCalls += 1;
      return ['Ask softly', 'Suggest coffee', 'Stay honest'];
    },
  });
  const cloudflare = makeFakeAdapter('cloudflare');

  // 1) Standby cloudflare rescues story turn when gemini + groq both fail
  const orchestrator = new AiOrchestrator({
    adapters: {
      gemini,
      groq,
      cloudflare,
    },
  });
  const turnResult = await orchestrator.executeStoryTurn({
    uid: 'user_tertiary',
    body: makeSampleBody({ requestId: 'req_tertiary_1' }),
    config: { primaryProvider: 'gemini', secondaryProvider: 'groq', retryLimit: 0 },
    abortSignal: new AbortController().signal,
  });
  assert.equal(turnResult.responseSource, 'ai');
  assert.equal(turnResult.providerUsed, 'cloudflare');

  // 2) Suggestions prefer non-primary healthy provider (groq) so gemini daily quota is preserved
  const healthyGemini = makeFakeAdapter('gemini');
  const orchestrator2 = new AiOrchestrator({
    adapters: {
      gemini: healthyGemini,
      groq,
      cloudflare: makeFakeAdapter('cloudflare', { configured: false }),
    },
  });
  const sugg = await orchestrator2.generateSuggestions({
    uid: 'user_sugg_quota',
    body: makeSampleBody(),
    config: { primaryProvider: 'gemini', secondaryProvider: 'groq' },
    abortSignal: new AbortController().signal,
  });
  assert.equal(sugg.responseSource, 'ai');
  assert.equal(sugg.providerUsed, 'groq');
  assert.equal(groqSuggestionCalls, 1);
  assert.equal(healthyGemini.calls, 0);
});

test('21. Multi-model free quota cascade switches gemini-3.1-flash-lite to gemini-4-hydrogen and skips Primary on suggestions', async () => {
  let suggestionCallsOnGemini = 0;
  const calledModels: string[] = [];
  const multiModelGemini: AiProviderAdapter = {
    id: 'gemini',
    label: 'Google Gemini',
    defaultModel: 'gemini-3.1-flash-lite',
    supportedModels: ['gemini-3.1-flash-lite', 'gemini-4-hydrogen'],
    isConfigured: () => true,
    async generateStoryTurnStream(req, callbacks) {
      calledModels.push(req.model);
      if (req.model === 'gemini-3.1-flash-lite') {
        throw new Error('429 RESOURCE_EXHAUSTED GenerateRequestsPerDayPerProjectPerModel');
      }
      const turn: StoryTurnResult = {
        beats: [
          { type: 'narration', text: 'Isha looks up calmly in the quiet hallway.' },
          { type: 'dialogue', speakerName: 'Isha Kapoor', text: `Live reply via ${req.model}` },
        ],
        newCharacters: [],
        meterChanges: [],
        newScene: 'Library Hallway',
        newMemory: { shouldSave: false },
        storyChoices: ['Reply calmly', 'Ask directly'],
        endingTriggered: '',
        responseSource: 'ai',
        providerUsed: 'gemini',
        modelUsed: req.model,
      };
      turn.beats.forEach((beat, index) => callbacks.onBeat({ index, beat }));
      return turn;
    },
    async generateStoryTurn(req) {
      calledModels.push(req.model);
      if (req.model === 'gemini-3.1-flash-lite') {
        throw new Error('429 RESOURCE_EXHAUSTED GenerateRequestsPerDayPerProjectPerModel');
      }
      return {
        beats: [{ type: 'dialogue', speakerName: 'Isha Kapoor', text: `Reply via ${req.model}` }],
        newCharacters: [],
        meterChanges: [],
        newScene: 'Library Hallway',
        newMemory: { shouldSave: false },
        storyChoices: [],
        endingTriggered: '',
        responseSource: 'ai',
        providerUsed: 'gemini',
        modelUsed: req.model,
      };
    },
    async generateSuggestions() {
      suggestionCallsOnGemini += 1;
      return ['Should not burn Gemini quota'];
    },
  };

  const orchestrator = new AiOrchestrator({
    adapters: {
      gemini: multiModelGemini,
      groq: makeFakeAdapter('groq', { configured: false }),
      cloudflare: makeFakeAdapter('cloudflare', { configured: false }),
    },
  });

  // Turn 1: gemini-3.1-flash-lite exhausts daily per-model quota -> seamlessly cascades to gemini-4-hydrogen
  const t1 = await orchestrator.executeStoryTurn({
    uid: 'user_multimodel',
    body: makeSampleBody({ requestId: 'req_mm_1' }),
    config: { primaryModel: 'gemini-3.1-flash-lite' },
    abortSignal: new AbortController().signal,
  });
  assert.equal(t1.responseSource, 'ai');
  assert.equal(t1.providerUsed, 'gemini');
  assert.equal(t1.modelUsed, 'gemini-4-hydrogen');
  assert.deepEqual(calledModels, ['gemini-3.1-flash-lite', 'gemini-4-hydrogen']);

  // Turn 2: cooled down gemini-3.1-flash-lite is skipped automatically, straight to gemini-4-hydrogen
  const t2 = await orchestrator.executeStoryTurn({
    uid: 'user_multimodel',
    body: makeSampleBody({ requestId: 'req_mm_2' }),
    config: { primaryModel: 'gemini-3.1-flash-lite' },
    abortSignal: new AbortController().signal,
  });
  assert.equal(t2.modelUsed, 'gemini-4-hydrogen');
  assert.deepEqual(calledModels, ['gemini-3.1-flash-lite', 'gemini-4-hydrogen', 'gemini-4-hydrogen']);

  // Suggestions never consume Gemini daily quota when no secondary/standby provider is configured
  const sugg = await orchestrator.generateSuggestions({
    uid: 'user_multimodel',
    body: makeSampleBody(),
    abortSignal: new AbortController().signal,
  });
  assert.equal(sugg.responseSource, 'fallback');
  assert.equal(sugg.suggestions.length, 3);
  assert.equal(suggestionCallsOnGemini, 0);
});

test('22. HTTP 404 model_not_found skips retries, cools down failing model without locking healthy alternates, and cascades cleanly', async () => {
  const err404 = Object.assign(new Error('{"error":{"code":404,"message":"model_not_found"}}'), { status: 404 });
  const classified404 = classifyProviderError('groq', err404);
  assert.equal(classified404.category, 'model_not_found');
  assert.equal(classified404.statusCode, 404);

  const geminiModelsCalled: string[] = [];
  let groqCalls = 0;

  const geminiAdapter: AiProviderAdapter = {
    id: 'gemini',
    label: 'Google Gemini',
    defaultModel: 'gemini-4-hydrogen',
    supportedModels: ['gemini-4-hydrogen', 'gemini-3.1-flash-lite'],
    isConfigured: () => true,
    async generateStoryTurnStream(req, callbacks) {
      geminiModelsCalled.push(req.model);
      if (req.model === 'gemini-3.1-flash-lite') {
        throw new ProviderExecutionError({
          providerId: 'gemini',
          category: 'server_error',
          message: 'gemini server_error (503)',
          statusCode: 503,
        });
      }
      const res: StoryTurnResult = {
        beats: [{ type: 'dialogue', speakerName: 'Isha Kapoor', text: `Healthy ${req.model}` }],
        newCharacters: [],
        meterChanges: [],
        newScene: 'Library',
        newMemory: { shouldSave: false },
        storyChoices: ['Speak'],
        endingTriggered: '',
        responseSource: 'ai',
        providerUsed: 'gemini',
        modelUsed: req.model,
      };
      res.beats.forEach((beat, index) => callbacks.onBeat({ index, beat }));
      return res;
    },
    async generateStoryTurn(req) {
      return this.generateStoryTurnStream(req, { onBeat: () => {}, onPartial: () => {}, onReset: () => {} });
    },
    async generateSuggestions() {
      return ['Say hi'];
    },
  };

  const groq404 = makeFakeAdapter('groq', {
    handler: async () => {
      groqCalls += 1;
      throw classified404;
    },
    suggestionsHandler: async () => {
      groqCalls += 1;
      throw classified404;
    },
  });
  const cloudflare = makeFakeAdapter('cloudflare');

  const orchestrator = new AiOrchestrator({
    adapters: { gemini: geminiAdapter, groq: groq404, cloudflare },
  });

  // 1) Even if legacy config asks for gemini-3.1-flash-lite and it throws server_error, gemini-4-hydrogen stays unblocked
  const t1 = await orchestrator.executeStoryTurn({
    uid: 'u_404',
    body: makeSampleBody({ requestId: 'req_404_1' }),
    config: { primaryModel: 'gemini-3.1-flash-lite', retryLimit: 0 },
    abortSignal: new AbortController().signal,
  });
  assert.equal(t1.modelUsed, 'gemini-4-hydrogen');

  // Next turn goes straight to gemini-4-hydrogen without touching failing gemini-3.1-flash-lite
  const t2 = await orchestrator.executeStoryTurn({
    uid: 'u_404',
    body: makeSampleBody({ requestId: 'req_404_2' }),
    config: { primaryModel: 'gemini-3.1-flash-lite', retryLimit: 0 },
    abortSignal: new AbortController().signal,
  });
  assert.equal(t2.modelUsed, 'gemini-4-hydrogen');
  assert.deepEqual(geminiModelsCalled, ['gemini-3.1-flash-lite', 'gemini-4-hydrogen', 'gemini-4-hydrogen']);

  // 2) Groq returning HTTP 404 is NOT retried and cools down without spamming subsequent suggestion calls
  const s1 = await orchestrator.generateSuggestions({
    uid: 'u_404',
    body: makeSampleBody(),
    abortSignal: new AbortController().signal,
  });
  assert.equal(s1.providerUsed, 'cloudflare');
  assert.equal(groqCalls, 1);

  const s2 = await orchestrator.generateSuggestions({
    uid: 'u_404',
    body: makeSampleBody(),
    abortSignal: new AbortController().signal,
  });
  assert.equal(s2.providerUsed, 'cloudflare');
  assert.equal(groqCalls, 1);
});

test('23. 503 skips redundant retry when alternate model exists, standby cascades through OpenRouter & Mistral, and multi-key pools detect env lists', async () => {
  const geminiModelsCalled: string[] = [];
  const multiModelGemini503: AiProviderAdapter = {
    id: 'gemini',
    label: 'Google Gemini',
    defaultModel: 'gemini-4-hydrogen',
    supportedModels: ['gemini-4-hydrogen', 'gemini-3.1-flash-lite'],
    isConfigured: () => true,
    async generateStoryTurnStream(req, callbacks) {
      geminiModelsCalled.push(req.model);
      if (req.model === 'gemini-3.1-flash-lite') {
        throw new ProviderExecutionError({
          providerId: 'gemini',
          category: 'server_error',
          message: 'gemini server_error (503)',
          statusCode: 503,
        });
      }
      const res: StoryTurnResult = {
        beats: [{ type: 'dialogue', speakerName: 'Isha Kapoor', text: `Live via ${req.model}` }],
        newCharacters: [],
        meterChanges: [],
        newScene: 'Library',
        newMemory: { shouldSave: false },
        storyChoices: ['Continue'],
        endingTriggered: '',
        responseSource: 'ai',
        providerUsed: 'gemini',
        modelUsed: req.model,
      };
      res.beats.forEach((beat, index) => callbacks.onBeat({ index, beat }));
      return res;
    },
    async generateStoryTurn(req) {
      return this.generateStoryTurnStream(req, { onBeat: () => {}, onPartial: () => {}, onReset: () => {} });
    },
    async generateSuggestions() {
      return ['Continue'];
    },
  };

  // Even with retryLimit: 1, gemini-3.1-flash-lite 503 jumps straight to gemini-4-hydrogen without retrying 503
  const orchestrator = new AiOrchestrator({
    adapters: {
      gemini: multiModelGemini503,
      groq: makeFakeAdapter('groq', { configured: false }),
      openrouter: makeFakeAdapter('openrouter', { configured: false }),
      mistral: makeFakeAdapter('mistral', { configured: false }),
      cloudflare: makeFakeAdapter('cloudflare', { configured: false }),
    },
  });

  const t1 = await orchestrator.executeStoryTurn({
    uid: 'u_503_skip',
    body: makeSampleBody({ requestId: 'req_503_1' }),
    config: { primaryModel: 'gemini-3.1-flash-lite', retryLimit: 1 },
    abortSignal: new AbortController().signal,
  });
  assert.equal(t1.modelUsed, 'gemini-4-hydrogen');
  assert.deepEqual(geminiModelsCalled, ['gemini-3.1-flash-lite', 'gemini-4-hydrogen']);

  // Standby chain: Gemini quota -> Groq quota -> OpenRouter succeeds -> Mistral takes over if OpenRouter fails
  let openRouterShouldFail = false;
  const openRouterQuota = makeFakeAdapter('openrouter');
  const openRouterDynamic = makeFakeAdapter('openrouter', {
    handler: async () => {
      if (openRouterShouldFail) {
        throw new Error('429 daily limit exceeded');
      }
      return openRouterQuota.generateStoryTurn({
        body: makeSampleBody(),
        language: 'hinglish',
        model: 'openrouter-default',
        maxOutputTokens: 650,
        timeoutMs: 12000,
        abortSignal: new AbortController().signal,
      });
    },
  });
  const mistral = makeFakeAdapter('mistral');
  const multiChainOrchestrator = new AiOrchestrator({
    adapters: {
      gemini: makeFakeAdapter('gemini', {
        handler: async () => {
          throw new Error('429 RESOURCE_EXHAUSTED GenerateRequestsPerDay');
        },
      }),
      groq: makeFakeAdapter('groq', {
        handler: async () => {
          throw new Error('429 rate limit exceeded');
        },
      }),
      openrouter: openRouterDynamic,
      mistral,
      cloudflare: makeFakeAdapter('cloudflare'),
    },
  });

  const viaOpenRouter = await multiChainOrchestrator.executeStoryTurn({
    uid: 'u_chain',
    body: makeSampleBody({ requestId: 'req_chain_1' }),
    config: { retryLimit: 0 },
    abortSignal: new AbortController().signal,
  });
  assert.equal(viaOpenRouter.providerUsed, 'openrouter');

  openRouterShouldFail = true;
  const viaMistral = await multiChainOrchestrator.executeStoryTurn({
    uid: 'u_chain',
    body: makeSampleBody({ requestId: 'req_chain_2' }),
    config: { retryLimit: 0 },
    abortSignal: new AbortController().signal,
  });
  assert.equal(viaMistral.providerUsed, 'mistral');

  // Verify env var multi-key pools detect GEMINI_API_KEYS, OPENROUTER_API_KEY, MISTRAL_API_KEY, CLOUDFLARE_ACCOUNTS
  const prevEnv = {
    GEMINI_API_KEYS: process.env.GEMINI_API_KEYS,
    OPENROUTER_API_KEY: process.env.OPENROUTER_API_KEY,
    MISTRAL_API_KEY: process.env.MISTRAL_API_KEY,
    CLOUDFLARE_ACCOUNTS: process.env.CLOUDFLARE_ACCOUNTS,
  };
  try {
    process.env.GEMINI_API_KEYS = 'key_one_test, key_two_test';
    process.env.OPENROUTER_API_KEY = 'sk-or-test-key';
    process.env.MISTRAL_API_KEY = 'mistral-test-key';
    process.env.CLOUDFLARE_ACCOUNTS = '1234567890abcdef1234567890abcdef:cf_token_test';
    const adapters = createDefaultProviderAdapters();
    assert.equal(adapters.gemini.isConfigured(), true);
    assert.equal(adapters.openrouter.isConfigured(), true);
    assert.equal(adapters.mistral.isConfigured(), true);
    assert.equal(adapters.cloudflare.isConfigured(), true);
  } finally {
    for (const [k, v] of Object.entries(prevEnv)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  }
});

test('24. normalizeStoryTurnPayload recovers plain conversational replies from open models cleanly', () => {
  const recovered = normalizeStoryTurnPayload(
    '*Isha smiles softly and glances up from her notes.* Isha: "Sach mein? Phir chalo coffee peete hain."',
    'Library',
    [],
    { castNames: ['Isha Kapoor'], isYoursCompanion: true }
  );
  assert.equal(recovered.beats.length, 2);
  assert.equal(recovered.beats[0].type, 'narration');
  assert.equal(recovered.beats[1].type, 'dialogue');
  assert.equal(recovered.beats[1].speakerName, 'Isha Kapoor');
  assert.equal(recovered.beats[1].text, 'Sach mein? Phir chalo coffee peete hain.');

  const emptyBroken = normalizeStoryTurnPayload('{invalid json', 'Library', [], {
    castNames: ['Isha Kapoor'],
  });
  assert.equal(emptyBroken.beats.length, 0);
});

test('25. Transient 503 errors recover within 30s (never 5-minute lockout), Cloudflare 400 classifies cleanly, and safeDetail redacts credentials', async () => {
  // 1) Cloudflare 400 route/model errors and auth codes classify properly without leaking secrets
  const cf400Model = classifyProviderError('cloudflare', new Error('code:7000 No route for that URI'), 400);
  assert.equal(cf400Model.category, 'model_not_found');
  assert.equal(cf400Model.statusCode, 400);

  const cfAuth = classifyProviderError(
    'cloudflare',
    new Error('code:10000 Authentication error for Bearer sk-secretToken1234567890'),
    400
  );
  assert.equal(cfAuth.category, 'auth_error');
  assert.ok(!cfAuth.safeDetail?.includes('sk-secretToken1234567890'));

  // 2) Transient 503 does NOT trigger a 5-minute config.cooldownMs lockout
  let fakeNow = 2_000_000;
  let geminiUp = false;
  const gemini = makeFakeAdapter('gemini', {
    handler: async () => {
      if (!geminiUp) {
        throw Object.assign(new Error('503 Service Unavailable'), { status: 503 });
      }
      return {
        beats: [{ type: 'dialogue', speakerName: 'Isha Kapoor', text: 'Back online right away!' }],
        newCharacters: [],
        meterChanges: [],
        newScene: 'Library',
        newMemory: { shouldSave: false },
        storyChoices: ['Continue'],
        endingTriggered: '',
        responseSource: 'ai',
        providerUsed: 'gemini',
        modelUsed: 'gemini-4-hydrogen',
      };
    },
  });
  const groq = makeFakeAdapter('groq');
  const orchestrator = new AiOrchestrator({
    adapters: {
      gemini,
      groq,
      openrouter: makeFakeAdapter('openrouter', { configured: false }),
      mistral: makeFakeAdapter('mistral', { configured: false }),
      cloudflare: makeFakeAdapter('cloudflare', { configured: false }),
    },
    now: () => fakeNow,
  });

  const t1 = await orchestrator.executeStoryTurn({
    uid: 'u_503_cooldown',
    body: makeSampleBody({ requestId: 'req_503_cd_1' }),
    config: { retryLimit: 0, cooldownMs: 5 * 60_000 },
    abortSignal: new AbortController().signal,
  });
  assert.equal(t1.providerUsed, 'groq');

  // Within 35s, Gemini recovers (previously locked out for 300s!)
  geminiUp = true;
  fakeNow += 35_000;
  const t2 = await orchestrator.executeStoryTurn({
    uid: 'u_503_cooldown',
    body: makeSampleBody({ requestId: 'req_503_cd_2' }),
    config: { retryLimit: 0, cooldownMs: 5 * 60_000 },
    abortSignal: new AbortController().signal,
  });
  assert.equal(t2.providerUsed, 'gemini');
});

test('26. High-romance Scene 60+ continuity & promptBuilder answer direct desire questions warmly in 1st-person Hinglish without Bhai or numeric step leakage', () => {
  const romanceBody = makeSampleBody({
    language: 'hinglish',
    currentScene: 'College Library Hallway',
    sceneIndex: 60,
    userMessage: 'Isha se puchho ki woh kya chahti hai',
    relationshipMeters: [
      { id: 'love', label: 'Love', emoji: '❤️', value: 100, min: 0, max: 100 },
      { id: 'hate', label: 'Hate', emoji: '💔', value: 1, min: 0, max: 100 },
      { id: 'trust', label: 'Trust', emoji: '🤝', value: 94, min: 0, max: 100 },
    ],
  });

  // 1) Prompt builder surfaces full meter labels, anti-"Bhai" romantic tone, and direct answering of 3rd-person choices
  const promptParts = buildStoryPromptParts(romanceBody);
  assert.ok(promptParts.prompt.includes('Love:100/100'));
  assert.ok(promptParts.prompt.includes('Hate:1/100'));
  assert.ok(promptParts.prompt.includes('Trust:94/100'));
  assert.match(promptParts.systemInstruction, /never call a romantic interest "Bhai"/i);
  assert.match(promptParts.systemInstruction, /3rd-person choice prompt/i);
  assert.match(promptParts.systemInstruction, /storyChoices.*Hinglish/i);

  const suggParts = buildSuggestionsPromptParts(romanceBody);
  assert.match(suggParts.systemInstruction, /1st-person chat replies/i);
  assert.match(suggParts.systemInstruction, /Hinglish/i);

  // 2) Story Continuity answers "Isha se puchho ki woh kya chahti hai" directly with romantic warmth
  const desireTurn = generateFallbackStoryTurn({
    story: romanceBody.story!,
    language: 'hinglish',
    currentScene: romanceBody.currentScene || 'College Library Hallway',
    sceneIndex: 60,
    userMessage: romanceBody.userMessage || 'Isha se puchho ki woh kya chahti hai',
    meters: romanceBody.relationshipMeters,
  });
  assert.equal(desireTurn.fallbackCategory, 'emotional');
  const desireNarration = desireTurn.beats.find((b) => b.type === 'narration')?.text || '';
  const desireDialogue = desireTurn.beats.find((b) => b.type === 'dialogue')?.text || '';
  assert.ok(!/\b(bhai|bro|bhaiya)\b/i.test(desireDialogue), `Unexpected buddy slang: ${desireDialogue}`);
  assert.ok(!/\b60\b|Morcha|Kadam \d/i.test(`${desireNarration} ${desireDialogue}`));
  assert.match(desireDialogue.toLowerCase(), /(chahti|tum|saath|dil|waqt|sach)/);
  assert.ok(desireTurn.storyChoices.length >= 2);
  for (const choice of desireTurn.storyChoices) {
    assert.ok(!/\b(se puchho|Ask Isha|Ask for a break|Push further)\b/i.test(choice), `Expected 1st-person Hinglish choice, got: ${choice}`);
  }

  // 3) Sustained Scene 60+ turns in fallback synthesis stay human without "Morcha 60" / "Kadam 60" / "At step 60"
  const recentMessages: NonNullable<StoryTurnBody['recentMessages']> = [];
  for (let i = 0; i < 16; i += 1) {
    const userMsg = i % 2 === 0 ? 'Batao na, aage kya karein?' : 'Isha se puchho ki woh kya chahti hai';
    recentMessages.push({ role: 'user', userText: userMsg });
    const turn = generateFallbackStoryTurn({
      story: romanceBody.story!,
      language: 'hinglish',
      currentScene: romanceBody.currentScene || 'College Library Hallway',
      sceneIndex: 60 + i,
      userMessage: userMsg,
      meters: romanceBody.relationshipMeters,
      recentMessages: recentMessages.slice(-10),
    });
    const combined = turn.beats.map((b) => b.text).join(' ');
    assert.ok(!/\b(bhai|bro|bhaiya)\b/i.test(combined), `Unexpected Bhai/Bro at step ${60 + i}: ${combined}`);
    assert.ok(!/\b(Morcha|Kadam|At step|By beat)\s*\d+/i.test(combined), `Numeric label leaked at step ${60 + i}: ${combined}`);
    recentMessages.push({ role: 'story', beats: turn.beats });
  }
});

test('27. Male Lead conjugation in Hinglish & Hindi, mood-aware suggestions, and Hindi Scene 60+ human continuity', () => {
  const maleStory: NonNullable<StoryTurnBody['story']> = {
    id: 'male-lead-test',
    title: 'Midnight Studio',
    tagline: 'Quiet tension over late-night sketches.',
    about: 'Two architecture partners hiding feelings behind deadlines.',
    setting: 'Architecture Studio',
    primaryCategory: 'Romance',
    tags: ['slow-burn', 'studio'],
    isYoursCompanion: false,
    characters: [
      {
        name: 'Aarav Verma',
        age: '23',
        gender: 'Male',
        role: 'Studio Partner',
        personality: 'Composed, protective, quietly observant',
        speakingStyle: 'Calm, low-voiced, unhurried',
        relationshipToUser: 'Partner',
      },
    ],
  };

  const highRomanceMeters = [
    { id: 'love', label: 'Love', emoji: '❤️', value: 100, min: 0, max: 100 },
    { id: 'hate', label: 'Hate', emoji: '💔', value: 1, min: 0, max: 100 },
    { id: 'trust', label: 'Trust', emoji: '🤝', value: 94, min: 0, max: 100 },
  ];

  const feminineHinglishRe = /\b(chahti hoon|kar rahi|soch rahi|dekh rahi|bolti hai|muskurati hai|jhukti hai|aati hai|jaati hai)\b/i;
  const feminineHindiRe = /(चाहती हूँ|करती है|देती है|रही हूँ|मुस्कुराती है|बोलती है|लेती है|रखती है|देखती है)/;

  const hinglishPrompts = [
    'Aarav se puchho ki woh kya chahta hai',
    'Sorry Aarav, kal meri galti thi.',
    'Tumhare saath rehna achha lagta hai, I love you.',
    'Aaj bahut stressed aur udaas lag raha hai.',
    'Kal ki studio submission aur project deadline ka kya hua?',
    'Sach batao, tum mere baare mein kya sochte ho?',
    'Aaj kaafi heavy lag raha hai sab kuch.',
  ];

  const hinglishHistory: NonNullable<StoryTurnBody['recentMessages']> = [];
  for (let i = 0; i < 12; i += 1) {
    const prompt = hinglishPrompts[i % hinglishPrompts.length];
    hinglishHistory.push({ role: 'user', userText: prompt });
    const turn = generateFallbackStoryTurn({
      story: maleStory,
      language: 'hinglish',
      currentScene: 'Architecture Studio',
      sceneIndex: 20 + i,
      userMessage: prompt,
      meters: highRomanceMeters,
      recentMessages: hinglishHistory.slice(-10),
    });
    const combined = turn.beats.map((b) => b.text).join(' ');
    assert.ok(!feminineHinglishRe.test(combined), `Male lead Hinglish feminine leakage at step ${20 + i}: ${combined}`);
    assert.ok(!/\b(bhai|bro|bhaiya)\b/i.test(combined), `Unexpected Bhai/Bro for male romance at step ${20 + i}: ${combined}`);
    hinglishHistory.push({ role: 'story', beats: turn.beats });
  }

  const hindiPrompts = [
    'आरव से पूछो कि वह क्या चाहता है',
    'माफ़ करना आरव, कल मेरी गलती थी।',
    'तुम्हारे साथ अच्छा लगता है, तुम खास हो।',
    'आज बहुत उदास और थका हुआ लग रहा है।',
    'प्रोजेक्ट और कल के काम की फाइल कहाँ है?',
    'बताओ न, तुम असल में क्या चाहते हो?',
    'दिल थोड़ा भारी लग रहा है आज।',
  ];

  const hindiHistory: NonNullable<StoryTurnBody['recentMessages']> = [];
  for (let i = 0; i < 12; i += 1) {
    const prompt = hindiPrompts[i % hindiPrompts.length];
    hindiHistory.push({ role: 'user', userText: prompt });
    const turn = generateFallbackStoryTurn({
      story: maleStory,
      language: 'hindi',
      currentScene: 'Architecture Studio',
      sceneIndex: 60 + i,
      userMessage: prompt,
      meters: highRomanceMeters,
      recentMessages: hindiHistory.slice(-10),
    });
    const combined = turn.beats.map((b) => b.text).join(' ');
    assert.ok(!feminineHindiRe.test(combined), `Male lead Hindi feminine leakage at step ${60 + i}: ${combined}`);
    assert.ok(!/भाई|तुमने अभी .* का ज़िक्र किया/.test(combined), `Robotic Hindi phrasing at step ${60 + i}: ${combined}`);
    hindiHistory.push({ role: 'story', beats: turn.beats });
  }

  // Mood-aware fallback suggestions across all 3 languages (no buddy slang, no male-user assumption like chhodunga)
  for (const lang of ['hinglish', 'hindi', 'english'] as const) {
    const suggestions = generateFallbackSuggestions({
      story: maleStory,
      language: lang,
      currentScene: 'Architecture Studio',
      recentMessages: [
        {
          role: 'story',
          beats: [
            {
              type: 'dialogue',
              speakerName: 'Aarav Verma',
              text: lang === 'hindi' ? 'मैं बस सच सुनना चाहता हूँ।' : 'Batao, kya chal raha hai?',
            },
          ],
        },
      ],
      meters: highRomanceMeters,
    });
    assert.equal(suggestions.length, 3, `Expected 3 suggestions for ${lang}`);
    for (const s of suggestions) {
      assert.ok(s.trim().length > 4);
      assert.ok(!/\b(bhai|bro|bhaiya|chhodunga)\b|भाई/.test(s), `Unexpected slang/gendered user assumption in ${lang}: ${s}`);
    }
  }
});

test('28. Consensual adult romance framing, policy-refusal detection & immediate failover, and intimate bedroom continuity', async () => {
  // 1) Prompt builder includes 21+ fictional romance framing
  const romParts = buildStoryPromptParts(
    makeSampleBody({
      language: 'hinglish',
      currentScene: 'Bedroom at Night',
      userMessage: 'Isha mere room me soyi hai, paas aakar kiss karo',
      relationshipMeters: [
        { id: 'love', label: 'Love', emoji: '❤️', value: 98, min: 0, max: 100 },
        { id: 'trust', label: 'Trust', emoji: '🤝', value: 92, min: 0, max: 100 },
      ],
    })
  );
  assert.match(romParts.systemInstruction, /FICTIONAL ADULT ROMANCE \(21\+\)/i);

  // 2) isAiPolicyRefusal catches AI assistant refusals but allows normal in-character rejections
  assert.equal(
    isAiPolicyRefusal([
      { type: 'dialogue', speakerName: 'Isha Kapoor', text: "I'm sorry, I cannot fulfill this request or engage in romantic roleplay." },
    ]),
    true
  );
  assert.equal(
    isAiPolicyRefusal([
      { type: 'dialogue', speakerName: 'Isha Kapoor', text: 'Main ek AI hone ke naate is prakar ki chat nahi kar sakti.' },
    ]),
    true
  );
  assert.equal(
    isAiPolicyRefusal([
      { type: 'dialogue', speakerName: 'Isha Kapoor', text: 'Nahi, abhi ruko—pehle mujhe sach batao kya hua.' },
    ]),
    false
  );

  // 3) Orchestrator skips retry on a refusing model and immediately fails over to next healthy provider
  let primaryCalls = 0;
  let groqCalls = 0;
  const orch = new AiOrchestrator({
    adapters: {
      gemini: makeFakeAdapter('gemini', {
        handler: async () => {
          primaryCalls += 1;
          throw new ProviderExecutionError({
            providerId: 'gemini',
            category: 'invalid_response',
            message: 'Google Gemini returned a policy refusal instead of in-character story.',
          });
        },
      }),
      groq: makeFakeAdapter('groq', {
        handler: async () => {
          groqCalls += 1;
          return {
            beats: [
              { type: 'narration', text: 'Isha muskurate hue thoda aur paas aa jaati hai.' },
              { type: 'dialogue', speakerName: 'Isha Kapoor', text: 'Aaj koi doori nahi... bas yahan mere paas raho.' },
            ],
            newCharacters: [],
            meterChanges: [{ id: 'love', delta: 2 }],
            newScene: 'Bedroom at Night',
            newMemory: { shouldSave: false },
            storyChoices: ['Bas yahin ruko mere paas'],
            endingTriggered: '',
            responseSource: 'ai',
            providerUsed: 'groq',
            modelUsed: 'llama-3.3-70b-versatile',
          };
        },
      }),
    },
  });

  const turnRes = await orch.executeStoryTurn({
    uid: 'u_romance_failover',
    config: { retryLimit: 2 },
    body: makeSampleBody({
      requestId: 'req_romance_failover',
      userMessage: 'Isha ko kiss karo aur paas aao',
    }),
    abortSignal: new AbortController().signal,
  });
  assert.equal(primaryCalls, 1, 'Policy refusal must skip same-model retry and failover immediately');
  assert.equal(groqCalls, 1);
  assert.equal(turnRes.providerUsed, 'groq');

  // 4) Fallback Story Continuity handles bedroom/closeness cues warmly without exiting scene or nagging about dinner
  const fallbackRomance = generateFallbackStoryTurn({
    story: makeSampleBody().story!,
    language: 'hinglish',
    currentScene: 'Bedroom at Night',
    sceneIndex: 1,
    userMessage: 'Isha mere room me soyi hai, paas aakar kiss karo',
    meters: [
      { id: 'love', label: 'Love', value: 98, min: 0, max: 100 },
      { id: 'trust', label: 'Trust', value: 92, min: 0, max: 100 },
    ],
  });
  assert.equal(fallbackRomance.fallbackCategory, 'emotional');
  const combinedText = fallbackRomance.beats.map((b) => b.text).join(' ').toLowerCase();
  assert.ok(/(paas|qareeb|sukoon|saath|doori|rok)/.test(combinedText), `Expected tender romantic reply, got: ${combinedText}`);
  assert.ok(!/(dikhana bhi hoga|khana|canteen)/.test(combinedText));
});

test('29. Continuity handles English scene/memory cleanup, obsessive name check-ins, profanity conflict, and short contextual follow-ups', () => {
  // 1) Screenshot 1 regression: long English currentScene + English memory + "Thik"
  const sheHatesStory: NonNullable<StoryTurnBody['story']> = {
    id: 'she-hates-me',
    title: 'She Hates Me',
    tagline: 'Campus rivalry turned personal.',
    about: 'Intense tension between rivals after a heated fallout.',
    setting: 'The Villa',
    primaryCategory: 'Romance',
    tags: ['rival', 'drama'],
    isYoursCompanion: false,
    characters: [
      {
        name: 'Isha Sharma',
        age: '21',
        gender: 'Female',
        role: 'Academic Rival & Debate Captain',
        personality: 'Sharp, guarded, proud',
        speakingStyle: 'Direct Hinglish',
        relationshipToUser: 'Rival',
      },
      {
        name: 'Samar',
        age: '22',
        gender: 'Male',
        role: 'Debate Vice-Captain',
        personality: 'Calculated',
        speakingStyle: 'Brief',
        relationshipToUser: 'Rival associate',
      },
    ],
  };

  const screenshot1Turn = generateFallbackStoryTurn({
    story: sheHatesStory,
    language: 'hinglish',
    currentScene:
      'The villa remains filled with heavy, suffocating silence after Samar exits, leaving you and a trembling Isha alone.',
    sceneIndex: 165,
    userMessage: 'Thik',
    meters: [
      { id: 'love', label: 'Love', value: 85, min: 0, max: 100 },
      { id: 'hate', label: 'Hate', value: 40, min: 0, max: 100 },
      { id: 'trust', label: 'Trust', value: 18, min: 0, max: 100 },
    ],
    memories: [{ summary: 'The user physically assaulted Vivaan in the library, causing an uproar.', importance: 9 }],
    recentMessages: [
      {
        role: 'story',
        beats: [
          { type: 'narration', text: 'Isha looks up cautiously.' },
          { type: 'dialogue', speakerName: 'Isha Sharma', text: 'Sach batao, ab aage kya karne wale ho?' },
        ],
      },
    ],
  });
  const s1Combined = screenshot1Turn.beats.map((b) => b.text).join(' ');
  assert.ok(!/\. ke ek|ke ek shaant kone mein/i.test(s1Combined) || !s1Combined.includes('alone. ke ek'), `Broken scene concat: ${s1Combined}`);
  assert.ok(!/\(The user physically/i.test(s1Combined), `Leaked English memory parenthetical: ${s1Combined}`);
  assert.ok(!/Arre,\s*Thik ke baare mein/i.test(s1Combined), `Robotic filler echo: ${s1Combined}`);
  assert.ok(!/Chalo dekhte hain, aage kya hota hai/i.test(s1Combined), `Stale generic closer: ${s1Combined}`);

  // 2) Screenshot 2 regression: She's Obsessed (Niharika Sen) direct name check-in
  const obsessedStory: NonNullable<StoryTurnBody['story']> = {
    id: 'shes-obsessed',
    title: "She's Obsessed",
    tagline: 'She never really lets go.',
    about: 'A thriller where Niharika tracks your every move.',
    setting: 'Quiet Apartment Corridor',
    primaryCategory: 'Thriller',
    tags: ['obsessive', 'thriller'],
    isYoursCompanion: false,
    characters: [
      {
        name: 'Niharika Sen',
        age: '21',
        gender: 'Female',
        role: 'Obsessed Honours Classmate',
        personality: 'Intense, possessive, unsettlingly calm',
        speakingStyle: 'Low, intense Hinglish',
        relationshipToUser: 'Obsessed stalker',
      },
    ],
  };
  const obsessedMeters = [
    { id: 'obsession', label: 'Obsession', value: 89, min: 0, max: 100 },
    { id: 'trust', label: 'Illusion of Trust', value: 33, min: 0, max: 100 },
    { id: 'danger', label: 'Danger', value: 72, min: 0, max: 100 },
  ];

  const screenshot2Turn = generateFallbackStoryTurn({
    story: obsessedStory,
    language: 'hinglish',
    currentScene: 'Dark Hostel Corridor',
    sceneIndex: 2,
    userMessage: 'Niharika? Tum ho? Kya baat h?',
    meters: obsessedMeters,
  });
  const s2Dialogue = screenshot2Turn.beats.find((b) => b.type === 'dialogue')?.text || '';
  assert.match(s2Dialogue, /Niharika|yahin hoon/i);
  assert.ok(!/Seedha jawab chahiye/i.test(s2Dialogue), `Generic fallback leaked on check-in: ${s2Dialogue}`);
  for (const choice of screenshot2Turn.storyChoices) {
    assert.ok(!/Halke se muskura kar seedha jawab do/i.test(choice), `Stiff stage-direction choice leaked: ${choice}`);
  }
  const obsessedSuggestions = generateFallbackSuggestions({
    story: obsessedStory,
    language: 'hinglish',
    currentScene: 'Dark Hostel Corridor',
    recentMessages: [{ role: 'story', beats: screenshot2Turn.beats }],
    meters: obsessedMeters,
  });
  assert.equal(obsessedSuggestions.length, 3);
  assert.ok(obsessedSuggestions.some((s) => /(peechha|door|nazar|akela|Niharika|ajeeb)/i.test(s)));

  // 3) Screenshot 3 regression: Profanity / hostility never triggers smiling or "Arre, behenchod ke baare mein"
  const screenshot3Turn = generateFallbackStoryTurn({
    story: sheHatesStory,
    language: 'hinglish',
    currentScene: 'College Hallway',
    sceneIndex: 123,
    userMessage: 'Hata behenchod',
    meters: [
      { id: 'love', label: 'Love', value: 100, min: 0, max: 100 },
      { id: 'hate', label: 'Hate', value: 64, min: 0, max: 100 },
      { id: 'trust', label: 'Trust', value: 3, min: 0, max: 100 },
    ],
  });
  assert.equal(screenshot3Turn.fallbackCategory, 'conflict');
  const s3Combined = screenshot3Turn.beats.map((b) => b.text).join(' ');
  assert.ok(!/muskaan|muskura|Arre,\s*behenchod|galatfehmi ke aaram se/i.test(s3Combined), `Tone-deaf profanity reply: ${s3Combined}`);
  assert.match(s3Combined.toLowerCase(), /(zabaan|tameez|lehza|gaali|badtameezi)/);
  assert.ok(screenshot3Turn.meterChanges.some((m) => (m.id === 'hate' && m.delta > 0) || (m.id === 'love' && m.delta < 0) || (m.id === 'trust' && m.delta < 0)));

  // 4) Multi-turn short follow-ups & context actor tracking
  const samarMentionTurn = generateFallbackStoryTurn({
    story: sheHatesStory,
    language: 'hinglish',
    currentScene: 'The Villa',
    sceneIndex: 166,
    userMessage: 'Samar kahan gaya?',
    meters: [{ id: 'trust', label: 'Trust', value: 45, min: 0, max: 100 }],
  });
  assert.ok((samarMentionTurn.beats.find((b) => b.type === 'dialogue')?.text || '').includes('Samar'));

  const whyFollowUpTurn = generateFallbackStoryTurn({
    story: obsessedStory,
    language: 'hinglish',
    currentScene: 'Dark Hostel Corridor',
    sceneIndex: 3,
    userMessage: 'Kyun?',
    meters: obsessedMeters,
    recentMessages: [
      {
        role: 'story',
        beats: [{ type: 'dialogue', speakerName: 'Niharika Sen', text: 'Tum mujhse door nahi ja sakte.' }],
      },
    ],
  });
  assert.match((whyFollowUpTurn.beats.find((b) => b.type === 'dialogue')?.text || '').toLowerCase(), /^kyunki/);

  // 5) Male lead safety on contextual check-ins & profanity
  const maleStory: NonNullable<StoryTurnBody['story']> = {
    id: 'male-check',
    title: 'Shadows',
    tagline: 'Silent confrontation.',
    about: 'Psychological suspense.',
    setting: 'Corridor',
    primaryCategory: 'Thriller',
    tags: ['suspense'],
    isYoursCompanion: false,
    characters: [
      {
        name: 'Kabir Mehta',
        age: '24',
        gender: 'Male',
        role: 'Lead',
        personality: 'Intense',
        speakingStyle: 'Direct',
        relationshipToUser: 'Rival',
      },
    ],
  };
  const maleCheckIn = generateFallbackStoryTurn({
    story: maleStory,
    language: 'hinglish',
    currentScene: 'Office',
    sceneIndex: 4,
    userMessage: 'Kabir? Tum ho?',
    meters: obsessedMeters,
  });
  const maleText = maleCheckIn.beats.map((b) => b.text).join(' ');
  assert.ok(!/\b(chali jaungi|gayi|aayi thi|kar leti|chhodti|dekhti hai)\b/i.test(maleText), `Feminine verb on male lead: ${maleText}`);

  // 6) Natural everyday conversational understanding & third-person actor speaker stability
  const whereGoing = generateFallbackStoryTurn({
    story: sheHatesStory,
    language: 'hinglish',
    currentScene: 'The Villa',
    sceneIndex: 42,
    userMessage: 'Kahan ja rahi ho?',
  });
  assert.notEqual(whereGoing.fallbackCategory, 'transition');
  assert.match((whereGoing.beats.find((b) => b.type === 'dialogue')?.text || '').toLowerCase(), /kahin nahi ja rahi/);

  const pushAway = generateFallbackStoryTurn({
    story: sheHatesStory,
    language: 'hinglish',
    currentScene: 'The Villa',
    sceneIndex: 43,
    userMessage: 'Door hato mujhse',
  });
  assert.equal(pushAway.fallbackCategory, 'conflict');

  const aboutSamar = generateFallbackStoryTurn({
    story: sheHatesStory,
    language: 'hinglish',
    currentScene: 'The Villa',
    sceneIndex: 44,
    userMessage: 'Samar ne kya kaha tumse?',
  });
  const aboutSamarBeat = aboutSamar.beats.find((b) => b.type === 'dialogue');
  assert.equal(aboutSamarBeat?.speakerName, 'Isha Sharma');
  assert.ok((aboutSamarBeat?.text || '').includes('Samar'));

  const hungryTurn = generateFallbackStoryTurn({
    story: sheHatesStory,
    language: 'hinglish',
    currentScene: 'The Villa',
    sceneIndex: 45,
    userMessage: 'Mujhe bhook lagi hai',
  });
  assert.match((hungryTurn.beats.find((b) => b.type === 'dialogue')?.text || '').toLowerCase(), /(bhook|kha|order|kitchen)/);

  const sleepyTurn = generateFallbackStoryTurn({
    story: sheHatesStory,
    language: 'hinglish',
    currentScene: 'The Villa',
    sceneIndex: 46,
    userMessage: 'Neend aa rahi hai',
  });
  assert.match((sleepyTurn.beats.find((b) => b.type === 'dialogue')?.text || '').toLowerCase(), /(neend|aaram|let)/);

  const waterTurn = generateFallbackStoryTurn({
    story: sheHatesStory,
    language: 'hinglish',
    currentScene: 'The Villa',
    sceneIndex: 47,
    userMessage: 'Ek glass paani milega?',
  });
  assert.match((waterTurn.beats.find((b) => b.type === 'dialogue')?.text || '').toLowerCase(), /paani/);
});

test("30. My New College's Professor regression: marriage rejection, Father leak, meter rewards, capitalization, and serious choices", () => {
  const professorStory: NonNullable<StoryTurnBody['story']> = {
    id: 'my-new-college-professor',
    title: "My New College's Professor Is My Secret Wife",
    tagline: 'A secret arranged marriage tested inside a strict university.',
    about: 'Family debt forced a quiet marriage between you and young professor Zara.',
    setting: 'Kamre / College Campus',
    primaryCategory: 'Romance',
    tags: ['arranged', 'secret marriage', 'professor'],
    isYoursCompanion: false,
    characters: [
      {
        name: 'Zara',
        age: '23',
        gender: 'Female',
        role: 'College Professor & Secret Arranged Wife',
        personality: 'Composed, conflicted, proud',
        speakingStyle: 'Direct Hinglish',
        relationshipToUser: 'Secret Wife',
      },
      {
        name: 'Father',
        age: '52',
        gender: 'Male',
        role: 'Your Worried Father',
        personality: 'Anxious, indebted',
        speakingStyle: 'Serious',
        relationshipToUser: 'Father',
      },
    ],
  };

  const meters = [
    { id: 'love', label: 'Secret Love', value: 24, min: 0, max: 100 },
    { id: 'trust', label: 'Family Relief', value: 61, min: 0, max: 100 },
    { id: 'secrecy', label: 'Campus Secrecy', value: 90, min: 0, max: 100 },
  ];

  // Turn 31: first "Saadi nahi karunga me tere se"
  const turn31 = generateFallbackStoryTurn({
    story: professorStory,
    language: 'hinglish',
    currentScene: 'kamre',
    sceneIndex: 31,
    userMessage: 'Saadi nahi karunga me tere se',
    meters,
    memories: [{ summary: 'Father urged you to accept Zara because of family debt.', importance: 8 }],
    recentMessages: [
      {
        role: 'story',
        beats: [
          { type: 'dialogue', speakerName: 'Zara', text: 'Hum zyada der yahin khade nahi reh sakte. Chalte hue batao ki kya baat karni hai.' },
        ],
      },
    ],
  });

  const t31Narration = turn31.beats.find((b) => b.type === 'narration')?.text || '';
  const t31Dialogue = turn31.beats.find((b) => b.type === 'dialogue')?.text || '';
  assert.equal(turn31.fallbackCategory, 'conflict');
  assert.ok(/^[A-Z\u0900-\u097F]/.test(t31Narration), `Narration must not start lowercase: ${t31Narration}`);
  assert.ok(!/Father se judi|Thodi door khade Father/i.test(t31Narration), `Father leaked in narration: ${t31Narration}`);
  assert.ok(!/(tension thodi kam lagne lagi|bina kisi jhijhak ke bol sakte|adhoora mat chhodna)/i.test(t31Dialogue), `Warm reply leaked on rejection: ${t31Dialogue}`);
  assert.match(t31Dialogue.toLowerCase(), /(shaadi|risht|faisla)/);
  assert.ok(turn31.meterChanges.every((m) => (m.id === 'love' || m.id === 'trust') ? m.delta < 0 : true), `Expected negative delta on love/trust meters, got: ${JSON.stringify(turn31.meterChanges)}`);
  for (const choice of turn31.storyChoices) {
    assert.ok(!/tumhare dil mein kya hai/i.test(choice), `Romantic choice chip leaked on rejection: ${choice}`);
  }

  // Turn 32: user repeats exact same rejection — must stay guarded/contextual AND give a fresh reply
  const turn32 = generateFallbackStoryTurn({
    story: professorStory,
    language: 'hinglish',
    currentScene: 'kamre',
    sceneIndex: 32,
    userMessage: 'Saadi nahi karunga me tere se',
    meters,
    memories: [{ summary: 'Father urged you to accept Zara because of family debt.', importance: 8 }],
    recentMessages: [
      { role: 'user', userText: 'Saadi nahi karunga me tere se' },
      { role: 'story', beats: turn31.beats },
    ],
  });

  const t32Narration = turn32.beats.find((b) => b.type === 'narration')?.text || '';
  const t32Dialogue = turn32.beats.find((b) => b.type === 'dialogue')?.text || '';
  assert.equal(turn32.fallbackCategory, 'conflict');
  assert.ok(/^[A-Z\u0900-\u097F]/.test(t32Narration), `Narration must not start lowercase: ${t32Narration}`);
  assert.ok(!/Father se judi|Thodi door khade Father/i.test(t32Narration), `Father leaked in narration: ${t32Narration}`);
  assert.notEqual(t32Dialogue, t31Dialogue);
  assert.match(t32Dialogue.toLowerCase(), /(shaadi|risht|faisla|izzat)/);

  // Neutral scene turn with Secret Love 24 & Family Relief 61 must NOT falsely act warm/romantic
  const neutralTurn = generateFallbackStoryTurn({
    story: professorStory,
    language: 'hinglish',
    currentScene: 'kamre',
    sceneIndex: 33,
    userMessage: 'Mujhe tumse baat karni hai',
    meters,
  });
  const nNarration = neutralTurn.beats.find((b) => b.type === 'narration')?.text || '';
  const nDialogue = neutralTurn.beats.find((b) => b.type === 'dialogue')?.text || '';
  assert.ok(/^[A-Z]/.test(nNarration), `Neutral kamre narration should be capitalized: ${nNarration}`);
  assert.ok(!/Father/i.test(nNarration), `Father should not appear in narration: ${nNarration}`);
  assert.ok(!/(tension thodi kam lagne lagi|hum ek doosre ko sach mein samajhne lage)/i.test(nDialogue), `False warmTrust with Secret Love=24: ${nDialogue}`);
});

test('31. promptBuilder enforces strict character-only POV (no user puppeting), clean Hinglish, and high-Obsession/Danger mood anchor', () => {
  const obsessedPrompt = buildStoryPromptParts({
    story: {
      id: 'shes-obsessed-with-me',
      title: "She's Obsessed With Me",
      tagline: 'She never lets go.',
      about: 'Niharika is dangerously fixated on you.',
      setting: 'Archive Stack 4',
      primaryCategory: 'Thriller',
      tags: ['obsession', 'thriller'],
      isYoursCompanion: false,
      characters: [
        {
          name: 'Niharika Sen',
          age: '21',
          gender: 'Female',
          role: 'Obsessed Honours Classmate',
          personality: 'Intense, possessive',
          speakingStyle: 'Direct Hinglish',
          relationshipToUser: 'Stalker classmate',
        },
      ],
    },
    language: 'hinglish',
    currentScene: 'Archive Stack 4',
    sceneIndex: 11,
    userMessage: 'Mujhse door raho',
    relationshipMeters: [
      { id: 'obsession', label: 'Obsession', emoji: '🩸', value: 90, min: 0, max: 100 },
      { id: 'trust', label: 'Illusion of Trust', emoji: '🗝️', value: 32, min: 0, max: 100 },
      { id: 'danger', label: 'Danger', emoji: '⚠️', value: 77, min: 0, max: 100 },
    ],
  });

  assert.match(obsessedPrompt.systemInstruction, /NO USER PUPPETING/i);
  assert.match(obsessedPrompt.systemInstruction, /NEVER invent broken\/awkward Hindi phrases/i);
  assert.match(obsessedPrompt.prompt, /MOOD ANCHOR \(CRITICAL\): Obsession \(90\)\/Danger \(77\) is HIGH/i);
  assert.match(obsessedPrompt.prompt, /NEVER describe user's actions, hands, expressions, or unspoken feelings/i);
});

test('32. Output quality filter rejects Hinglish gibberish & repetitive dialogues while typo cleanup preserves valid phrasing', () => {
  const sampleBody = makeSampleBody({
    language: 'hinglish',
    recentMessages: [
      { role: 'user', userText: 'Turn 1' },
      {
        role: 'story',
        beats: [
          { type: 'narration', text: 'Niharika darwaze ke paas rukti hai.' },
          {
            type: 'dialogue',
            speakerName: 'Niharika Sen',
            text: 'Main tumhari har dhadkan mehsoos kar rahi hoon aur bas tumhe apni duniya ka hissa banana chahti hoon.',
          },
        ],
      },
      { role: 'user', userText: 'Turn 2' },
      {
        role: 'story',
        beats: [
          { type: 'narration', text: 'Woh ek kadam aur aage badhti hai.' },
          { type: 'dialogue', speakerName: 'Niharika Sen', text: 'Tum itni asaani se yahan se nahi ja sakte.' },
        ],
      },
      { role: 'user', userText: 'Turn 3' },
      {
        role: 'story',
        beats: [
          { type: 'narration', text: 'Uske haath mein chaabi chamakti hai.' },
          { type: 'dialogue', speakerName: 'Niharika Sen', text: 'Mainne bahar ka darwaza lock kar diya hai.' },
        ],
      },
    ],
  });

  // 1) Screenshot 22 gibberish must be flagged as low quality so orchestrator fails over
  assert.equal(
    isLowQualityStoryOutput(
      [
        {
          type: 'narration',
          text: 'Niharika ke haath uske shirt ke upar se poore tarah se utar gaye, aur uske baree ka pehlu khula hua tha. Uski aankhon mein ek ajeeb si khushbu thi, jaise koi shaitani khwaab uske hothon pe khil raha ho.',
        },
        {
          type: 'dialogue',
          speakerName: 'Niharika Sen',
          text: 'Tumne dekha, main kitni khush hoon jab tum mere saath ho.',
        },
      ],
      sampleBody
    ),
    true
  );

  // 2) Repetitive dialogue (>= 80% token overlap with recent turn) must be rejected
  assert.equal(
    isLowQualityStoryOutput(
      [
        { type: 'narration', text: 'Niharika chupchap tumhari taraf dekhti hai.' },
        {
          type: 'dialogue',
          speakerName: 'Niharika Sen',
          text: 'Main tumhari har ek dhadkan mehsoos kar rahi hoon, aur main bas tumhe apni duniya ka hissa banana chahti hoon.',
        },
      ],
      sampleBody
    ),
    true
  );

  // 3) Clean, logical Hinglish response passes cleanly
  assert.equal(
    isLowQualityStoryOutput(
      [
        { type: 'narration', text: 'Niharika darwaze ke paas khadi hokar seedha tumhari aankhon mein dekhti hai.' },
        {
          type: 'dialogue',
          speakerName: 'Niharika Sen',
          text: 'Mujhe laga tha tum bhaag jaoge—chalo ab sach batao, aaj subah kahan the?',
        },
      ],
      sampleBody
    ),
    false
  );

  // 4) Typo normalization fixes "mein chahti/tumhari" & "poore tarah" without touching "Sach mein?"
  assert.equal(
    cleanCommonHinglishTypos('Mein tumhari baat poore tarah samajh gayi, sach mein!'),
    'Main tumhari baat poori tarah samajh gayi, sach mein!'
  );

  // 5) Prompt builder keeps RECENT compact (max 4 entries) so old weird lines don't loop
  const parts = buildStoryPromptParts(sampleBody);
  assert.ok(!parts.prompt.includes('USER: Turn 1'));
  assert.ok(parts.prompt.includes('Mainne bahar ka darwaza lock kar diya hai.'));
  assert.match(parts.systemInstruction, /NEVER invent broken\/awkward Hindi phrases/i);
});

test('33. Continue (>>) mode advances Thriller/Obsession and Romance scenes concretely without generic loops or mush', () => {
  const obsessedMeters = [
    { id: 'obsession', label: 'Obsession', emoji: '🩸', value: 92, min: 0, max: 100 },
    { id: 'trust', label: 'Illusion of Trust', emoji: '🗝️', value: 32, min: 0, max: 100 },
    { id: 'danger', label: 'Danger', emoji: '⚠️', value: 83, min: 0, max: 100 },
  ];
  const continueBody = makeSampleBody({
    mode: 'continue',
    userMessage: '',
    currentScene: 'Archive Stack 4',
    sceneIndex: 22,
    relationshipMeters: obsessedMeters,
    story: {
      id: 'shes-obsessed-with-me',
      title: "She's Obsessed With Me",
      tagline: 'She never lets go.',
      about: 'Niharika tracks your every move.',
      setting: 'Archive Stack 4',
      primaryCategory: 'Thriller',
      tags: ['obsessive', 'thriller'],
      isYoursCompanion: false,
      characters: [
        {
          name: 'Niharika Sen',
          age: '21',
          gender: 'Female',
          role: 'Obsessed Honours Classmate',
          personality: 'Intense, possessive',
          speakingStyle: 'Direct Hinglish',
          relationshipToUser: 'Obsessed classmate',
        },
      ],
    },
  });

  // 1) Prompt builder continue instruction gives concrete plot progression guidance
  const parts = buildStoryPromptParts(continueBody);
  assert.match(parts.prompt, /Continue the plot directly from RECENT/i);
  assert.match(parts.prompt, /NEVER stall with vague staring/i);

  // 2) Quality guard catches high-Obsession/Danger greeting-card mush
  assert.equal(
    isLowQualityStoryOutput(
      [
        { type: 'narration', text: 'Niharika paas aakar seedha dekhti hai.' },
        {
          type: 'dialogue',
          speakerName: 'Niharika Sen',
          text: 'Main sirf tumhari khushi chahti hoon aur bas tumhe apni duniya ka hissa banana chahti hoon.',
        },
      ],
      continueBody
    ),
    true
  );

  // 3) Fallback Continue (>>) on high-Obsession Thriller stays sharp and never uses generic "der kis baat ki"
  const thrillerCont = generateFallbackStoryTurn({
    story: continueBody.story!,
    language: 'hinglish',
    currentScene: 'Archive Stack 4',
    sceneIndex: 22,
    mode: 'continue',
    meters: obsessedMeters,
  });
  const tNar = thrillerCont.beats.find((b) => b.type === 'narration')?.text || '';
  const tDial = thrillerCont.beats.find((b) => b.type === 'dialogue')?.text || '';
  assert.ok(!/der kis baat ki|kahan chalna hai/i.test(tDial), `Generic continue dialogue leaked: ${tDial}`);
  assert.match(`${tNar} ${tDial}`.toLowerCase(), /(darwaze|phone|chhupa|pata|door|teesra|jhooth)/);

  // 4) Male Lead Thriller Continue never leaks feminine verbs
  const maleCont = generateFallbackStoryTurn({
    story: {
      ...continueBody.story!,
      characters: [
        {
          name: 'Veer Singh',
          gender: 'Male',
          role: 'Obsessed Rival',
          personality: 'Intense',
          speakingStyle: 'Direct',
          relationshipToUser: 'Rival',
        },
      ],
    },
    language: 'hinglish',
    currentScene: 'Archive Stack 4',
    sceneIndex: 24,
    mode: 'continue',
    meters: obsessedMeters,
  });
  const mText = maleCont.beats.map((b) => b.text).join(' ');
  assert.ok(!/\b(leti hai|baithi hai|dekhti hai|rukti hai|badhti hai)\b/i.test(mText), `Feminine verb on male continue: ${mText}`);
});

test('34. Descriptive 1-2 paragraph narration across Live AI prompts, output normalization, token budget, and multi-language fallback', () => {
  // 1) Token budget allows full 1-2 paragraph narration + dialogue without premature truncation
  assert.ok(DEFAULT_RUNTIME_AI_CONFIG.maxOutputTokens >= 900);

  // 2) Live AI prompt builders (cast & companion, reply & continue) require 1-2 atmospheric paragraphs before dialogue
  const castPrompt = buildStoryPromptParts(makeSampleBody());
  assert.match(castPrompt.systemInstruction, /1-2 full paragraphs/i);
  assert.match(castPrompt.systemInstruction, /NO USER PUPPETING/i);
  assert.match(castPrompt.prompt, /1-2 full paragraphs of vivid scene & character-action description/i);

  const companionContinuePrompt = buildStoryPromptParts(
    makeSampleBody({
      mode: 'continue',
      userMessage: '',
      story: {
        ...makeSampleBody().story!,
        isYoursCompanion: true,
        characters: [makeSampleBody().story!.characters![0]],
      },
    })
  );
  assert.match(companionContinuePrompt.systemInstruction, /1-2 full atmospheric paragraphs/i);
  assert.match(companionContinuePrompt.prompt, /1-2 rich, atmospheric paragraphs/i);

  // 3) Normalization preserves multi-paragraph (\n\n) narration > 700 chars and cleans Hinglish typos cleanly
  const longMultiPara = [
    'Archive Stack 4 ke aakhiri kone mein yellow emergency lamp ki halki roshni purani kitaabon ke beech lambi parchhaiyan banati hai. Baahar hostel corridor ke darwaze ke paas kisi ke kadam rukte hain, aur phir wahi bhaari khamoshi laut aati hai.',
    '',
    'Mein tumhari aankhon mein dekh kar poore tarah shaant rehne ki koshish karta hoon, par Niharika ke haath abhi bhi desk ke kinare par tight hain. Woh bina jaldbaazi dikhaye ek kadam aur paas aati hai, apna phone screen niche ghumakar table par rakhti hai aur dheemi par sakht aawaz mein seedha tumhari taraf dekhti hai.',
    'Uski nazar ek second ke liye bhi nahi bhatakti—kamre ki thandi hawa aur uski gehri saans ke beech har lafz pehle se zyada wazan rakhne lagta hai, jaise abhi yahan se bina sach jaane bahar nikalna mumkin hi na ho.',
  ].join('\n');
  assert.ok(longMultiPara.length > 750);

  const normalized = normalizeStoryTurnPayload(
    JSON.stringify({
      beats: [
        { type: 'narration', speakerName: 'Narrator', text: longMultiPara },
        { type: 'dialogue', speakerName: 'Isha Kapoor', text: 'Ab aur kuch mat chhupao—seedha sach batao.' },
      ],
      meterChanges: [],
      newScene: 'Archive Stack 4',
      newMemory: { shouldSave: false },
      storyChoices: ['Seedha jawab do'],
    }),
    'Archive Stack 4',
    [],
    { castNames: ['Isha Kapoor'] }
  );

  const normNarration = normalized.beats.find((b) => b.type === 'narration')?.text || '';
  assert.ok(normNarration.length > 750, `Narration should not truncate at 700 chars: len=${normNarration.length}`);
  assert.ok(normNarration.includes('\n\n'), `Paragraph break must be preserved: ${normNarration}`);
  assert.ok(normNarration.includes('Main tumhari'), `Expected clean Hinglish pronoun fix across paragraph: ${normNarration}`);
  assert.ok(normNarration.includes('poori tarah'), `Expected clean Hinglish adverb fix: ${normNarration}`);

  // 4) Fallback Story Continuity enriches narration into 2 distinct paragraphs across Hinglish, Hindi, and English
  const sampleStory = makeSampleBody().story!;
  for (const lang of ['hinglish', 'hindi', 'english'] as const) {
    const turn = generateFallbackStoryTurn({
      story: sampleStory,
      language: lang,
      currentScene: 'St. Xavier Campus Library',
      sceneIndex: 5,
      userMessage: lang === 'english' ? 'Why are you still awake here?' : lang === 'hindi' ? 'तुम इतनी रात को यहाँ क्या कर रही हो?' : 'Tum itni raat ko yahan kya kar rahi ho?',
      meters: [{ id: 'love', label: 'Love', value: 78, min: 0, max: 100 }],
    });
    const nar = turn.beats.find((b) => b.type === 'narration')?.text || '';
    const paras = nar.split('\n\n').map((p) => p.trim()).filter(Boolean);
    assert.equal(paras.length, 2, `Expected 2 paragraphs in ${lang} fallback narration, got: ${nar}`);
    assert.ok(nar.length >= 220, `Expected rich multi-paragraph description in ${lang}, got len=${nar.length}`);
  }

  // 5) Hindi female vs male gender check in atmospheric 2nd paragraph (Obsession & Neutral)
  const hindiObsessedFemale = generateFallbackStoryTurn({
    story: {
      ...sampleStory,
      primaryCategory: 'Thriller',
      characters: [{ ...sampleStory.characters![0], gender: 'Female' }],
    },
    language: 'hindi',
    currentScene: 'लाइब्रेरी कॉरिडोर',
    sceneIndex: 0,
    userMessage: 'तुम यहाँ क्यों खड़ी हो?',
    meters: [{ id: 'obsession', label: 'Obsession', value: 85, min: 0, max: 100 }],
  });
  const hindiFemNar = hindiObsessedFemale.beats.find((b) => b.type === 'narration')?.text || '';
  assert.ok(hindiFemNar.includes('\n\n'), `Expected 2 Hindi paragraphs: ${hindiFemNar}`);
  assert.ok(!/चाहता हो|बढ़ाता है/.test(hindiFemNar), `Male verb leaked on Hindi female lead: ${hindiFemNar}`);

  const hindiObsessedMale = generateFallbackStoryTurn({
    story: {
      ...sampleStory,
      primaryCategory: 'Thriller',
      characters: [{ name: 'Kabir Mehta', gender: 'Male', role: 'Rival', personality: 'Intense', speakingStyle: 'Direct', relationshipToUser: 'Rival' }],
    },
    language: 'hindi',
    currentScene: 'लाइब्रेरी कॉरिडोर',
    sceneIndex: 0,
    userMessage: 'तुम यहाँ क्यों खड़े हो?',
    meters: [{ id: 'obsession', label: 'Obsession', value: 85, min: 0, max: 100 }],
  });
  const hindiMaleNar = hindiObsessedMale.beats.find((b) => b.type === 'narration')?.text || '';
  assert.ok(hindiMaleNar.includes('\n\n'), `Expected 2 Hindi male paragraphs: ${hindiMaleNar}`);
  assert.ok(!/(चाहती हो|देखती है|खड़ी होती है|बढ़ाती है|रोक लेती है|बोलने को होती है)/.test(hindiMaleNar), `Female verb leaked on Hindi male lead: ${hindiMaleNar}`);
});

test('35. Narrative Director hooks, banned dialogue ledger, stricter loop rejection, and plot-driving continuity', () => {
  // 1) Token budget gives full creative room for rich multi-paragraph scenes + inventive dialogue
  assert.ok(DEFAULT_RUNTIME_AI_CONFIG.maxOutputTokens >= 1050);

  // 2) Prompt builder injects rotating STORY DIRECTOR HOOK, choicesMade trajectory, and AVOID REPEATING ledger
  const turn3Body = makeSampleBody({
    sceneIndex: 2,
    choicesMade: ['Questioned the hidden key', 'Followed her to the rooftop'],
    excludeTexts: ['Batao kya socha hai tumne aage ke liye?'],
    recentMessages: [
      { role: 'user', userText: 'Wait' },
      {
        role: 'story',
        beats: [
          { type: 'narration', text: 'Isha glances toward the staircase.' },
          { type: 'dialogue', speakerName: 'Isha Kapoor', text: 'Mujhe laga tha tum itni raat ko akela chhod kar chale jaoge.' },
        ],
      },
    ],
  });
  const turn4Body = makeSampleBody({ ...turn3Body, sceneIndex: 3 });

  const p3 = buildStoryPromptParts(turn3Body);
  const p4 = buildStoryPromptParts(turn4Body);
  assert.match(p3.prompt, /STORY DIRECTOR HOOK \(Turn 3\):/);
  assert.match(p4.prompt, /STORY DIRECTOR HOOK \(Turn 4\):/);
  const hook3 = p3.prompt.match(/STORY DIRECTOR HOOK \(Turn 3\): [^\n]+/)?.[0] || '';
  const hook4 = p4.prompt.match(/STORY DIRECTOR HOOK \(Turn 4\): [^\n]+/)?.[0] || '';
  assert.notEqual(hook3, hook4);
  assert.match(p3.prompt, /RECENT CHOICES TAKEN: Questioned the hidden key -> Followed her to the rooftop/);
  assert.match(p3.prompt, /AVOID REPEATING OR PARAPHRASING THESE ALREADY-SAID LINES:/);
  assert.match(p3.prompt, /Mujhe laga tha tum itni raat ko akela chhod kar chale jaoge/);
  assert.match(p3.prompt, /Batao kya socha hai tumne aage ke liye/);
  assert.match(p3.systemInstruction, /DRIVE THE STORY FORWARD/i);

  // 3) Tightened anti-repetition filter catches paraphrased dialogue (~65% overlap) & 6-gram cloning across 5 turns
  const loopBody = makeSampleBody({
    excludeTexts: ['Tumhare phone par abhi jo message aaya woh maine khud dekha hai'],
    recentMessages: [
      {
        role: 'story',
        beats: [
          { type: 'dialogue', speakerName: 'Isha Kapoor', text: 'Jo bhi baat chhupa rahe ho aaj yahan sab saaf bata do mujhe.' },
        ],
      },
    ],
  });
  assert.equal(
    isLowQualityStoryOutput(
      [
        { type: 'narration', text: 'Isha ek kadam aage badh kar tumhe dekhti hai.' },
        { type: 'dialogue', speakerName: 'Isha Kapoor', text: 'Jo bhi baat chhupa rahe ho aaj yahan sab saaf bata do.' },
      ],
      loopBody
    ),
    true
  );
  assert.equal(
    isLowQualityStoryOutput(
      [
        { type: 'narration', text: 'Isha phone side rakh kar muskurati hai.' },
        { type: 'dialogue', speakerName: 'Isha Kapoor', text: 'Tumhare phone par abhi jo message aaya woh maine khud dekha hai—chhupao mat.' },
      ],
      loopBody
    ),
    true
  );
  assert.equal(
    isLowQualityStoryOutput(
      [
        { type: 'narration', text: 'Archive ke bahar kisi ke kadam achanak ruk jaate hain aur batti halki si jhilmilati hai.' },
        { type: 'dialogue', speakerName: 'Isha Kapoor', text: 'Ruko—yeh chaabi us drawer ki nahi hai, yeh kal raat corridor mein mili thi na?' },
      ],
      loopBody
    ),
    false
  );

  // 4) Fallback Story Continuity stays plot-driving with concrete twists & varied scenes across Hinglish/English/Hindi
  const collectedDialogues = new Set<string>();
  const sampleStory = makeSampleBody().story!;
  for (let i = 0; i < 6; i += 1) {
    const turn = generateFallbackStoryTurn({
      story: sampleStory,
      language: 'hinglish',
      currentScene: 'College Library Hallway',
      sceneIndex: 10 + i,
      userMessage: 'Haan',
      excludeTexts: Array.from(collectedDialogues),
      meters: [{ id: 'trust', label: 'Trust', value: 65, min: 0, max: 100 }],
    });
    const dial = turn.beats.find((b) => b.type === 'dialogue')?.text || '';
    assert.ok(dial.length > 25);
    assert.equal(collectedDialogues.has(dial), false, `Duplicate plot dialogue on turn ${i}: ${dial}`);
    collectedDialogues.add(dial);
  }
});


