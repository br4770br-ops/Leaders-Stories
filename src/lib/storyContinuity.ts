import type {
  LanguageCode,
  RelationshipMeterDef,
  StoryBeat,
  StoryCharacter,
} from '../types/story.ts';

export type FallbackSceneCategory =
  | 'dialogue'
  | 'dramatic'
  | 'mystery'
  | 'conflict'
  | 'emotional'
  | 'decision'
  | 'progression'
  | 'interaction'
  | 'transition';

type ConversationalIntent =
  | 'threat'
  | 'apology'
  | 'affection'
  | 'ask_identity'
  | 'ask_wellbeing'
  | 'ask_activity'
  | 'ask_relationship'
  | 'topic_work'
  | 'hangout'
  | 'greeting'
  | 'continue_action'
  | 'agreement'
  | 'refusal'
  | 'question'
  | 'emotional'
  | 'tease'
  | 'conflict'
  | 'mystery'
  | 'decision'
  | 'transition'
  | 'dramatic'
  | 'dialogue';

export interface ContinuityRecentMessage {
  role?: 'user' | 'story';
  userText?: string;
  beats?: { type?: string; speakerName?: string; text?: string }[];
}

export interface ContinuityStoryContext {
  id?: string;
  title?: string;
  tagline?: string;
  about?: string;
  setting?: string;
  primaryCategory?: string;
  tags?: string[];
  isYoursCompanion?: boolean;
  characters?: Pick<
    StoryCharacter,
    'name' | 'gender' | 'role' | 'personality' | 'speakingStyle' | 'relationshipToUser'
  >[];
  initialChoices?: string[];
  possibleEndings?: string[];
}

export interface ContinuityMemoryInput {
  currentScene?: string;
  sceneIndex?: number;
  previousSummary?: string;
  userMessage?: string;
  beats?: StoryBeat[];
  choicesMade?: string[];
  memories?: { summary: string; importance?: number }[];
  meters?: { id: string; label?: string; value: number; min?: number; max?: number }[];
}

export interface FallbackTurnOutput {
  beats: StoryBeat[];
  newCharacters: never[];
  meterChanges: { id: string; delta: number; reason?: string }[];
  newScene: string;
  newMemory: { shouldSave: boolean; summary?: string; importance?: number; charactersInvolved?: string[] };
  storyChoices: string[];
  endingTriggered: string;
  responseSource: 'fallback';
  providerUsed: 'story_fallback';
  modelUsed: string;
  fallbackCategory: FallbackSceneCategory;
}

const TECHNICAL_ERROR_PATTERNS = [
  /free ai daily/i,
  /daily limit/i,
  /daily request quota/i,
  /billing-enabled/i,
  /api[_\s-]?key/i,
  /api quota/i,
  /quota exceeded/i,
  /generaterequestsperday/i,
  /requestsperday/i,
  /resource_exhausted/i,
  /permission_denied/i,
  /internal provider/i,
  /http\s*\d{3}/i,
  /\b(401|403|404|429|500|502|503|504)\b/,
  /stack trace/i,
  /generativelanguage\.googleapis\.com/i,
  /api\.groq\.com/i,
  /api\.cloudflare\.com/i,
];

export const FRIENDLY_STORY_NOTICES = {
  storyModeContinuing:
    'Story mode is continuing while our AI is temporarily unavailable. Your story and choices are saved.',
  savedCanUseChoices:
    'Your story is saved. You can continue using story choices for now.',
  messageSavedWillResume:
    'Your message has been saved. AI replies will resume when a provider becomes available.',
  offlineSaved:
    'Connection interrupted, so your story is saved locally and continuing in Story Mode.',
  aiResumed:
    'Live AI storytelling is back online for your next replies.',
} as const;

export function sanitizeUserFacingStoryNotice(
  raw: unknown,
  fallback: string = FRIENDLY_STORY_NOTICES.messageSavedWillResume
): string {
  let msg = raw instanceof Error ? raw.message : typeof raw === 'string' ? raw : '';
  msg = msg.trim();
  if (!msg) return fallback;

  if (msg.startsWith('{') && msg.endsWith('}')) {
    try {
      const parsed = JSON.parse(msg) as { error?: unknown; message?: unknown };
      if (typeof parsed.error === 'string') msg = parsed.error;
      else if (typeof parsed.message === 'string') msg = parsed.message;
      else return fallback;
    } catch {
      return fallback;
    }
  }

  if (TECHNICAL_ERROR_PATTERNS.some((pattern) => pattern.test(msg))) {
    return fallback;
  }

  const lower = msg.toLowerCase();
  if (lower.includes('offline') || lower.includes('network') || lower.includes('failed to fetch')) {
    return FRIENDLY_STORY_NOTICES.offlineSaved;
  }
  if (lower.includes('timeout') || lower.includes('timed out') || lower.includes('stalled')) {
    return FRIENDLY_STORY_NOTICES.messageSavedWillResume;
  }
  if (lower.includes('rate limit') || lower.includes('busy') || lower.includes('overloaded')) {
    return FRIENDLY_STORY_NOTICES.storyModeContinuing;
  }
  if (lower.includes('account blocked') || lower.includes('maintenance') || lower.includes('verify your email')) {
    return msg.slice(0, 220);
  }
  return msg.slice(0, 220) || fallback;
}

function cleanSnippet(text: string | undefined, maxLen: number): string {
  const cleaned = (text || '').replace(/\s+/g, ' ').trim();
  if (cleaned.length <= maxLen) return cleaned;
  return `${cleaned.slice(0, Math.max(0, maxLen - 1)).trimEnd()}…`;
}

/**
 * Deterministic, zero-cost long-term story memory builder.
 * Preserves current scene, key choices, user tone/promises, and latest character reaction
 * within a compact ~480-character summary so prompts stay lean across long sessions.
 */
export function updateCompactStorySummary(input: ContinuityMemoryInput): string {
  const parts: string[] = [];
  const scene = cleanSnippet(input.currentScene, 90);
  if (scene) {
    parts.push(`Scene ${Math.max(1, (input.sceneIndex || 0) + 1)}: ${scene}`);
  }

  const choices = Array.isArray(input.choicesMade) ? input.choicesMade.slice(-2) : [];
  if (choices.length > 0) {
    parts.push(`Recent choices: ${choices.map((c) => cleanSnippet(c, 55)).join(' -> ')}`);
  }

  const topMemories = Array.isArray(input.memories)
    ? [...input.memories]
        .sort((a, b) => (b.importance || 5) - (a.importance || 5))
        .slice(0, 2)
    : [];
  if (topMemories.length > 0) {
    parts.push(`Key facts: ${topMemories.map((m) => cleanSnippet(m.summary, 70)).join('; ')}`);
  }

  const userMsg = cleanSnippet(input.userMessage, 85);
  if (userMsg) {
    parts.push(`User did/said: "${userMsg}"`);
  }

  const lastDialogue = Array.isArray(input.beats)
    ? [...input.beats].reverse().find((b) => b.type === 'dialogue' && b.text)
    : undefined;
  const lastNarration = Array.isArray(input.beats)
    ? [...input.beats].reverse().find((b) => b.type === 'narration' && b.text)
    : undefined;

  if (lastDialogue) {
    parts.push(
      `${cleanSnippet(lastDialogue.speakerName || 'Lead', 28)} reacted: "${cleanSnippet(lastDialogue.text, 85)}"`
    );
  } else if (lastNarration) {
    parts.push(`Latest event: ${cleanSnippet(lastNarration.text, 85)}`);
  }

  if (parts.length === 0 && input.previousSummary) {
    return cleanSnippet(input.previousSummary, 480);
  }

  const combined = parts.join(' | ');
  if (combined.length <= 480) return combined;
  return cleanSnippet(combined, 480);
}

const NON_CHARACTER_SPEAKERS = new Set(['narrator', 'story', 'user', 'you', '']);

/**
 * Resolves consistent conversation preview fields (`lastMessage`, `lastSpeaker`)
 * across both optimistic UI state (`onLocalTurnSync`) and Firestore persistence.
 * Never leaks "Narrator" as the character speaker when a character dialogue beat exists.
 */
export function resolveConversationPreview(params: {
  role?: 'user' | 'story';
  userText?: string;
  beats?: { type?: string; speakerName?: string; text?: string }[];
  fallbackSpeaker?: string;
  fallbackText?: string;
}): { lastMessage: string; lastSpeaker: string } {
  const { role, userText, beats, fallbackSpeaker, fallbackText } = params;
  const cleanUser = (userText || '').trim();
  if (role === 'user' && cleanUser) {
    return {
      lastMessage: cleanUser.slice(0, 1000),
      lastSpeaker: 'You',
    };
  }

  const cleanFallbackSpeaker = (fallbackSpeaker || '').trim();
  const safeFallbackSpeaker =
    cleanFallbackSpeaker && !NON_CHARACTER_SPEAKERS.has(cleanFallbackSpeaker.toLowerCase())
      ? cleanFallbackSpeaker
      : 'Story';

  const beatList = Array.isArray(beats) ? beats : [];
  const lastDialogue = [...beatList]
    .reverse()
    .find((b) => b?.type === 'dialogue' && typeof b.text === 'string' && b.text.trim().length > 0);
  const lastBeat = [...beatList]
    .reverse()
    .find((b) => typeof b?.text === 'string' && b.text.trim().length > 0);

  if (lastDialogue) {
    const rawSpeaker = (lastDialogue.speakerName || '').trim();
    const validSpeaker =
      rawSpeaker && !NON_CHARACTER_SPEAKERS.has(rawSpeaker.toLowerCase())
        ? rawSpeaker
        : safeFallbackSpeaker;
    return {
      lastMessage: (lastDialogue.text || fallbackText || '').trim().slice(0, 1000),
      lastSpeaker: validSpeaker.slice(0, 100),
    };
  }

  const rawLastSpeaker = (lastBeat?.speakerName || '').trim();
  const validSpeaker =
    rawLastSpeaker && !NON_CHARACTER_SPEAKERS.has(rawLastSpeaker.toLowerCase())
      ? rawLastSpeaker
      : safeFallbackSpeaker;

  return {
    lastMessage: (lastBeat?.text || fallbackText || '').trim().slice(0, 1000),
    lastSpeaker: validSpeaker.slice(0, 100),
  };
}

/**
 * Reconstructs compact storySummary strictly from a message slice (e.g. during
 * regenerate, undo/rewind, or legacy session hydration) so rejected or undone
 * turns can never bleed back into AI prompts.
 */
export function rebuildCompactStorySummaryFromMessages(params: {
  messages: (ContinuityRecentMessage & { sceneSummary?: string })[];
  currentScene?: string;
  sceneIndex?: number;
  choicesMade?: string[];
  memories?: { summary: string; importance?: number }[];
  meters?: { id: string; label?: string; value: number; min?: number; max?: number }[];
}): string {
  const cleanMsgs = (params.messages || []).filter((m) => {
    if (m.role === 'user') return Boolean(m.userText && m.userText.trim());
    return (
      Array.isArray(m.beats) &&
      m.beats.some((b) => typeof b?.text === 'string' && b.text.trim() && b.text.trim() !== '...')
    );
  });

  if (cleanMsgs.length <= 1) {
    return '';
  }

  const lastMsg = cleanMsgs[cleanMsgs.length - 1];
  const lastStoryIdx = cleanMsgs.reduce((acc, m, idx) => (m.role === 'story' ? idx : acc), -1);
  const lastStory = lastStoryIdx >= 0 ? cleanMsgs[lastStoryIdx] : undefined;
  const userBeforeLastStory =
    lastStoryIdx > 0 && cleanMsgs[lastStoryIdx - 1]?.role === 'user'
      ? cleanMsgs[lastStoryIdx - 1]
      : undefined;

  const userMessage =
    lastMsg.role === 'user' ? lastMsg.userText : userBeforeLastStory?.userText;

  const normalizedBeats = Array.isArray(lastStory?.beats)
    ? lastStory.beats
        .filter((b) => typeof b?.text === 'string' && b.text.trim().length > 0)
        .map((b) => ({
          type: (b.type === 'narration' ? 'narration' : 'dialogue') as 'narration' | 'dialogue',
          ...(b.speakerName ? { speakerName: b.speakerName } : {}),
          text: (b.text || '').trim(),
        }))
    : undefined;

  return updateCompactStorySummary({
    currentScene: params.currentScene || lastStory?.sceneSummary,
    sceneIndex: params.sceneIndex ?? Math.max(0, cleanMsgs.filter((m) => m.role === 'story').length - 1),
    userMessage,
    beats: normalizedBeats,
    choicesMade: params.choicesMade,
    memories: params.memories,
    meters: params.meters,
  });
}

type ExtendedIntent =
  | ConversationalIntent
  | 'ask_desire'
  | 'ask_food_sleep'
  | 'ask_time_plan'
  | 'praise_compliment'
  | 'sad_comfort'
  | 'secret_promise'
  | 'bye_pause';

const STOPWORDS = new Set([
  'the', 'is', 'are', 'was', 'were', 'am', 'be', 'been', 'a', 'an', 'and', 'or', 'but', 'if',
  'to', 'of', 'in', 'on', 'at', 'for', 'with', 'about', 'from', 'by', 'it', 'this', 'that',
  'you', 'your', 'yours', 'me', 'my', 'mine', 'we', 'our', 'they', 'their', 'he', 'she', 'him', 'her',
  'what', 'why', 'how', 'when', 'where', 'who', 'which', 'will', 'would', 'can', 'could', 'should',
  'do', 'did', 'does', 'have', 'has', 'had', 'not', 'no', 'yes', 'ok', 'okay', 'haan', 'han', 'ha',
  'nahi', 'na', 'main', 'mai', 'hum', 'tum', 'tumhe', 'tumhara', 'tumhari', 'aap', 'apna', 'apni',
  'kya', 'kyu', 'kyun', 'kyon', 'kaise', 'kaisi', 'kaisa', 'kab', 'kahan', 'kidhar', 'kaun', 'kon',
  'hai', 'hain', 'ho', 'hun', 'hoon', 'tha', 'thi', 'the', 'raha', 'rahi', 'rahe', 'kar', 'karo',
  'karna', 'karni', 'bhi', 'toh', 'to', 'hi', 'se', 'ko', 'ka', 'ki', 'ke', 'mein', 'me', 'par', 'pe',
  'ab', 'abhi', 'bas', 'aur', 'ya', 'ek', 'kuch', 'sab', 'bahut', 'thoda', 'zyada', 'batao', 'bata',
  'bolo', 'bol', 'suno', 'chlo', 'chalo', 'chal', 'please', 'pls', 'just', 'like', 'know', 'want',
  'क्या', 'क्यों', 'कब', 'कैसे', 'कहाँ', 'कौन', 'तुम', 'मैं', 'हम', 'है', 'हैं', 'हो', 'हूँ', 'था', 'थी', 'और', 'पर', 'को', 'से', 'में', 'का', 'की', 'के', 'बताओ', 'बोलो', 'चलो', 'हाँ', 'नहीं',
]);

function extractFocusKeyword(userMessage: string): string {
  const cleaned = userMessage
    .replace(/[^\p{L}\p{N}\s]/gu, ' ')
    .split(/\s+/)
    .map((w) => w.trim())
    .filter((w) => w.length >= 3 && !STOPWORDS.has(w.toLowerCase()));
  if (cleaned.length === 0) return '';
  // Prefer the longest meaningful word
  const ranked = [...cleaned].sort((a, b) => b.length - a.length);
  return ranked[0].slice(0, 26);
}

function detectQuestionFocus(msgLower: string): 'who' | 'where' | 'when' | 'why' | 'how' | 'what' | null {
  if (/(\b(?:kaun|kon|who|kisne|kisko)\b|कौन|किसने)/i.test(msgLower)) return 'who';
  if (/(\b(?:kahan|kaha|kidhar|where)\b|कहाँ|किधर)/i.test(msgLower)) return 'where';
  if (/(\b(?:kab|kitne\s*baje|when|what\s*time)\b|कब|कितने\s*बजे)/i.test(msgLower)) return 'when';
  if (/(\b(?:kyu|kyun|kyon|why)\b|क्यों|किसलिए)/i.test(msgLower)) return 'why';
  if (/(\b(?:kaise|kaisa|kaisi|how)\b|कैसे|कैसा|कैसी)/i.test(msgLower)) return 'how';
  if (/\?/.test(msgLower) || /(\b(?:kya|what|batao|bata|explain)\b|क्या|बताओ)/i.test(msgLower)) return 'what';
  return null;
}

