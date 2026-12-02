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
    /(\b(?:love|pyar|pyaar|ishq|mohabbat|miss\s*you|yaad|dil|heart|hug|gale|care|parwah|khayal|jaan|baby|darling|shadi|shaadi)\b|प्यार|इश्क़|दिल|याद|❤️|😘|🥺|💔)/i.test(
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

function hasStrongOverlap(candidateText: string, usedTexts: Set<string>): boolean {
  const norm = normalizeForMatch(candidateText);
  if (!norm) return false;
  if (usedTexts.has(norm)) return true;

  const candTokens = new Set(norm.split(' ').filter((w) => w.length > 2));
  if (candTokens.size < 4) return false;

  for (const prev of usedTexts) {
    const prevTokens = prev.split(' ').filter((w) => w.length > 2);
    if (prevTokens.length < 4) continue;
    let matches = 0;
    for (const tok of prevTokens) {
      if (candTokens.has(tok)) matches += 1;
    }
    const unionSize = candTokens.size + prevTokens.length - matches;
    const jaccard = unionSize > 0 ? matches / unionSize : 0;
    const maxRatio = matches / Math.max(candTokens.size, prevTokens.length);
    if ((jaccard >= 0.56 || maxRatio >= 0.64) && matches >= 5) {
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
      ? { looks: 'देखता है', pauses: 'रुकता है', moves: 'आगे बढ़ता है', turns: 'मुड़ता है', speaks: 'बोलता है', his: 'उसकी' }
      : { looks: 'देखती है', pauses: 'रुकती है', moves: 'आगे बढ़ती है', turns: 'मुड़ती है', speaks: 'बोलती है', his: 'उसकी' };

    const openers = [
      `${baseScene} के शांत कोने में ${leadName} एक कदम पास आकर सीधे तुम्हारी ओर ${v.looks}।`,
      `पल भर की ख़ामोशी के बीच ${leadFirst} अपनी नज़रें झुकाकर फिर शांत भाव से ${v.turns}।`,
      `आस-पास की हल्की चहल-पहल के बीच ${leadName} अपना ध्यान पूरी तरह इस बातचीत पर टिका देती है।`,
      `${safeScene} की बदलती रोशनी में ${leadFirst} के चेहरे पर हल्की सी सोच उभरती है।`,
      `${leadName} अपनी किताबें और नोट्स सँभालते हुए कुछ सेकंड रुक कर माहौल को परखती है।`,
      `हवा के हल्के झोंके के साथ ${leadFirst} थोड़ा सँभलकर खड़ी होती है और गहराई से साँस लेती है।`,
      `${baseScene} के दरवाज़े की तरफ़ एक निगाह डालकर ${leadName} फिर तुमसे मुखातिब होती है।`,
      `समय जैसे एक पल को थम जाता है जब ${leadFirst} सीधे तुम्हारे चेहरे के भाव पढ़ती है।`,
      `${leadName} बिना किसी हड़बड़ी के अपनी बात तौलती है ताकि कोई शब्द गलत न निकले।`,
      `${safeScene} में कदमों की आहट हल्की पड़ती है और ${leadFirst} पूरी गंभीरता से आगे ${v.moves}।`,
      `${baseScene} की दीवार के सहारे कुछ देर रुककर ${leadFirst} फिर से तुम्हारी तरफ़ ${v.looks}।`,
    ];

    const middles = isSevere
      ? [
          `उसकी आवाज़ में साफ़ चेतावनी झलकती है।`,
          `तनाव के बावजूद वह अपनी जगह से एक इंच भी पीछे नहीं हटती।`,
          `आस-पास मौजूद लोग भी एक पल को ठिठक जाते हैं।`,
          `उसके चेहरे की सख्ती बता रही है कि अब मज़ाक की गुंजाइश नहीं।`,
          `दोनों के बीच का सन्नाटा अब भारी महसूस होने लगा है।`,
        ]
      : [
          memoryHook ? `पुरानी बात (${memoryHook}) अभी भी दोनों के बीच कहीं मौजूद है।` : `दोनों के बीच अनकहे सवाल अब धीरे-धीरे साफ़ होने लगे हैं।`,
          secondFirst ? `पास खड़े ${secondFirst} की मौजूदगी से बातचीत में नया मोड़ जुड़ता है।` : `उसके लहजे में पहले से थोड़ा ज़्यादा खुलापन नज़र आता है।`,
          hasWarmTrust ? `आँखों में पहले जैसा संकोच अब हल्के भरोसे में बदलता दिखता है।` : `हर शब्द में एक सधी हुई सावधानी बनी हुई है।`,
          `हालात अब अगले मोड़ पर पहुँचने ही वाले हैं।`,
          `माहौल में एक हल्की सी उम्मीद और बेचैनी साथ-साथ तैर रही है।`,
          `वह तुम्हारी अगली प्रतिक्रिया का इंतज़ार बेहद ध्यान से कर रही है।`,
          `लगता है आज की यह बातचीत कुछ पुराना बदल कर ही रुकेगी।`,
        ];

    const topicPrefix = focusKeyword
      ? `तुमने अभी ${focusKeyword} का ज़िक्र किया, `
      : questionFocus === 'where'
      ? `यहाँ ${baseScene} में रुकने का मतलब साफ़ है—`
      : questionFocus === 'when'
      ? `सही वक़्त आने पर ही कदम उठाना बेहतर होगा—`
      : questionFocus === 'who'
      ? `मेरे यानी ${leadFirst} के सामने किसी परदे की ज़रूरत नहीं—`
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
      : hasWarmTrust
      ? [
          `${topicPrefix}अब कम से कम मैं तुम पर पहले से ज़्यादा भरोसा कर पा रही हूँ।`,
          `${topicPrefix}जब तुम इतनी सादगी से बात रखते हो, तो सुनने का मन ख़ुद करता है।`,
          `${topicPrefix}चलो इस बार बिना किसी शक के एक साथ अगला कदम तय करते हैं।`,
          `${topicPrefix}मुझे लगा नहीं था तुम इस बात को इतनी गंभीरता से लोगे।`,
          `${topicPrefix}जो बात अधूरी छूट गई थी, आज उसे यहीं साफ़ कर लेना बेहतर है।`,
          `${topicPrefix}मैं चाहती हूँ हम दोनों एक ही तरफ़ खड़े होकर इसे सँभालें।`,
          `${topicPrefix}इतनी देर बाद ही सही, पर बात अब सही दिशा में जा रही है।`,
          `${topicPrefix}तुम्हारे साथ होने से इस उलझन का बोझ थोड़ा हल्का लगता है।`,
          `${topicPrefix}आज पहली बार लग रहा है कि हम दोनों बिना झिझक बात कर सकते हैं।`,
        ]
      : [
          `${topicPrefix}बातें घुमाने से ज़्यादा बेहतर है कि तुम सीधे अपने इरादे बताओ।`,
          `${topicPrefix}${roleShort} होने के नाते मैं हर फ़ैसला सोच-समझकर ही लेती हूँ।`,
          `${topicPrefix}अधूरी जानकारी पर भरोसा करके मैं कोई जोखिम नहीं उठा सकती।`,
          `${topicPrefix}तुम्हारा लहजा सुनकर लगता है तुम अभी भी कोई हिस्सा छिपा रहे हो।`,
          `${topicPrefix}एक-एक कदम साफ़ रखो, तभी आगे साथ बढ़ना मुमकिन होगा।`,
          `${topicPrefix}मैं सुन तो रही हूँ, पर यक़ीन दिलाना अभी भी तुम्हारी ज़िम्मेदारी है।`,
          `${topicPrefix}फ़ैसला लेने से पहले मैं हर पहलू को परख लेना चाहती हूँ।`,
          `${topicPrefix}जल्दबाज़ी से ज़्यादा ज़रूरी है कि हमारी दिशा बिलकुल साफ़ रहे।`,
          `${topicPrefix}सिर्फ़ शब्दों से नहीं, तुम्हारे अगले कदम से असली फ़र्क़ पड़ेगा।`,
        ];

    const closings = [
      `बताओ, अब यहाँ से अगला फ़ैसला क्या लेना है?`,
      `क्या तुम सच में इसके लिए तैयार हो, या अभी कोई झिझक बाकी है?`,
      `इस बार कोई बात अधूरी मत छोड़ना।`,
      `अब खुलकर बोलो, तुम्हारे दिमाग़ में क्या योजना चल रही है?`,
      `थोड़ा और करीब आकर अपनी असली बात रखो।`,
      `क्या हम इस मामले को आज यहीं सुलझा लें?`,
      `तुम्हारा अगला जवाब ही तय करेगा कि आगे क्या होगा।`,
      `बोलो, तुम पहले कदम के तौर पर क्या चाहते हो?`,
      `ज़्यादा वक़्त नहीं है, इसलिए अब सीधा रास्ता चुनो।`,
      `अगर कोई शर्त है तो अभी इसी पल सामने रख दो।`,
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

    const emergencyDialogues = [
      `अब बात ${stepNum}वें मोड़ पर है—बताओ ${focusKeyword || 'इस मामले'} में तुम्हारा आखिरी फ़ैसला क्या है?`,
      `हर पल के साथ हालात बदल रहे हैं; चलो ${stepNum}वें हिस्से से एक नया और साफ़ रास्ता चुनते हैं।`,
      `${leadFirst} के सामने बात साफ़ रखो, ताकि हम ${stepNum} कदम आगे बढ़कर इसे खत्म कर सकें।`,
      `वक्त की गिनती (${stepNum}) अब मायने रखती है—बोलो तुम किस तरफ़ जाने को तैयार हो?`,
    ];
    let fallbackDialogue = stripDoubleQuotes(emergencyDialogues[stepNum % emergencyDialogues.length]);
    if (usedTexts.has(normalizeForMatch(fallbackDialogue))) {
      fallbackDialogue = stripDoubleQuotes(`कदम ${stepNum} पर आकर अब बस एक सीधा जवाब बाकी है—तुम क्या चाहते हो?`);
    }

    return {
      narration: stripDoubleQuotes(
        `${baseScene} में वक़्त के साथ ${leadName} और तुम्हारे बीच का पल संख्या ${stepNum} और साफ़ हो जाता है; वह एक गहरी साँस लेकर तुम्हारी ओर देखती है।`
      ),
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
      ? `Since you brought up ${focusKeyword}, `
      : questionFocus === 'where'
      ? `Right here at ${baseScene} is where this needs to be settled—`
      : questionFocus === 'when'
      ? `Timing matters more than rushing blindly—`
      : questionFocus === 'who'
      ? `You're looking straight at ${leadFirst}, so skip the guessing—`
      : questionFocus === 'why'
      ? `The real reason isn't as simple as it looks on the surface—`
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
      : hasWarmTrust
      ? [
          `${topicPrefix}I actually trust you enough now to hear the full truth without flinching.`,
          `${topicPrefix}talking openly like this makes it a lot easier for me to stay on your side.`,
          `${topicPrefix}let's stop holding back and figure out our next move together.`,
          `${topicPrefix}honestly, I didn't expect you to bring this up with so much clarity.`,
          `${topicPrefix}whatever doubts were lingering earlier, we can clear them up right now.`,
          `${topicPrefix}tell me straight so neither of us misreads what happens next.`,
          `${topicPrefix}having you steady beside me changes how risky this feels.`,
          `${topicPrefix}we've come too far past small talk to pretend nothing matters.`,
          `${topicPrefix}I'm ready to back your decision as long as we keep things honest.`,
        ]
      : [
          `${topicPrefix}I need concrete actions rather than vague hints before I agree.`,
          `${topicPrefix}as ${roleShort}, I can't afford to overlook what's still unsaid.`,
          `${topicPrefix}you sound like you're testing my reaction instead of being direct.`,
          `${topicPrefix}give me the honest version first, then I'll meet you halfway.`,
          `${topicPrefix}I'm listening carefully, so don't leave the important half out.`,
          `${topicPrefix}clarity right now will save both of us bigger trouble later.`,
          `${topicPrefix}every excuse only pushes the real decision further down the line.`,
          `${topicPrefix}I notice what you're avoiding just as much as what you're saying.`,
          `${topicPrefix}before I commit to anything, show me you mean every word.`,
        ];

    const closings = [
      `So what's your actual plan from here?`,
      `Are you ready to back those words up right now?`,
      `Don't leave the important part unspoken this time.`,
      `Tell me honestly—what do you want us to do next?`,
      `Look at me and say which direction you're choosing.`,
      `Should we handle this quietly before anyone else gets involved?`,
      `What are you waiting for before you make the first move?`,
      `Give me one straight answer so we can move forward.`,
      `Which risk are you willing to take first?`,
      `Say the word and we'll settle this before evening.`,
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

    const emergencyDialogues = [
      `At step ${stepNum}, let's move ${focusKeyword || 'this conversation'} forward instead of repeating ourselves—what is your next move?`,
      `By beat ${stepNum}, only one direct choice matters now—tell me where you want us to go from here.`,
      `No more stalling on beat ${stepNum}; give ${leadFirst} one honest signal we can act on right now.`,
      `Step ${stepNum} puts the decision squarely in your hands—are we moving ahead together or changing course?`,
    ];
    let fallbackDialogue = stripDoubleQuotes(emergencyDialogues[stepNum % emergencyDialogues.length]);
    if (usedTexts.has(normalizeForMatch(fallbackDialogue))) {
      fallbackDialogue = stripDoubleQuotes(`Turn ${stepNum} comes down to your call—speak plainly and let's go.`);
    }

    return {
      narration: stripDoubleQuotes(
        `By beat ${stepNum} in ${baseScene}, ${leadName} steps aside to give this exchange undivided attention.`
      ),
      dialogue: fallbackDialogue,
      nextScene: sceneShifts[stepNum % sceneShifts.length],
    };
  }

  // Natural Hinglish synthesis
  const p = isMaleLead
    ? { looks: 'dekhta hai', turns: 'mudta hai', stands: 'khada hota hai', listens: 'sunta hai', her: 'uski', karti: 'karta', rahi: 'raha', hoon: 'hoon' }
    : { looks: 'dekhti hai', turns: 'mudti hai', stands: 'khadi hoti hai', listens: 'sunti hai', her: 'uski', karti: 'karti', rahi: 'rahi', hoon: 'hoon' };

  const openers = [
    `${baseScene} ke ek shaant kone mein ${leadName} thoda paas aakar seedha tumhari taraf ${p.looks}.`,
    `Ek pal ki khamoshi ke baad ${leadFirst} apni nazar utha kar bilkul shaant andaaz mein ${p.turns}.`,
    `Aas-paas ki hawa aur shor ke beech ${leadName} poora dhyaan ab sirf tumhari baat par lagati hai.`,
    `${safeScene} ki badalti roshni mein ${leadFirst} ke chehre ke bhaav thode aur gehre ho jaate hain.`,
    `${leadName} apni notebook aur bag ek taraf tikate hue kuch second soch mein doobti hai.`,
    `Halki si thandi hawa ke beech ${leadFirst} apni jagah sambhaal kar tumhari aankhon mein ${p.looks}.`,
    `${baseScene} ke bahar jaate raaste par ek nazar daal kar ${leadName} wapas tumhari taraf ghoomti hai.`,
    `Waqt jaise ek second ko ruk sa jaata hai jab ${leadFirst} bina palke jhapkaye tumhe ${p.listens}.`,
    `Bina kisi jaldbazi ke ${leadName} ek kadam aage badhati hai aur aawaz thodi dheemi karti hai.`,
    `${leadFirst} halke se sar jhuka kar tumhare lehze aur sachchai ko parakhne ki koshish ${p.karti} hai.`,
    `${baseScene} mein ab pehle jaisa shor nahi raha; ${leadName} poori gambhirta se tumhare saamne ${p.stands}.`,
    `Ek chhoti si saans chhod kar ${leadFirst} apna mood aur irada saaf karne ka mann banati hai.`,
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
        memoryHook ? `Peechhe jo hua (${memoryHook}), uska asar ab bhi is pal par saaf dikh raha hai.` : `Dono ke beech kai ankahi baatein ab dheere-dheere satah par aane lagi hain.`,
        secondFirst ? `Thodi door khade ${secondFirst} ki nazar bhi idhar hi pad rahi hai, jis se pal aur khaas ban jaata hai.` : `Ab har sentence ke saath baat pehle se zyada gehri aur personal lagne lagi hai.`,
        hasWarmTrust ? `Aankhon mein pehle jaisi doori ab halke bharose aur narmi mein badalti nazar aati hai.` : `${roleShort} hone ke naate woh har baat ko badi hoshiyari se tol ${p.rahi} hai.`,
        `Scene ab aise mod par pahunch raha hai jahan se asli faisla door nahi.`,
        `Chehre par halki si uljhan aur dilchaspi dono ek saath jhalak rahi hain.`,
        `Woh tumhare agle lafzon ka intezaar badi bechaini par shaanti ke saath kar ${p.rahi} hai.`,
        `Lagta hai aaj ki yeh mulakaat kuch bada badal kar hi khatam hogi.`,
      ];

  const topicPrefix = focusKeyword
    ? `Tumne abhi ${focusKeyword} ki baat chhedi hai, toh suno—`
    : questionFocus === 'where'
    ? `Yahin ${baseScene} mein reh kar hi saari baat clear hogi—`
    : questionFocus === 'when'
    ? `Har cheez apne sahi waqt par hona hi theek rehta hai—`
    : questionFocus === 'who'
    ? `Tumhare saamne khud ${leadFirst} khadi hai, phir bhi aisi uljhan kyun—`
    : questionFocus === 'why'
    ? `Iske peeche ki asli wajah utni aasaan nahi jitni dikh rahi hai—`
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
    : hasWarmTrust
    ? [
        `${topicPrefix}ab kam se kam main tumhare saamne dil ki baat rakhne mein utna hichkichati nahi.`,
        `${topicPrefix}jab tum itne saaf aur sachche tareeke se bolte ho toh gussa khud pighal jaata hai.`,
        `${topicPrefix}chalo is baar bina kisi galatfehmi ke ek saath agla rasta nikaalte hain.`,
        `${topicPrefix}sach kahoon toh maine umeed nahi ki thi ki tum is baat ko itna samjhoge.`,
        `${topicPrefix}jo bhi adhoora reh gaya tha, aaj yahin baith kar poora kar lete hain.`,
        `${topicPrefix}mujh par bharosa rakho, bas apni taraf se poori imaandari rakhna.`,
        `${topicPrefix}itni der baad sahi, par ab lag raha hai hum ek hi team mein hain.`,
        `${topicPrefix}tumhare paas hone se yeh mushkil bhi thodi aasaan lagne lagi hai.`,
        `${topicPrefix}ab bina kisi darr ke bol sakte ho kyunki main sach mein saath hoon.`,
      ]
    : [
        `${topicPrefix}baaton ko ghumaane se kuch nahi hoga, mujhe seedhe aur pakke irade chahiye.`,
        `${topicPrefix}${roleShort} ke taur par main bina soche-samjhe kisi bhi baat par haan nahi keh sakti.`,
        `${topicPrefix}lagta hai tum abhi bhi poori tasveer chhupa kar sirf mera reaction dekh rahe ho.`,
        `${topicPrefix}pehle apni taraf ki poori sachchai rakh do, phir main apna faisla sunaungi.`,
        `${topicPrefix}main har baat gaur se sun rahi hoon, isliye kuch bhi adhoora mat chhodna.`,
        `${topicPrefix}agar hum dono ko aage badhna hai toh abhi saari baat saaf honi zaroori hai.`,
        `${topicPrefix}har baar baat taal kar tum sirf confusion aur badha rahe ho.`,
        `${topicPrefix}sirf haan-naa karne se kaam nahi chalega, thoda khul kar bolo.`,
        `${topicPrefix}jab tak niyat saaf na ho, main agle kadam ke liye haami nahi bhar sakti.`,
      ];

  const closings = [
    `Ab batao, yahan se tumhara agla kadam kya hoga?`,
    `Kya tum sach mein apni is baat par tik paoge?`,
    `Is baar jo dil mein hai woh bilkul khul kar keh do.`,
    `Bolo, pehle kya decide karna chahte ho—yahan rukna ya aage chalna?`,
    `Thoda sa saath do, warna yeh mauka phir haath se nikal jayega.`,
    `Tumhari agli baat hi tay karegi ki hum kis taraf mudenge.`,
    `Kya abhi koi aur raaz bhi baaki hai jo mujhe pata hona chahiye?`,
    `Seedha jawab do, taaki hum waqt gawaye bina aage badh sakein.`,
    `Agar koi shart rakhni hai toh abhi isi waqt bol do.`,
    `Chalo, ab apna aakhri aur pakka faisla suna do.`,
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

  const emergencyDialogues = [
    `Kadam ${stepNum} par aa kar ab ${focusKeyword || 'agla hissa'} yahin clear karte hain—batao ab kya plan hai?`,
    `Ek hi jagah rukne ke bajaye is ${stepNum}ven mod se seedha aage badhte hain—tum pehle kya karoge?`,
    `${leadFirst} ke saamne baat bilkul saaf rakho taaki ${stepNum}vein hisse mein hi faisla ho sake.`,
    `Ab ${stepNum}ven pal par sirf ek pakka jawab chahiye—saath chalna hai ya yahin rukna hai?`,
  ];
  let fallbackDialogue = stripDoubleQuotes(emergencyDialogues[stepNum % emergencyDialogues.length]);
  if (usedTexts.has(normalizeForMatch(fallbackDialogue))) {
    fallbackDialogue = stripDoubleQuotes(`Morcha ${stepNum} par ab tumhari baari hai—seedha batao aage kya karna hai?`);
  }

  return {
    narration: stripDoubleQuotes(
      `${baseScene} mein ${leadName} ke saath baat ab ${stepNum}ven kadam par pahunch chuki hai; woh ek gehri saans le kar aage dekhti hai.`
    ),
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
  sceneIndex: number;
  seedOffset: number;
}): string[] {
  const { language, category, leadName, secondaryName, isYoursCompanion, sceneIndex, seedOffset } = params;
  const firstLead = leadName.split(/\s+/)[0] || leadName;
  const firstSecond = secondaryName ? secondaryName.split(/\s+/)[0] || secondaryName : '';
  const pickIdx = sceneIndex + seedOffset;

  if (language === 'hindi') {
    const map: Record<FallbackSceneCategory, string[][]> = {
      interaction: [
        [`${firstLead} की आँखों में देखकर सच बोलो`, `हल्की मुस्कान के साथ माहौल संभालो`],
        [`${firstLead} का हाथ थामकर भरोसा दिलाओ`, `सीधे दिल की बात पूछ लो`],
        [`कदम थोड़ा करीब बढ़ाकर धीरे से बोलो`, `मज़ाक में बात को हल्का कर दो`],
      ],
      emotional: [
        [`ईमानदारी से अपनी भावनाएँ सामने रखो`, `थोड़ा रुककर ${firstLead} की बात ध्यान से सुनो`],
        [`${firstLead} को भरोसा दिलाओ कि तुम साथ हो`, `शांत स्वर में पुरानी गलतफहमी साफ़ करो`],
        [`बिना कुछ छिपाए दिल की बात कह दो`, `${firstLead} की खामोशी को समझने की कोशिश करो`],
      ],
      conflict: [
        [`शांत रहकर माफ़ी माँगो और तनाव कम करो`, `पीछे हटकर साफ बात करने को कहो`],
        [`${firstSecond || firstLead} से बात सुनने की गुज़ारिश करो`, `अपनी बात बिना गुस्से के समझाओ`],
        [`नज़रें मिलाए रखकर अपनी बात रखो`, `थोड़ी देर रुककर माहौल ठंडा होने दो`],
      ],
      mystery: [
        [`सबूत और कमरे की बारीकी पर ध्यान दो`, `${firstLead} से असली राज़ पूछो`],
        [`चुपचाप अगले कदम का इंतज़ार करो`, `जो छिपा है उसे सामने लाने की चुनौती दो`],
        [`आसपास किसी छोटे सुराग की तलाश करो`, `बात बदलकर सामने वाले की प्रतिक्रिया देखो`],
      ],
      dramatic: [
        [`परिस्थिति की कमान अपने हाथ में लो`, `${firstLead} के फैसले का सामना करो`],
        [`सबके सामने अपनी शर्त रखो`, `अकेले में बात करने का इशारा करो`],
        [`बिना हिचकिचाए सच सामने रख दो`, `शांत रहकर सबको हैरान कर दो`],
      ],
      decision: [
        [`जोखिम उठाकर हाँ कह दो`, `अपनी शर्तों पर वक्त माँगो`],
        [`${firstLead} पर भरोसा करके आगे बढ़ो`, `पीछे हटकर नया रास्ता चुनो`],
        [`सीधे प्लान की अगली कड़ी तय करो`, `पहले पूरी कीमत और खतरा पूछ लो`],
      ],
      progression: [
        [`आगे बढ़कर बातचीत की शुरुआत करो`, `${firstLead} के अगले कदम पर नज़र रखो`],
        [`बात को सीधे मुद्दे पर ले आओ`, `माहौल को अपने पक्ष में मोड़ो`],
        [`नई जगह पर जाकर बात जारी रखो`, `हल्का इशारा करके काम की शुरुआत करो`],
      ],
      transition: [
        [`नई जगह पर जाकर बात जारी रखो`, `जाने से पहले एक ज़रूरी सवाल पूछो`],
        [`${firstLead} के साथ आगे चलो`, `थोड़ी दूरी बनाकर हालात समझो`],
        [`आसपास देखकर सुरक्षित रास्ता चुनो`, `रास्ते में ही अपनी बात रख दो`],
      ],
      dialogue: [
        [`आत्मविश्वास से अपनी बात कहो`, `${firstLead} के इरादे टटोलो`],
        [`मुस्कुराते हुए जवाब दो`, `सीधे मुद्दे की बात पूछ लो`],
        [`अपनी बात खुलकर बताओ`, `${firstLead} से उसकी राय पूछ लो`],
      ],
    };
    const pool = map[category] || map.dialogue;
    return pool[pickIdx % pool.length];
  }

  if (language === 'english') {
    const map: Record<FallbackSceneCategory, string[][]> = {
      interaction: [
        [`Meet ${firstLead}'s gaze and answer honestly`, `Tease softly to lighten the tension`],
        [`Step closer and reassure ${firstLead}`, `Ask what ${firstLead} has been holding back`],
        [`Smile quietly and stay present`, `Keep your distance and read the mood`],
      ],
      emotional: [
        [`Speak from the heart without holding back`, `Stay quiet and really listen to ${firstLead}`],
        [`Promise ${firstLead} you aren't walking away`, `Clear up the misunderstanding gently`],
        [`Admit what you've been hiding`, `Reach out slowly and steady the moment`],
      ],
      conflict: [
        [`Step back and cool down the tension`, `Apologize for crossing a line`],
        [`Stand your ground calmly without shouting`, `Ask ${firstSecond || firstLead} to hear you out privately`],
        [`Explain why you reacted so harshly`, `Hold steady and stay quiet for a moment`],
      ],
      mystery: [
        [`Press ${firstLead} for the hidden truth`, `Scan the surroundings for a clue`],
        [`Play along for now to see who slips up`, `Confront ${firstLead} with what you noticed`],
        [`Test the waters with a sharp question`, `Watch who reacts when you stay silent`],
      ],
      dramatic: [
        [`Take control of the moment right now`, `Wait to hear ${firstLead}'s real motive`],
        [`Lay down your own terms clearly`, `Pull ${firstLead} aside before things spiral`],
        [`Call the bluff with a steady look`, `Turn the attention back onto ${firstLead}`],
      ],
      decision: [
        [`Accept the risk and move forward`, `Demand better terms before deciding`],
        [`Trust ${firstLead} and take the leap`, `Pause and inspect the catch first`],
        [`Set a clear plan right here`, `Suggest splitting up to stay sharp`],
      ],
      progression: [
        [`Break the silence and make the next move`, `Watch how ${firstLead} reacts first`],
        [`Push the conversation straight to the point`, `Shift the mood in your favor`],
        [`Walk alongside ${firstLead}`, `Pause to check if anyone is watching`],
      ],
      transition: [
        [`Follow into the next spot and press on`, `Ask one crucial question before moving`],
        [`Walk beside ${firstLead} quietly`, `Keep a cautious distance as the scene shifts`],
        [`Pick up the pace and step outside`, `Check the surroundings before speaking`],
      ],
      dialogue: [
        [`Reply with calm honesty`, `Ask ${firstLead} what is really on their mind`],
        [`Answer directly without dodging`, `Slow down and read ${firstLead}'s expression`],
        [`Explain what you meant just now`, `Ask ${firstLead} what happens next`],
      ],
    };
    const pool = map[category] || map.dialogue;
    return pool[pickIdx % pool.length];
  }

  // Natural Hinglish
  if (isYoursCompanion) {
    const pool = [
      [`${firstLead} ki aankhon mein dekh kar sach bolo`, `Halke se smile karke mahaul thoda soft karo`],
      [`${firstLead} ka haath thaam kar bharosa dilao`, `Puchho ki woh dil mein kya chhupa rahi hai`],
      [`Paas baith kar dil ki baat shuru karo`, `Thoda tease karke uska mood fresh karo`],
    ];
    return pool[pickIdx % pool.length];
  }

  const map: Record<FallbackSceneCategory, string[][]> = {
    interaction: [
      [`${firstLead} ki aankhon mein dekh kar sach bolo`, `Halke se muskura kar baat aage badhao`],
      [`Paas aakar ${firstLead} ko bharosa dilao`, `Puchho ki dil mein kya chal raha hai`],
      [`Apni baat pyaar se samjhao`, `Shant reh kar uska agla reaction dekho`],
    ],
    emotional: [
      [`Dil ki baat bina chhupaye saaf keh do`, `Shant reh kar ${firstLead} ki poori baat suno`],
      [`${firstLead} ko yakeen dilao ki tum saath ho`, `Purani galatfehmi pyaar se door karo`],
      [`Apni galti maankar naya bharosa banao`, `Khamoshi mein ${firstLead} ke paas khade raho`],
    ],
    conflict: [
      [`Maafi maang kar baat shant karne ki koshish karo`, `Peeche hatkar aaram se apna point samjhao`],
      [`Gussa chhod kar seedhi baat karne ko kaho`, `${firstSecond || firstLead} ki baat bina toke suno`],
      [`Bina chillaye apni galti accept karo`, `Ek pal ruk kar mahaul thanda hone do`],
    ],
    mystery: [
      [`${firstLead} se sach aur chhupa raaz puchho`, `Aas-paas ki cheezon par dhyaan se nazar rakho`],
      [`Abhi chup reh kar saamne wale ki chaal dekho`, `Seedhe saboot ke baare mein sawaal karo`],
      [`Baaton-baaton mein asli baat nikalwao`, `Is jagah ke chhipe clue par focus karo`],
    ],
    dramatic: [
      [`Is pal ki baagdor apne haath mein lo`, `${firstLead} ka asli irada jaanne ki koshish karo`],
      [`Sabke saamne apni shart rakh do`, `Akele mein baat karne ka ishaara karo`],
      [`Ek dum seedha sawaal daag do`, `Halki muskaan se tension ulta ghuma do`],
    ],
    decision: [
      [`Risk utha kar haan keh do`, `Faisla lene se pehle apni shart rakho`],
      [`${firstLead} par bharosa karke aage badho`, `Thoda ruk kar poori baat samjho`],
      [`Abhi baat clear karke kaam shuru karo`, `Pehle saamne wale ka iraada check kar lo`],
    ],
    progression: [
      [`Khamoshi tod kar baat aage badhao`, `${firstLead} ke agle kadam ka intezaar karo`],
      [`Seedhe main mudde par baat lao`, `Saath chalne ke liye haath badhao`],
      [`${firstLead} se uski pasand puchho`, `Apna agla step pyaar se clear karo`],
    ],
    transition: [
      [`Agle hisse ki taraf kadam badhao`, `Jaane se pehle ek zaroori sawaal puchho`],
      [`${firstLead} ke saath aage chalo`, `Thodi doori banakar haalat samjho`],
      [`Aas-paas check karke aage badho`, `Chalte-chalte asli baat discuss karo`],
    ],
    dialogue: [
      [`Poore confidence ke saath jawab do`, `${firstLead} se saaf-saaf uska mood puchho`],
      [`Halke se tease karte hue baat aage badhao`, `Seedha aur sachcha jawab do`],
      [`Apna matlab clear karke samjhao`, `${firstLead} se puchho ki woh kya chahti hai`],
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
    (m) => !/(hate|fear|jealous|tension)/i.test(m.id)
  );
  const hasWarmTrust = (positiveMeter?.value ?? 40) >= 55;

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
      ? { looks: 'देखता है', stops: 'रुकता है', smiles: 'मुस्कुराता है', stands: 'खड़ा होता है', walks: 'चलता है', asks: 'पूछता है', his: 'उसकी', ready: 'तैयार हूँ', afraid: 'डरने वाला' }
      : { looks: 'देखती है', stops: 'रुकती है', smiles: 'मुस्कुराती है', stands: 'खड़ी होती है', walks: 'चलती है', asks: 'पूछती है', his: 'उसकी', ready: 'तैयार हूँ', afraid: 'डरने वाली' };

    const pools: Record<ExtendedIntent, FallbackTemplate[]> = {
      threat: [
        {
          narration: `${lead.name} एक कदम पीछे हटकर बेहद सख्त और तीखी नज़र से तुम्हारी ओर ${v.looks}; ${v.his} आँखों में गुस्सा और झटका साफ़ दिखता है।`,
          dialogue: `हाथ उठाने या ऐसी धमकी देने की सोचना भी मत! अगर तमीज़ से बात नहीं कर सकते, तो यहीं रुक जाओ—मैं किसी की धमकी से ${v.afraid} नहीं हूँ।`,
          ...(secondFirst ? { secondDialogue: `अरे होश में हो क्या? ${leadFirst} से इस तरह बात करने की हिम्मत कैसे हुई?` } : {}),
        },
        {
          narration: `${safeScene} का माहौल एक झटके में ठंडा पड़ जाता है। ${leadFirst} बिल्कुल निडर होकर सीधे तुम्हारे सामने ${v.stands}।`,
          dialogue: `मारने-पीटने की बातें करके क्या साबित करना चाहते हो? अपनी हद में रहो, वरना अभी यहीं से चले जाओ।`,
        },
        {
          narration: `${lead.name} का चेहरा सख्त हो जाता है; वह अपनी किताब समेटकर बिल्कुल ठंडे लहजे में जवाब देती है।`,
          dialogue: `धमकी से किसी को झुकाया नहीं जा सकता। या तो शांत होकर इंसान की तरह बात करो, या यह बातचीत यहीं खत्म समझो।`,
        },
      ],
      apology: [
        {
          narration: `तुम्हारी माफ़ी सुनकर ${lead.name} पल भर खामोश रहती है और ध्यान से तुम्हारे चेहरे के भाव ${v.looks}।`,
          dialogue: `सिर्फ़ सॉरी बोल देने से हर बात आसान नहीं हो जाती, लेकिन कम से कम तुमने अपनी गलती मानी तो सही। बताओ, आगे से सच में ध्यान रखोगे?`,
        },
        {
          narration: `${leadFirst} गहरी साँस लेती है, जैसे गुस्सा थोड़ा कम हो रहा हो।`,
          dialogue: `ठीक है, इस बार तुम्हारी बात मान लेती हूँ—पर दोबारा वही गलती मत दोहराना।`,
        },
      ],
      affection: [
        {
          narration: `${lead.name} तुम्हारे शब्दों पर पल भर के लिए ठहर जाती है; ${v.his} निगाहें अचानक नर्म पड़ जाती हैं।`,
          dialogue: hasWarmTrust
            ? `तुम्हारे मुँह से यह सुनकर दिल को सच में अच्छा लगा। बस एक वादा करो—हालात कैसे भी हों, सच कभी मत छिपाना।`
            : `इतनी बड़ी बात इतने आराम से मत कहो... मुझे अभी वक्त चाहिए यह यकीन करने के लिए कि तुम सच बोल रहे हो।`,
        },
        {
          narration: `${safeScene} की खामोशी में ${leadFirst} हल्का सा झुककर तुम्हारी आँखों में ${v.looks}।`,
          dialogue: `अगर यह सिर्फ़ मीठी बातें नहीं हैं, तो समय आने पर तुम्हें यह साबित भी करना होगा।`,
        },
      ],
      sad_comfort: [
        {
          narration: `तुम्हारी उदासी भाँपकर ${lead.name} का सख्त लहजा अचानक नरम पड़ जाता है और वह थोड़ा करीब ${v.walks}।`,
          dialogue: `अकेले सब कुछ अपने अंदर दबाकर रखने की ज़रूरत नहीं है। खुलकर बताओ, किस बात ने तुम्हें इतना परेशान कर रखा है?`,
        },
        {
          narration: `${leadFirst} शांत भाव से तुम्हारे पास रुककर धीरे से बात करती है।`,
          dialogue: `मुश्किल वक्त आता है, पर चुप रहने से बोझ कम नहीं होता। थोड़ा खुलकर बोलो, मैं सुन रही हूँ।`,
        },
      ],
      secret_promise: [
        {
          narration: `${lead.name} आसपास की हलचल पर नज़र डालती है और आवाज़ बिल्कुल धीमी कर लेती है।`,
          dialogue: `वादा करना आसान है, निभाना मुश्किल। अगर सच में साथ देने का मन है, तो आज से कोई बात छिपानी नहीं होगी।`,
        },
      ],
      ask_food_sleep: [
        {
          narration: `तुम्हारा यह सवाल सुनकर ${lead.name} हल्का सा चौंकती है और चेहरे पर सहज मुस्कान आती है।`,
          dialogue: `इतनी भागदौड़ में अभी ठीक से खाने-पीने और आराम का वक्त ही कहाँ मिला! तुमने तो खाना खा लिया न, या ऐसे ही भटक रहे हो?`,
        },
      ],
      praise_compliment: [
        {
          narration: `तारीफ़ सुनकर ${lead.name} पल भर के लिए नज़रें झुका लेती है, फिर सँभलकर तुम्हारी ओर ${v.looks}।`,
          dialogue: hasWarmTrust
            ? `शुक्रिया... तुम्हारे मुँह से यह सुनकर सच में हिम्मत बढ़ी है। चलो अब अगले हिस्से पर ध्यान देते हैं।`
            : `मक्खन लगाने से मैं इतनी जल्दी पिघलने वाली नहीं हूँ—पर ठीक है, शुक्रिया।`,
        },
      ],
      ask_time_plan: [
        {
          narration: `${lead.name} घड़ी की ओर देखकर आगे के समय का हिसाब लगाती है।`,
          dialogue: `फ़िलहाल ${baseScene} में ज़्यादा देर रुकना ठीक नहीं रहेगा। आज ही ज़रूरी हिस्सा तय करके अगले कदम पर निकलते हैं।`,
        },
      ],
      bye_pause: [
        {
          narration: `${lead.name} अपनी चीज़ें समेटते हुए तुम्हारी तरफ़ अंतिम निगाह से ${v.looks}।`,
          dialogue: `ठीक है, अभी के लिए इतना काफी है। ध्यान रखना—अगली बार मिलें तो अधूरी बात वहीं से शुरू करेंगे।`,
          nextScene: `${baseScene} — विदाई का पल`,
        },
      ],
      ask_identity: [
        {
          narration: `${lead.name} हल्की सी हैरानी के साथ एक पल तुम्हें ${v.looks} और फिर शांत स्वर में जवाब देती है।`,
          dialogue: `मैं ${lead.name} हूँ—${roleShort}। लगता है तुम्हारा ध्यान कहीं और भटक रहा है, जो मेरा नाम भी पूछना पड़ रहा है।`,
        },
        {
          narration: `${leadFirst} सिर थोड़ा सा झुकाकर तुम्हारी तरफ़ ${v.looks}।`,
          dialogue: `${lead.name}—और इस वक्त ${safeScene} में तुम्हारे साथ ही खड़ी हूँ। अब याद आया, या कुछ और भी जानना है?`,
        },
      ],
      ask_wellbeing: [
        {
          narration: `तुम्हारा सवाल सुनकर ${lead.name} हल्की साँस छोड़ती है और तुम्हारी तरफ़ ${v.looks}।`,
          dialogue: hasWarmTrust
            ? `अब पहले से काफ़ी बेहतर हूँ। तुम सुनाओ, सब ठीक चल रहा है न?`
            : `ठीक ही हूँ... बस आसपास की बातों और काम से थोड़ा दिमाग उलझा हुआ है। तुम बताओ, कोई ज़रूरी बात थी?`,
        },
        {
          narration: `${leadFirst} अपनी जगह सँभालते हुए हल्के से सिर हिलाती है।`,
          dialogue: `मैं ठीक हूँ, शुक्रिया पूछने के लिए। वैसे आज कुछ ज़्यादा ही ध्यान दे रहे हो मुझ पर?`,
        },
      ],
      ask_activity: [
        {
          narration: `${lead.name} अपने हाथ में पकड़ी चीज़ों की ओर इशारा करते हुए तुम्हारी ओर ${v.looks}।`,
          dialogue: `यहीं ${safeScene} में हूँ और अपना अधूरा काम निपटा रही हूँ। तुम क्या ढूँढते हुए यहाँ आ पहुँचे?`,
        },
        {
          narration: `${leadFirst} पल भर रुककर आसपास नज़र डालती है।`,
          dialogue: `अभी तो बस इसी माहौल को सँभालने में लगी हूँ। तुम्हें कुछ काम था मुझसे?`,
        },
      ],
      ask_relationship: [
        {
          narration: `${lead.name} कुछ सेकंड बिल्कुल चुप रहती है, फिर ईमानदारी से तुम्हारी ओर ${v.looks}।`,
          dialogue: hasWarmTrust
            ? `नाराज़गी उतनी नहीं रही अब... सच कहूँ तो पहले से कहीं ज़्यादा भरोसा करने लगी हूँ तुम पर।`
            : `नाराज़गी की बात नहीं है—बस मैं इतनी जल्दी किसी पर भरोसा नहीं कर पाती। वक्त और तुम्हारा व्यवहार ही तय करेगा सब कुछ।`,
        },
        {
          narration: `${leadFirst} निगाहें मिलाकर शांत स्वर में अपनी बात रखती है।`,
          dialogue: `अगर तुम्हें सच में फ़र्क पड़ता है, तो सवाल पूछने के बजाय अपने व्यवहार से दिखाओ।`,
        },
      ],
      topic_work: [
        {
          narration: `${lead.name} तुरंत काम पर ध्यान लगाते हुए अपने नोट्स और फाइल आगे खिसकाती है।`,
          dialogue: `चलो बढ़िया है, कम से कम पढ़ाई और काम की फ़िक्र तो है तुम्हें! पहले अपनी बात साफ़ रखो, फिर अगला हिस्सा बाँट लेते हैं।`,
        },
        {
          narration: `${leadFirst} पन्ना पलटकर पेन की ओर इशारा करती है।`,
          dialogue: `प्रोजेक्ट और बाकी काम समय पर पूरा तभी होगा जब हम बिना बहस किए एक साथ काम करेंगे। शुरू करें?`,
        },
      ],
      hangout: [
        {
          narration: `तुम्हारी बात सुनकर ${lead.name} थोड़ा चौंकती है, फिर ${v.his} चेहरे पर हल्की सी मुस्कान आती है।`,
          dialogue: `चाय या कॉफी का आइडिया बुरा नहीं है—थोड़ी देर बैठकर शांत दिमाग से बात हो जाएगी। चलो, ले चलते हो या यहीं मंगवाएं?`,
        },
        {
          narration: `${leadFirst} हल्के से कंधे उचकाकर तुम्हारी तरफ़ ${v.looks}।`,
          dialogue: `ठीक है, थोड़ी देर ब्रेक लेने में कोई बुराई नहीं है। बस कोई उल्टी-सीधी हरकत मत करना।`,
        },
      ],
      greeting: [
        {
          narration: `${lead.name} हल्की सी नज़र उठाकर तुम्हारी ओर ${v.looks} और अपनी किताब एक तरफ सरका देती है।`,
          dialogue: `सलाम... कम से कम तुम वक्त पर तो आ गए। कहो, क्या बात करनी थी?`,
        },
        {
          narration: `${safeScene} के बीच ${leadFirst} अपनी जगह संभालकर ${v.stops}।`,
          dialogue: `हलो। आज तुम्हारा अंदाज़ थोड़ा बदला हुआ सा लग रहा है—सब ठीक है न?`,
        },
      ],
      continue_action: [
        {
          narration: `${lead.name} अपनी चीज़ें समेटकर ${v.stands} और तुम्हारे साथ आगे बढ़ने का इशारा करती है।`,
          dialogue: `ठीक है, चलते हैं। लेकिन रास्ते में मेरी एक शर्त रहेगी—बात आधी मत छोड़ना।`,
          nextScene: `${baseScene} — आगे का रास्ता`,
        },
        {
          narration: `${safeScene} से निकलने से पहले ${leadFirst} एक पल ठहरकर आसपास ${v.looks} और फिर कदम बढ़ा देती है।`,
          dialogue: `चलो फिर, देर किस बात की। बताओ अब कहाँ चलना है?`,
          nextScene: `${baseScene} — नया मोड़`,
        },
      ],
      agreement: [
        {
          narration: `${lead.name} हल्के से सिर हिलाकर तुम्हारी सहमति पर ध्यान देती है और थोड़ा सहज होकर ${v.looks}।`,
          dialogue: `अच्छा है कि कम से कम इस बात पर हम एक राय हैं। अब बोलो, क्या करना चाहते हो?`,
        },
        {
          narration: `${leadFirst} के चेहरे पर हल्की सी राहत दिखती है।`,
          dialogue: `ठीक है, मान लिया। अब इसी तरह अपनी बात पर कायम भी रहना।`,
        },
      ],
      refusal: [
        {
          narration: `${lead.name} की निगाहें तुरंत तुम पर टिक जाती हैं; ${v.his} आवाज़ में हल्की सख्ती उभर आती है।`,
          dialogue: `मना करने का कोई ठोस कारण भी है तुम्हारे पास, या बस मेरी बात टालने का मन है?`,
        },
        {
          narration: `पल भर की खामोशी के बाद ${leadFirst} अपनी जगह पर ${v.stops}।`,
          dialogue: `ठीक है, जबरदस्ती नहीं करूँगी—पर अपनी वजह तो साफ़ बता दो।`,
        },
      ],
      question: [
        {
          narration: `तुम्हारा सवाल सुनकर ${lead.name} एक सेकंड सोचती है और फिर सीधे तुम्हारी आँखों में ${v.looks}।`,
          dialogue: `सीधा जवाब दूँ? असल बात उतनी आसान नहीं है जितनी बाहर से दिखती है—जो पूछ रहे हो उसके पीछे पूरी कहानी जुड़ी है।`,
        },
        {
          narration: `${leadFirst} अपनी आवाज़ थोड़ी धीमी करके तुम्हारी तरफ़ झुकती है।`,
          dialogue: `अच्छा सवाल है, पर पहले यह बताओ—अगर मैं पूरा सच बता दूँ तो तुम क्या करोगे?`,
        },
      ],
      emotional: [
        {
          narration: `${lead.name} तुम्हारी बात सुनकर एक पल को ठहर जाती है; ${v.his} निगाहें पहले से ज़्यादा गहरी और नरम हो जाती हैं।`,
          dialogue: `इतने साफ दिल से बोलोगे तो मैं नाराज़ रह भी कैसे पाऊँगी। बताओ, सच में दिल में क्या है?`,
        },
        {
          narration: `${safeScene} की हल्की खामोशी में ${leadFirst} थोड़ा करीब आती है।`,
          dialogue: `मुझे नहीं पता था तुम इस तरह सोचते हो। बस एक वादा करो—झूठ कभी मत बोलना।`,
        },
      ],
      tease: [
        {
          narration: `${lead.name} के होठों के कोने हल्के से ऊपर उठते हैं, हालांकि वह गंभीर दिखने की पूरी कोशिश करती है।`,
          dialogue: `बड़ी जल्दी मज़ाक सूझने लगा तुम्हें! ध्यान यहीं रखो, वरना फिर कहोगे कि मैंने टोका।`,
        },
        {
          narration: `${leadFirst} एक भौं उठाकर तुम्हारी ओर ${v.looks}।`,
          dialogue: `इतनी हँसी किस खुशी में? कोई नई शरारत सूझ रही है क्या?`,
        },
      ],
      conflict: [
        {
          narration: `${safeScene} का माहौल अचानक भारी हो जाता है। ${lead.name} सीधे तुम्हारी तरफ मुड़ती है।`,
          dialogue: `अगर तुम्हें लगता है कि ऊँची आवाज़ से बात खत्म हो जाएगी, तो तुम मुझे अभी ठीक से समझे नहीं हो।`,
          ...(secondFirst ? { secondDialogue: `${leadFirst}, माहौल और बिगड़ने से पहले एक बार शांति से बात कर लो।` } : {}),
        },
        {
          narration: `${leadFirst} अपनी बाहें बाँधकर बिल्कुल सख्त लहजे में तुम्हारे सामने ${v.stands}।`,
          dialogue: `हद में रहकर बात करो। बहस जीतने से ज़्यादा ज़रूरी है कि तमीज़ न भूली जाए।`,
        },
      ],
      mystery: [
        {
          narration: `${safeScene} में एक अनकहा तनाव तैर रहा है। ${lead.name} आसपास देखकर अपनी आवाज़ धीमी कर लेती है।`,
          dialogue: `यहाँ हर कोई कुछ न कुछ छिपा रहा है। अगर सच तक पहुँचना है तो बहुत ध्यान से कदम रखना होगा।`,
        },
        {
          narration: `${leadFirst} दरवाज़े की तरफ ${v.looks} और फिर तुम्हारे करीब आकर फुसफुसाती है।`,
          dialogue: `अभी ज़्यादा शोर मत मचाओ। पहले देख लें कि किस पर भरोसा किया जा सकता है।`,
        },
      ],
      decision: [
        {
          narration: `${lead.name} तुम्हारी तरफ देखकर फैसले के पल को तौलती है।`,
          dialogue: `यहाँ से दो रास्ते निकलते हैं—अब तय तुम्हें करना है कि सही विकल्प चुनना है या जल्दबाज़ी करनी है।`,
        },
      ],
      transition: [
        {
          narration: `वक्त के साथ दृश्य थोड़ा आगे सरकता है। ${lead.name} तुम्हारी तरफ देखकर अगले कदम का इंतज़ार करती है।`,
          dialogue: `हम यहाँ ज़्यादा देर नहीं रुक सकते। जो तय करना है, चलते-चलते साफ शब्दों में कह दो।`,
          nextScene: `${baseScene} — अगला मोड़`,
        },
      ],
      dramatic: [
        {
          narration: `${safeScene} में अचानक सन्नाटा पसर जाता है। ${lead.name} का चेहरा बिल्कुल सख्त हो जाता है।`,
          dialogue: `हर बात की एक सीमा होती है—और आज वह सीमा पार हो चुकी है।`,
        },
      ],
      dialogue: [
        {
          narration: `${lead.name} तुम्हारी बात सुनकर पल भर सोचती है और सीधे तुम्हारी आँखों में ${v.looks}।`,
          dialogue: `जो तुम कह रहे हो, उस पर भरोसा करने से पहले मुझे साफ़ वजह चाहिए। खुलकर बोलो।`,
        },
        {
          narration: `${leadFirst} हल्का सा सिर झुकाकर तुम्हारे चेहरे के भाव पढ़ती है।`,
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
          narration: `${lead.name} freezes for a quiet heartbeat, caught genuinely off guard by what you just said.`,
          dialogue: hasWarmTrust
            ? `Hearing you say that honestly means more to me than I expected. Just promise you won't hide the truth from me.`
            : `Careful saying things like that so easily... I still need time to be sure you mean every word.`,
        },
        {
          narration: `In the hush of ${safeScene}, ${leadFirst} looks down briefly before meeting your eyes again.`,
          dialogue: `Words are easy—if you really feel that way, prove it through what you do.`,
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
          narration: `Tumhari maafi sun kar ${lead.name} ek pal khamosh rehti hai aur gaur se tumhare chehre ke bhaav ${p.looks}.`,
          dialogue: `Sirf sorry bol dene se baat khatam nahi hoti, par achha hai tumne apni galti maani. Ab aage se sach mein khayal rakhna.`,
        },
        {
          narration: `${leadFirst} ek gehri saans chhodti hai, jaise thoda sa gussa pighal raha ho.`,
          dialogue: `Theek hai, is baar maaf kiya—par dobara aisi baat ya badtameezi nahi chalegi.`,
        },
      ],
      affection: [
        {
          narration: `${lead.name} tumhari baat sun kar ek pal ke liye bilkul ruk jaati hai; ${p.her} nazrein thodi narm padti hain.`,
          dialogue: hasWarmTrust
            ? `Tumhare muh se yeh sun kar sach mein achha laga... bas vaada karo ki kabhi jhooth nahi bologe.`
            : `Itni badi baat itni aasaani se mat kaho... mujhe abhi waqt chahiye tumhare iradon par yakeen karne ke liye.`,
        },
        {
          narration: `${safeScene} ki khamoshi mein ${leadFirst} ek pal neeche dekh kar phir tumhari taraf ${p.looks}.`,
          dialogue: `Sirf baaton se dil nahi jeeta jaata—agar sach mein aisa feel karte ho, toh apne behavior se bhi dikhana hoga.`,
        },
      ],
      sad_comfort: [
        {
          narration: `Tumhari aawaz ki udaasi samajh kar ${lead.name} ki sakhti ek pal mein narm pad jaati hai aur woh paas ${p.walks}.`,
          dialogue: `Aise akela chup rehne se tension kam nahi hogi. Khul kar batao—kya baat hai jo tumhe itna pareshan kar rahi hai?`,
        },
        {
          narration: `${leadFirst} bina kuch toke tumhare paas rukti hai aur dheemi aawaz mein puchhti hai.`,
          dialogue: `Halki saans lo aur aaram se bolo. Chahe jo bhi dikkat ho, chhupane se zyada behtar hai baat share karna.`,
        },
      ],
      secret_promise: [
        {
          narration: `${lead.name} aas-paas nazar dauda kar apni aawaz bilkul dheemi kar leti hai.`,
          dialogue: `Vaada toh har koi kar deta hai, par nibhana mushkil hota hai. Agar sach mein saath ho, toh ab koi raaz chhupana mat.`,
        },
      ],
      ask_food_sleep: [
        {
          narration: `Tumhari parwah sun kar ${lead.name} thoda chaunkti hai, phir ${p.her} chehre par halka sa sukun aata hai.`,
          dialogue: `Itni bhagdaud mein abhi theek se khana ya aaram karne ka waqt hi kahan mila! Tumne kuch khaya piya, ya subah se aise hi ghoom rahe ho?`,
        },
      ],
      praise_compliment: [
        {
          narration: `Taareef sun kar ${lead.name} ek second ke liye nazar jhuka leti hai, phir muskurahat chhupate hue tumhe ${p.looks}.`,
          dialogue: hasWarmTrust
            ? `Shukriya... tumhare muh se yeh sun kar sach mein achha laga. Chalo ab aage ka kaam dekhte hain.`
            : `Itni aasaani se taareef karke mujhe pighlaane ki koshish mat karo—par haan, thanks.`,
        },
      ],
      ask_time_plan: [
        {
          narration: `${lead.name} apni ghadi par ek nazar daal kar aage ka waqt tolti hai.`,
          dialogue: `Yahan ${baseScene} mein aur waqt zaya karne se fayda nahi. Jo decide karna hai aaj hi final karke aage badhte hain.`,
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
          narration: `Tumhara sawaal sun kar ${lead.name} halki saans chhodti hai aur tumhari taraf ${p.looks}.`,
          dialogue: hasWarmTrust
            ? `Ab pehle se kaafi better feel kar rahi hoon. Tum sunao—sab theek chal raha hai na?`
            : `Main theek hoon... bas is kaam aur aas-paas ki baaton se thoda dimaag thak gaya hai. Tum batao, kaise yaad kiya?`,
        },
        {
          narration: `${leadFirst} apna dupatta ya notes theek karte hue halka sa sir hilati hai.`,
          dialogue: `Haan theek hoon, thanks puchhne ke liye. Aaj bade tameez se haal-chaal puchhe ja rahe hain?`,
        },
      ],
      ask_activity: [
        {
          narration: `${lead.name} apne haath mein pakde kaam ki taraf ishaara karte hue tumhe ${p.looks}.`,
          dialogue: `Abhi toh yahin ${safeScene} mein apna adhoora kaam dekh rahi hoon. Tum kya dhoondhte hue idhar aa gaye?`,
        },
        {
          narration: `${leadFirst} ek pal ruk kar aas-paas nazar daudati hai.`,
          dialogue: `Bas yahi ${safeScene} ke paas wait kar rahi thi aur notes check kar rahi thi. Koi zaroori baat thi kya?`,
        },
      ],
      ask_relationship: [
        {
          narration: `${lead.name} kuch second bilkul chup rehti hai, phir seedhi aur sachchi nazar se tumhe ${p.looks}.`,
          dialogue: hasWarmTrust
            ? `Ab utni naraz nahi hoon... sach kahoon toh pehle se zyada bharosa karne lagi hoon tum par.`
            : `Nafrat ya narazgi se zyada baat bharose ki hai—aur abhi mujhe lagta hai tumhe woh trust prove karna baaki hai.`,
        },
        {
          narration: `${leadFirst} aawaz dheemi karke seedhe tumhari aankhon mein ${p.looks}.`,
          dialogue: `Agar sach mein parwah karte ho, toh sirf puchho mat—apni baaton aur harkaton se dikhao bhi.`,
        },
      ],
      topic_work: [
        {
          narration: `${lead.name} fauran kaam par focus karte hue apni notebook aur pen seedhe rakhti hai.`,
          dialogue: `Chalo shukar hai, kam se kam project aur padhai ki fikr toh hai tumhe! Apna part clear karo, phir main apna hissa match karti hoon.`,
        },
        {
          narration: `${leadFirst} folder khol kar page palat-ti hai aur tumhari taraf badhati hai.`,
          dialogue: `Agar bina behas ke saath kaam karein toh yeh project waqt par nipat jayega. Batao, kaunsa hissa tum loge?`,
        },
      ],
      hangout: [
        {
          narration: `Tumhari baat sun kar ${lead.name} thoda chaunkti hai, phir ${p.her} hothon par ek chhoti si muskaan aati hai.`,
          dialogue: `Chai ya coffee ka idea bura nahi hai... thodi der shaanti se baith kar baat ho jayegi. Chalo, leke aate ho ya canteen chalein?`,
        },
        {
          narration: `${leadFirst} halke se shoulders uchka kar tumhe ${p.looks}.`,
          dialogue: `Theek hai, ek chhota break le sakte hain—bas wahan koi nayi gadbad mat khadi karna.`,
        },
      ],
      greeting: [
        {
          narration: `${lead.name} halki si nazar utha kar tumhari taraf ${p.looks} aur apni book ek side sarka deti hai.`,
          dialogue: `Assalamu alaikum... chalo kam se kam tum time par toh aa gaye. Kaho, kya baat karni thi?`,
        },
        {
          narration: `${safeScene} ke shor ke beech ${leadFirst} apni jagah par ${p.stops}.`,
          dialogue: `Hey. Aaj kuch kehna chahte ho kya? Seedhe batao, kya baat hai.`,
        },
      ],
      continue_action: [
        {
          narration: `${lead.name} apna bag aur notes samet kar ${p.stands} aur tumhe saath chalne ka ishaara karti hai.`,
          dialogue: `Chalo phir, der kis baat ki. Par raaste mein apni baat saaf zaroor karna.`,
          nextScene: `${baseScene} — Aage Ka Rasta`,
        },
        {
          narration: `${safeScene} se bahar kadam rakhne se pehle ${leadFirst} ek pal aas-paas ${p.looks} aur phir tumhare saath aage badhti hai.`,
          dialogue: `Theek hai, chalte hain. Batao kahan chalna hai aur kya baat karni hai?`,
          nextScene: `${baseScene} — Naya Mod`,
        },
      ],
      agreement: [
        {
          narration: `${lead.name} halke se sar hila kar tumhari baat par dhyaan deti hai; ${p.her} andaaz thoda narm padta hai.`,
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
          dialogue: `Theek hai, main zabardasti nahi karungi—par wajah toh saaf bata do.`,
        },
      ],
      question: [
        {
          narration: `Tumhara sawaal sun kar ${lead.name} ek second rukti hai aur phir seedhe tumhari aankhon mein ${p.looks}.`,
          dialogue: `Seedha jawab chahiye? Toh suno—yahan jo dikh raha hai, asli baat usse bilkul alag hai aur main abhi sab kuch khul kar nahi bol sakti.`,
        },
        {
          narration: `${leadFirst} aas-paas nazar daudakar apni aawaz thodi dheemi kar leti hai.`,
          dialogue: `Sawaal toh sahi hai... par pehle yeh batao, agar main sach bol doon toh tum mera saath doge ya peeche hatoge?`,
        },
      ],
      emotional: [
        {
          narration: `${lead.name} tumhari baat sun kar ek pal ke liye ruk jaati hai; uski aankhon mein ab pehle se zyada gehrai aur sachchai dikhti hai.`,
          dialogue: `Itni sachchai se bologe toh main zyada der naraz kaise reh paungi? Sach batao, tumhare dil mein kya hai?`,
        },
      ],
      tease: [
        {
          narration: `${lead.name} ke hothon par ek chhoti si muskaan aati hai, jise woh jaldi se chhupane ki koshish karti hai.`,
          dialogue: `Bahut mazaak soojh raha hai tumhe! Kaam par dhyaan do, warna phir bologe ki maine time par nahi roka.`,
        },
        {
          narration: `${leadFirst} ek eyebrow utha kar tumhe ${p.looks}, aankhon mein halki shararat liye.`,
          dialogue: `Itni hasi kis baat par aa rahi hai? Kahin koi nayi shararat toh nahi chal rahi dimaag mein?`,
        },
      ],
      conflict: [
        {
          narration: `${safeScene} mein achanak tension badh jaati hai. ${lead.name} seedhi tumhari aankhon mein ${p.looks}, bilkul peeche hatne ke mood mein nahi.`,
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
          narration: `${safeScene} ke shor ke beech ${lead.name} aas-paas nazar daudati hai aur apni aawaz dheemi kar leti hai.`,
          dialogue: `Yahan koi hai jo asli baat chhupa raha hai. Abhi shor mat machao—dhyaan se suno aur dekho.`,
        },
      ],
      decision: [
        {
          narration: `${lead.name} tumhari taraf dekhte hue is faisle ke har pehlu ko tol rahi hai.`,
          dialogue: `Soch samajh kar bolna—ek baar haan keh di toh peeche hatne ka rasta band ho jayega.`,
        },
      ],
      transition: [
        {
          narration: `Ek pal ki khamoshi ke baad scene aage badhta hai. ${lead.name} tumhari taraf dekhte hue chalne ka ishaara karti hai.`,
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
          narration: `${lead.name} ne tumhari baat suni aur seedhi tumhari aankhon mein dekha.`,
          dialogue: `Tumne jo kaha uska matlab kya hai? Seedhe aur saaf lafzon mein bolo, ghumao mat.`,
        },
        {
          narration: `${leadFirst} halka sa sar jhukakar tumhare chehre ke bhaav padhne ki koshish karti hai.`,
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
}): string[] {
  const lead = params.story.characters?.[0]?.name?.split(/\s+/)[0] || 'them';
  const sceneIdx = (params.sceneIndex || 0) + (params.recentMessages?.length || 0);

  if (params.language === 'hindi') {
    const sets = [
      [
        `${lead} की आँखों में देखकर सच पूछो`,
        `मुस्कुराते हुए माहौल को थोड़ा हल्का करो`,
        `शांत रहकर अपनी बात साफ़ शब्दों में रखो`,
      ],
      [
        `${lead} के साथ आगे चलने का इशारा करो`,
        `सीधे काम और अगले हिस्से पर बात लाओ`,
        `हल्का मज़ाक करके तनाव कम करो`,
      ],
      [
        `माफ़ी माँगकर पुरानी गलतफहमी साफ़ करो`,
        `${lead} को भरोसा दिलाओ कि तुम साथ खड़े हो`,
        `बात बदलकर चाय या ब्रेक के लिए पूछो`,
      ],
      [
        `आसपास के माहौल को देखते हुए धीरे से बात करो`,
        `ईमानदारी से बताओ कि तुम कैसा महसूस कर रहे हो`,
        `${lead} से उसकी असली योजना पूछ लो`,
      ],
    ];
    return sets[sceneIdx % sets.length];
  }
  if (params.language === 'english') {
    const sets = [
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
  const sets = [
    [
      `${lead} ki aankhon mein dekh kar seedhe sach puchho`,
      `Halke se muskura kar baat aage badhao`,
      `Poore confidence ke saath apni baat saaf kaho`,
    ],
    [
      `Thoda paas aakar dheemi aawaz mein baat karo`,
      `Pehle ki galatfehmi clear karne ki koshish karo`,
      `${lead} ko saath chalne ka ishaara karo`,
    ],
    [
      `Chai ya coffee break ke bahane shaanti se baat karo`,
      `Apni baat bina ghumaye seedhe mudde par lao`,
      `${lead} se puchho ki unke dil mein kya chal raha hai`,
    ],
    [
      `Shant reh kar bharosa dilao ki tum saath ho`,
      `Halke mazaak se mahool thoda relax karo`,
      `Aage ke plan par clear faisla lene ko kaho`,
    ],
  ];
  return sets[sceneIdx % sets.length];
}
