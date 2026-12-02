import assert from 'node:assert/strict';
import test from 'node:test';
import {
  AiOrchestrator,
  ContinuityUnavailableError,
  UserRateLimitError,
} from '../server/ai/orchestrator.ts';
import { buildStoryPromptParts } from '../server/ai/promptBuilder.ts';
import { classifyProviderError } from '../server/ai/providers.ts';
import {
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