function stripDoubleQuotes(text: string): string {
  return text.replace(/["“”]/g, '').replace(/\s+/g, ' ').trim();
}

function classifyConversationalIntent(params: {
  story: ContinuityStoryContext;
  userMessage?: string;
  mode?: 'reply' | 'continue' | 'regenerate';
  sceneIndex?: number;
}): { category: FallbackSceneCategory; intent: ExtendedIntent } {
  const { story, userMessage = '', mode = 'reply', sceneIndex = 0 } = params;
  const msg = userMessage.trim().toLowerCase();
  const genreBlob = `${story.primaryCategory || ''} ${(story.tags || []).join(' ')}`.toLowerCase();

  if (mode === 'continue') {
    const category = sceneIndex % 3 === 2 ? 'transition' : 'progression';
    return { category, intent: category === 'transition' ? 'transition' : 'continue_action' };
  }

  // 1. Physical threats / violence / direct intimidation
  if (
    /(\b(?:marunga|maarunga|maroonga|marungi|maarungi|mar\s*dunga|maar\s*dunga|marna|maarna|maro|peet|peetunga|pitai|thappad|chanta|ghusa|goli|dhamki|kill|murder|slap|punch|beat|hurt|attack|destroy|strangle|stab)\b|मारूंगा|मारूँगा|मार\s*दूँगा|थप्पड़|पीटू|धमकी|जान\s*से|🔪|🔫|👊)/i.test(
      msg
    )
  ) {
    return { category: 'conflict', intent: 'threat' };
  }

  // 2. Hostility / argument / insults
  if (
    /(\b(?:fight|shut\s*up|hate|leave|dare|warning|stop|threat|angry|gussa|challenge|lie|jhooth|jhoot|betray|dafa|nikal|bhag|bhaag|bakwas|tameez|badtameez|bewakoof|pagal|ghatiya|kamina|kamine|harami|saale|idiot|stupid|fool|nonsense|chup|nafrat|jhagda|rude)\b|गुस्सा|नफरत|चुप|बकवास|निकल|दफा|🤬|😡)/i.test(
      msg
    )
  ) {
    return { category: 'conflict', intent: 'conflict' };
  }

  // 3. Personal questions about the character
  if (
    /(\b(?:kaun\s*ho|kon\s*ho|who\s*are\s*you|tumhara\s*naam|apna\s*naam|naam\s*kya|your\s*name|apne\s*baare|tell\s*me\s*about\s*you)\b|तुम्हारा\s*नाम|कौन\s*हो)/i.test(
      msg
    )
  ) {
    return { category: story.isYoursCompanion ? 'interaction' : 'dialogue', intent: 'ask_identity' };
  }

  if (
    /(\b(?:kaise\s*ho|kaisi\s*ho|kya\s*haal|how\s*are\s*you|sab\s*theek|theek\s*ho|thik\s*ho|kya\s*chal\s*raha|what'?s\s*up|whats\s*up|aur\s*sunao)\b|कैसे\s*हो|कैसी\s*हो|क्या\s*हाल)/i.test(
      msg
    )
  ) {
    return { category: story.isYoursCompanion ? 'interaction' : 'dialogue', intent: 'ask_wellbeing' };
  }

  if (
    /(\b(?:kya\s*kar\s*rah|kahan\s*ho|kahan\s*hai|kidhar\s*ho|what\s*are\s*you\s*doing|where\s*are\s*you|kahan\s*ja\s*rah)\b|क्या\s*कर\s*रह|कहाँ\s*हो)/i.test(
      msg
    )
  ) {
    return { category: story.isYoursCompanion ? 'interaction' : 'dialogue', intent: 'ask_activity' };
  }

  if (
    /(\b(?:kya\s*chaht[ie]|kya\s*chaht[ae]\s*ho|what\s*do\s*you\s*want|tumhari\s*khwahish|tumhe\s*kya\s*chahiye|dil\s*mein\s*kya|mann\s*mein\s*kya|kya\s*expect|your\s*wish|want\s*from\s*me)\b|क्या\s*चाहत[ीे]|क्या\s*चाहिए|दिल\s*में\s*क्या|मन\s*में\s*क्या)/i.test(
      msg
    )
  ) {
    return { category: 'emotional', intent: 'ask_desire' };
  }

  if (
    /(\b(?:naraz|naraaz|gussa\s*kyu|gussa\s*kyun|mujhse\s*(?:kyu|kyun|kya)|pasand\s*kart|like\s*me|hate\s*me|trust\s*me|bharosa|hum\s*dono|feelings|why\s*do\s*you\s*hate|are\s*you\s*angry|bura\s*laga)\b|नाराज़|भरोसा|पसंद)/i.test(
      msg
    )
  ) {
    return { category: 'emotional', intent: 'ask_relationship' };
  }

  // 4. Apology vs Affection / Comfort / Praise
  if (/(\b(?:sorry|maaf|maafi|galti|forgive)\b|माफ़|माफी|गलती)/i.test(msg)) {
    return { category: 'emotional', intent: 'apology' };
  }

  if (
    /(\b(?:love|pyar|pyaar|ishq|mohabbat|miss\s*you|yaad|dil|heart|hug|gale|care|parwah|khayal|jaan|baby|darling|shadi|shaadi|kiss|chumma|lips|hoth|hothon|cuddle|embrace|baahon|baaho|seene|seena|lipat|chhu|touch|kareeb|qareeb|paas\s*aao|pass\s*aao|hold\s*me|tight|intimate|romance|romantic|bedroom|pillow|goad|mere\s*room|room\s*me(?:in)?\s*(?:so|aao|aa|ruko)|saath\s*so|bed\s*pe)\b|प्यार|इश्क़|दिल|याद|किस|चूम|होंठ|बाँहों|बाहों|क़रीब|करीब|पास\s*आओ|❤️|😘|🥺|💔)/i.test(
      msg
    )
  ) {
    return { category: 'emotional', intent: 'affection' };
  }

  if (/(\b(?:cry|rona|hurt|dard|alone|akela|akelapan|sad|dukhi|tension|stress|pareshan|upset|broken|scared|dar)\b|दुखी|परेशान|अकेला|😭)/i.test(msg)) {
    return { category: 'emotional', intent: 'sad_comfort' };
  }

  if (/(\b(?:promise|vaada|waada|kasam|confess)\b|वादा|कसम)/i.test(msg)) {
    return { category: 'emotional', intent: 'secret_promise' };
  }

  // 5. Mystery / secret / investigation
  if (/(\b(?:secret|hidden|truth|clue|raaz|sach|investigate|phone|letter|key|why\s*did|proof|saboot)\b|राज़|सच|सबूत)/i.test(msg)) {
    return { category: 'mystery', intent: 'mystery' };
  }

  // 6. Decision / deal / choice / planning
  if (/(\b(?:choose|decide|plan|deal|offer|sign|option|kya\s*karu|kya\s*karein|shart|term|next\s*step)\b|फैसला|योजना)/i.test(msg)) {
    return { category: 'decision', intent: 'decision' };
  }

  // 7. Food / Sleep / Daily routine
  if (/(\b(?:khana|khaya|khayi|bhook|hungry|breakfast|lunch|dinner|neend|sleep|soye|soyi|thak|tired|rest|paani|water)\b|खाना|भूख|नींद|थक)/i.test(msg)) {
    return { category: 'interaction', intent: 'ask_food_sleep' };
  }

  // 8. Praise / Compliment
  if (/(\b(?:achh[aei]|good|nice|great|sweet|smart|intelligent|cool|amazing|best|proud|shabash|kamaal|talented|lovely|pyari|pyara)\b|अच्छी|अच्छा|कमाल|शाबाश)/i.test(msg)) {
    return { category: 'interaction', intent: 'praise_compliment' };
  }

  // 9. Work / Study / Project / Notes / College topic
  if (
    /(\b(?:project|assignment|notes|file|exam|padhai|study|kaam|class|teacher|professor|ma'?am|sir|homework|report|submit|presentation|topic|book|library)\b|प्रोजेक्ट|पढ़ाई|नोट्स|काम)/i.test(
      msg
    )
  ) {
    return { category: story.isYoursCompanion ? 'interaction' : 'dialogue', intent: 'topic_work' };
  }

  // 10. Chai / Coffee / Hangout
  if (
    /(\b(?:chai|coffee|khane|khayeg|canteen|cafe|peene|drink|eat|treat|samosa|pizza|ice\s*cream|walk|movie|ghoom)\b|चाय|कॉफी|कैंटीन)/i.test(
      msg
    )
  ) {
    return { category: 'interaction', intent: 'hangout' };
  }

  // 11. Goodbye / Pause
  if (/\b(bye|goodbye|ja\s*raha|ja\s*rahi|chalta\s*hoon|chalti\s*hoon|good\s*night|kal\s*milte|see\s*you|alvida)\b/i.test(msg)) {
    return { category: 'transition', intent: 'bye_pause' };
  }

  // 12. Time / Schedule / Plan
  if (/(\b(?:kab|kitne\s*baje|kal|aaj\s*shaam|tonight|today|tomorrow|timing|schedule)\b|कब|आज|कल)/i.test(msg)) {
    return { category: 'progression', intent: 'ask_time_plan' };
  }

  // 13. Explicit movement / scene transition
  if (
    /(\b(?:enter|door|outside|room|campus|office|night|car|hall|garden|park|ghar|bahar|terrace|balcony|hostel|corridor)\b|बाहर|घर|कमरे)/i.test(
      msg
    )
  ) {
    return { category: 'transition', intent: 'transition' };
  }

  // 14. Greeting
  if (
    /^(hi|hey|hello|helo|hii+|salam|assalam|walaikum|namaste|good\s*morning|good\s*evening|good\s*afternoon)\b/i.test(
      msg
    ) ||
    /^(नमस्ते|सलाम|हलो)/i.test(msg)
  ) {
    return { category: story.isYoursCompanion ? 'interaction' : 'dialogue', intent: 'greeting' };
  }

  // 15. Continue / Move forward ("chlo", "chalo", "let's go")
  if (
    /^(chlo|chalo|chal|chalen|chalein|aage|aage\s*chalo|aage\s*badho|let's\s*go|lets\s*go|come\s*on|start|shuru|next|continue)\b/i.test(
      msg
    ) ||
    /\b(chlo|chalo|let's\s*go|lets\s*go|aage\s*badho)\b/i.test(msg)
  ) {
    return { category: story.isYoursCompanion ? 'interaction' : 'progression', intent: 'continue_action' };
  }

  // 16. Tease / Flirt / Laughter
  if (
    /(smile|muskura|cute|beautiful|sundar|pretty|handsome|blush|wink|tease|mazaak|mazak|laugh|hanso|haha+|hehe+|lol|😂|🤣|😉|😎)/i.test(
      msg
    )
  ) {
    return { category: story.isYoursCompanion ? 'interaction' : 'dialogue', intent: 'tease' };
  }

  // 17. Questions anywhere in the message
  if (
    /\?/.test(msg) ||
    /\b(?:kya|kyu|kyun|kyon|kab|kaise|kahan|kidhar|kaun|kisne|kisko|batao|bata|bolo|suno|what|why|how|when|where|who|tell\s*me|explain)\b/i.test(
      msg
    ) ||
    /(क्या|क्यों|कब|कैसे|कहाँ|कौन|बताओ)/i.test(msg)
  ) {
    return { category: story.isYoursCompanion ? 'interaction' : 'dialogue', intent: 'question' };
  }

  // 18. Agreement / Short acknowledgment
  if (
    /^(haan|ha|han|yes|yep|yeah|ok|okay|okk|k|kk|theek|thik|theek\s*hai|thik\s*hai|sahi|done|sure|fine|bilkul|hmm+|hm+|accha|acha|ji|हाँ|जी|ठीक)\b/i.test(
      msg
    )
  ) {
    return { category: story.isYoursCompanion ? 'interaction' : 'dialogue', intent: 'agreement' };
  }

  // 19. Refusal / Wait / Stop
  if (/^(nahi|na|no|nope|never|mat|mana|stay|ruko|wait|ruk|नहीं|रुको)\b/i.test(msg)) {
    return { category: story.isYoursCompanion ? 'interaction' : 'dialogue', intent: 'refusal' };
  }

  if (story.isYoursCompanion) {
    return { category: 'interaction', intent: 'dialogue' };
  }

  if (/(dramatic|shock|reveal|confess|everyone|crowd)/i.test(msg) || /thriller|drama|mafia/.test(genreBlob)) {
    return {
      category: sceneIndex % 2 === 0 ? 'dramatic' : 'dialogue',
      intent: sceneIndex % 2 === 0 ? 'dramatic' : 'dialogue',
    };
  }
  if (/mystery|crime|horror|supernatural/.test(genreBlob)) {
    return { category: 'mystery', intent: 'mystery' };
  }
  return { category: 'dialogue', intent: 'dialogue' };
}

function pickMeterAdjustment(
  meters: { id: string; label?: string; value: number; min?: number; max?: number }[],
  category: FallbackSceneCategory,
  intent: ExtendedIntent,
  userMessage: string
): { id: string; delta: number; reason?: string }[] {
  if (!Array.isArray(meters) || meters.length === 0) return [];
  const lower = userMessage.toLowerCase();
  const isHostile =
    intent === 'threat' ||
    intent === 'conflict' ||
    category === 'conflict' ||
    /(hate|shut up|stupid|lie|leave|threat|idiot|gussa|ignore|dafa|marunga|maarunga)/i.test(lower);
  const positiveCue =
    intent === 'apology' ||
    intent === 'affection' ||
    intent === 'hangout' ||
    intent === 'praise_compliment' ||
    intent === 'sad_comfort' ||
    /(sorry|thank|please|trust|love|pyaar|pyar|help|care|smile|promise|protect|respect|chlo|chalo|haan|ok|salam|namaste)/i.test(
      lower
    );

  const changes: { id: string; delta: number; reason?: string }[] = [];
  for (const m of meters.slice(0, 2)) {
    const idLower = m.id.toLowerCase();
    let delta = 1;
    if (idLower.includes('hate') || idLower.includes('fear') || idLower.includes('jealous') || idLower.includes('tension')) {
      delta = intent === 'threat' ? 6 : isHostile ? 4 : positiveCue || category === 'emotional' ? -3 : 0;
    } else {
      delta = intent === 'threat' ? -5 : isHostile ? -3 : positiveCue || category === 'emotional' || category === 'interaction' ? 3 : 1;
    }
    if (delta !== 0) {
      changes.push({ id: m.id, delta, reason: `Story mode (${intent})` });
    }
  }
  return changes;
}

interface FallbackTemplate {
  narration: string;
  dialogue: string;
  secondDialogue?: string;
  nextScene?: string;
}

function normalizeForMatch(text: string): string {
  return text
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s]/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function extractRecentUsedTexts(recentMessages?: ContinuityRecentMessage[]): Set<string> {
  const used = new Set<string>();
  if (!Array.isArray(recentMessages)) return used;

  for (const msg of recentMessages.slice(-30)) {
    if (Array.isArray(msg.beats)) {
      for (const beat of msg.beats) {
        if (beat?.text) {
          const norm = normalizeForMatch(beat.text);
          if (norm) used.add(norm);
        }
      }
    }
  }
  return used;
}

const OVERLAP_STOPWORDS = new Set([
  'the', 'and', 'for', 'with', 'that', 'this', 'you', 'your', 'are', 'but', 'not', 'from', 'into', 'just',
  'hai', 'hain', 'mein', 'aur', 'par', 'taraf', 'liye', 'saath', 'bhi', 'nahi', 'kuch', 'yeh', 'woh', 'tum',
  'tumhe', 'tumhari', 'tumhare', 'hum', 'ek', 'kar', 'ke', 'ki', 'ka', 'se', 'ko', 'pal', 'baat', 'raha', 'rahi',
  'हैं', 'में', 'और', 'पर', 'तरफ़', 'लिए', 'साथ', 'भी', 'नहीं', 'कुछ', 'यह', 'वह', 'तुम', 'तुम्हें', 'तुम्हारी', 'तुम्हारे', 'एक', 'कर', 'रहा', 'रही',
]);

function hasStrongOverlap(candidateText: string, usedTexts: Set<string>): boolean {
  const norm = normalizeForMatch(candidateText);
  if (!norm) return false;
  if (usedTexts.has(norm)) return true;

  const candTokens = new Set(norm.split(' ').filter((w) => w.length > 2 && !OVERLAP_STOPWORDS.has(w)));
  if (candTokens.size < 4) return false;

  for (const prev of usedTexts) {
    const prevTokens = prev.split(' ').filter((w) => w.length > 2 && !OVERLAP_STOPWORDS.has(w));
    if (prevTokens.length < 4) continue;
    let matches = 0;
    for (const tok of prevTokens) {
      if (candTokens.has(tok)) matches += 1;
    }
    const unionSize = candTokens.size + prevTokens.length - matches;
    const jaccard = unionSize > 0 ? matches / unionSize : 0;
    const maxRatio = matches / Math.max(candTokens.size, prevTokens.length);
    if ((jaccard >= 0.6 || maxRatio >= 0.7) && matches >= 5) {
      return true;
    }
  }
  return false;
}

function hashSeed(str: string): number {
  let h = 0;
  for (let i = 0; i < str.length; i += 1) {
    h = (h * 31 + str.charCodeAt(i)) >>> 0;
  }
  return h;
}

function pickFirstFreshTemplate(
  candidates: FallbackTemplate[],
  usedTexts: Set<string>,
  seedIndex: number
): FallbackTemplate | null {
  if (candidates.length === 0) return null;
  for (let offset = 0; offset < candidates.length; offset += 1) {
    const idx = (seedIndex + offset) % candidates.length;
    const cand = candidates[idx];
    if (!hasStrongOverlap(cand.narration, usedTexts) && !hasStrongOverlap(cand.dialogue, usedTexts)) {
      return cand;
    }
  }
  return null;
}

interface SynthContext {
  language: LanguageCode;
  leadName: string;
  leadFirst: string;
  secondFirst: string;
  isMaleLead: boolean;
  roleShort: string;
  safeScene: string;
  baseScene: string;
  intent: ExtendedIntent;
  category: FallbackSceneCategory;
  hasWarmTrust: boolean;
  hasHighRomance: boolean;
  focusKeyword: string;
  questionFocus: 'who' | 'where' | 'when' | 'why' | 'how' | 'what' | null;
  memoryHook: string;
  seedIndex: number;
  sceneIndex: number;
  recentStoryCount: number;
}

function synthesizeUniqueFallbackTemplate(
  ctx: SynthContext,
  overflowPool: FallbackTemplate[],
  usedTexts: Set<string>
): FallbackTemplate {
  // First check overflow pool if any untouched curated template fits same tone band
  const freshOverflow = pickFirstFreshTemplate(overflowPool, usedTexts, ctx.seedIndex);
  if (freshOverflow) {
    return freshOverflow;
  }

  const {
    language,
    leadName,
    leadFirst,
    secondFirst,
    isMaleLead,
    roleShort,
    safeScene,
    baseScene,
    intent,
    category,
    hasWarmTrust,
    hasHighRomance,
    focusKeyword,
    questionFocus,
    memoryHook,
    seedIndex,
    sceneIndex,
    recentStoryCount,
  } = ctx;

  const isSevere = intent === 'threat' || intent === 'conflict';
  const stepNum = Math.max(1, sceneIndex + recentStoryCount + 1);

  if (language === 'hindi') {
    const v = isMaleLead
      ? {
          looks: 'देखता है',
          pauses: 'रुकता है',
          moves: 'आगे बढ़ता है',
          turns: 'मुड़ता है',
          speaks: 'बोलता है',
          his: 'उसकी',
          deti: 'देता',
          parkhti: 'परखता',
          khadi: 'खड़ा',
          hoti: 'होता',
          padhti: 'पढ़ता',
          tolti: 'तौलता',
          hatti: 'हटता',
          rahi: 'रहा',
          chahti: 'चाहता',
          leti: 'लेता',
          sakti: 'सकता',
          karti: 'करता',
          banati: 'बनाता',
          hichkichati: 'हिचकिचाता',
        }
      : {
          looks: 'देखती है',
          pauses: 'रुकती है',
          moves: 'आगे बढ़ती है',
          turns: 'मुड़ती है',
          speaks: 'बोलती है',
          his: 'उसकी',
          deti: 'देती',
          parkhti: 'परखती',
          khadi: 'खड़ी',
          hoti: 'होती',
          padhti: 'पढ़ती',
          tolti: 'तौलती',
          hatti: 'हटती',
          rahi: 'रही',
          chahti: 'चाहती',
          leti: 'लेती',
          sakti: 'सकती',
          karti: 'करती',
          banati: 'बनाती',
          hichkichati: 'हिचकिचाती',
        };

    const openers = [
      `${baseScene} के शांत कोने में ${leadName} थोड़ा पास आकर सीधे तुम्हारी तरफ़ ${v.looks}।`,
      `पल भर की ख़ामोशी के बीच ${leadFirst} अपनी नज़रें झुकाकर फिर शांत भाव से ${v.turns}।`,
      `आस-पास की हल्की चहल-पहल के बीच ${leadName} अपना ध्यान पूरी तरह तुम्हारी बात पर टिका ${v.deti} है।`,
      `${safeScene} की धीमी रोशनी में ${leadFirst} के चेहरे का भाव थोड़ा और नरम सा हो जाता है।`,
      `${leadName} अपने नोट्स सँभालते हुए कुछ सेकंड रुक कर बात को मन में ${v.tolti} है।`,
      `हवा के हल्के झोंके के साथ ${leadFirst} सँभलकर ${v.khadi} ${v.hoti} है और गहरी साँस ${v.leti} है।`,
      `${baseScene} के दरवाज़े की तरफ़ एक निगाह डालकर ${leadName} फिर तुमसे मुखातिब ${v.hoti} है।`,
      `समय जैसे एक पल को थम जाता है जब ${leadFirst} सीधे तुम्हारे चेहरे के भाव ${v.padhti} है।`,
      `${leadName} बिना किसी हड़बड़ी के सोचकर अपनी बात कहने का मन ${v.banati} है—${leadFirst} अपनी आवाज़ धीमी ${v.karti} है।`,
      `${safeScene} में कदमों की आहट हल्की पड़ती है और ${leadFirst} पूरी गंभीरता से आगे ${v.moves}।`,
      `${baseScene} के कोने में कुछ देर रुककर ${leadFirst} फिर से तुम्हारी तरफ़ ${v.looks}।`,
    ];

    const middles = isSevere
      ? [
          `उसकी आवाज़ में साफ़ चेतावनी झलकती है।`,
          `तनाव के बावजूद वह अपनी जगह से एक इंच भी पीछे नहीं ${v.hatti}।`,
          `आस-पास मौजूद लोग भी एक पल को ठिठक जाते हैं।`,
          `उसके चेहरे की सख़्ती बता रही है कि अब मज़ाक़ की गुंजाइश नहीं।`,
          `दोनों के बीच का सन्नाटा अब भारी महसूस होने लगा है।`,
        ]
      : [
          memoryHook ? `पुरानी बात (${memoryHook}) अभी भी दोनों के बीच कहीं मौजूद है।` : `दोनों के बीच अनकही बातें अब धीरे-धीरे साफ़ होने लगी हैं।`,
          secondFirst ? `पास खड़े ${secondFirst} की मौजूदगी से बातचीत में नया मोड़ जुड़ता है।` : `उसके लहजे में पहले से ज़्यादा अपनापन नज़र आता है।`,
          hasWarmTrust ? `आँखों में पहले जैसा संकोच अब गहरे भरोसे में बदलता दिखता है।` : `हर शब्द में एक सधी हुई ईमानदारी बनी हुई है।`,
          `माहौल में एक अजीब सा सुकून और सच्चाई महसूस हो रही है।`,
          `लगता है आज की यह बातचीत दिल के बहुत क़रीब जाने वाली है।`,
          `वह तुम्हारी बात बेहद ध्यान और नर्मी से सुन ${v.rahi} है।`,
          `पल भर को दोनों के बीच सब कुछ थम सा जाता है।`,
        ];

    const topicPrefix = focusKeyword
      ? `अरे, ${focusKeyword} को लेकर—`
      : questionFocus === 'where'
      ? `यहाँ ${baseScene} में ही सही लगता है—`
      : questionFocus === 'when'
      ? `सही वक़्त पर सब अपने आप ठीक हो जाता है—`
      : questionFocus === 'who'
      ? `${leadFirst} ख़ुद तुम्हारे सामने ${v.khadi} है, फिर कैसा संकोच—`
      : questionFocus === 'why'
      ? `इसकी वजह उतनी सीधी नहीं जितनी लगती है—`
      : '';

    const replies = isSevere
      ? [
          `${topicPrefix}आवाज़ नीची रखो और सीधे मुद्दे पर बात करो।`,
          `धमकी या गुस्से से न तो पहले कोई हल निकला था, न आज निकलेगा।`,
          `अगर बात बिगाड़नी नहीं है, तो एक पल शांत रहकर मेरी बात सुनो।`,
          `हद पार करने की ज़रूरत नहीं—साफ़ बोलो तुम्हारी असल शिकायत क्या है।`,
          `ग़ुस्सा दिखाकर तुम सच से ध्यान नहीं भटका सकते।`,
          `चुप रहने या धमकाने के बजाय साफ़ शब्दों में जवाब दो।`,
        ]
      : hasHighRomance
      ? [
          `${topicPrefix}सच कहूँ तो अब बस इतना ${v.chahti} हूँ कि तुम बिना किसी झिझक के मेरे क़रीब रहो।`,
          `${topicPrefix}जब तुम इतनी अपनायत से बात करते हो न, तो सारा तनाव पल भर में गायब हो जाता है।`,
          `${topicPrefix}दिल की बात सुनोगे? बस तुम्हारे साथ यह पल चैन से जीना ${v.chahti} हूँ।`,
          `${topicPrefix}तुम्हारे सामने अब किसी बनावट की ज़रूरत महसूस ही नहीं होती मुझे।`,
          `${topicPrefix}इतनी दूर आने के बाद अब तुमसे कुछ भी छिपाने का मन नहीं करता।`,
          `${topicPrefix}बस यही ${v.chahti} हूँ कि जैसे आज पास हो, वैसे ही हमेशा साथ रहो।`,
          `${topicPrefix}तुम्हारी आँखों में देखकर लगता है जैसे हर अनकहा सवाल ख़ुद ही सुलझ गया हो।`,
          `${topicPrefix}तुम मुस्कुरा कर पूछते हो न, तो कुछ भी छुपाना नामुमकिन सा लगता है।`,
          `${topicPrefix}आज सच में दिल बहुत हल्का लग रहा है... बस तुम्हारी वजह से।`,
        ]
      : hasWarmTrust
      ? [
          `${topicPrefix}अब कम से कम मैं तुम पर पहले से ज़्यादा भरोसा कर पा ${v.rahi} हूँ।`,
          `${topicPrefix}जब तुम इतनी सादगी से बात रखते हो, तो सुनने का मन ख़ुद करता है।`,
          `${topicPrefix}चलो इस बार बिना किसी शक के एक साथ आगे बढ़ते हैं।`,
          `${topicPrefix}मुझे लगा नहीं था तुम मेरी बात को इतनी गहराई से समझोगे।`,
          `${topicPrefix}जो बात अधूरी छूट गई थी, आज उसे यहीं दिल से साफ़ कर लेना बेहतर है।`,
          `${topicPrefix}मैं ${v.chahti} हूँ हम दोनों एक ही तरफ़ खड़े होकर इसे सँभालें।`,
          `${topicPrefix}इतनी देर बाद ही सही, पर बात अब सही दिशा में जा रही है।`,
          `${topicPrefix}तुम्हारे साथ होने से इस उलझन का बोझ थोड़ा हल्का लगता है।`,
          `${topicPrefix}आज पहली बार लग रहा है कि हम दोनों बिना झिझक बात कर सकते हैं।`,
        ]
      : [
          `${topicPrefix}बातें घुमाने से ज़्यादा बेहतर है कि तुम सीधे अपने इरादे बताओ।`,
          `${topicPrefix}${roleShort} होने के नाते मैं हर फ़ैसला सोच-समझकर ही ${v.leti} हूँ।`,
          `${topicPrefix}अधूरी बात पर भरोसा करके मैं कोई जोखिम नहीं उठा ${v.sakti}।`,
          `${topicPrefix}तुम्हारा लहजा सुनकर लगता है तुम अभी भी कोई हिस्सा छिपा रहे हो।`,
          `${topicPrefix}बात साफ़ रखो, तभी आगे साथ बढ़ना मुमकिन होगा।`,
          `${topicPrefix}मैं सुन तो ${v.rahi} हूँ, पर यक़ीन दिलाना अभी भी बाकी है।`,
          `${topicPrefix}फ़ैसला लेने से पहले मैं हर पहलू को समझ लेना ${v.chahti} हूँ।`,
          `${topicPrefix}जल्दबाज़ी से ज़्यादा ज़रूरी है कि हमारी दिशा साफ़ रहे।`,
          `${topicPrefix}सिर्फ़ शब्दों से नहीं, तुम्हारे अगले कदम से असली फ़र्क़ पड़ेगा।`,
        ];

    const closings = hasHighRomance
      ? [
          `बस ऐसे ही पास रहना, कुछ और नहीं चाहिए।`,
          `अरे, इतना सोचो मत... थोड़ा मुस्कुरा भी दो।`,
          `अब बताओ, तुम्हारे दिल में क्या चल रहा है?`,
          `सच कहूँ तो ये ख़ामोशी भी बड़ी प्यारी लग रही है।`,
          `जब तुम ऐसे देखते हो न, तो कुछ बोलने की ज़रूरत ही नहीं बचती...`,
          `क्या वाक़ई तुम भी यही महसूस कर रहे हो?`,
          `आज कोई दीवार मत रखना अपने बीच।`,
          `तुम्हारा हाथ थाम कर थोड़ा और वक़्त यहीं रुकने का मन है।`,
        ]
      : [
          `चलो देखते हैं, आगे क्या होता है...`,
          `बाक़ी तुम ख़ुद समझदार हो, इस बार कुछ अधूरा मत छोड़ना।`,
          `क्या तुम सच में इसके लिए तैयार हो?`,
          `मैं यहीं हूँ, आराम से बोलो।`,
          `थोड़ा और करीब आकर अपनी असली बात रखो।`,
          `चलो इसे आज यहीं सुलझा लेते हैं, ठीक है?`,
          `सच कहूँ तो अब मुझे भी पूरी बात सुननी है।`,
          `अगर कोई झिझक है तो बिना सोचे बोल दो।`,
        ];

    const sceneShifts = [
      `${baseScene} — बातचीत का नया मोड़`,
      `${baseScene} — गहरी होती चर्चा`,
      `${baseScene} — शांत कोना`,
      `${baseScene} — अगला फ़ैसला`,
      `${baseScene} — शाम की हलचल`,
    ];

    const maxAttempts = 120;
    const baseStep1 = stepNum % (openers.length * middles.length);
    const baseStep2 = stepNum % (replies.length * closings.length);
    for (let attempt = 0; attempt < maxAttempts; attempt += 1) {
      const idx1 = (baseStep1 + attempt) % (openers.length * middles.length);
      const idx2 = (baseStep2 + attempt) % (replies.length * closings.length);
      const r1 = idx1 % openers.length;
      const k1 = Math.floor(idx1 / openers.length);
      const r2 = idx2 % replies.length;
      const k2 = Math.floor(idx2 / replies.length);
      const i1 = r1;
      const i2 = (k1 + r1) % middles.length;
      const i3 = r2;
      const i4 = (k2 + r2) % closings.length;
      const narration = stripDoubleQuotes(`${openers[i1]} ${middles[i2]}`);
      const dialogue = stripDoubleQuotes(`${replies[i3]} ${closings[i4]}`);
      if (!hasStrongOverlap(narration, usedTexts) && !hasStrongOverlap(dialogue, usedTexts)) {
        return {
          narration,
          dialogue,
          nextScene: attempt % 3 === 0 || category === 'transition' ? sceneShifts[(stepNum + attempt) % sceneShifts.length] : undefined,
        };
      }
    }

    for (let attempt = 0; attempt < maxAttempts; attempt += 1) {
      const idx1 = (baseStep1 + attempt * 7) % (openers.length * middles.length);
      const idx2 = (baseStep2 + attempt * 5) % (replies.length * closings.length);
      const i1 = idx1 % openers.length;
      const i2 = Math.floor(idx1 / openers.length) % middles.length;
      const i3 = idx2 % replies.length;
      const i4 = Math.floor(idx2 / replies.length) % closings.length;
      const narration = stripDoubleQuotes(`${openers[i1]} ${middles[i2]}`);
      const dialogue = stripDoubleQuotes(`${replies[i3]} ${closings[i4]}`);
      if (!usedTexts.has(normalizeForMatch(narration)) && !usedTexts.has(normalizeForMatch(dialogue))) {
        return {
          narration,
          dialogue,
          nextScene: attempt % 3 === 0 || category === 'transition' ? sceneShifts[(stepNum + attempt) % sceneShifts.length] : undefined,
        };
      }
    }

    const emergencyNarrations = [
      `${baseScene} में हल्की ख़ामोशी के बीच ${leadName} एक गहरी साँस लेकर बड़ी अपनायत से तुम्हारी ओर ${v.looks}।`,
      `${safeScene} की धीमी हलचल के बीच ${leadFirst} थोड़ा क़रीब आकर सीधे तुम्हारी आँखों में ${v.looks}।`,
      `${leadName} कुछ पल बिल्कुल चुप रहकर तुम्हारी बात के मायने मन में ${v.tolti} है।`,
      `${baseScene} के शांत किनारे पर ${leadFirst} धीमे से मुस्कुरा कर तुम्हारी ओर ${v.turns}।`,
    ];
    let fallbackNarration = stripDoubleQuotes(emergencyNarrations[stepNum % emergencyNarrations.length]);
    for (const candidate of emergencyNarrations) {
      const cleaned = stripDoubleQuotes(candidate);
      if (!usedTexts.has(normalizeForMatch(cleaned))) {
        fallbackNarration = cleaned;
        break;
      }
    }

    const emergencyDialogues = [
      `इतनी बातों के बाद भी तुम वही पुरानी उलझन पकड़े बैठे हो—सच बताओ ${focusKeyword || 'इस पल'} में तुम्हारा दिल क्या कहता है?`,
      `थोड़ा रुक कर सोचो, हर सवाल का जवाब ज़ोर देकर नहीं बल्कि ख़ुद महसूस करके मिलता है।`,
      `${leadFirst} तुम्हारी आँखों के ठीक सामने ${v.khadi} है—अब भी कोई झिझक बाकी है क्या?`,
      `आस-पास की सारी आवाज़ें भूल जाओ... बस सच बताओ इस वक़्त दिल में क्या है तुम्हारे?`,
    ];
    let fallbackDialogue = stripDoubleQuotes(emergencyDialogues[stepNum % emergencyDialogues.length]);
    for (const candidate of emergencyDialogues) {
      const cleaned = stripDoubleQuotes(candidate);
      if (!usedTexts.has(normalizeForMatch(cleaned))) {
        fallbackDialogue = cleaned;
        break;
      }
    }

    return {
      narration: fallbackNarration,
      dialogue: fallbackDialogue,
      nextScene: sceneShifts[stepNum % sceneShifts.length],
    };
  }

  if (language === 'english') {
    const p = isMaleLead ? { sub: 'he', obj: 'him', pos: 'his' } : { sub: 'she', obj: 'her', pos: 'her' };

    const openers = [
      `Across the quiet edge of ${baseScene}, ${leadName} shifts closer and studies your expression carefully.`,
      `For a steady moment in ${safeScene}, ${leadFirst} lowers ${p.pos} notes and looks directly at you.`,
      `Footsteps fade down the corridor of ${baseScene}, leaving just enough stillness for ${leadName} to speak plainly.`,
      `${leadFirst} exhales quietly, adjusting ${p.pos} posture as the mood between you deepens.`,
      `Glancing once toward the far side of ${baseScene}, ${leadName} turns back with renewed focus.`,
      `Under the softer light at ${baseScene}, ${leadFirst}'s guarded expression shifts a fraction.`,
      `${leadName} pauses mid-step, weighing every detail before choosing ${p.pos} next words.`,
      `A brief hush settles over ${safeScene} while ${leadFirst} holds your gaze without blinking.`,
      `Taking half a step forward, ${leadName} keeps ${p.pos} voice low and deliberate.`,
      `${leadFirst} folds ${p.pos} fingers calmly over ${p.pos} notebook, waiting for complete honesty.`,
      `Leaning briefly near the doorway of ${baseScene}, ${leadName} waits for the noise around you to pass.`,
    ];

    const middles = isSevere
      ? [
          `The edge in ${p.pos} tone leaves zero room for careless bluffing.`,
          `Neither of you backs down as tension sharpens in the air.`,
          `${p.sub === 'he' ? 'He' : 'She'} keeps a firm boundary between anger and clear respect.`,
          `Anyone nearby can feel how close this moment is to boiling over.`,
          `A cold stillness lingers while ${p.sub} waits for your next word.`,
        ]
      : [
          memoryHook ? `What happened earlier (${memoryHook}) still shapes every word between you.` : `Unspoken questions hang lightly in the air between the two of you.`,
          secondFirst ? `With ${secondFirst} only a few paces away, every glance carries extra weight.` : `There is a quiet shift in how closely ${p.sub} listens to you now.`,
          hasWarmTrust ? `The usual hesitation softens into a steadier trace of trust.` : `Being ${roleShort}, ${p.sub} refuses to accept half-answers.`,
          `The conversation edges closer to a real turning point.`,
          `A subtle mix of caution and curiosity flickers across ${p.pos} eyes.`,
          `Time keeps ticking forward, pushing both of you toward a clear move.`,
          `Whatever happens next will quietly rewrite where the two of you stand.`,
        ];

    const topicPrefix = focusKeyword
      ? `Wait—about ${focusKeyword}, `
      : questionFocus === 'where'
      ? `Right here works for me—`
      : questionFocus === 'when'
      ? `When the moment feels right, `
      : questionFocus === 'who'
      ? `Hey, it's just me right here—`
      : questionFocus === 'why'
      ? `Honestly, it goes a little deeper than that—`
      : '';

    const replies = isSevere
      ? [
          `${topicPrefix}drop the hostility and tell me what actually set you off.`,
          `Intimidation isn't going to rewrite what happened here.`,
          `If you still want me in your corner, start by speaking with basic respect.`,
          `Stop circling the argument and lay the real grievance on the table.`,
          `Raising the stakes like that won't make me fold under pressure.`,
          `Either talk plainly about what's wrong or step back until you're calm.`,
        ]
      : hasHighRomance
      ? [
          `${topicPrefix}honestly? I just like having you right here where I can actually talk to you.`,
          `${topicPrefix}when you sound like that, half my stress disappears on its own.`,
          `${topicPrefix}I'm done pretending I don't care—being close to you actually feels easy now.`,
          `${topicPrefix}you have no idea how much lighter everything feels when you're actually honest with me.`,
          `${topicPrefix}just stay right here with me for a minute... no games, no distance.`,
          `${topicPrefix}every wall I used to put up feels pointless around you anymore.`,
          `${topicPrefix}don't look at me like that or I'll end up saying way too much.`,
          `${topicPrefix}you're really trying to make me smile right now, aren't you?`,
          `${topicPrefix}being this real with you beats every guarded conversation we ever had.`,
        ]
      : hasWarmTrust
      ? [
          `${topicPrefix}I actually trust you enough now to hear the full truth without flinching.`,
          `${topicPrefix}talking openly like this makes it a lot easier for me to stay on your side.`,
          `${topicPrefix}let's stop holding back and just talk normally about it.`,
          `${topicPrefix}honestly, I didn't expect you to bring this up so gently.`,
          `${topicPrefix}whatever doubts were lingering earlier, we can clear them up right now.`,
          `${topicPrefix}I'm actually glad we're finally past guessing each other's mood.`,
          `${topicPrefix}having you steady beside me changes how heavy this feels.`,
          `${topicPrefix}we've come way too far past small talk to pretend nothing matters.`,
          `${topicPrefix}I'm in your corner as long as we keep things real.`,
        ]
      : [
          `${topicPrefix}give me something real rather than vague hints.`,
          `${topicPrefix}as ${roleShort}, I can't just overlook what's still unsaid.`,
          `${topicPrefix}you sound like you're testing my reaction instead of just telling me.`,
          `${topicPrefix}give me the honest version first, then I'll meet you halfway.`,
          `${topicPrefix}I'm listening—just don't leave the real part out.`,
          `${topicPrefix}clarity right now saves both of us headaches later.`,
          `${topicPrefix}circling around it only makes things weirder between us.`,
          `${topicPrefix}I notice what you're dodging just as much as what you're saying.`,
          `${topicPrefix}show me you actually mean it, not just with lines.`,
        ];

    const closings = hasHighRomance
      ? [
          `Just stay close for a bit...`,
          `Seriously though, why'd you have to say that so sweetly?`,
          `So tell me—what's actually on your mind right now?`,
          `I kinda don't want this moment to end yet.`,
          `Quit smiling like that—you know what I mean.`,
          `Do you even realize how quiet everything feels around you?`,
          `Don't go quiet on me now.`,
          `Come on, sit a little closer.`,
        ]
      : [
          `Anyway... I'm listening.`,
          `No rush, just don't hold the real part back.`,
          `So what's your actual plan from here?`,
          `Look at me and just be real for a second.`,
          `We don't have to figure everything out in one breath.`,
          `Your move, honestly.`,
          `What's going through your head right now?`,
          `Whenever you're ready, say it.`,
        ];

    const sceneShifts = [
      `${baseScene} — Turning Point`,
      `${baseScene} — Quieter Corner`,
      `${baseScene} — Shifting Mood`,
      `${baseScene} — Next Move`,
      `${baseScene} — Deepening Talk`,
    ];

    const maxAttempts = 120;
    const baseStep1 = stepNum % (openers.length * middles.length);
    const baseStep2 = stepNum % (replies.length * closings.length);
    for (let attempt = 0; attempt < maxAttempts; attempt += 1) {
      const idx1 = (baseStep1 + attempt) % (openers.length * middles.length);
      const idx2 = (baseStep2 + attempt) % (replies.length * closings.length);
      const r1 = idx1 % openers.length;
      const k1 = Math.floor(idx1 / openers.length);
      const r2 = idx2 % replies.length;
      const k2 = Math.floor(idx2 / replies.length);
      const i1 = r1;
      const i2 = (k1 + r1) % middles.length;
      const i3 = r2;
      const i4 = (k2 + r2) % closings.length;
      const narration = stripDoubleQuotes(`${openers[i1]} ${middles[i2]}`);
      const dialogue = stripDoubleQuotes(`${replies[i3]} ${closings[i4]}`);
      if (!hasStrongOverlap(narration, usedTexts) && !hasStrongOverlap(dialogue, usedTexts)) {
        return {
          narration,
          dialogue,
          nextScene: attempt % 3 === 0 || category === 'transition' ? sceneShifts[(stepNum + attempt) % sceneShifts.length] : undefined,
        };
      }
    }

    for (let attempt = 0; attempt < maxAttempts; attempt += 1) {
      const idx1 = (baseStep1 + attempt * 7) % (openers.length * middles.length);
      const idx2 = (baseStep2 + attempt * 5) % (replies.length * closings.length);
      const i1 = idx1 % openers.length;
      const i2 = Math.floor(idx1 / openers.length) % middles.length;
      const i3 = idx2 % replies.length;
      const i4 = Math.floor(idx2 / replies.length) % closings.length;
      const narration = stripDoubleQuotes(`${openers[i1]} ${middles[i2]}`);
      const dialogue = stripDoubleQuotes(`${replies[i3]} ${closings[i4]}`);
      if (!usedTexts.has(normalizeForMatch(narration)) && !usedTexts.has(normalizeForMatch(dialogue))) {
        return {
          narration,
          dialogue,
          nextScene: attempt % 3 === 0 || category === 'transition' ? sceneShifts[(stepNum + attempt) % sceneShifts.length] : undefined,
        };
      }
    }

    const emergencyNarrations = [
      `In the quiet of ${baseScene}, ${leadName} softens ${p.pos} gaze and waits patiently for your next word.`,
      `Across the edge of ${safeScene}, ${leadFirst} shifts a little closer, listening without rushing you.`,
      `For a heartbeat in ${baseScene}, ${leadName} lets the silence settle before catching your eye again.`,
      `${leadFirst} exhales softly in ${safeScene}, keeping ${p.pos} focus completely on you.`,
    ];
    let fallbackNarration = stripDoubleQuotes(emergencyNarrations[stepNum % emergencyNarrations.length]);
    for (const candidate of emergencyNarrations) {
      const cleaned = stripDoubleQuotes(candidate);
      if (!usedTexts.has(normalizeForMatch(cleaned))) {
        fallbackNarration = cleaned;
        break;
      }
    }

    const emergencyDialogues = [
      `Instead of circling around ${focusKeyword || 'what happened'}, just look at me and say what you really feel right now.`,
      `You already know where my heart stands—stop second-guessing and tell me honestly what you want.`,
      `Right here in front of ${leadFirst}, you don't need excuses anymore—speak from the heart.`,
      `Forget everything outside this moment for a second; what is honestly going through your mind?`,
    ];
    let fallbackDialogue = stripDoubleQuotes(emergencyDialogues[stepNum % emergencyDialogues.length]);
    for (const candidate of emergencyDialogues) {
      const cleaned = stripDoubleQuotes(candidate);
      if (!usedTexts.has(normalizeForMatch(cleaned))) {
        fallbackDialogue = cleaned;
        break;
      }
    }

    return {
      narration: fallbackNarration,
      dialogue: fallbackDialogue,
      nextScene: sceneShifts[stepNum % sceneShifts.length],
    };
  }

  // Natural Hinglish synthesis
  const p = isMaleLead
    ? {
        looks: 'dekhta hai',
        turns: 'mudta hai',
        stands: 'khada hota hai',
        listens: 'sunta hai',
        her: 'uski',
        karti: 'karta',
        rahi: 'raha',
        chahti: 'chahta',
        hichkichati: 'hichkichata',
        sakti: 'sakta',
        sunaungi: 'sunaunga',
        karungi: 'karunga',
        paungi: 'paunga',
        lagati: 'lagata',
        doobti: 'doobta',
        ghoomti: 'ghoomta',
        badhati: 'badhata',
        banati: 'banata',
        khadi: 'khada',
        kehti: 'kehta',
        deti: 'deta',
        leti: 'leta',
        hoon: 'hoon',
      }
    : {
        looks: 'dekhti hai',
        turns: 'mudti hai',
        stands: 'khadi hoti hai',
        listens: 'sunti hai',
        her: 'uski',
        karti: 'karti',
        rahi: 'rahi',
        chahti: 'chahti',
        hichkichati: 'hichkichati',
        sakti: 'sakti',
        sunaungi: 'sunaungi',
        karungi: 'karungi',
        paungi: 'paungi',
        lagati: 'lagati',
        doobti: 'doobti',
        ghoomti: 'ghoomti',
        badhati: 'badhati',
        banati: 'banati',
        khadi: 'khadi',
        kehti: 'kehti',
        deti: 'deti',
        leti: 'leti',
        hoon: 'hoon',
      };

  const openers = [
    `${baseScene} ke ek shaant kone mein ${leadName} thoda paas aakar seedha tumhari taraf ${p.looks}.`,
    `Ek pal ki khamoshi ke baad ${leadFirst} apni nazar utha kar bilkul shaant andaaz mein ${p.turns}.`,
    `Aas-paas ke shor ke beech ${leadName} ab poora dhyaan sirf tumhari baat par ${p.lagati} hai.`,
    `${safeScene} ki hawa mein ${leadFirst} ke chehre ke bhaav thode aur narm pad jaate hain.`,
    `${leadName} apna phone ya notes ek taraf rakh kar kuch second soch mein ${p.doobti} hai.`,
    `Halki si thandi hawa ke beech ${leadFirst} apni jagah sambhaal kar tumhari aankhon mein ${p.looks}.`,
    `${baseScene} ke raaste par ek nazar daal kar ${leadName} wapas tumhari taraf ${p.ghoomti} hai.`,
    `Waqt jaise ek second ko ruk sa jaata hai jab ${leadFirst} bina kuch kahe bas tumhe ${p.listens}.`,
    `Bina kisi jaldbazi ke ${leadName} thoda sa paas ${p.badhati} hai aur aawaz dheemi ${p.karti} hai.`,
    `${leadFirst} halka sa sar jhuka kar tumhare lehze ko samajhne ki koshish ${p.karti} hai.`,
    `${baseScene} mein ab pehle jaisa shor nahi raha; ${leadName} bilkul aaram se tumhare saamne ${p.stands}.`,
    `Ek halki si saans chhod kar ${leadFirst} apni baat seedhe rakhne ka mann ${p.banati} hai.`,
  ];

  const middles = isSevere
    ? [
        `${p.her} lehze mein bilkul thandi sakhti aur warning saaf mehsoos hoti hai.`,
        `Tanaav itna badh chuka hai ki ek galat lafz baat aur bigaad sakta hai.`,
        `Aas-paas ka mahaul bilkul bhaari ho jaata hai aur koi peeche hatne ko tayyar nahi.`,
        `${p.her} chehre par saaf dikhta hai ki ab kisi bahane ya badtameezi ki jagah nahi.`,
        `Kuch pal ka sannata dono ke beech aag mein ghee jaisa kaam karta hai.`,
      ]
    : [
        memoryHook ? `Peechhe jo hua (${memoryHook}), uska asar ab bhi is pal mein mehsoos ho raha hai.` : `Dono ke beech ab woh pehle jaisi jhijhak lagbhag khatam ho chuki hai.`,
        secondFirst ? `Thodi door khade ${secondFirst} ki wajah se har lafz mein ek alag hi feel hai.` : `Ab har baat pehle se zyada natural aur personal lagne lagi hai.`,
        hasWarmTrust ? `Aankhon mein pehle jaisi doori ab gehre bharose aur apnapan mein badal rahi hai.` : `${roleShort} hone ke naate woh har baat ko dhyan se tol ${p.rahi} hai.`,
        `Mahaul mein ek ajab sa sukun aur apnapan sa mehsoos hota hai.`,
        `Chehre par halki si muskaan aur dil ki sachchai ek saath dikh rahi hai.`,
        `Woh tumhari baat badi apnapan aur dhyaan se sun ${p.rahi} hai.`,
        `Pal bhar ke liye aas-paas ki saari baatein peeche chhoot si jaati hain.`,
      ];

  const topicPrefix = focusKeyword
    ? `Arre, ${focusKeyword} ke baare mein—`
    : questionFocus === 'where'
    ? `Yahin ${baseScene} mein hi theek lag raha hai—`
    : questionFocus === 'when'
    ? `Sahi waqt par sab khud hi set ho jaata hai—`
    : questionFocus === 'who'
    ? `Tumhare saamne ${leadFirst} khud ${p.khadi} hai na—`
    : questionFocus === 'why'
    ? `Iske peeche ki baat itni simple nahi hai—`
    : '';

  const replies = isSevere
    ? [
        `${topicPrefix}lehza neeche rakho aur bina chillaye asli dikkat batao.`,
        `Dhamki ya gusse se tum kabhi meri baat dabaa nahi paoge.`,
        `Agar sach mein koi mudda suljhana hai toh tameez ke daayre mein reh kar baat karo.`,
        `Bahut ho gaya natak—ab seedha bolo aakhir chahte kya ho.`,
        `Aankhein dikha kar ya dhamki dekar tum kuch saabit nahi kar paoge.`,
        `Pehle apna gussa thanda karo, warna yahin baat khatam samjho.`,
      ]
    : hasHighRomance
    ? [
        `${topicPrefix}sach bataun toh ab bas itna ${p.chahti} hoon ki tum bina kisi doori ke mere paas raho.`,
        `${topicPrefix}jab tum itne pyaar se baat karte ho na, mera saara mood khud hi theek ho jaata hai.`,
        `${topicPrefix}dil ki baat sunoge? Bas tumhara saath aur yeh chhota sa sukoon ${p.chahti} hoon.`,
        `${topicPrefix}itna sab hone ke baad bhi agar puchhna pade... mujhe sirf tum chahiye, aur kuch nahi.`,
        `${topicPrefix}ab koi dikhawa ya formality rakhne ka mann nahi karta, bas tumhare saath aaram se rehna hai.`,
        `${topicPrefix}${p.chahti} toh main bhi yehi hoon ki hum dono bina kisi uljhan ke bas saath rahein.`,
        `${topicPrefix}tumhari baaton mein ab woh apnapan hai jo kahin aur milta hi nahi.`,
        `${topicPrefix}aise pyaar se puchhoge toh main kuch bhi nahi chhupa ${p.paungi}...`,
        `${topicPrefix}pehli baar dil itna halka aur safe feel kar raha hai, sach mein.`,
      ]
    : hasWarmTrust
    ? [
        `${topicPrefix}ab kam se kam main tumhare saamne dil ki baat rakhne mein utna ${p.hichkichati} nahi.`,
        `${topicPrefix}jab tum itne saaf aur sachche tareeke se bolte ho toh saara gussa pighal jaata hai.`,
        `${topicPrefix}chalo is baar bina kisi galatfehmi ke aaram se baat karte hain.`,
        `${topicPrefix}sach kahoon toh maine socha nahi tha ki tum is baat ko itna samjhoge.`,
        `${topicPrefix}jo bhi adhoora reh gaya tha, aaj yahin baith kar clear kar lete hain.`,
        `${topicPrefix}mujh par bharosa rakho, main sach mein tumhari baat samajh ${p.rahi} hoon.`,
        `${topicPrefix}itni der baad sahi, ab lag raha hai hum ek doosre ko sach mein samajhne lage hain.`,
        `${topicPrefix}tumhare paas hone se yeh saari tension thodi kam lagne lagi hai.`,
        `${topicPrefix}ab bina kisi jhijhak ke bol sakte ho kyunki main poori tarah sun ${p.rahi} hoon.`,
      ]
    : [
        `${topicPrefix}baaton ko ghumaane se kuch nahi hoga, mujhe seedhe aur pakke irade chahiye.`,
        `${topicPrefix}${roleShort} ke taur par main bina soche kisi bhi baat par haan nahi keh ${p.sakti}.`,
        `${topicPrefix}lagta hai tum abhi bhi poori baat chhupa kar bas mera reaction dekh rahe ho.`,
        `${topicPrefix}pehle apni taraf ki poori sachchai rakh do, phir main apna faisla ${p.sunaungi}.`,
        `${topicPrefix}main har baat gaur se sun ${p.rahi} hoon, isliye kuch bhi adhoora mat chhodna.`,
        `${topicPrefix}agar hum dono ko aage badhna hai toh abhi saari baat saaf honi zaroori hai.`,
        `${topicPrefix}har baar baat taal kar tum bas confusion badha rahe ho.`,
        `${topicPrefix}sirf haan-naa karne se kaam nahi chalega, thoda khul kar bolo.`,
        `${topicPrefix}jab tak niyat saaf na ho, main agle kadam ke liye haan nahi kar ${p.sakti}.`,
      ];

  const closings = hasHighRomance
    ? [
        `Bas aise hi paas raho na, achha lag raha hai.`,
        `Arre, itna kya soch rahe ho... thoda muskurao toh.`,
        `Ab batao, tumhare dil mein mere liye kya hai?`,
        `Sach kahoon toh yeh khamoshi bhi badi pyaari lag rahi hai...`,
        `Thoda aur paas aao na, itni door khade hokar kyun bol rahe ho?`,
        `Wait—tumhara yeh andaaz mujhe sach mein bahut pasand aa raha hai.`,
        `Chalo chhodo baaki sab, bas meri aankhon mein dekho.`,
        `Ab tum bhi apni baat keh do bina sharmaaye.`,
      ]
    : [
        `Chalo dekhte hain, aage kya hota hai...`,
        `Jo bhi hai, bilkul normal hokar batao.`,
        `Is baar kuch adhoora mat chhodna, theek hai?`,
        `Main yahin hoon, aaram se bolo.`,
        `Thoda bharosa rakho, sab theek ho jayega.`,
        `Ab batao, yahan se aage kya plan hai?`,
        `Agar kuch kehna chahte ho toh abhi bol do.`,
        `Sach bataun toh mujhe bhi poori baat sunni hai.`,
      ];

  const sceneShifts = [
    `${baseScene} — Baat Ka Naya Mod`,
    `${baseScene} — Gehri Charcha`,
    `${baseScene} — Shaant Kinaara`,
    `${baseScene} — Agla Faisla`,
    `${baseScene} — Badalta Mahaul`,
  ];

  const maxAttempts = 120;
  const baseStep1 = stepNum % (openers.length * middles.length);
  const baseStep2 = stepNum % (replies.length * closings.length);
  for (let attempt = 0; attempt < maxAttempts; attempt += 1) {
    const idx1 = (baseStep1 + attempt) % (openers.length * middles.length);
    const idx2 = (baseStep2 + attempt) % (replies.length * closings.length);
    const r1 = idx1 % openers.length;
    const k1 = Math.floor(idx1 / openers.length);
    const r2 = idx2 % replies.length;
    const k2 = Math.floor(idx2 / replies.length);
    const i1 = r1;
    const i2 = (k1 + r1) % middles.length;
    const i3 = r2;
    const i4 = (k2 + r2) % closings.length;
    const narration = stripDoubleQuotes(`${openers[i1]} ${middles[i2]}`);
    const dialogue = stripDoubleQuotes(`${replies[i3]} ${closings[i4]}`);
    if (!hasStrongOverlap(narration, usedTexts) && !hasStrongOverlap(dialogue, usedTexts)) {
      return {
        narration,
        dialogue,
        nextScene: attempt % 3 === 0 || category === 'transition' ? sceneShifts[(stepNum + attempt) % sceneShifts.length] : undefined,
      };
    }
  }

  for (let attempt = 0; attempt < maxAttempts; attempt += 1) {
    const idx1 = (baseStep1 + attempt * 7) % (openers.length * middles.length);
    const idx2 = (baseStep2 + attempt * 5) % (replies.length * closings.length);
    const i1 = idx1 % openers.length;
    const i2 = Math.floor(idx1 / openers.length) % middles.length;
    const i3 = idx2 % replies.length;
    const i4 = Math.floor(idx2 / replies.length) % closings.length;
    const narration = stripDoubleQuotes(`${openers[i1]} ${middles[i2]}`);
    const dialogue = stripDoubleQuotes(`${replies[i3]} ${closings[i4]}`);
    if (!usedTexts.has(normalizeForMatch(narration)) && !usedTexts.has(normalizeForMatch(dialogue))) {
      return {
        narration,
        dialogue,
        nextScene: attempt % 3 === 0 || category === 'transition' ? sceneShifts[(stepNum + attempt) % sceneShifts.length] : undefined,
      };
    }
  }

  const emergencyNarrations = [
    `${baseScene} ki shaant hawa mein ${leadName} ek gehri saans le kar halki muskaan ke saath tumhari taraf ${p.looks}.`,
    `${safeScene} ke ek kinaare par ${leadFirst} thoda paas aakar bina jhijhak tumhari aankhon mein ${p.looks}.`,
    `Kuch pal ki khamoshi ke beech ${leadName} apne notes ek side rakh kar poori tarah tumhari taraf ${p.turns}.`,
    `${baseScene} mein aawazein dheemi padti hain aur ${leadFirst} narm andaaz mein tumhe ${p.listens}.`,
  ];
  let fallbackNarration = stripDoubleQuotes(emergencyNarrations[stepNum % emergencyNarrations.length]);
  for (const candidate of emergencyNarrations) {
    const cleaned = stripDoubleQuotes(candidate);
    if (!usedTexts.has(normalizeForMatch(cleaned))) {
      fallbackNarration = cleaned;
      break;
    }
  }

  const emergencyDialogues = [
    `Abhi bhi baaton ko ghuma rahe ho—sach batao ${focusKeyword || 'iss pal'} ko lekar tumhare dil mein kya hai?`,
    `Ek hi baat par atke rehne ke bajaye dil ki asli baat saaf keh do na, main poori tarah sun ${p.rahi} hoon.`,
    `${leadFirst} tumhare saamne bilkul sachchai se ${p.khadi} hai—ab tum bhi bina jhijhak apna dil khol do.`,
    `Aas-paas ka shor chhodo... bas itna batao ki ab tum mere saath kya chahte ho?`,
  ];
  let fallbackDialogue = stripDoubleQuotes(emergencyDialogues[stepNum % emergencyDialogues.length]);
  for (const candidate of emergencyDialogues) {
    const cleaned = stripDoubleQuotes(candidate);
    if (!usedTexts.has(normalizeForMatch(cleaned))) {
      fallbackDialogue = cleaned;
      break;
    }
  }

  return {
    narration: fallbackNarration,
    dialogue: fallbackDialogue,
    nextScene: sceneShifts[stepNum % sceneShifts.length],
  };
}

const HIGH_FREQUENCY_GENERIC_INTENTS: ReadonlySet<ExtendedIntent> = new Set([
  'agreement',
  'continue_action',
  'dialogue',
  'question',
  'refusal',
]);

function pickNonRepeatingTemplate(
  candidates: FallbackTemplate[],
  fallbackOverflow: FallbackTemplate[],
  usedTexts: Set<string>,
  synthCtx: SynthContext
): FallbackTemplate {
  const bypassSmallStaticPools =
    HIGH_FREQUENCY_GENERIC_INTENTS.has(synthCtx.intent) &&
    (synthCtx.sceneIndex >= 6 || synthCtx.recentStoryCount >= 6);

  if (!bypassSmallStaticPools) {
    const directHit = pickFirstFreshTemplate(candidates, usedTexts, synthCtx.seedIndex);
    if (directHit) {
      return directHit;
    }
  }

  return synthesizeUniqueFallbackTemplate(
    synthCtx,
    bypassSmallStaticPools ? [] : fallbackOverflow,
    usedTexts
  );
}

function buildLocalizedFallbackChoices(params: {
  language: LanguageCode;
  category: FallbackSceneCategory;
  leadName: string;
  secondaryName?: string;
  isYoursCompanion?: boolean;
  isMaleLead?: boolean;
  hasHighRomance?: boolean;
  sceneIndex: number;
  seedOffset: number;
}): string[] {
  const {
    language,
    category,
    leadName,
    secondaryName,
    isYoursCompanion,
    isMaleLead = false,
    hasHighRomance = false,
    sceneIndex,
    seedOffset,
  } = params;
  const firstLead = leadName.split(/\s+/)[0] || leadName;
  const firstSecond = secondaryName ? secondaryName.split(/\s+/)[0] || secondaryName : '';
  const pickIdx = sceneIndex + seedOffset;

  if (language === 'hindi') {
    const map: Record<FallbackSceneCategory, string[][]> = {
      interaction: [
        [`सच बताओ ${firstLead}, दिल में क्या चल रहा है?`, `हल्की मुस्कान के साथ थोड़ा पास बैठो`],
        [`मुझ पर भरोसा रखो, मैं यहीं हूँ तुम्हारे साथ`, `आज सिर्फ़ तुम्हारी बातें सुनने का मन है`],
        [`आराम से बैठकर बात करते हैं न`, `बिना कुछ कहे थोड़ा करीब आकर सुनो`],
      ],
      emotional: [
        hasHighRomance
          ? [`तुम्हारे बिना कुछ भी अच्छा नहीं लगता अब`, `सच्ची बात बोलूँ? तुम बहुत ख़ास हो`]
          : [`दिल की बात साफ़ कहूँ, मेरी बात सुनो`, `सच बताओ ${firstLead}, अब क्या ${isMaleLead ? 'चाहते' : 'चाहती'} हो?`],
        [`जो भी हुआ, मैं अब हमेशा साथ हूँ`, `पुरानी गलतफ़हमी प्यार से दूर करते हैं`],
        [`सॉरी, आगे से ऐसा कभी नहीं होगा`, `ख़ामोशी में बस ${firstLead} का हाथ थाम लो`],
      ],
      conflict: [
        [`सॉरी, चलो शांत होकर बात कर लेते हैं`, `ग़ुस्सा छोड़ो, मेरी पूरी बात तो सुन लो`],
        [`आराम से बैठकर बात सुलझाते हैं`, `थोड़ा रुक कर माहौल शांत होने दो`],
        [`बिना चिल्लाए सच-सच समझाओ मुझे`, `एक पल रुक कर चुपचाप सुनो`],
      ],
      mystery: [
        [`सीधे बताओ, यहाँ सच में क्या छिपा है?`, `आस-पास ध्यान से नज़र रखो`],
        [`तुम कुछ छिपा ${isMaleLead ? 'रहे' : 'रही'} हो न मुझसे?`, `चुप रहकर सामने वाले का अगला कदम देखो`],
        [`भरोसा करो और पूरी बात साफ़ करो`, `इस जगह के सुराग पर ध्यान दो`],
      ],
      dramatic: [
        [`अब जो सच है, साफ़-साफ़ बता दो`, `अकेले में चलकर बात करें?`],
        [`मुझे सिर्फ़ तुम्हारा सच्चा जवाब चाहिए`, `हल्की मुस्कान से तनाव कम करो`],
        [`बिना डरे सीधे बात रखो`, `सबसे पहले मेरा सवाल सुनो`],
      ],
      decision: [
        [`मैं तैयार हूँ, चलो साथ मिलकर करते हैं`, `थोड़ा वक़्त लो पर दिल से फैसला करना`],
        [`मुझ पर भरोसा करके हाथ बढ़ाओ`, `पहले पूरी बात समझा दो मुझे`],
        [`अब यहीं बात पक्की करके आगे बढ़ते हैं`, `सोच-समझकर अपना जवाब दो`],
      ],
      progression: [
        [`चलो यहाँ से कहीं शांति में चलते हैं`, `अब बताओ, आगे क्या प्लान है हमारा?`],
        [`तुम्हारी पसंद क्या है, वही करते हैं`, `हाथ बढ़ाओ, साथ चलते हैं`],
        [`आज का दिन हमारे नाम रखें?`, `अपना अगला कदम प्यार से बताओ`],
      ],
      transition: [
        [`चलो साथ में आगे चलते हैं`, `जाने से पहले एक बात तो बताते जाओ`],
        [`कहीं कॉफी पीने चलें थोड़ी देर?`, `थोड़ा रुककर हालात समझो`],
        [`चलते-चलते दिल की बात पूरी करते हैं`, `आस-पास देखकर आगे बढ़ो`],
      ],
      dialogue: [
        [`सच बताओ ${firstLead}, तुम्हारे दिल में क्या है?`, `पूरे भरोसे के साथ अपनी बात कहो`],
        [`हल्के से मुस्कुरा कर सीधा जवाब दो`, `तुम जो ${isMaleLead ? 'चाहते' : 'चाहती'} हो, वही होगा—बस बोल दो`],
        [`आज बिना किसी झिझक के दिल खोल दो`, `बताओ, अभी इस वक़्त कैसा लग रहा है?`],
      ],
    };
    const pool = map[category] || map.dialogue;
    return pool[pickIdx % pool.length];
  }

  if (language === 'english') {
    const map: Record<FallbackSceneCategory, string[][]> = {
      interaction: [
        [`Be honest with me—what's on your mind?`, `Smile softly and step a little closer`],
        [`Trust me, I'm right here with you`, `Don't hold back what you really feel`],
        [`Let's just sit and talk for a minute`, `Tease lightly to ease the air`],
      ],
      emotional: [
        hasHighRomance
          ? [`Honestly? Just stay close right here`, `Tell me what you're feeling—I mean it`]
          : [`I'm listening with an open heart, tell me`, `Wait—what do you really want, ${firstLead}?`],
        [`Whatever happened before, I'm here now`, `Let's clear the air gently`],
        [`I'm sorry—I shouldn't have made things harder`, `Just stay quiet and hold onto the moment`],
      ],
      conflict: [
        [`Let's both breathe and talk calmly`, `Drop the anger for a second and hear me out`],
        [`I'm not fighting you—tell me what's wrong`, `Wait a beat and let things cool down`],
        [`Say it straight without shouting`, `Step back before things go too far`],
      ],
      mystery: [
        [`Wait—what aren't you telling me?`, `Look closer at what's out of place`],
        [`You're hiding something, aren't you?`, `Stay quiet and see who slips up`],
        [`Trust me and tell me the whole story`, `Ask ${firstLead} what really happened`],
      ],
      dramatic: [
        [`Put everything on the table right now`, `Can we talk privately for a minute?`],
        [`I just want the truth straight from you`, `Keep your cool and read the room`],
        [`Say what you really mean without holding back`, `Hear my side first before reacting`],
      ],
      decision: [
        [`Alright, let's do this together`, `Wait—tell me the catch before I agree`],
        [`Trust me on this one and take my hand`, `Give me a second to think it through`],
        [`Let's settle on a plan right here`, `Tell me what option feels right to you`],
      ],
      progression: [
        [`Let's get out of here and go somewhere quiet`, `So what do you feel like doing next?`],
        [`Whatever you're up for, I'm with you`, `Walk beside ${firstLead} without rushing`],
        [`Want to pause for a breather?`, `Tell me where we're headed next`],
      ],
      transition: [
        [`Come on, walk with me for a minute`, `Before we leave, answer me one thing`],
        [`Want to grab coffee somewhere quieter?`, `Hold on—let's check the hallway first`],
        [`Keep talking while we walk`, `Take a slow breath and look around`],
      ],
      dialogue: [
        [`Tell me honestly, ${firstLead}—how are you feeling?`, `Speak straight from the heart`],
        [`Quit teasing and give me a real answer`, `I'm all ears, go ahead`],
        [`No more dodging—just say it`, `Wait—did you mean what you just said?`],
      ],
    };
    const pool = map[category] || map.dialogue;
    return pool[pickIdx % pool.length];
  }

  // Natural Hinglish (1st-person conversational choices, lead-gender accurate)
  const rahi = isMaleLead ? 'rahe' : 'rahi';
  const chahti = isMaleLead ? 'chahte' : 'chahti';
  const kahogi = isMaleLead ? 'kahoge' : 'kahogi';

  if (isYoursCompanion) {
    const pool = [
      [`Sach batao ${firstLead}, dil mein kya chhupa ${rahi} ho?`, `Halke se smile karke thoda paas baitho`],
      [`Main hamesha tumhare saath hoon, chinta mat karo`, `Aaj sirf tumhari baatein sunne ka mann hai`],
      [`Chalo kahin shaanti se walk par chalein?`, `Meri aankhon mein dekh kar sach bolo na`],
    ];
    return pool[pickIdx % pool.length];
  }

  const map: Record<FallbackSceneCategory, string[][]> = {
    interaction: [
      [`Sach batao, tumhare dil mein kya chal raha hai?`, `Halke se muskura kar baat aage badhao`],
      [`Mujh par bharosa rakho, main yahin hoon`, `Thoda paas aakar haath thaam lo`],
      [`Aaram se pyaar se baat karte hain na`, `Shant reh kar thoda close baitho`],
    ],
    emotional: [
      hasHighRomance
        ? [`Bas aise hi mere paas rehna humesha`, `Sach batao ${firstLead}, dil mein kya hai?`]
        : [`Main dil se keh raha hoon—wait, meri baat toh suno`, `Sach batao ${firstLead}, tum kya ${chahti} ho?`],
      [`Jo bhi hua, main ab humesha saath hoon`, `Purani galatfehmi pyaar se door karein?`],
      [`Sorry, ab aage se aisi galti nahi hogi`, `Khamoshi mein ${firstLead} ke paas khade raho`],
    ],
    conflict: [
      [`Sorry yaar, chalo shant hokar baat karein`, `Gussa chhodo, meri poori baat toh sun lo`],
      [`Aaram se baith kar masla suljhate hain`, `Thoda peeche hat kar mahaul thanda hone do`],
      [`Bina chillaye sach-sach samjhao mujhe`, `Ek pal ruk kar chupchaap suno`],
    ],
    mystery: [
      [`Seedhe batao, yahan sach mein kya chhupa hai?`, `Aas-paas dhyaan se nazar rakho`],
      [`Tum kuch chhupa ${rahi} ho na mujhse?`, `Chup reh kar saamne wale ki chaal dekho`],
      [`Bharosa karo aur poori baat clear karo`, `Is jagah ke clue par focus karo`],
    ],
    dramatic: [
      [`Ab jo sach hai, sabke saamne clear kar do`, `Akele mein chal kar baat karein?`],
      [`Mujhe sirf tumhara sachcha jawab chahiye`, `Halki muskaan se tension kam karo`],
      [`Bina dare seedhe faisla lo`, `Sabse pehle mera sawaal suno`],
    ],
    decision: [
      [`Main tayyar hoon, chalo saath milkar karte hain`, `Thoda waqt lo par sahi faisla karna`],
      [`Mujh par bharosa karke haath badhao`, `Pehle poori baat samjha do mujhe`],
      [`Abhi baat pakki karke aage badhte hain`, `Soch samajh kar apna jawab do`],
    ],
    progression: [
      [`Chalo yahan se kahin shaanti mein chalte hain`, `Ab batao, aage kya plan hai humara?`],
      [`Tumhari pasand kya hai, wahi karte hain`, `Haath badhao, saath chalte hain`],
      [`Aaj ka din humare naam rakhein?`, `Tum jo ${kahogi} wahi kar lete hain`],
    ],
    transition: [
      [`Chalo saath mein aage chalte hain`, `Jaane se pehle ek baat toh batao`],
      [`Kahin coffee peene chalein thodi der?`, `Thodi doori bana kar mahaul samjho`],
      [`Chalte-chalte dil ki baat poori karte hain`, `Aas-paas dekh kar aage badho`],
    ],
    dialogue: [
      [`Sach batao ${firstLead}, tumhare dil mein kya hai?`, `Poore bharose ke saath apni baat kaho`],
      [`Halke se muskura kar seedha jawab do`, `Tum jo ${chahti} ho, wahi hoga—bas bol do`],
      [`Aaj bina kisi jhijhak ke dil khol do`, `Batao, abhi iss waqt kaisa feel ho raha hai?`],
    ],
  };
  const pool = map[category] || map.dialogue;
  return pool[pickIdx % pool.length];
}

export function generateFallbackStoryTurn(params: {
  story: ContinuityStoryContext;
  language: LanguageCode;
  currentScene: string;
  sceneIndex: number;
  userMessage?: string;
  mode?: 'reply' | 'continue' | 'regenerate';
  meters?: (Pick<RelationshipMeterDef, 'id' | 'min' | 'max'> & { label?: string; value: number })[];
  choicesMade?: string[];
  storySummary?: string;
  recentMessages?: ContinuityRecentMessage[];
  memories?: { summary: string; importance?: number }[];
  excludeTexts?: string[];
}): FallbackTurnOutput {
  const {
    story,
    language,
    currentScene,
    sceneIndex,
    userMessage = '',
    mode = 'reply',
    meters = [],
    storySummary = '',
    recentMessages = [],
    memories = [],
    excludeTexts = [],
  } = params;

  const isYoursCompanion = Boolean(story.isYoursCompanion);
  const cast = Array.isArray(story.characters) ? story.characters : [];
  const defaultLead: NonNullable<ContinuityStoryContext['characters']>[number] = {
    name: story.title || 'Companion',
    gender: 'Female',
    role: 'Lead Character',
    personality: 'Observant and expressive',
    speakingStyle: 'Direct conversational tone',
    relationshipToUser: 'Central character',
  };

  const msgLower = userMessage.toLowerCase();
  const addressedSecondary =
    !isYoursCompanion && cast.length > 1
      ? cast.slice(1).find((c) => {
          const first = (c.name || '').trim().split(/\s+/)[0]?.toLowerCase();
          return first && first.length >= 2 && new RegExp(`\\b${first}\\b`, 'i').test(msgLower);
        })
      : undefined;

  const lead = addressedSecondary || cast[0] || defaultLead;
  const otherCast = cast.filter((c) => c.name.toLowerCase() !== lead.name.toLowerCase());
  const second = !isYoursCompanion && otherCast.length > 0 ? otherCast[sceneIndex % otherCast.length] : undefined;

  const { category, intent } = classifyConversationalIntent({ story, userMessage, mode, sceneIndex });
  const isSevere = intent === 'threat' || intent === 'conflict';
  const trimmedUser = cleanSnippet(userMessage, 110);
  const safeScene = cleanSnippet(currentScene || story.setting || story.title, 120) || 'the scene';
  const baseScene = safeScene.split(/\s+[—-]\s+/)[0]?.trim() || safeScene;
  const leadFirst = lead.name.split(/\s+/)[0] || lead.name;
  const secondFirst = second ? second.name.split(/\s+/)[0] || second.name : '';
  const isMaleLead = /^(male|man|boy|m)\b/i.test((lead.gender || '').trim());
  const roleShort = cleanSnippet(lead.role || lead.relationshipToUser || 'saathi', 55);

  const positiveMeter = meters.find(
    (m) => !/(hate|fear|jealous|tension|anger|doubt)/i.test(m.id)
  );
  const hateMeter = meters.find((m) => /(hate|fear|jealous|tension|anger|doubt)/i.test(m.id));
  const loveMeter = meters.find((m) => /(love|affection|romance|bond|crush|closeness)/i.test(m.id));
  const isRomanticGenre = /(romance|love|heart|passion|companion|crush|marriage)/i.test(
    `${story.primaryCategory || ''} ${(story.tags || []).join(' ')}`
  );
  const hasWarmTrust = (positiveMeter?.value ?? 40) >= 55;
  const hasHighRomance =
    !isSevere &&
    (((loveMeter?.value ?? 0) >= 60 && (hateMeter?.value ?? 0) <= 35) ||
      (Boolean(story.isYoursCompanion) && (positiveMeter?.value ?? 0) >= 60) ||
      (isRomanticGenre && (positiveMeter?.value ?? 0) >= 75 && (hateMeter?.value ?? 0) <= 25));

  const usedTexts = extractRecentUsedTexts(recentMessages);
  for (const excluded of excludeTexts) {
    const norm = normalizeForMatch(excluded);
    if (norm) usedTexts.add(norm);
  }
  const recentStoryCount = recentMessages.filter((m) => m.role === 'story').length;
  const seedIndex =
    sceneIndex +
    recentStoryCount +
    usedTexts.size +
    hashSeed(trimmedUser) +
    (mode === 'regenerate' ? 7 : 0);

  const focusKeyword = extractFocusKeyword(userMessage);
  const questionFocus = detectQuestionFocus(msgLower);
  const topMemory =
    memories.length > 0
      ? cleanSnippet([...memories].sort((a, b) => (b.importance || 5) - (a.importance || 5))[0]?.summary, 65)
      : storySummary
      ? cleanSnippet(storySummary.split('|').slice(-1)[0], 65)
      : '';

  const synthCtx: SynthContext = {
    language,
    leadName: lead.name,
    leadFirst,
    secondFirst,
    isMaleLead,
    roleShort,
    safeScene,
    baseScene,
    intent,
    category,
    hasWarmTrust,
    hasHighRomance,
    focusKeyword,
    questionFocus,
    memoryHook: stripDoubleQuotes(topMemory),
    seedIndex,
    sceneIndex,
    recentStoryCount,
  };

  let selected: FallbackTemplate;
  let nextScene = safeScene;

  if (language === 'hindi') {
    const v = isMaleLead
      ? {
          looks: 'देखता है',
          stops: 'रुकता है',
          smiles: 'मुस्कुराता है',
          stands: 'खड़ा होता है',
          walks: 'चलता है',
          asks: 'पूछता है',
          his: 'उसकी',
          ready: 'तैयार हूँ',
          afraid: 'डरने वाला',
          deti: 'देता',
          rehti: 'रहता',
          leti: 'लेता',
          jaati: 'जाता',
          chaunkti: 'चौंकता',
          sakti: 'सकता',
          khadi: 'खड़ा',
          rahi: 'रहा',
          karti: 'करता',
          khiskati: 'खिसकाता',
          palatti: 'पलटता',
          karungi: 'करूँगा',
          chahti: 'चाहता',
          paungi: 'पाऊँगा',
          mudti: 'मुड़ता',
          tolti: 'तौलता',
          padhti: 'पढ़ता',
          badhti: 'बढ़ता',
          hichkichati: 'हिचकिचाता',
          sochti: 'सोचता',
          jhukti: 'झुकता',
          daalti: 'डालता',
          nikalti: 'निकालता',
          baatKarti: 'बात करता',
          chhodti: 'छोड़ता',
          lagati: 'लगाता',
          laga: 'लगा',
          samjhti: 'समझता',
        }
      : {
          looks: 'देखती है',
          stops: 'रुकती है',
          smiles: 'मुस्कुराती है',
          stands: 'खड़ी होती है',
          walks: 'चलती है',
          asks: 'पूछती है',
          his: 'उसकी',
          ready: 'तैयार हूँ',
          afraid: 'डरने वाली',
          deti: 'देती',
          rehti: 'रहती',
          leti: 'लेती',
          jaati: 'जाती',
          chaunkti: 'चौंकती',
          sakti: 'सकती',
          khadi: 'खड़ी',
          rahi: 'रही',
          karti: 'करती',
          khiskati: 'खिसकाती',
          palatti: 'पलटती',
          karungi: 'करूँगी',
          chahti: 'चाहती',
          paungi: 'पाऊँगी',
          mudti: 'मुड़ती',
          tolti: 'तौलती',
          padhti: 'पढ़ती',
          badhti: 'बढ़ती',
          hichkichati: 'हिचकिचाती',
          sochti: 'सोचती',
          jhukti: 'झुकती',
          daalti: 'डालती',
          nikalti: 'निकालती',
          baatKarti: 'बात करती',
          chhodti: 'छोड़ती',
          lagati: 'लगाती',
          laga: 'लगी',
          samjhti: 'समझती',
        };

    const pools: Record<ExtendedIntent, FallbackTemplate[]> = {
      threat: [
        {
          narration: `${lead.name} एक कदम पीछे हटकर बेहद सख़्त और तीखी नज़र से तुम्हारी ओर ${v.looks}; ${v.his} आँखों में गुस्सा और झटका साफ़ दिखता है।`,
          dialogue: `हाथ उठाने या ऐसी धमकी देने की सोचना भी मत! अगर तमीज़ से बात नहीं कर सकते, तो यहीं रुक जाओ—मैं किसी की धमकी से ${v.afraid} नहीं हूँ।`,
          ...(secondFirst ? { secondDialogue: `अरे होश में हो क्या? ${leadFirst} से इस तरह बात करने की हिम्मत कैसे हुई?` } : {}),
        },
        {
          narration: `${safeScene} का माहौल एक झटके में ठंडा पड़ जाता है। ${leadFirst} बिल्कुल निडर होकर सीधे तुम्हारे सामने ${v.stands}।`,
          dialogue: `मारने-पीटने की बातें करके क्या साबित करना चाहते हो? अपनी हद में रहो, वरना अभी यहीं से चले जाओ।`,
        },
        {
          narration: `${lead.name} का चेहरा सख़्त हो जाता है; वह अपनी किताब समेटकर बिल्कुल ठंडे लहजे में जवाब ${v.deti} है।`,
          dialogue: `धमकी से किसी को झुकाया नहीं जा सकता। या तो शांत होकर इंसान की तरह बात करो, या यह बातचीत यहीं खत्म समझो।`,
        },
      ],
      apology: [
        {
          narration: `तुम्हारी माफ़ी सुनकर ${lead.name} पल भर खामोश ${v.rehti} है और ध्यान से तुम्हारे चेहरे के भाव ${v.looks}।`,
          dialogue: `सिर्फ़ सॉरी बोल देने से हर बात आसान नहीं हो जाती, पर अच्छा लगा कि तुमने अपनी गलती मानी। आगे से सच में ध्यान रखना।`,
        },
        {
          narration: `${leadFirst} गहरी साँस ${v.leti} है, जैसे गुस्सा थोड़ा कम हो रहा हो।`,
          dialogue: `ठीक है, इस बार मान ${v.leti} हूँ—पर दोबारा वही गलती मत दोहराना।`,
        },
      ],
      affection: [
        {
          narration: `${lead.name} तुम्हारी बात सुनकर पल भर के लिए ठहर ${v.jaati} है; ${v.his} निगाहें अचानक बेहद नर्म पड़ जाती हैं।`,
          dialogue: hasHighRomance
            ? `तुम्हारे मुँह से यह सुनकर दिल को सच में बहुत सुकून मिला... थोड़ा और क़रीब आ जाओ न, आज कोई दूरी नहीं चाहिए।`
            : hasWarmTrust
            ? `तुम्हारे मुँह से यह सुनकर दिल को सच में बहुत अच्छा लगा... बस एक वादा रखो, कभी झूठ मत बोलना।`
            : `इतनी बड़ी बात इतने आराम से मत कहो... मुझे अभी वक़्त चाहिए यह यक़ीन करने के लिए।`,
        },
        {
          narration: `${safeScene} की ख़ामोशी में ${leadFirst} हल्का सा मुस्कुरा कर तुम्हारी आँखों में ${v.looks}।`,
          dialogue: hasHighRomance
            ? `ऐसे पास आकर बात करोगे न, तो मैं कुछ भी बोल नहीं पाऊँगी... बस यहीं मेरे साथ रुके रहो।`
            : `अगर सच में ऐसा महसूस करते हो, तो समय आने पर तुम्हें यह दिखाना भी होगा।`,
        },
        {
          narration: `धीमी साँसों के बीच ${lead.name} बिना किसी संकोच के थोड़ा और क़रीब ${v.walks}।`,
          dialogue: hasHighRomance
            ? `दिल में जो है, अब छिपाने का कोई मतलब नहीं... तुम्हारे साथ यह पल सच में बहुत ख़ास लग रहा है।`
            : `बातें तो प्यारी हैं तुम्हारी, बस देखना है कि साथ कितना सच्चा रहता है।`,
        },
      ],
      sad_comfort: [
        {
          narration: `तुम्हारी उदासी भाँपकर ${lead.name} का लहजा अचानक नरम पड़ जाता है और वह थोड़ा क़रीब ${v.walks}।`,
          dialogue: `अरे, अकेले सब कुछ अंदर दबाकर रखने की ज़रूरत नहीं है। खुलकर बताओ, किस बात ने इतना परेशान कर रखा है?`,
        },
        {
          narration: `${leadFirst} शांत भाव से तुम्हारे पास रुककर धीरे से ${v.baatKarti} है।`,
          dialogue: `मुश्किल वक़्त आता है, पर चुप रहने से बोझ कम नहीं होता। थोड़ा खुलकर बोलो, मैं सुन ${v.rahi} हूँ।`,
        },
      ],
      secret_promise: [
        {
          narration: `${lead.name} आसपास नज़र ${v.daalti} है और आवाज़ बिल्कुल धीमी कर ${v.leti} है।`,
          dialogue: `वादा करना आसान है, निभाना मुश्किल। अगर सच में साथ देने का मन है, तो आज से कोई बात छिपाना मत।`,
        },
      ],
      ask_food_sleep: [
        {
          narration: `तुम्हारा यह सवाल सुनकर ${lead.name} हल्का सा ${v.chaunkti} है और चेहरे पर सहज मुस्कान आती है।`,
          dialogue: `इतनी भागदौड़ में अभी ठीक से खाने-पीने और आराम का वक़्त ही कहाँ मिला! तुमने तो खाना खा लिया न, या ऐसे ही भटक रहे हो?`,
        },
      ],
      praise_compliment: [
        {
          narration: `तारीफ़ सुनकर ${lead.name} पल भर के लिए नज़रें झुका ${v.leti} है, फिर सँभलकर तुम्हारी ओर ${v.looks}।`,
          dialogue: hasWarmTrust
            ? `शुक्रिया... तुम्हारे मुँह से यह सुनकर सच में बहुत अच्छा लगा।`
            : `मक्खन लगाने से मैं इतनी जल्दी पिघलने ${v.afraid === 'डरने वाला' ? 'वाला' : 'वाली'} नहीं हूँ—पर ठीक है, शुक्रिया।`,
        },
      ],
      ask_time_plan: [
        {
          narration: `${lead.name} घड़ी की ओर देखकर आगे के समय का हिसाब ${v.lagati} है।`,
          dialogue: `फ़िलहाल ${baseScene} में ज़्यादा देर रुकना ठीक नहीं रहेगा। आज ही ज़रूरी बात तय करके निकलते हैं।`,
        },
      ],
      bye_pause: [
        {
          narration: `${lead.name} अपनी चीज़ें समेटते हुए तुम्हारी तरफ़ अंतिम निगाह से ${v.looks}।`,
          dialogue: `ठीक है, अभी के लिए इतना काफी है। ध्यान रखना—अगली बार मिलें तो अधूरी बात यहीं से शुरू करेंगे।`,
          nextScene: `${baseScene} — विदाई का पल`,
        },
      ],
      ask_identity: [
        {
          narration: `${lead.name} हल्की सी हैरानी के साथ एक पल तुम्हें ${v.looks} और फिर शांत स्वर में जवाब ${v.deti} है।`,
          dialogue: `मैं ${lead.name} हूँ—${roleShort}। लगता है तुम्हारा ध्यान कहीं और भटक रहा है, जो मेरा नाम भी पूछना पड़ रहा है!`,
        },
        {
          narration: `${leadFirst} सिर थोड़ा सा झुकाकर तुम्हारी तरफ़ ${v.looks}।`,
          dialogue: `${lead.name}—और इस वक़्त ${safeScene} में तुम्हारे साथ ही ${v.khadi} हूँ। अब याद आया, या मज़ाक़ कर रहे हो?`,
        },
      ],
      ask_wellbeing: [
        {
          narration: `तुम्हारा सवाल सुनकर ${lead.name} हल्की साँस ${v.chhodti} है और तुम्हारी तरफ़ ${v.looks}।`,
          dialogue: hasWarmTrust
            ? `अब पहले से काफ़ी बेहतर हूँ। तुम सुनाओ, सब ठीक चल रहा है न?`
            : `ठीक ही हूँ... बस काम और आसपास की बातों से थोड़ा दिमाग़ थक गया है। तुम बताओ, कैसे याद किया?`,
        },
        {
          narration: `${leadFirst} अपनी जगह सँभालते हुए हल्के से सिर हिलाकर ${v.smiles}।`,
          dialogue: `मैं ठीक हूँ, शुक्रिया पूछने के लिए। वैसे आज कुछ ज़्यादा ही ध्यान दे रहे हो मुझ पर?`,
        },
      ],
      ask_activity: [
        {
          narration: `${lead.name} अपने हाथ में पकड़ी चीज़ों की ओर इशारा करते हुए तुम्हारी ओर ${v.looks}।`,
          dialogue: `यहीं ${safeScene} में हूँ और अपना अधूरा काम निपटा ${v.rahi} हूँ। तुम क्या ढूँढते हुए यहाँ आ पहुँचे?`,
        },
        {
          narration: `${leadFirst} पल भर रुककर आसपास नज़र ${v.daalti} है।`,
          dialogue: `अभी तो बस यहीं माहौल को सँभालने में ${v.laga} हूँ। तुम्हें कुछ काम था मुझसे?`,
        },
      ],
      ask_desire: [
        {
          narration: `${lead.name} तुम्हारी बात सुनकर पल भर को थम ${v.jaati} है; ${v.his} आँखों में गहरी अपनायत चमक उठती है।`,
          dialogue: hasHighRomance
            ? `सच पूछो तो मैं बस यही ${v.chahti} हूँ कि तुम बिना किसी झिझक के मेरे क़रीब रहो और हम ऐसे ही खुलकर बात करते रहें।`
            : hasWarmTrust
            ? `मैं बस इतना ${v.chahti} हूँ कि हमारे बीच कोई दीवार न रहे—सीधी और सच्ची बात हो।`
            : `फ़िलहाल तो मैं बस यही ${v.chahti} हूँ कि तुम अपनी बात ईमानदारी से साफ़ रखो।`,
        },
        {
          narration: `${leadFirst} हल्की मुस्कान के साथ निगाहें मिलाकर ${v.smiles}।`,
          dialogue: `मेरे मन की बात? बस इतना ही कि इस पल को अधूरा न छोड़ा जाए...`,
        },
      ],
      ask_relationship: [
        {
          narration: `${lead.name} कुछ सेकंड बिल्कुल चुप ${v.rehti} है, फिर ईमानदारी से तुम्हारी ओर ${v.looks}।`,
          dialogue: hasWarmTrust
            ? `नाराज़गी उतनी नहीं रही अब... सच कहूँ तो पहले से कहीं ज़्यादा भरोसा करने ${v.laga} हूँ तुम पर।`
            : `नाराज़गी की बात नहीं है—बस मैं इतनी जल्दी किसी पर भरोसा नहीं कर ${v.paungi}। वक़्त ही तय करेगा सब।`,
        },
        {
          narration: `${leadFirst} निगाहें मिलाकर शांत स्वर में अपनी बात ${v.rehti} है।`,
          dialogue: `अगर तुम्हें सच में फ़र्क पड़ता है, तो सवाल पूछने के बजाय अपने व्यवहार से दिखाओ।`,
        },
      ],
      topic_work: [
        {
          narration: `${lead.name} तुरंत काम पर ध्यान लगाते हुए अपने नोट्स और फाइल आगे ${v.khiskati} है।`,
          dialogue: `चलो बढ़िया है, कम से कम पढ़ाई और काम की फ़िक्र तो है तुम्हें! पहले अपनी बात साफ़ रखो, फिर अगला हिस्सा बाँट लेते हैं।`,
        },
        {
          narration: `${leadFirst} पन्ना ${v.palatti} है और पेन की ओर इशारा ${v.karti} है।`,
          dialogue: `प्रोजेक्ट और बाकी काम समय पर पूरा तभी होगा जब हम बिना बहस किए एक साथ काम करेंगे। शुरू करें?`,
        },
      ],
      hangout: [
        {
          narration: `तुम्हारी बात सुनकर ${lead.name} थोड़ा ${v.chaunkti} है, फिर ${v.his} चेहरे पर हल्की सी मुस्कान आती है।`,
          dialogue: `चाय या कॉफी का आइडिया बुरा नहीं है—थोड़ी देर बैठकर शांत दिमाग़ से बात हो जाएगी। चलो, ले चलते हो या यहीं मंगवाएँ?`,
        },
        {
          narration: `${leadFirst} हल्के से कंधे उचकाकर तुम्हारी तरफ़ ${v.looks}।`,
          dialogue: `ठीक है, थोड़ी देर ब्रेक लेने में कोई बुराई नहीं है।`,
        },
      ],
      greeting: [
        {
          narration: `${lead.name} हल्की सी नज़र उठाकर तुम्हारी ओर ${v.looks} और अपनी किताब एक तरफ़ सरका ${v.deti} है।`,
          dialogue: `सलाम... कम से कम तुम वक़्त पर तो आ गए। कहो, क्या बात करनी थी?`,
        },
        {
          narration: `${safeScene} के बीच ${leadFirst} अपनी जगह संभालकर ${v.stops}।`,
          dialogue: `हलो। आज तुम्हारा अंदाज़ थोड़ा बदला हुआ सा लग रहा है—सब ठीक है न?`,
        },
      ],
      continue_action: [
        {
          narration: `${lead.name} अपनी चीज़ें समेटकर ${v.stands} और तुम्हारे साथ आगे बढ़ने का इशारा ${v.karti} है।`,
          dialogue: `ठीक है, चलते हैं। लेकिन रास्ते में मेरी एक शर्त रहेगी—बात आधी मत छोड़ना।`,
          nextScene: `${baseScene} — आगे का रास्ता`,
        },
        {
          narration: `${safeScene} से निकलने से पहले ${leadFirst} एक पल ठहरकर आसपास ${v.looks} और फिर कदम आगे ${v.badhti} है।`,
          dialogue: `चलो फिर, देर किस बात की। बताओ अब कहाँ चलना है?`,
          nextScene: `${baseScene} — नया मोड़`,
        },
      ],
      agreement: [
        {
          narration: `${lead.name} हल्के से सिर हिलाकर तुम्हारी सहमति पर ध्यान ${v.deti} है और थोड़ा सहज होकर ${v.looks}।`,
          dialogue: `अच्छा है कि कम से कम इस बात पर हम एक राय हैं। अब बोलो, क्या करना चाहते हो?`,
        },
        {
          narration: `${leadFirst} के चेहरे पर हल्की सी राहत दिखती है।`,
          dialogue: `ठीक है, मान लिया। अब इसी तरह अपनी बात पर क़ायम भी रहना।`,
        },
      ],
      refusal: [
        {
          narration: `${lead.name} की निगाहें तुरंत तुम पर टिक जाती हैं; ${v.his} आवाज़ में हल्की सख़्ती उभर आती है।`,
          dialogue: `मना करने का कोई ठोस कारण भी है तुम्हारे पास, या बस मेरी बात टालने का मन है?`,
        },
        {
          narration: `पल भर की ख़ामोशी के बाद ${leadFirst} अपनी जगह पर ${v.stops}।`,
          dialogue: `ठीक है, ज़बरदस्ती नहीं ${v.karungi}—पर अपनी वजह तो साफ़ बता दो।`,
        },
      ],
      question: [
        {
          narration: `तुम्हारा सवाल सुनकर ${lead.name} एक सेकंड ${v.sochti} है और फिर सीधे तुम्हारी आँखों में ${v.looks}।`,
          dialogue: `सीधा जवाब दूँ? असल बात उतनी आसान नहीं है जितनी बाहर से दिखती है—जो पूछ रहे हो उसके पीछे पूरी कहानी जुड़ी है।`,
        },
        {
          narration: `${leadFirst} अपनी आवाज़ थोड़ी धीमी करके तुम्हारी तरफ़ ${v.jhukti} है।`,
          dialogue: `अच्छा सवाल है, पर पहले यह बताओ—अगर मैं पूरा सच बता दूँ तो तुम क्या करोगे?`,
        },
      ],
      emotional: [
        {
          narration: `${lead.name} तुम्हारी बात सुनकर एक पल को ठहर ${v.jaati} है; ${v.his} निगाहें पहले से ज़्यादा गहरी और नरम हो जाती हैं।`,
          dialogue: `इतने साफ़ दिल से बोलोगे तो मैं नाराज़ रह भी कैसे ${v.paungi}। बताओ, सच में दिल में क्या है?`,
        },
        {
          narration: `${safeScene} की हल्की ख़ामोशी में ${leadFirst} थोड़ा क़रीब आकर ${v.stops}।`,
          dialogue: `मुझे नहीं पता था तुम इस तरह सोचते हो। बस एक वादा रखो—झूठ कभी मत बोलना।`,
        },
      ],
      tease: [
        {
          narration: `${lead.name} के होठों के कोने हल्के से ऊपर उठते हैं, हालांकि वह गंभीर दिखने की पूरी कोशिश ${v.karti} है।`,
          dialogue: `बड़ी जल्दी मज़ाक़ सूझने लगा तुम्हें! ध्यान यहीं रखो, वरना फिर कहोगे कि मैंने टोका।`,
        },
        {
          narration: `${leadFirst} एक भौं उठाकर तुम्हारी ओर ${v.looks}।`,
          dialogue: `इतनी हँसी किस खुशी में? कोई नई शरारत सूझ रही है क्या?`,
        },
      ],
      conflict: [
        {
          narration: `${safeScene} का माहौल अचानक भारी हो जाता है। ${lead.name} सीधे तुम्हारी तरफ़ ${v.mudti} है।`,
          dialogue: `अगर तुम्हें लगता है कि ऊँची आवाज़ से बात खत्म हो जाएगी, तो तुम मुझे अभी ठीक से समझे नहीं हो।`,
          ...(secondFirst ? { secondDialogue: `${leadFirst}, माहौल और बिगड़ने से पहले एक बार शांति से बात कर लो।` } : {}),
        },
        {
          narration: `${leadFirst} अपनी बाहें बाँधकर बिल्कुल सख़्त लहजे में तुम्हारे सामने ${v.stands}।`,
          dialogue: `हद में रहकर बात करो। बहस जीतने से ज़्यादा ज़रूरी है कि तमीज़ न भूली जाए।`,
        },
      ],
      mystery: [
        {
          narration: `${safeScene} में एक अनकहा तनाव तैर रहा है। ${lead.name} आसपास देखकर अपनी आवाज़ धीमी कर ${v.leti} है।`,
          dialogue: `यहाँ हर कोई कुछ न कुछ छिपा रहा है। अगर सच तक पहुँचना है तो बहुत ध्यान से कदम रखना होगा।`,
        },
        {
          narration: `${leadFirst} दरवाज़े की तरफ़ ${v.looks} और फिर तुम्हारे क़रीब आकर धीरे से ${v.baatKarti} है।`,
          dialogue: `अभी ज़्यादा शोर मत मचाओ। पहले देख लें कि किस पर भरोसा किया जा सकता है।`,
        },
      ],
      decision: [
        {
          narration: `${lead.name} तुम्हारी तरफ़ देखकर फ़ैसले के पल को ${v.tolti} है।`,
          dialogue: `यहाँ से दो रास्ते निकलते हैं—अब तय तुम्हें करना है कि सही विकल्प चुनना है या जल्दबाज़ी करनी है।`,
        },
      ],
      transition: [
        {
          narration: `वक़्त के साथ दृश्य थोड़ा आगे सरकता है। ${lead.name} तुम्हारी तरफ़ देखकर अगले कदम का इंतज़ार ${v.karti} है।`,
          dialogue: `हम यहाँ ज़्यादा देर नहीं रुक सकते। जो तय करना है, चलते-चलते साफ़ शब्दों में कह दो।`,
          nextScene: `${baseScene} — अगला मोड़`,
        },
      ],
      dramatic: [
        {
          narration: `${safeScene} में अचानक सन्नाटा पसर जाता है। ${lead.name} का चेहरा बिल्कुल सख़्त हो जाता है।`,
          dialogue: `हर बात की एक सीमा होती है—और आज वह सीमा पार हो चुकी है।`,
        },
      ],
      dialogue: [
        {
          narration: `${lead.name} तुम्हारी बात सुनकर पल भर ${v.sochti} है और सीधे तुम्हारी आँखों में ${v.looks}।`,
          dialogue: `जो तुम कह रहे हो, उस पर भरोसा करने से पहले मुझे साफ़ वजह चाहिए। खुलकर बोलो।`,
        },
        {
          narration: `${leadFirst} हल्का सा सिर झुकाकर तुम्हारे चेहरे के भाव ${v.padhti} है।`,
          dialogue: `तुम्हारी इस बात का मतलब क्या समझूँ मैं? सीधा और साफ़ बोलो, घुमाओ मत।`,
        },
      ],
    };

    const overflowBank: FallbackTemplate[] = isSevere
      ? [...pools.conflict, ...pools.threat]
      : [...pools.dialogue, ...pools.question, ...pools.agreement, ...pools.ask_time_plan];
    selected = pickNonRepeatingTemplate(pools[intent] || pools.dialogue, overflowBank, usedTexts, synthCtx);
  } else if (language === 'english') {
    const p = isMaleLead ? { sub: 'he', obj: 'him', pos: 'his' } : { sub: 'she', obj: 'her', pos: 'her' };

    const pools: Record<ExtendedIntent, FallbackTemplate[]> = {
      threat: [
        {
          narration: `${lead.name} steps back sharply, ${p.pos} eyes narrowing with sudden shock and cold anger.`,
          dialogue: `Don't even think about threatening or laying a hand on me! Watch your tone right now—I'm not scared of you.`,
          ...(secondFirst ? { secondDialogue: `Hey! Back off—how dare you talk to ${leadFirst} like that?` } : {}),
        },
        {
          narration: `The air in ${safeScene} goes ice-cold as ${leadFirst} refuses to flinch, squaring ${p.pos} shoulders.`,
          dialogue: `Do you really think intimidation works on me? Apologize or leave right now.`,
        },
        {
          narration: `${lead.name} shuts ${p.pos} notebook slowly, keeping ${p.pos} gaze locked on yours without blinking.`,
          dialogue: `Say that again and we're completely done here. Speak with basic respect or walk away.`,
        },
      ],
      apology: [
        {
          narration: `${lead.name} goes quiet for a beat, studying whether your apology is genuine.`,
          dialogue: `Saying sorry doesn't magically erase everything—but I appreciate that you owned up to it. Just mean it going forward.`,
        },
        {
          narration: `${leadFirst} lets out a small breath, some of the tension leaving ${p.pos} shoulders.`,
          dialogue: `Alright... I hear you. Let's not make the same mistake twice.`,
        },
      ],
      affection: [
        {
          narration: `${lead.name} freezes for a quiet heartbeat, ${p.pos} gaze softening completely at your words.`,
          dialogue: hasHighRomance
            ? `Hearing you say that right here makes every wall disappear... come a little closer, I don't want any distance tonight.`
            : hasWarmTrust
            ? `Hearing you say that honestly means more to me than I expected. Just promise you won't hide the truth from me.`
            : `Careful saying things like that so easily... I still need time to be sure you mean every word.`,
        },
        {
          narration: `In the hush of ${safeScene}, ${leadFirst} shifts gently beside you and meets your eyes.`,
          dialogue: hasHighRomance
            ? `When you get this close, I stop worrying about everything else... just stay right here with me.`
            : `Words are easy—if you really feel that way, prove it through what you do.`,
        },
        {
          narration: `${lead.name} lets out a quiet, unguarded breath and leans in just a fraction.`,
          dialogue: hasHighRomance
            ? `No games anymore... being this close to you is honestly all I wanted.`
            : `You really know how to make me pause, don't you?`,
        },
      ],
      sad_comfort: [
        {
          narration: `Noticing the weight behind your voice, ${lead.name} softens immediately and steps closer.`,
          dialogue: `Hey—you don't have to carry all of that silently. Tell me what's actually weighing on you right now.`,
        },
        {
          narration: `${leadFirst} pauses at ${baseScene}, offering calm quiet support.`,
          dialogue: `Take a breath. Whatever went wrong, let's talk through it one piece at a time.`,
        },
      ],
      secret_promise: [
        {
          narration: `${lead.name} glances down the hallway of ${baseScene} and lowers ${p.pos} voice.`,
          dialogue: `A promise only counts when things get hard. If you're really in this with me, don't keep secrets anymore.`,
        },
      ],
      ask_food_sleep: [
        {
          narration: `${lead.name} blinks in mild surprise, the sharp tension easing into a faint smile.`,
          dialogue: `Honestly, I've barely had time to grab a proper meal or rest today. Did you at least eat something, or have you been running on empty too?`,
        },
      ],
      praise_compliment: [
        {
          narration: `A brief flicker of surprise crosses ${lead.name}'s face before ${p.sub} tries to stay composed.`,
          dialogue: hasWarmTrust
            ? `Thanks... hearing that from you actually helps more than I'll admit out loud.`
            : `Flattery won't throw me off guard that easily—but thank you anyway.`,
        },
      ],
      ask_time_plan: [
        {
          narration: `${lead.name} checks the time and scans the quiet edge of ${baseScene}.`,
          dialogue: `Staying stuck here won't solve anything. Let's settle what matters right now and move on before it gets late.`,
        },
      ],
      bye_pause: [
        {
          narration: `${lead.name} gathers ${p.pos} belongings slowly and gives you one last steady glance.`,
          dialogue: `Alright, let's pause here for now. Take care—and pick this back up right where we left off next time.`,
          nextScene: `${baseScene} — Parting Moment`,
        },
      ],
      ask_identity: [
        {
          narration: `${lead.name} blinks in mild disbelief, tilting ${p.pos} head slightly.`,
          dialogue: `I'm ${lead.name}—${roleShort}. How did you already forget who you're talking to right here in ${safeScene}?`,
        },
        {
          narration: `${leadFirst} folds ${p.pos} arms with a dry, observant look.`,
          dialogue: `${lead.name}. Right across from you. What kind of distraction has your head spinning today?`,
        },
      ],
      ask_wellbeing: [
        {
          narration: `${lead.name} exhales softly and glances at you with quiet honesty.`,
          dialogue: hasWarmTrust
            ? `Doing better now, actually. What about you—everything alright on your end?`
            : `I'm managing, just a lot on my plate right now. Why do you ask?`,
        },
        {
          narration: `${leadFirst} shifts ${p.pos} posture slightly, surprising ${p.pos}self by answering calmly.`,
          dialogue: `I'm okay, thanks for asking. Didn't expect you to check in like that.`,
        },
      ],
      ask_activity: [
        {
          narration: `${lead.name} gestures subtly to what's in front of ${p.obj} at ${safeScene}.`,
          dialogue: `Right here in ${safeScene}, trying to stay focused on what I came to finish. Did you need something?`,
        },
      ],
      ask_desire: [
        {
          narration: `${lead.name} meets your eyes quietly, a soft warmth replacing ${p.pos} usual guard.`,
          dialogue: hasHighRomance
            ? `Honestly? All I really want right now is for you to stay close, be real with me, and not pull away.`
            : hasWarmTrust
            ? `I just want honesty between us—no walls, no guessing, just being present right here.`
            : `What do I want? Plain honesty first, without games or half-answers.`,
        },
        {
          narration: `${leadFirst} offers a faint, genuine smile as ${p.sub} steps a little closer.`,
          dialogue: `You already know what matters most to me—just stay right here with me.`,
        },
      ],
      ask_relationship: [
        {
          narration: `${lead.name} holds your gaze steadily, weighing how honest to be.`,
          dialogue: hasWarmTrust
            ? `I'm not as mad as I was before—you've actually been proving you're worth trusting.`
            : `It's not even about anger—it takes time to earn real trust. Right now I'm still watching how you treat me.`,
        },
      ],
      topic_work: [
        {
          narration: `${lead.name} taps ${p.pos} notes and leans toward the task immediately.`,
          dialogue: `Good, at least you care about getting the work done properly. Let's divide our parts clearly and finish without drama.`,
        },
      ],
      hangout: [
        {
          narration: `${lead.name} blinks in surprise, the faintest trace of a smile tugging at ${p.pos} lips.`,
          dialogue: `Coffee or tea actually sounds pretty good right now—a quick break away from the noise might help us talk properly.`,
        },
      ],
      greeting: [
        {
          narration: `${lead.name} looks up slowly, setting ${p.pos} notes aside as you step closer.`,
          dialogue: `Hey. You actually showed up on time—what's on your mind?`,
        },
        {
          narration: `Across ${safeScene}, ${leadFirst} meets your gaze with calm curiosity.`,
          dialogue: `Hi. You look like you came here to say something specific—go ahead.`,
        },
      ],
      continue_action: [
        {
          narration: `${lead.name} gathers ${p.pos} things and motions toward the exit with a steady glance.`,
          dialogue: `Alright, let's move. Keep up—and tell me where we're headed.`,
          nextScene: `${baseScene} — Moving Forward`,
        },
        {
          narration: `${leadFirst} takes a quick look down the hallway before stepping alongside you.`,
          dialogue: `Okay, I'm coming. Just don't leave things half-said on the way.`,
          nextScene: `${baseScene} — Next Chapter`,
        },
      ],
      agreement: [
        {
          narration: `${lead.name} gives a small, approving nod, ${p.pos} guarded posture easing slightly.`,
          dialogue: `Glad we're on the same page for once. So what do you want to do next?`,
        },
        {
          narration: `A faint spark of relief crosses ${leadFirst}'s face as your answer settles in.`,
          dialogue: `Alright, fair enough. Hold up your end of it though.`,
        },
      ],
      refusal: [
        {
          narration: `${lead.name}'s eyes narrow slightly, catching the edge in your answer.`,
          dialogue: `If you're saying no, at least tell me the real reason behind it.`,
        },
        {
          narration: `Silence stretches across ${safeScene} while ${leadFirst} studies your resolve.`,
          dialogue: `Fine, I won't force your hand—just explain what changed.`,
        },
      ],
      question: [
        {
          narration: `${lead.name} pauses over your question, weighing how much truth to share right now.`,
          dialogue: `You want the honest answer? Nothing about this is as simple as it looks—there's more going on behind what you just asked.`,
        },
        {
          narration: `${leadFirst} lowers ${p.pos} voice, glancing briefly over one shoulder.`,
          dialogue: `Good question—but before I answer, tell me how you'll react if you don't like the truth.`,
        },
      ],
      emotional: [
        {
          narration: `${lead.name} pauses for a quiet heartbeat, ${p.pos} expression softening as your words settle between you.`,
          dialogue: `Don't say things like that unless you mean every word. Tell me honestly—what's going on inside your head?`,
        },
      ],
      tease: [
        {
          narration: `The corner of ${lead.name}'s mouth twitches upward before ${p.sub} tries to hide it.`,
          dialogue: `Careful with that grin—keep focusing or you'll regret teasing me later.`,
        },
        {
          narration: `${leadFirst} arches an eyebrow, secretly amused.`,
          dialogue: `Always joking around? Let's see how funny you are when things actually matter.`,
        },
      ],
      conflict: [
        {
          narration: `Tension sharpens across ${safeScene}. ${lead.name} folds ${p.pos} arms, refusing to blink first.`,
          dialogue: `Watch how you speak to me. Raising your voice won't make me back down.`,
          ...(secondFirst ? { secondDialogue: `${leadFirst}, hold on—let's keep cool before this blows up.` } : {}),
        },
        {
          narration: `${leadFirst} takes a measured step forward, voice dropping into steel.`,
          dialogue: `Enough with the attitude—either speak calmly or walk away right now.`,
        },
      ],
      mystery: [
        {
          narration: `${lead.name} glances toward the shadows around ${safeScene} and lowers ${p.pos} voice.`,
          dialogue: `Keep your eyes open—someone here isn't telling the whole truth.`,
        },
      ],
      decision: [
        {
          narration: `${lead.name} watches you closely, waiting for a clear decision.`,
          dialogue: `Your call—choose carefully before we commit either way.`,
        },
      ],
      transition: [
        {
          narration: `The moment shifts forward as you move through ${safeScene}. ${lead.name} looks to you for the next cue.`,
          dialogue: `Let's talk somewhere quieter before someone interrupts us.`,
          nextScene: `${baseScene} — Moving Forward`,
        },
      ],
      dramatic: [
        {
          narration: `Silence drops over ${safeScene}. ${lead.name} doesn't look away for a second.`,
          dialogue: `No more half-truths. Put everything on the table right now.`,
        },
      ],
      dialogue: [
        {
          narration: `${lead.name} takes in what you just said, keeping ${p.pos} eyes locked on yours.`,
          dialogue: `Wait—what exactly are you trying to say right now? Be straight with me.`,
        },
        {
          narration: `${leadFirst} leans forward slightly, reading the tone behind your words.`,
          dialogue: `You're holding something back, aren't you? Give me the real version.`,
        },
      ],
    };

    const overflowBank: FallbackTemplate[] = isSevere
      ? [...pools.conflict, ...pools.threat]
      : [...pools.dialogue, ...pools.question, ...pools.agreement, ...pools.ask_time_plan];
    selected = pickNonRepeatingTemplate(pools[intent] || pools.dialogue, overflowBank, usedTexts, synthCtx);
  } else {
    // Natural Hinglish
    const p = isMaleLead
      ? {
          looks: 'dekhta hai',
          stops: 'rukta hai',
          smiles: 'muskurata hai',
          stands: 'khada hota hai',
          walks: 'chalta hai',
          listens: 'sunta hai',
          keeps: 'rakhta hai',
          her: 'uski',
          hers: 'uske',
          ready: 'tayyar hoon',
          she: 'woh',
          darr: 'darrne wala',
          khadi: 'khada',
          rehti: 'rehta',
          leti: 'leta',
          jaati: 'jaata',
          rukti: 'rukta',
          karti: 'karta',
          chaunkti: 'chaunkta',
          daalti: 'daalta',
          deti: 'deta',
          tolti: 'tolta',
          chhodti: 'chhodta',
          rahi: 'raha',
          chahti: 'chahta',
          kehti: 'kehta',
          lagi: 'laga',
          rakhti: 'rakhta',
          palatti: 'palatta',
          badhati: 'badhata',
          badhti: 'badhta',
          karungi: 'karunga',
          paungi: 'paunga',
          daudati: 'daudata',
          padhti: 'padhta',
          samajhti: 'samajhta',
          sakta: 'sakta',
        }
      : {
          looks: 'dekhti hai',
          stops: 'rukti hai',
          smiles: 'muskurati hai',
          stands: 'khadi hoti hai',
          walks: 'chalti hai',
          listens: 'sunti hai',
          keeps: 'rakhti hai',
          her: 'uski',
          hers: 'uske',
          ready: 'tayyar hoon',
          she: 'woh',
          darr: 'darrne wali',
          khadi: 'khadi',
          rehti: 'rehti',
          leti: 'leti',
          jaati: 'jaati',
          rukti: 'rukti',
          karti: 'karti',
          chaunkti: 'chaunkti',
          daalti: 'daalti',
          deti: 'deti',
          tolti: 'tolti',
          chhodti: 'chhodti',
          rahi: 'rahi',
          chahti: 'chahti',
          kehti: 'kehti',
          lagi: 'lagi',
          rakhti: 'rakhti',
          palatti: 'palatti',
          badhati: 'badhati',
          badhti: 'badhti',
          karungi: 'karungi',
          paungi: 'paungi',
          daudati: 'daudati',
          padhti: 'padhti',
          samajhti: 'samajhti',
          sakta: 'sakti',
        };

    const pools: Record<ExtendedIntent, FallbackTemplate[]> = {
      threat: [
        {
          narration: `${lead.name} ek dam peeche hat kar behad sakht aur teekhi nazar se tumhe ${p.looks}—aankhon mein shock bhi hai aur saaf gussa bhi.`,
          dialogue: `Haath uthane ya marne ki dhamki dene ki sochna bhi mat! Agar tameez se baat nahi kar sakte toh yahin ruk jao—main kisi se ${p.darr} nahi hoon.`,
          ...(secondFirst ? { secondDialogue: `Oye hosh mein hai kya? ${leadFirst} se aisi dhamki bhari baat karne ki himmat kaise hui?` } : {}),
        },
        {
          narration: `${safeScene} ka mahaul ek jhatke mein heavy ho jaata hai. ${leadFirst} bina palke jhapkaye tumhare saamne ${p.stands}.`,
          dialogue: `Marunga bol kar kya daraane ki koshish kar rahe ho? Apni limit mein raho, warna yahin se nikal jao.`,
        },
        {
          narration: `${lead.name} apni book ya bag tight pakad kar gusse mein seedhi aankhon mein ${p.looks}.`,
          dialogue: `Dhamki kisi aur ko dikhana! Ya toh abhi maafi maang kar shant ho jao, warna yeh baat yahin khatam samjho.`,
        },
      ],
      apology: [
        {
          narration: `Tumhari maafi sun kar ${lead.name} ek pal khamosh ${p.rehti} hai aur gaur se tumhare chehre ke bhaav ${p.looks}.`,
          dialogue: `Sirf sorry bol dene se baat khatam nahi hoti, par achha laga tumne apni galti maani. Ab aage se sach mein khayal rakhna.`,
        },
        {
          narration: `${leadFirst} ek gehri saans ${p.chhodti} hai, jaise thoda sa gussa pighal raha ho.`,
          dialogue: `Theek hai, is baar maaf kiya—par dobara aisi baat ya badtameezi nahi chalegi.`,
        },
      ],
      affection: [
        {
          narration: `${lead.name} tumhari baat sun kar ek pal ke liye bilkul ruk ${p.jaati} hai; ${p.her} nazrein behad narm pad jaati hain.`,
          dialogue: hasHighRomance
            ? `Tumhare muh se yeh sun kar dil ko sach mein bahut sukoon mila... thoda aur paas aao na, aaj koi doori nahi chahiye.`
            : hasWarmTrust
            ? `Tumhare muh se yeh sun kar sach mein bahut achha laga... bas vaada rakhna ki kabhi jhooth nahi bologe.`
            : `Itni badi baat itni aasaani se mat kaho... mujhe abhi waqt chahiye tumhare iradon par yakeen karne ke liye.`,
        },
        {
          narration: `${safeScene} ki khamoshi mein ${leadFirst} halka sa muskura kar tumhari aankhon mein ${p.looks}.`,
          dialogue: hasHighRomance
            ? `Aise paas aa kar bologe na, toh main khud ko rok nahi ${p.paungi}... bas yahin mere saath raho na.`
            : `Sirf baaton se dil nahi jeeta jaata—agar sach mein aisa feel karte ho, toh dikhana bhi hoga.`,
        },
        {
          narration: `Dheemi saanson ke beech ${lead.name} bina kisi jhijhak ke thoda aur qareeb ${p.walks}.`,
          dialogue: hasHighRomance
            ? `Ab koi bahana ya dikhawa nahi rakhna... bas tumhara saath aur yeh pal chahiye mujhe.`
            : `Baat toh badi pyaari ki hai tumne... bas dekhna hai sach kitni der tikta hai.`,
        },
      ],
      sad_comfort: [
        {
          narration: `Tumhari aawaz ki udaasi samajh kar ${lead.name} ki sakhti ek pal mein narm pad jaati hai aur woh paas ${p.walks}.`,
          dialogue: `Arre, aise akela chup rehne se tension kam nahi hogi. Khul kar batao—kya baat hai jo tumhe itna pareshan kar rahi hai?`,
        },
        {
          narration: `${leadFirst} bina kuch toke tumhare paas ${p.rukti} hai aur dheemi aawaz mein ${p.kehti} hai.`,
          dialogue: `Halki saans lo aur aaram se bolo. Chahe jo bhi dikkat ho, chhupane se zyada behtar hai baat share karna.`,
        },
      ],
      secret_promise: [
        {
          narration: `${lead.name} aas-paas nazar dauda kar apni aawaz bilkul dheemi kar ${p.leti} hai.`,
          dialogue: `Vaada toh har koi kar deta hai, par nibhana mushkil hota hai. Agar sach mein saath ho, toh ab koi raaz chhupana mat.`,
        },
      ],
      ask_food_sleep: [
        {
          narration: `Tumhari parwah sun kar ${lead.name} thoda ${p.chaunkti} hai, phir ${p.her} chehre par halka sa sukun aata hai.`,
          dialogue: `Itni bhagdaud mein abhi theek se khana ya aaram karne ka waqt hi kahan mila! Tumne kuch khaya piya, ya subah se aise hi ghoom rahe ho?`,
        },
      ],
      praise_compliment: [
        {
          narration: `Taareef sun kar ${lead.name} ek second ke liye nazar jhuka ${p.leti} hai, phir muskurahat chhupate hue tumhe ${p.looks}.`,
          dialogue: hasWarmTrust
            ? `Thanks... tumhare muh se yeh sun kar sach mein bahut achha laga.`
            : `Itni aasaani se taareef karke mujhe pighlaane ki koshish mat karo—par haan, thanks.`,
        },
      ],
      ask_time_plan: [
        {
          narration: `${lead.name} apni ghadi par ek nazar daal kar aage ka waqt ${p.tolti} hai.`,
          dialogue: `Yahan ${baseScene} mein aur waqt zaya karne se fayda nahi. Jo decide karna hai aaj hi final karke nikalte hain.`,
        },
      ],
      bye_pause: [
        {
          narration: `${lead.name} apna bag aur notes samet-te hue aakhiri baar tumhari taraf ${p.looks}.`,
          dialogue: `Theek hai, abhi ke liye itna kaafi hai. Apna dhyaan rakhna—agli mulaqat mein yahin se baat aage badhayenge.`,
          nextScene: `${baseScene} — Vidaai Ka Pal`,
        },
      ],
      ask_identity: [
        {
          narration: `${lead.name} halki hairaani se ek eyebrow utha kar tumhe ${p.looks}.`,
          dialogue: `Main ${lead.name} hoon—${roleShort}. Lagta hai tumhara dhyaan kahin aur hi hai jo mera naam puchhna pad raha hai!`,
        },
        {
          narration: `${leadFirst} apne haath baandh kar seedha tumhe ${p.looks}.`,
          dialogue: `${lead.name}—yahi ${safeScene} mein tumhare saamne ${p.khadi} hoon. Itni jaldi bhool gaye ya mazaak kar rahe ho?`,
        },
      ],
      ask_wellbeing: [
        {
          narration: `Tumhara sawaal sun kar ${lead.name} halki saans ${p.chhodti} hai aur tumhari taraf ${p.looks}.`,
          dialogue: hasWarmTrust
            ? `Ab pehle se kaafi better feel kar ${p.rahi} hoon. Tum sunao—sab theek chal raha hai na?`
            : `Main theek hoon... bas is kaam aur aas-paas ki baaton se thoda dimaag thak gaya hai. Tum batao, kaise yaad kiya?`,
        },
        {
          narration: `${leadFirst} apne notes theek karte hue halka sa sir hila kar ${p.smiles}.`,
          dialogue: `Haan theek hoon, thanks puchhne ke liye. Aaj bade tameez se haal-chaal puchhe ja rahe hain?`,
        },
      ],
      ask_activity: [
        {
          narration: `${lead.name} apne haath mein pakde kaam ki taraf ishaara karte hue tumhe ${p.looks}.`,
          dialogue: `Abhi toh yahin ${safeScene} mein apna adhoora kaam dekh ${p.rahi} hoon. Tum kya dhoondhte hue idhar aa gaye?`,
        },
        {
          narration: `${leadFirst} ek pal ruk kar aas-paas nazar ${p.daudati} hai.`,
          dialogue: `Bas yahi ${safeScene} ke paas wait kar ${p.rahi} thi aur notes check kar ${p.rahi} thi. Koi zaroori baat thi kya?`,
        },
      ],
      ask_desire: [
        {
          narration: `${lead.name} tumhari aankhon mein dekh kar ek pal ${p.rukti} hai; ${p.her} chehre par halki si narm muskaan aa jaati hai.`,
          dialogue: hasHighRomance
            ? `Sach poochho toh main bas yahi ${p.chahti} hoon ki tum bina kisi doori ke mere paas raho aur humesha itne hi sachche raho.`
            : hasWarmTrust
            ? `Main bas itna ${p.chahti} hoon ki humare beech koi galatfehmi na rahe—jo dil mein hai, saaf baat ho.`
            : `Abhi toh main bas itna ${p.chahti} hoon ki tum bina baatein ghumaye sachchi baat saamne rakho.`,
        },
        {
          narration: `${leadFirst} thoda paas aakar dheemi aur dil se judi aawaz mein ${p.kehti} hai.`,
          dialogue: `Mere dil ki chahat itni simple hai—bas yeh pal aur tumhara saath adhoora na rahe...`,
        },
      ],
      ask_relationship: [
        {
          narration: `${lead.name} kuch second bilkul chup ${p.rehti} hai, phir seedhi aur sachchi nazar se tumhe ${p.looks}.`,
          dialogue: hasWarmTrust
            ? `Ab utni naraz nahi hoon... sach kahoon toh pehle se zyada bharosa karne ${p.lagi} hoon tum par.`
            : `Nafrat ya narazgi se zyada baat bharose ki hai—aur abhi mujhe lagta hai tumhe woh trust prove karna baaki hai.`,
        },
        {
          narration: `${leadFirst} aawaz dheemi karke seedhe tumhari aankhon mein ${p.looks}.`,
          dialogue: `Agar sach mein parwah karte ho, toh sirf puchho mat—apni baaton aur harkaton se dikhao bhi.`,
        },
      ],
      topic_work: [
        {
          narration: `${lead.name} fauran kaam par focus karte hue apni notebook aur pen seedhe ${p.rakhti} hai.`,
          dialogue: `Chalo shukar hai, kam se kam project aur padhai ki fikr toh hai tumhe! Apna part clear karo, phir main apna hissa match ${p.karti} hoon.`,
        },
        {
          narration: `${leadFirst} folder khol kar page ${p.palatti} hai aur tumhari taraf ${p.badhati} hai.`,
          dialogue: `Agar bina behas ke saath kaam karein toh yeh project waqt par nipat jayega. Batao, kaunsa hissa tum loge?`,
        },
      ],
      hangout: [
        {
          narration: `Tumhari baat sun kar ${lead.name} thoda ${p.chaunkti} hai, phir ${p.her} hothon par ek chhoti si muskaan aati hai.`,
          dialogue: `Chai ya coffee ka idea bura nahi hai... thodi der shaanti se baith kar baat ho jayegi. Chalo, leke aate ho ya canteen chalein?`,
        },
        {
          narration: `${leadFirst} halke se shoulders uchka kar tumhe ${p.looks}.`,
          dialogue: `Theek hai, ek chhota break le sakte hain—bas wahan koi nayi gadbad mat khadi karna.`,
        },
      ],
      greeting: [
        {
          narration: `${lead.name} halki si nazar utha kar tumhari taraf ${p.looks} aur apni book ek side sarka ${p.deti} hai.`,
          dialogue: `Assalamu alaikum... chalo kam se kam tum time par toh aa gaye. Kaho, kya baat karni thi?`,
        },
        {
          narration: `${safeScene} ke shor ke beech ${leadFirst} apni jagah par ${p.stops}.`,
          dialogue: `Hey. Aaj kuch kehna chahte ho kya? Seedhe batao, kya baat hai.`,
        },
      ],
      continue_action: [
        {
          narration: `${lead.name} apna bag aur notes samet kar ${p.stands} aur tumhe saath chalne ka ishaara ${p.karti} hai.`,
          dialogue: `Chalo phir, der kis baat ki. Par raaste mein apni baat saaf zaroor karna.`,
          nextScene: `${baseScene} — Aage Ka Rasta`,
        },
        {
          narration: `${safeScene} se bahar kadam rakhne se pehle ${leadFirst} ek pal aas-paas ${p.looks} aur phir tumhare saath aage ${p.badhti} hai.`,
          dialogue: `Theek hai, chalte hain. Batao kahan chalna hai aur kya baat karni hai?`,
          nextScene: `${baseScene} — Naya Mod`,
        },
      ],
      agreement: [
        {
          narration: `${lead.name} halke se sar hila kar tumhari baat par dhyaan ${p.deti} hai; ${p.her} andaaz thoda narm padta hai.`,
          dialogue: `Chalo, kam se kam is baat par toh hum dono ek page par hain. Ab batao aage kya karna hai?`,
        },
        {
          narration: `${leadFirst} ke chehre par ek halki si muskaan aati hai.`,
          dialogue: `Theek hai, maan liya. Par sirf haan kehne se nahi—ab apni baat par tikna bhi padega.`,
        },
      ],
      refusal: [
        {
          narration: `${lead.name} ki nazar seedhe tum par tik jaati hai; ${p.her} aawaz mein halki sakhti aa jaati hai.`,
          dialogue: `Mana karne ki koi solid wajah bhi hai, ya bas meri har baat se door bhaagna hai tumhe?`,
        },
        {
          narration: `Ek pal ki khamoshi ke baad ${leadFirst} apni jagah par ${p.stops}.`,
          dialogue: `Theek hai, main zabardasti nahi ${p.karungi}—par wajah toh saaf bata do.`,
        },
      ],
      question: [
        {
          narration: `Tumhara sawaal sun kar ${lead.name} ek second ${p.rukti} hai aur phir seedhe tumhari aankhon mein ${p.looks}.`,
          dialogue: `Seedha jawab chahiye? Toh suno—yahan jo dikh raha hai, asli baat usse bilkul alag hai aur main abhi sab kuch khul kar nahi bol ${p.sakta}.`,
        },
        {
          narration: `${leadFirst} aas-paas nazar dauda kar apni aawaz thodi dheemi kar ${p.leti} hai.`,
          dialogue: `Sawaal toh sahi hai... par pehle yeh batao, agar main sach bol doon toh tum mera saath doge ya peeche hatoge?`,
        },
      ],
      emotional: [
        {
          narration: `${lead.name} tumhari baat sun kar ek pal ke liye ruk ${p.jaati} hai; ${p.her} aankhon mein ab pehle se zyada gehrai aur sachchai dikhti hai.`,
          dialogue: `Itni sachchai se bologe toh main zyada der naraz kaise reh ${p.paungi}? Sach batao, tumhare dil mein kya hai?`,
        },
      ],
      tease: [
        {
          narration: `${lead.name} ke hothon par ek chhoti si muskaan aati hai, jise woh jaldi se chhupane ki koshish ${p.karti} hai.`,
          dialogue: `Bahut mazaak soojh raha hai tumhe! Kaam par dhyaan do, warna phir bologe ki maine time par nahi roka.`,
        },
        {
          narration: `${leadFirst} ek eyebrow utha kar tumhe ${p.looks}, aankhon mein halki shararat liye.`,
          dialogue: `Itni hasi kis baat par aa rahi hai? Kahin koi nayi shararat toh nahi chal rahi dimaag mein?`,
        },
      ],
      conflict: [
        {
          narration: `${safeScene} mein achanak tension badh jaati hai. ${lead.name} seedhe tumhari aankhon mein ${p.looks}, bilkul peeche hatne ke mood mein nahi.`,
          dialogue: `Agar tumhe lagta hai ki gusse ya badtameezi se baat khatam ho jayegi, toh shayad tumne mujhe abhi theek se samjha nahi hai.`,
          ...(secondFirst ? { secondDialogue: `${leadFirst}, ek second ruk ja—gussa chhod kar aaram se baat kar lo.` } : {}),
        },
        {
          narration: `${leadFirst} apne haath baandh kar bilkul sakht lehze mein tumhare saamne ${p.stands}.`,
          dialogue: `Apni limit mein reh kar baat karo. Agar dhang se baat nahi kar sakte toh yahin ruk jao.`,
        },
      ],
      mystery: [
        {
          narration: `${safeScene} ke shor ke beech ${lead.name} aas-paas nazar ${p.daudati} hai aur apni aawaz dheemi kar ${p.leti} hai.`,
          dialogue: `Yahan koi hai jo asli baat chhupa raha hai. Abhi shor mat machao—dhyaan se suno aur dekho.`,
        },
      ],
      decision: [
        {
          narration: `${lead.name} tumhari taraf dekhte hue is faisle ke har pehlu ko tol ${p.rahi} hai.`,
          dialogue: `Soch samajh kar bolna—ek baar haan keh di toh peeche hatne ka rasta band ho jayega.`,
        },
      ],
      transition: [
        {
          narration: `Ek pal ki khamoshi ke baad scene aage badhta hai. ${lead.name} tumhari taraf dekhte hue chalne ka ishaara ${p.karti} hai.`,
          dialogue: `Hum zyada der yahin khade nahi reh sakte. Chalte hue batao ki kya baat karni hai.`,
          nextScene: `${baseScene} — Agla Mod`,
        },
      ],
      dramatic: [
        {
          narration: `${safeScene} mein ek dam se khamoshi chha jaati hai. ${lead.name} ki aankhon mein tez chamak hai.`,
          dialogue: `Ab aur lukka-chhipi nahi. Jo sach hai, aaj yahin aur sabke saamne aayega.`,
        },
      ],
      dialogue: [
        {
          narration: `${lead.name} ne tumhari baat suni aur seedhe tumhari aankhon mein dekha.`,
          dialogue: `Tumne jo kaha uska matlab kya hai? Seedhe aur saaf lafzon mein bolo, ghumao mat.`,
        },
        {
          narration: `${leadFirst} halka sa sar jhukakar tumhare chehre ke bhaav padhne ki koshish ${p.karti} hai.`,
          dialogue: `Wait—tum kuch aur bhi kehna chahte ho, na? Jo bhi hai, saaf batao.`,
        },
      ],
    };

    const overflowBank: FallbackTemplate[] = isSevere
      ? [...pools.conflict, ...pools.threat]
      : [...pools.dialogue, ...pools.question, ...pools.agreement, ...pools.ask_time_plan];
    selected = pickNonRepeatingTemplate(pools[intent] || pools.dialogue, overflowBank, usedTexts, synthCtx);
  }

  if (selected.nextScene) {
    nextScene = selected.nextScene;
  }

  const beats: StoryBeat[] = [
    { type: 'narration', text: stripDoubleQuotes(selected.narration) },
    { type: 'dialogue', speakerName: lead.name, text: stripDoubleQuotes(selected.dialogue) },
  ];

  if (
    !isYoursCompanion &&
    second &&
    selected.secondDialogue &&
    second.name.toLowerCase() !== lead.name.toLowerCase()
  ) {
    beats.push({ type: 'dialogue', speakerName: second.name, text: stripDoubleQuotes(selected.secondDialogue) });
  }

  const meterChanges = pickMeterAdjustment(meters, category, intent, userMessage);
  const storyChoices = buildLocalizedFallbackChoices({
    language,
    category,
    leadName: lead.name,
    secondaryName: second?.name,
    isYoursCompanion,
    isMaleLead,
    hasHighRomance,
    sceneIndex,
    seedOffset: recentStoryCount + usedTexts.size + (mode === 'regenerate' ? 1 : 0),
  });

  return {
    beats,
    newCharacters: [],
    meterChanges,
    newScene: nextScene.slice(0, 160),
    newMemory: {
      shouldSave: Boolean(trimmedUser && (category === 'emotional' || category === 'decision' || intent === 'threat')),
      ...(trimmedUser && (category === 'emotional' || category === 'decision' || intent === 'threat')
        ? {
            summary: `User expressed: ${cleanSnippet(stripDoubleQuotes(trimmedUser), 90)} during ${cleanSnippet(safeScene, 60)}`,
            importance: intent === 'threat' ? 8 : 6,
            charactersInvolved: [lead.name],
          }
        : {}),
    },
    storyChoices,
    endingTriggered: '',
    responseSource: 'fallback',
    providerUsed: 'story_fallback',
    modelUsed: 'continuity-engine-v4',
    fallbackCategory: category,
  };
}

export function generateFallbackSuggestions(params: {
  story: ContinuityStoryContext;
  language: LanguageCode;
  sceneIndex?: number;
  currentScene?: string;
  recentMessages?: ContinuityRecentMessage[];
  meters?: { id: string; label?: string; value: number; min?: number; max?: number }[];
}): string[] {
  const leadChar = params.story.characters?.[0];
  const lead = leadChar?.name?.split(/\s+/)[0] || 'them';
  const isMaleLead = /^(male|man|boy|m)\b/i.test((leadChar?.gender || '').trim());
  const meters = Array.isArray(params.meters) ? params.meters : [];
  const positiveMeter = meters.find((m) => !/(hate|fear|jealous|tension|anger|doubt)/i.test(m.id));
  const hateMeter = meters.find((m) => /(hate|fear|jealous|tension|anger|doubt)/i.test(m.id));
  const loveMeter = meters.find((m) => /(love|affection|romance|bond|crush|closeness)/i.test(m.id));
  const hasHighRomance =
    ((loveMeter?.value ?? 0) >= 60 && (hateMeter?.value ?? 0) <= 35) ||
    (Boolean(params.story.isYoursCompanion) && (positiveMeter?.value ?? 0) >= 60);
  const sceneIdx = (params.sceneIndex || 0) + (params.recentMessages?.length || 0);

  if (params.language === 'hindi') {
    const sets = hasHighRomance
      ? [
          [
            `सच बताओ ${lead}, अभी दिल में क्या चल रहा है?`,
            `थोड़ा और क़रीब बैठो न, ऐसे चुप क्यों हो?`,
            `तुम्हारे साथ यह वक़्त बहुत ख़ास लग रहा है`,
          ],
          [
            `तुम मुस्कुराते हो तो सब ठीक लगने लगता है`,
            `आज कोई बात छिपाना मत मुझसे`,
            `चलो कहीं आराम से चाय पीने चलते हैं?`,
          ],
        ]
      : [
          [
            `सच बताओ ${lead}, असल में क्या बात है?`,
            `हल्की मुस्कान के साथ माहौल थोड़ा शांत करो`,
            `मैं यहीं हूँ, बिना झिझक अपनी बात रखो`,
          ],
          [
            `${lead} के साथ आगे चलने का इशारा करो`,
            `चलो आराम से बैठकर बात साफ़ कर लेते हैं`,
            `हल्का मज़ाक़ करके तनाव कम करो`,
          ],
          [
            `सॉरी, पुरानी गलतफ़हमी अभी साफ़ करते हैं`,
            `मुझ पर भरोसा रखो, मैं साथ हूँ`,
            `बात बदलकर चाय या ब्रेक के लिए पूछो`,
          ],
          [
            `आराम से बताओ, मैं ध्यान से सुन रहा/रही हूँ`,
            `ईमानदारी से बताओ अभी कैसा लग रहा है`,
            `तुम जो ${isMaleLead ? 'चाहते' : 'चाहती'} हो, साफ़ बोल दो`,
          ],
        ];
    return sets[sceneIdx % sets.length];
  }
  if (params.language === 'english') {
    const sets = hasHighRomance
      ? [
          [
            `Tell me honestly, ${lead}—what are you feeling right now?`,
            `Quit holding back and come a little closer`,
            `Honestly, being here with you feels really good`,
          ],
          [
            `Smile like that again and I'll forget everything else`,
            `Don't go quiet on me now`,
            `Want to grab coffee somewhere just the two of us?`,
          ],
        ]
      : [
          [
            `Look ${lead} in the eye and ask what's really going on`,
            `Stay calm and answer with quiet honesty`,
            `Offer a small smile to ease the tension`,
          ],
          [
            `Take a step closer and lower your voice`,
            `Ask ${lead} to walk with you somewhere quieter`,
            `Clear up what you meant earlier`,
          ],
          [
            `Suggest taking a quick coffee or tea break together`,
            `Own up to your mistake before asking anything else`,
            `Ask ${lead} directly what step comes next`,
          ],
          [
            `Focus on the goal ahead and propose a clear plan`,
            `Read ${lead}'s expression and ask what's bothering them`,
            `Promise you won't hide the truth from here on`,
          ],
        ];
    return sets[sceneIdx % sets.length];
  }
  const sets = hasHighRomance
    ? [
        [
          `Sach batao ${lead}, dil mein kya chal raha hai?`,
          `Thoda aur paas aao na, itni door kyun ho?`,
          `Tumhare saath yeh pal sach mein bahut special lag raha hai`,
        ],
        [
          `Chalo kahin shaanti se coffee peene chalein?`,
          `Aaj dil khol kar bolo, kuch chhupana mat`,
          `Bas aise hi saath rehna humesha`,
        ],
      ]
    : [
        [
          `Sach batao ${lead}, tumhare dil mein kya hai?`,
          `Halke se muskura kar baat aage badhao`,
          `Main poori imaandari se tumhare saath hoon`,
        ],
        [
          `Thoda paas aakar dheemi aawaz mein baat karo`,
          `Jo bhi dil mein hai, aaj khul kar keh do`,
          `Chalo saath mein kahin aaram se chalte hain?`,
        ],
        [
          `Chai ya coffee break ke bahane shaanti se baat karein?`,
          `Meri baat ka galat matlab mat nikalna, suno toh`,
          `Abhi kaisa feel kar ${isMaleLead ? 'rahe' : 'rahi'} ho tum?`,
        ],
        [
          `Bharosa rakho, main yahin hoon tumhare saath`,
          `Halke mazaak se mahaul thoda relax karo`,
          `Tum jo ${isMaleLead ? 'kahoge' : 'kahogi'} wahi karte hain, batao?`,
        ],
      ];
  return sets[sceneIdx % sets.length];
}
