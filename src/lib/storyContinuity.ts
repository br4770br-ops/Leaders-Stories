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
  'do', 'did', 'does', 'have', 'has', 'had', 'not', 'no', 'yes', 'ok', 'okay', 'okk', 'haan', 'han', 'ha',
  'nahi', 'na', 'main', 'mai', 'hum', 'tum', 'tumhe', 'tumhara', 'tumhari', 'aap', 'apna', 'apni',
  'kya', 'kyu', 'kyun', 'kyon', 'kaise', 'kaisi', 'kaisa', 'kab', 'kahan', 'kidhar', 'kaun', 'kon',
  'hai', 'hain', 'ho', 'hun', 'hoon', 'tha', 'thi', 'the', 'raha', 'rahi', 'rahe', 'kar', 'karo',
  'karna', 'karni', 'bhi', 'toh', 'to', 'hi', 'se', 'ko', 'ka', 'ki', 'ke', 'mein', 'me', 'par', 'pe',
  'ab', 'abhi', 'bas', 'aur', 'ya', 'ek', 'kuch', 'sab', 'bahut', 'thoda', 'zyada', 'batao', 'bata',
  'bolo', 'bol', 'suno', 'sunno', 'chlo', 'chalo', 'chal', 'please', 'pls', 'just', 'like', 'know', 'want',
  'thik', 'theek', 'acha', 'accha', 'achha', 'achhi', 'achhe', 'sahi', 'bilkul', 'zaroor', 'shukriya', 'thanks', 'thank',
  'sorry', 'maaf', 'hata', 'hatao', 'hatt', 'hat', 'nikal', 'chhor', 'chhod', 'rehne', 'rakho', 'rakh',
  'baat', 'baatein', 'matlab', 'pata', 'samajh', 'lagta', 'lagti', 'raho', 'rahna', 'dekh', 'dekho',
  'yaar', 'bhai', 'bro', 'bhaiya', 'dost', 'oye', 'abe', 'abey', 'arre', 'arey', 'are', 'uff', 'hmm', 'hmmm',
  'fine', 'good', 'nice', 'cool', 'well', 'yeah', 'yep', 'nope', 'sure', 'wait', 'listen', 'look', 'thing', 'things',
  'something', 'nothing', 'everything', 'anything', 'really', 'actually', 'basically', 'honestly', 'maybe', 'probably',
  'behenchod', 'bhenchod', 'behanchod', 'madarchod', 'madarchodh', 'chutiya', 'chutiye', 'bhosdike', 'bhosdi', 'bsdk',
  'gandu', 'kamina', 'kamine', 'kaminey', 'kutta', 'kutte', 'kutti', 'saala', 'saale', 'sale', 'harami', 'haramkhor',
  'lodu', 'laude', 'randi', 'chinal', 'fuck', 'fucking', 'fucked', 'shit', 'bitch', 'asshole', 'bastard', 'idiot', 'stupid', 'moron',
  'क्या', 'क्यों', 'कब', 'कैसे', 'कहाँ', 'कौन', 'तुम', 'मैं', 'हम', 'है', 'हैं', 'हो', 'हूँ', 'था', 'थी', 'और', 'पर', 'को', 'से', 'में', 'का', 'की', 'के', 'बताओ', 'बोलो', 'चलो', 'हाँ', 'नहीं',
  'ठीक', 'अच्छा', 'बात', 'मतलब', 'पता', 'यार', 'भाई', 'हट', 'हटा', 'निकल', 'बहनचोद', 'मादरचोद', 'चूतिया', 'भोसड़ी', 'गांडू', 'कमीने', 'कुत्ती', 'साले',
]);

const PROFANE_OR_ABUSE_RE =
  /(?:\b(?:behenchod|bhenchod|behanchod|bc|madarchod|madarchodh|mc|chutiya|chutiye|bhosdike|bhosdi|bsdk|gandu|kamina|kamine|kaminey|kutti|kutte|saala|saale|harami|haramkhor|lodu|laude|randi|chinal|fuck|fucking|fucked|shit|bitch|asshole|bastard|dick|moron|loser|get\s*lost|piss\s*off|fuck\s*off)\b|(?:बहनचोद|मादरचोद|चूतिया|भोसड़ी|गांडू|कमीने|कमीना|कुत्ती|साले|हरामखोर))/i;

const HOSTILE_DISMISSAL_RE =
  /^(?:hatt?|hata|hatao|nikal|dafa\s*ho|bhaag|bhag|shut\s*up|get\s*out|go\s*away|leave\s*me\s*alone|हट|हटा|निकल|दफा\s*हो)\b/i;

function isProfaneOrHostileMessage(msg: string): boolean {
  if (PROFANE_OR_ABUSE_RE.test(msg)) return true;
  if (HOSTILE_DISMISSAL_RE.test(msg) && !/(?:gussa|narazgi|tension|doori|problem|confusion)\s*(?:hata|hatao)/i.test(msg)) {
    return true;
  }
  return false;
}

const MARRIAGE_OR_BOND_REJECTION_RE =
  /(?:\b(?:saadi|shadi|shaadi|shaddi|rishta|biyah|marry|marriage|engagement|sagai)\b[^.!?\n]{0,32}\b(?:nahi|nai|na|mat|mana|refuse|reject|never|not|won'?t|don'?t|tod|khatam)\b|\b(?:nahi|nai|na|not|never|won'?t|don'?t)\b[^.!?\n]{0,32}\b(?:saadi|shadi|shaadi|shaddi|rishta|biyah|marry|marriage|engagement|sagai)\b|(?:pyaar|pyar|love|relationship|saath)\s+(?:nahi|nai|na|mat|khatam|tod)|i\s+(?:don'?t|do\s+not|never)\s+love\s+you|(?:tumse|tujhse|tere\s*se)\s*(?:pyaar|pyar|saadi|shadi|shaadi|rishta)\s*nahi|शादी\s*नहीं|रिश्ता\s*नहीं|शादी\s*से\s*इंकार)/i;

const PERSONAL_REFUSAL_RE =
  /(?:^(?:nahi|nai|na|no|nope|never|mat|mana|stay|ruko|wait|ruk|नहीं|रुको)\b|\b(?:nahi\s*(?:karung[ai]|karna|karni|chaht[aei]|chahiye|rehna|maanna|jaung[ai]|aaung[ai]|baat\s*karn[aei]|sunn[aei])|tere\s*se\s*nahi|tera\s*saath\s*nahi|tumse\s*nahi|don'?t\s*want\s*(?:to|this|you)|won'?t\s*(?:do|go|stay|talk|listen)|never\s*with\s*you)\b)/i;

function resolveShortScenePlace(
  rawScene: string | undefined,
  storySetting: string | undefined,
  language: LanguageCode
): string {
  const cleanRaw = (rawScene || storySetting || '').replace(/["“”]/g, '').replace(/\s+/g, ' ').trim();
  const segment = (cleanRaw.split(/\s+[—-]\s+/)[0] || cleanRaw).trim();
  const words = segment.split(/\s+/).filter(Boolean);
  const looksLikeSentence =
    words.length > 4 ||
    segment.length > 36 ||
    /[.!?]/.test(segment) ||
    /\b(?:is|are|was|were|remains|leaving|exits|enters|filled|stands|sits|waits|looks|turns|after|before|while|when|alone|trembling|silence|darkness)\b/i.test(
      segment
    );

  if (segment && !looksLikeSentence) {
    return segment;
  }

  const combinedSource = `${rawScene || ''} ${storySetting || ''}`.toLowerCase();
  const placeRules: { re: RegExp; hinglish: string; hindi: string; english: string }[] = [
    { re: /\b(?:villa|mansion|bungalow|palace)\b/, hinglish: 'villa', hindi: 'विला', english: 'the villa' },
    { re: /\b(?:bedroom|bed|room|kamra|kamre)\b/, hinglish: 'kamre', hindi: 'कमरे', english: 'the room' },
    { re: /\blibrary\b/, hinglish: 'library', hindi: 'लाइब्रेरी', english: 'the library' },
    { re: /\bstudio\b/, hinglish: 'studio', hindi: 'स्टूडियो', english: 'the studio' },
    { re: /\b(?:office|cabin)\b/, hinglish: 'office', hindi: 'ऑफ़िस', english: 'the office' },
    { re: /\b(?:hallway|corridor|passage)\b/, hinglish: 'corridor', hindi: 'गलियारे', english: 'the hallway' },
    { re: /\b(?:terrace|rooftop|roof|balcony)\b/, hinglish: 'terrace', hindi: 'छत', english: 'the terrace' },
    { re: /\b(?:canteen|cafe|coffee)\b/, hinglish: 'cafe', hindi: 'कैफ़े', english: 'the cafe' },
    { re: /\b(?:campus|college|university|classroom|auditorium)\b/, hinglish: 'campus', hindi: 'कैंपस', english: 'the campus' },
    { re: /\b(?:garden|park|lawn|courtyard)\b/, hinglish: 'garden', hindi: 'बग़ीचे', english: 'the garden' },
    { re: /\b(?:hostel|dorm)\b/, hinglish: 'hostel', hindi: 'हॉस्टल', english: 'the hostel' },
    { re: /\b(?:car|gaadi|vehicle)\b/, hinglish: 'gaadi', hindi: 'गाड़ी', english: 'the car' },
    { re: /\b(?:house|home|apartment|flat|penthouse|ghar)\b/, hinglish: 'ghar', hindi: 'घर', english: 'the house' },
  ];
  for (const rule of placeRules) {
    if (rule.re.test(combinedSource)) {
      return rule[language] || rule.hinglish;
    }
  }

  if (language === 'hindi') return 'इस जगह';
  if (language === 'english') return 'this quiet space';
  return 'iss jagah';
}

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

  // 2. Hostility / profanity / argument / insults / pushing away
  if (
    isProfaneOrHostileMessage(msg) ||
    /(\b(?:fight|shut\s*up|hate|leave|dare|warning|stop|threat|angry|gussa|challenge|lie|jhooth|jhoot|betray|dafa|nikal|bhag|bhaag|bakwas|tameez|badtameez|bewakoof|pagal|ghatiya|kamina|kamine|harami|saale|idiot|stupid|fool|nonsense|chup|nafrat|jhagda|rude|door\s*hat[eo]?|peeche\s*hat[eo]?|door\s*raho|back\s*off|stay\s*away|get\s*away)\b|गुस्सा|नफरत|चुप|बकवास|निकल|दफा|दूर\s*हट|🤬|😡)/i.test(
      msg
    )
  ) {
    return { category: 'conflict', intent: 'conflict' };
  }

  // 2b. Explicit marriage, engagement, or bond rejection (must precede affection rule containing "shaadi"/"pyaar")
  if (MARRIAGE_OR_BOND_REJECTION_RE.test(msg)) {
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
    /(\b(?:kya\s*kar\s*rah[aei]?|kahan\s*ho|kahan\s*hai|kidhar\s*ho|what\s*are\s*you\s*doing|where\s*are\s*you|where\s*are\s*you\s*going|kahan\s*ja\s*rah[aei]?)\b|क्या\s*कर\s*रह|कहाँ\s*हो|कहाँ\s*जा\s*रह)/i.test(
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

  // 5. Mystery / secret / investigation (avoid hijacking plain "sach bolo")
  if (
    /(\b(?:secret|hidden|clue|raaz|investigate|phone|letter|key|proof|saboot|sach\s*chhupa|chhupa\s*rah)\b|राज़|सबूत)/i.test(
      msg
    )
  ) {
    return { category: 'mystery', intent: 'mystery' };
  }

  // 6. Decision / deal / choice / planning
  if (/(\b(?:choose|decide|plan|deal|offer|sign|option|kya\s*karu|kya\s*karein|shart|term|next\s*step)\b|फैसला|योजना)/i.test(msg)) {
    return { category: 'decision', intent: 'decision' };
  }

  // 7. Food / Sleep / Daily routine
  if (/(\b(?:khana|khaya|khayi|bhook|hungry|breakfast|lunch|dinner|neend|sleep|sona|soye|soyi|thak|tired|rest|paani|water|pyaas|thirsty)\b|खाना|भूख|नींद|थक|पानी)/i.test(msg)) {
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
  if (
    /\b(bye|goodbye|ja\s*raha\s*hoon|ja\s*rahi\s*hoon|chalta\s*hoon|chalti\s*hoon|good\s*night|kal\s*milte|see\s*you|alvida)\b/i.test(
      msg
    )
  ) {
    return { category: 'transition', intent: 'bye_pause' };
  }

  // 12. Time / Schedule / Plan (ignore past event questions like "kal raat kya hua tha")
  if (
    /(\b(?:kab|kitne\s*baje|kal|aaj\s*shaam|tonight|today|tomorrow|timing|schedule)\b|कब|आज|कल)/i.test(msg) &&
    !/(?:kya\s*hua\s*tha|hua\s*tha|what\s*happened)/i.test(msg)
  ) {
    return { category: 'progression', intent: 'ask_time_plan' };
  }

  // 13. Explicit movement / scene transition (avoid false match on Hinglish "door" = far)
  if (
    /(\b(?:enter|darwaza|outside|bahar\s*chale|terrace\s*pe|balcony\s*pe|room\s*ke\s*bahar|garden\s*mein|park\s*mein)\b|(?:open|close|shut|lock|knock|at|near|by|walk\s*to)\s+(?:the\s+)?door\b|बाहर\s*चल|दरवाज़ा)/i.test(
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

  // 19. Refusal / Wait / Stop (supports mid-sentence personal refusals without hijacking "koi baat nahi")
  if (PERSONAL_REFUSAL_RE.test(msg) && !/\bkoi\s*baat\s*nahi\b/i.test(msg)) {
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
  const isMarriageRejection = MARRIAGE_OR_BOND_REJECTION_RE.test(lower);
  const isSoftPause = intent === 'refusal' && /^(?:ruko|wait|stay|ruk)\b/i.test(lower.trim());
  const isHardRefusal = intent === 'refusal' && !isSoftPause;
  const isHostile =
    intent === 'threat' ||
    intent === 'conflict' ||
    category === 'conflict' ||
    isMarriageRejection ||
    isProfaneOrHostileMessage(lower) ||
    /(hate|shut up|stupid|lie|leave|threat|idiot|gussa|ignore|dafa|marunga|maarunga)/i.test(lower);
  const isNegative = isHostile || isHardRefusal;
  const positiveCue =
    !isNegative &&
    !isSoftPause &&
    (intent === 'apology' ||
      intent === 'affection' ||
      intent === 'hangout' ||
      intent === 'praise_compliment' ||
      intent === 'sad_comfort' ||
      /(sorry|thank|please|trust|love|pyaar|pyar|help|care|smile|promise|protect|respect|chlo|chalo|haan|ok|salam|namaste)/i.test(
        lower
      ));

  const changes: { id: string; delta: number; reason?: string }[] = [];
  for (const m of meters.slice(0, 2)) {
    const idLower = `${m.id} ${m.label || ''}`.toLowerCase();
    let delta = 1;
    if (/(hate|fear|jealous|tension|anger|doubt|resent|danger|risk|suspicion)/.test(idLower)) {
      delta = intent === 'threat' ? 6 : isHostile ? 4 : isHardRefusal ? 2 : positiveCue || category === 'emotional' ? -3 : 0;
    } else {
      delta =
        intent === 'threat'
          ? -5
          : isHostile
          ? -3
          : isHardRefusal
          ? -2
          : isSoftPause
          ? 0
          : positiveCue || category === 'emotional' || category === 'interaction'
          ? 3
          : 1;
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
          const paras = beat.text.split(/\n{2,}/);
          if (paras.length > 1) {
            for (const para of paras) {
              const pNorm = normalizeForMatch(para);
              if (pNorm) used.add(pNorm);
            }
          }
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

function hasStrongOverlap(
  candidateText: string,
  usedTexts: Set<string>,
  strictSentence = false
): boolean {
  const norm = normalizeForMatch(candidateText);
  if (!norm) return false;
  if (usedTexts.has(norm)) return true;

  if (strictSentence) {
    const sentences = candidateText
      .split(/[.!?।]+|—/)
      .map((s) => normalizeForMatch(s))
      .filter((s) => s.split(' ').length >= 4);
    if (sentences.length > 0) {
      for (const prev of usedTexts) {
        if (sentences.some((s) => prev.includes(s))) {
          return true;
        }
      }
    }
  }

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
  hasHighObsession: boolean;
  isProfane: boolean;
  focusKeyword: string;
  questionFocus: 'who' | 'where' | 'when' | 'why' | 'how' | 'what' | null;
  memoryHook: string;
  memoryActor: string;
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
    hasHighObsession,
    isProfane,
    focusKeyword,
    memoryHook,
    memoryActor,
    seedIndex,
    sceneIndex,
    recentStoryCount,
  } = ctx;

  const isSevere = intent === 'threat' || intent === 'conflict' || isProfane;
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
      `पल भर की ख़ामोशी के बीच ${leadFirst} अपनी नज़रें उठाकर शांत भाव से ${v.turns}।`,
      `आस-पास की हल्की चहल-पहल के बीच ${leadName} अपना ध्यान पूरी तरह तुम्हारी बात पर टिका ${v.deti} है।`,
      `${safeScene} की धीमी रोशनी में ${leadFirst} के चेहरे का भाव थोड़ा बदल जाता है।`,
      `${leadName} कुछ सेकंड रुक कर तुम्हारी बात के मायने मन में ${v.tolti} है।`,
      `हवा के हल्के झोंके के साथ ${leadFirst} सँभलकर ${v.khadi} ${v.hoti} है और गहरी साँस ${v.leti} है।`,
      `${baseScene} के दरवाज़े की तरफ़ एक निगाह डालकर ${leadName} फिर तुमसे मुखातिब ${v.hoti} है।`,
      `समय जैसे एक पल को थम जाता है जब ${leadFirst} सीधे तुम्हारे चेहरे के भाव ${v.padhti} है।`,
      `${leadName} बिना किसी हड़बड़ी के अपनी बात कहने का मन ${v.banati} है और आवाज़ धीमी ${v.karti} है।`,
      `${safeScene} में कदमों की आहट हल्की पड़ती है और ${leadFirst} पूरी गंभीरता से आगे ${v.moves}।`,
      `${baseScene} के कोने में कुछ देर रुककर ${leadFirst} फिर से तुम्हारी तरफ़ ${v.looks}।`,
    ];

    const middles = isSevere
      ? [
          `उसकी आवाज़ में साफ़ चेतावनी और ठंडी सख़्ती झलकती है।`,
          `तनाव के बावजूद वह अपनी जगह से एक इंच भी पीछे नहीं ${v.hatti}।`,
          `उसके चेहरे की सख़्ती बता रही है कि बदतमीज़ी या धमकी की कोई गुंजाइश नहीं।`,
          `दोनों के बीच का सन्नाटा अब बेहद भारी महसूस होने लगा है।`,
          `वह बिना पलक झपकाए सीधे तुम्हारे अगले शब्द का इंतज़ार कर ${v.rahi} है।`,
        ]
      : hasHighObsession
      ? [
          `उसकी आँखों में हल्की बेचैनी और गहरी ज़िद एक साथ चमकती दिखती है।`,
          `जैसे वह तुम्हारे हर एक भाव को बड़ी बारीकी से पढ़ ${v.rahi} हो।`,
          memoryActor ? `${memoryActor} से जुड़ी पुरानी बात का असर अब भी दोनों के बीच मौजूद है।` : `आस-पास की ख़ामोशी में उसकी मौजूदगी पहले से कहीं ज़्यादा भारी महसूस होती है।`,
          `वह दूरी बढ़ाने के बजाय हल्का सा और क़रीब आकर ठहर ${v.hoti} है।`,
          `उसका लहजा शांत ज़रूर है, पर उसके पीछे छिपा जुनून साफ़ झलकता है।`,
        ]
      : [
          memoryActor ? `${memoryActor} से जुड़ी पिछली बात का असर अब भी माहौल में महसूस हो रहा है।` : `दोनों के बीच अनकही बातें अब धीरे-धीरे साफ़ होने लगी हैं।`,
          secondFirst ? `पास खड़े ${secondFirst} की मौजूदगी से बातचीत में नया मोड़ जुड़ता है।` : `उसके लहजे में पहले से ज़्यादा साफ़गोई नज़र आती है।`,
          hasWarmTrust ? `आँखों में पहले जैसा संकोच अब गहरे भरोसे में बदलता दिखता है।` : `हर शब्द में एक सधी हुई सतर्कता बनी हुई है।`,
          `माहौल में एक गहरी खामोशी और सच्चाई महसूस हो रही है।`,
          `वह तुम्हारी बात बेहद ध्यान और नर्मी से सुन ${v.rahi} है।`,
          `पल भर को दोनों के बीच सब कुछ थम सा जाता है।`,
        ];

    const replies = isSevere
      ? [
          `ज़बान सँभाल कर बात करो—बदतमीज़ी या धमकी यहाँ बिल्कुल नहीं चलेगी।`,
          `ग़ुस्से और गाली-गलौज से न पहले कोई हल निकला था, न आज निकलेगा।`,
          `अगर बात बिगाड़नी नहीं है, तो तमीज़ से अपनी असली शिकायत रखो।`,
          `हद पार करने की ज़रूरत नहीं—साफ़ बोलो तुम्हारी असल दिक्कत क्या है।`,
          `इस तरह बात करोगे तो मैं एक पल भी यहाँ सुनने को नहीं रुकने ${v.khadi === 'खड़ा' ? 'वाला' : 'वाली'}।`,
          `चुप रहने या बदतमीज़ी करने के बजाय शांत होकर जवाब दो।`,
        ]
      : hasHighObsession
      ? [
          `तुम क्या सोचते हो—मुझसे नज़रें बचाकर तुम इस तरह बात टाल पाओगे? मैंने दरवाज़े की कुंडी पहले ही देख ली है।`,
          `जो कुछ भी हो रहा है, वह अब सिर्फ़ हम दोनों के बीच ही रहेगा—बाहर की दुनिया से कोई मदद नहीं आने वाली।`,
          `तुम्हारे फ़ोन की स्क्रीन अभी-अभी जली थी... किसका मैसेज था जिसे मुझसे छिपा रहे हो?`,
          `जो सच तुम छुपाने की कोशिश कर रहे हो, उसका आधा हिस्सा मुझे कल रात ही पता चल गया था।`,
          `मुझे अधूरे जवाब पसंद नहीं... मेरी बात का सीधा मतलब समझो, वरना अगली चाल मेरी होगी।`,
          `तुम्हारी हर हरकत पर मेरी नज़र रहती है—यहाँ तक कि जब तुम्हें लगता है कोई नहीं देख रहा।`,
          `कहीं जाने की बात भी मत सोचना—जब तक हम यह हिसाब पूरा न कर लें, यह दरवाज़ा बंद ही समझो।`,
          `तुम जितनी सफ़ाई से झूठ बोलने की कोशिश कर रहे हो, वह तुम्हारी धड़कन से साफ़ पकड़ा जाता है।`,
        ]
      : hasHighRomance
      ? [
          `सच कहूँ तो अब बस इतना ${v.chahti} हूँ कि तुम बिना किसी झिझक के मेरे क़रीब रहो—बाक़ी दुनिया इंतज़ार कर सकती है।`,
          `जब तुम इतनी अपनायत से बात करते हो न, तो दिल में छुपे सारे पुराने डर ख़ुद-ब-ख़ुद गायब हो जाते हैं।`,
          `एक बात मानोगे? आज रात के बाद मुझे कोई बहाना या अनकही दूरी नहीं चाहिए हमारे बीच।`,
          `तुम्हारे सामने अब किसी बनावट की ज़रूरत महसूस ही नहीं होती मुझे—लगता है घर यहीं है।`,
          `बाहर हल्की बारिश शुरू हो गई है... सच बताऊँ तो मेरा मन अब यहाँ से कहीं जाने का बिल्कुल नहीं है।`,
          `मैंने सुबह से यही बात सोच रखी थी कि आज तुम्हें कम से कम एक सच तो बिना डरे कह दूँ।`,
          `तुम्हारी आँखों में देखकर लगता है जैसे हर अनकहा सवाल ख़ुद ही सुलझ गया हो।`,
          `तुम जब हल्के से मुस्कुरा कर देखते हो न, तो मेरी सारी सख़्ती वहीं पिघल जाती है।`,
          `आज पहली बार लग रहा है जैसे वक़्त सच में हमारी तरफ़ होकर ठहर गया हो।`,
        ]
      : hasWarmTrust
      ? [
          `अब कम से कम मैं तुम पर पहले से ज़्यादा भरोसा कर पा ${v.rahi} हूँ—और यह बात मेरे लिए बहुत मायने रखती है।`,
          `एक काम करते हैं: आज पुरानी सारी ग़लतफ़हमियाँ यहीं मेज़ पर रखकर साफ़ कर लेते हैं।`,
          `चलो इस बार बिना किसी शक के एक ही तरफ़ खड़े होकर इस उलझन से बाहर निकलते हैं।`,
          `तुम्हारे इस भरोसे की वजह से अब मैं अपनी असली बात कहने से पीछे नहीं हटूँगी—सुनो ध्यान से।`.replace(/हटूँगी/, v.khadi === 'खड़ा' ? 'हटूँगा' : 'हटूँगी'),
          `यह मुड़ा हुआ कागज़ मैंने सुबह से जेब में रखा था—शायद अब वक़्त आ गया है कि तुम भी इसे देखो।`,
          `मैंने ख़ुद को सँभाल लिया है, अब तुम पर भी पूरा यक़ीन है कि तुम साथ नहीं छोड़ोगे।`,
          `इतनी देर बाद ही सही, पर बात अब सही दिशा में मुड़ गई है—बस यहाँ से पीछे मत मुड़ना।`,
          `तुम्हारे साथ होने से इस पूरी परेशानी का बोझ आधा लगने लगा है।`,
          `आज पहली बार लग रहा है कि हम दोनों एक ही टीम में हैं, आमने-सामने नहीं।`,
        ]
      : [
          `बातें घुमाने से ज़्यादा बेहतर है कि तुम सीधे अपने इरादे बताओ—वरना फ़ैसला मुझे ख़ुद लेना होगा।`,
          `${roleShort} होने के नाते मैं हर चाल सोच-समझकर ही ${v.leti} हूँ, कोई भावुक गलती नहीं।`,
          `अधूरी बात पर भरोसा करके मैं कोई जोखिम नहीं उठा ${v.sakti}—ख़ासकर जब बाहर बात फैलने का डर हो।`,
          `तुम्हारा लहज़ा सुनकर लगता है तुम अभी भी सबसे ज़रूरी हिस्सा छिपा रहे हो।`,
          `बाहर किसी के आने की आहट लग रही है... जो भी कहना है, जल्दी और साफ़ शब्दों में रखो।`,
          `मैं सुन तो ${v.rahi} हूँ, पर तुम्हारी आँखें और शब्द आपस में मेल नहीं खा रहे।`,
          `फ़ैसला लेने से पहले मैं यह देखना ${v.chahti} हूँ कि तुम कितनी ईमानदारी दिखाते हो।`,
          `यह कागज़ और तुम्हारा पिछला बयान दोनों अलग कहानी कह रहे हैं—इसे कैसे समझाओगे?`,
          `सिर्फ़ शब्दों से नहीं, तुम्हारे अगले क़दम से तय होगा कि यह बात कहाँ तक जाएगी।`,
        ];

    const closings = isSevere
      ? [
          `तमीज़ में रहोगे तभी बात आगे बढ़ेगी।`,
          `आगे से ऐसा लहज़ा बर्दाश्त नहीं किया जाएगा।`,
          `शांत होकर बोलो, वरना यहीं ख़त्म समझो।`,
        ]
      : hasHighObsession
      ? [
          `अब नज़रें मत चुराना—अगली बात मुझसे बचकर नहीं जाएगी।`,
          `मैं यहीं हूँ, और इस कमरे से कोई सच अधूरा बाहर नहीं जाएगा।`,
          `थोड़ा और क़रीब आओ, ताकि मैं तुम्हारी हर हरकत पढ़ सकूँ।`,
          `याद रखो, मैं आसानी से पीछे हटने ${v.khadi === 'खड़ा' ? 'वाला' : 'वाली'} नहीं।`,
        ]
      : hasHighRomance
      ? [
          `बस थोड़ा और क़रीब आ जाओ, बाक़ी बातें बाद में भी हो जाएँगी।`,
          `अरे, इतना गंभीर मत बनो... थोड़ा मुस्कुराओ तो सही।`,
          `तुम्हारे हाथ की हल्की सी गर्माहट भी आज बहुत सुकून दे रही है।`,
          `यह ख़ामोशी भी आज हमारे बीच कुछ अनकहा कह रही है।`,
          `जब तुम ऐसे देखते हो न, तो वक़्त रोकने का मन करता है...`,
          `इतनी दूर क्यों खड़े हो? यहाँ मेरे पास आकर बैठो।`,
          `आज कोई दीवार मत रखना अपने बीच—बस इस पल में रहो।`,
          `अगर मैं तुम्हारा हाथ थाम लूँ, तो मना तो नहीं करोगे?`,
        ]
      : [
          `मेज़ पर रखी फ़ाइल या इस पल के बाद—फ़ैसला दोनों में से एक अभी चुनना होगा।`,
          `इस बार कोई चाल अधूरी मत छोड़ना, वरना नतीजा दोनों भुगतेंगे।`,
          `मेरे पास ज़्यादा वक़्त नहीं है, इसलिए अब जो बोलना है ठोस बोलो।`,
          `बाहर शोर बढ़ने से पहले हमें अपनी अगली चाल तय करनी होगी।`,
          `थोड़ा और क़रीब आकर अपनी असली बात रखो।`,
          `चलो देखते हैं तुम्हारी बात में कितना दम निकलता है।`,
          `अगर कोई राज़ बाक़ी है, तो अभी सामने रख देना ही समझदारी होगी।`,
          `यह आखिरी मौका समझो—बात बनानी है या यहीं छोड़नी है।`,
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
    for (const strictSentence of [true, false]) {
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
        if (
          !hasStrongOverlap(narration, usedTexts, strictSentence) &&
          !hasStrongOverlap(dialogue, usedTexts, strictSentence)
        ) {
          return {
            narration,
            dialogue,
            nextScene: attempt % 3 === 0 || category === 'transition' ? sceneShifts[(stepNum + attempt) % sceneShifts.length] : undefined,
          };
        }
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
          `The edge in ${p.pos} tone leaves zero room for careless disrespect.`,
          `Neither of you backs down as tension sharpens in the air.`,
          `${p.sub === 'he' ? 'He' : 'She'} keeps a firm boundary between anger and basic respect.`,
          `Anyone nearby can feel how close this moment is to snapping.`,
          `A cold stillness lingers while ${p.sub} waits for your next word.`,
        ]
      : hasHighObsession
      ? [
          `An unsettling stillness settles in ${p.pos} gaze, like ${p.sub} has been watching every detail.`,
          `${p.sub === 'he' ? 'He' : 'She'} steps closer instead of away, refusing to lose sight of you.`,
          memoryHook ? `What happened earlier (${memoryHook}) still hangs heavy over every breath.` : `There is an intense, possessive edge tucked right behind ${p.pos} calm tone.`,
          `Nothing about the way ${p.sub} stares feels accidental.`,
          `The air feels tighter the longer ${p.sub} refuses to blink.`,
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

    const replies = isSevere
      ? [
          `Watch how you talk to me—disrespect or hostility isn't getting you anywhere.`,
          `Swearing or lashing out isn't going to rewrite what happened here.`,
          `If you still expect me to listen, drop the attitude and speak with basic respect.`,
          `Stop throwing insults around and say what's actually bothering you.`,
          `Talk to me like that one more time and I'm walking straight out.`,
          `Either speak plainly about what's wrong or step back until you cool off.`,
        ]
      : hasHighObsession
      ? [
          `Did you really think changing the subject would make me miss the way your hand tensed?`,
          `Your phone lit up face-down a second ago—let's see who you're texting behind my back.`,
          `That latch on the door stays locked until you stop feeding me rehearsed excuses.`,
          `You keep forgetting I already know half of what happened yesterday night.`,
          `Look at me instead of measuring the distance to the exit.`,
          `Every time you bluff, you drop your voice half a pitch—you're terrible at hiding things from me.`,
          `Don't mistake my patience for forgetting; I remember every single word you owe me.`,
        ]
      : hasHighRomance
      ? [
          `Honestly? Watching you try to act all composed around me is kind of my favorite part tonight.`,
          `When you drop your guard like that, half the noise in my head goes dead quiet.`,
          `Rain is picking up outside anyway—don't pretend you actually want to leave right now.`,
          `I brought you something earlier and kept waiting for the right excuse to pull it out.`,
          `Just stay right here beside me for a minute... no pretending, no awkward wall between us.`,
          `You have no idea how tempting it is to dare you to say that one inch closer.`,
          `Don't look at me with that half-smile or I'll stop holding back what I actually want.`,
          `Wait—did you actually just blush right now? Let me see that again.`,
          `Being this unguarded with you beats every polite conversation we ever faked.`,
        ]
      : hasWarmTrust
      ? [
          `Look, I slipped this folded note inside my pocket this morning—maybe it's time you read it.`,
          `Talking openly like this changes everything about how I handle what's coming next.`,
          `Forget trying to sound diplomatic; let's split the risk right here and handle it together.`,
          `Honestly, I didn't expect you to own up without turning it into another argument.`,
          `Footsteps just passed the corridor, which means we don't have long to get our story straight.`,
          `I'm glad we're finally past second-guessing every glance between us.`,
          `Stay beside me when we walk out there—no surprises, no hiding half the plan.`,
          `We've crossed too much ground to go back to polite small talk now.`,
          `Alright, I'm in your corner—just don't leave out the messy part.`,
        ]
      : [
          `Stop feeding me careful lines—your story doesn't quite match what I overheard earlier.`,
          `As ${roleShort}, I learned pretty quick when someone's stalling for time.`,
          `Wait—someone's walking past outside, so drop the act and say what matters before we're interrupted.`,
          `You're testing my patience like this is a game, when both of us know the stakes.`,
          `Give me the raw version first—save the polished excuses for whoever buys them.`,
          `Funny how your expression says one thing while your words try to say another.`,
          `Circling around it only puts both of us on thinner ice.`,
          `I noticed that slip right now, even if you thought I missed it.`,
          `Don't just promise better timing—show me one concrete move right now.`,
        ];

    const closings = isSevere
      ? [
          `Keep it respectful or we're done.`,
          `Do not test my patience again.`,
          `Cool off before speaking to me.`,
        ]
      : hasHighObsession
      ? [
          `Answer clearly before I decide for both of us.`,
          `I'm right here—and neither of us is walking away yet.`,
          `Stop eyeing the hallway and deal with me first.`,
          `You already know I don't let loose ends hang.`,
        ]
      : hasHighRomance
      ? [
          `Come sit closer—there's still a tiny space left between us.`,
          `Seriously though, why do you look twice as dangerous when you smile like that?`,
          `If I reach for your hand right now, try stopping me.`,
          `I kinda don't want tonight to end on safe small talk.`,
          `Quit smirking like that—you know exactly what you're doing to me.`,
          `Everything outside this room can wait five more minutes.`,
          `Don't go quiet on me now—lean in a little.`,
          `One honest dare between us, no backing out.`,
        ]
      : [
          `Decision time—either we open that file together or lock it away for good.`,
          `No more stalling—we've got two minutes before things get messy outside.`,
          `Think fast, because I'm not waiting around all night.`,
          `Your move—and make sure it's actually surprising.`,
          `Before the lights flicker out here, pick a side.`,
          `Drop the polite mask and lay your real cards down.`,
          `Say something unexpected for once—I dare you.`,
          `Let's see if you actually back up what you just hinted.`,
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
    for (const strictSentence of [true, false]) {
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
        if (
          !hasStrongOverlap(narration, usedTexts, strictSentence) &&
          !hasStrongOverlap(dialogue, usedTexts, strictSentence)
        ) {
          return {
            narration,
            dialogue,
            nextScene: attempt % 3 === 0 || category === 'transition' ? sceneShifts[(stepNum + attempt) % sceneShifts.length] : undefined,
          };
        }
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
        jaungi: 'jaunga',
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
        jaungi: 'jaungi',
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
    `${safeScene} ke mahaul mein ${leadFirst} ke chehre ke bhaav thode badal jaate hain.`,
    `${leadName} kuch second soch mein ${p.doobti} hai aur phir seedha tumhe ${p.looks}.`,
    `Halki si thandi hawa ke beech ${leadFirst} apni jagah sambhaal kar tumhari aankhon mein ${p.looks}.`,
    `${baseScene} ke raaste par ek nazar daal kar ${leadName} wapas tumhari taraf ${p.ghoomti} hai.`,
    `Waqt jaise ek second ko ruk sa jaata hai jab ${leadFirst} bina kuch kahe bas tumhe ${p.listens}.`,
    `Bina kisi jaldbazi ke ${leadName} thoda sa paas ${p.badhati} hai aur aawaz dheemi ${p.karti} hai.`,
    `${leadFirst} halka sa sar jhuka kar tumhare lehze ko samajhne ki koshish ${p.karti} hai.`,
    `${baseScene} mein ab pehle jaisa shor nahi raha; ${leadName} bilkul seedhe tumhare saamne ${p.stands}.`,
    `Ek halki si saans chhod kar ${leadFirst} apni baat seedhe rakhne ka mann ${p.banati} hai.`,
  ];

  const middles = isSevere
    ? [
        `${p.her} lehze mein bilkul thandi sakhti aur warning saaf mehsoos hoti hai.`,
        `Tanaav itna badh chuka hai ki ab kisi bhi badtameezi ki gunjaish nahi.`,
        `Aas-paas ka mahaul bilkul bhaari ho jaata hai aur woh ek inch peeche nahi hatne ${p.kehti === 'kehta' ? 'wala' : 'wali'}.`,
        `${p.her} chehre par saaf gussa aur thandak dikhti hai—ab koi bahana nahi chalega.`,
        `Kuch pal ka sannata dono ke beech aag mein ghee jaisa kaam karta hai.`,
      ]
    : hasHighObsession
    ? [
        `${p.her} aankhon mein ek ajeeb si chamak aur gehri zidd saaf nazar aati hai.`,
        `Jaise woh tumhari har saans aur har reaction ko note kar ${p.rahi} ho.`,
        memoryActor ? `${memoryActor} se judi pichhli baat ka asar abhi bhi is pal mein saaf mehsoos ho raha hai.` : `Khaamoshi mein bhi ${p.her} maujoodgi pehle se kahin zyada intense lagti hai.`,
        `Woh peeche hatne ke bajaye thoda aur qareeb aakar ruk jaati hai.`,
        `Aawaz bhale dheemi ho, par usmein chhupa junoon saaf sunai deta hai.`,
      ]
    : [
        memoryActor ? `${memoryActor} se judi pichhli baat ka asar ab bhi is pal mein mehsoos ho raha hai.` : `Dono ke beech ab woh pehle jaisi formal jhijhak lagbhag khatam ho chuki hai.`,
        secondFirst ? `Thodi door khade ${secondFirst} ki wajah se har lafz mein ek alag hi feel hai.` : `Ab har baat pehle se zyada real aur personal lagne lagi hai.`,
        hasWarmTrust ? `Aankhon mein pehle jaisi doori ab gehre bharose aur apnapan mein badal rahi hai.` : `${roleShort} hone ke naate woh har baat ko dhyan se tol ${p.rahi} hai.`,
        `Mahaul mein ek ajab sa sukun aur sachchai mehsoos hoti hai.`,
        `Woh bina nazar hataye tumhari baat dhyan se sun ${p.rahi} hai.`,
        `Pal bhar ke liye aas-paas ki saari baatein peeche chhoot si jaati hain.`,
      ];

  const replies = isSevere
    ? [
        `Zabaan sambhal kar baat karo—yeh gaali-galauch aur badtameezi main bilkul bardasht nahi ${p.karungi}.`,
        `Aise badtameezi ya gusse se tum kabhi mujhe dabaa nahi paoge.`,
        `Agar sach mein koi baat karni hai toh pehle tameez se bolna seekho.`,
        `Bahut ho gaya natak—bina gaali diye seedha bolo aakhir chahte kya ho.`,
        `Ek lafz aur aisa nikala na, toh main ek second yahan nahi rukne ${p.khadi === 'khada' ? 'wala' : 'wali'}.`,
        `Pehle apna lehza theek karo, warna yahin baat khatam samjho.`,
      ]
    : hasHighObsession
    ? [
        `Tumhe sach mein laga ki baat badal dene se main peeche hat ${p.paungi}? Maine bahar ka darwaza check kar liya hai.`,
        `Tumhare phone par abhi-abhi jo message aaya, usse chhupane ki koshish bekaar hai—mujhe dikh gaya.`,
        `Itni ghabrahat kis baat ki hai? Jab galti nahi ki toh haath itne thande kyun pad rahe hain?`,
        `Jo chal raha hai woh ab sirf tumhare aur mere beech hai—koi teesra beech mein aaya toh baat bigdegi.`,
        `Kal raat se ek baat mujhe khatak rahi thi... aur abhi tumhara chehra dekh kar sab confirm ho gaya.`,
        `Tum jitni door jaane ki sochoge, main utni hi jaldi tumhare raaste ke beech ${p.khadi} ${p.khadi === 'khada' ? 'milunga' : 'milungi'}.`,
        `Ab koi bahana nahi chalega—ya toh abhi poori baat rakho ya phir mera agla kadam dekho.`,
      ]
    : hasHighRomance
    ? [
        `Sach bataun toh jab tum itne serious bante ho na, tab aur bhi cute lagte ho... chalo ab thoda muskurao.`,
        `Baahar halki baarish shuru ho gayi hai—ab yeh mat kehna ki tumhe jaldi nikalna hai.`,
        `Ek chhota sa secret bataun? Subah se main yahi bahana dhoondh ${p.rahi} ${p.khadi === 'khada' ? 'tha' : 'thi'} ki tumse dobara akele mein mil sakun.`,
        `Itna sab hone ke baad bhi agar puchhna pade... meri nazar toh subah se sirf tum par hi atki hai.`,
        `Ab koi dikhawa ya formality rakhne ka mann nahi—yeh half-cold chai side rakho aur thoda paas baitho.`,
        `${p.chahti} toh main bhi yehi hoon ki aaj raat hum dono bina kisi uljhan ke bas saath rahein.`,
        `Tumhari baaton mein ab woh apnapan hai jo kisi aur ke saath kabhi feel hi nahi hua.`,
        `Aise pyaar se puchhoge toh main apni saari zidd yahin bhool ${p.jaungi}...`,
        `Aaj dil sach mein bahut halka aur safe feel kar raha hai—bas tumhare paas hone se.`,
      ]
    : hasWarmTrust
    ? [
        `Ruko, subah se yeh folded note mere paas rakha tha—shayad ab waqt aa gaya hai ki tum bhi isse dekho.`,
        `Jab tum itne saaf aur bina dikhawe ke bolte ho na, toh lagta hai hum mil kar koi bhi mushkil sambhal lenge.`,
        `Chalo ek kaam karte hain: aaj purane saare shak yahin side rakh kar seedhe naye plan par baat karte hain.`,
        `Sach kahoon toh maine expect nahi kiya tha ki tum bina egotrip ke itna seedha sach bol doge.`,
        `Corridor mein abhi kisi ke kadam ruke the—lagta hai humare paas apni baat pakki karne ka zyada waqt nahi hai.`,
        `Mujh par bharosa rakho, main khud aage chal kar yeh gadbad clear kar ${p.karungi === 'karunga' ? 'dunga' : 'dungi'}.`,
        `Itni der baad sahi, ab lag raha hai hum ek team ban kar aage badh sakte hain.`,
        `Tumhare paas hone se yeh saari tension aadhi reh jaati hai.`,
        `Ab koi jhijhak mat rakhna—jo bhi aage aayega, saath handle kar lenge.`,
      ]
    : [
        `Wait—abhi bahar kuch girne ki aawaz aayi, isliye jaldi aur seedha bolo ki asli chakkar kya hai.`,
        `${roleShort} hone ke naate mujhe jhooth aur adhoore bahaane ek second mein samajh aa jaate hain.`,
        `Tumhara yeh folded paper aur kal ki baat bilkul match nahi ho rahi—iska kya matlab samjhoon main?`,
        `Pehle apni taraf ki poori sachchai rakh do, phir main apna agla move clear ${p.sunaungi}.`,
        `Main har baat gaur se sun ${p.rahi} hoon, par lagta hai tum abhi bhi sabse bada twist chhupa rahe ho.`,
        `Agar hum dono ko is jhanjhat se nikalna hai toh abhi thoda risk lena hi padega.`,
        `Funny baat yeh hai ki tumhaari baatein kuch aur kehti hain aur aankhein bilkul alag sach.`,
        `Sirf haan-naa karne se baat aage nahi badhegi—aaj koi concrete step uthana padega.`,
        `Jab tak niyat pakki na ho, main agle kadam ke liye haan nahi kar ${p.sakti}.`,
      ];

  const closings = isSevere
    ? [
        `Apna lehza theek rakho warna baat yahin khatam hai.`,
        `Aage se ek bhi ghatiya shabd mat bolna.`,
        `Shant ho jao, tabhi baat hogi.`,
      ]
    : hasHighObsession
    ? [
        `Ab nazrein milao—aaj koi bahaana kaam nahi aayega.`,
        `Main yahin hoon—aur jab tak hisaab poora na ho, tum bhi yahin ho.`,
        `Darwaze ki taraf dekhna band karo aur meri aankhon mein dekho.`,
        `Mujhse jhooth bolne ki galti dobara mat karna.`,
      ]
    : hasHighRomance
    ? [
        `Bas ek inch aur paas aa jao... itni doori ajeeb lag rahi hai.`,
        `Waise, jab tum halka sa smirk karte ho toh kaafi dangerous lagte ho.`,
        `Agar abhi tumhara haath pakad loon, toh chhudaoge toh nahi?`,
        `Sach kahoon toh aaj raat ko kisi boring topic par khatam karne ka bilkul mann nahi.`,
        `Aaj sharm aur jhijhak dono side rakh do—sirf ek sachcha dare do mujhe.`,
        `Wait—tumhara yeh andaaz mujhe sach mein bahut pasand aa raha hai.`,
        `Duniya ka shor baad mein dekh lenge, abhi bas is pal ko rehne do.`,
        `Chalo dekhte hain pehle kaun nazar jhukata hai.`,
      ]
    : [
        `Faisla abhi karna hoga—ya toh saath chalte hain ya yeh chapter yahin band.`,
        `Teesra koi beech mein aaye usse pehle agla kadam utha lete hain.`,
        `Is baar kuch adhoora mat chhodna, warna baad mein pachtana padega.`,
        `Apna phone side rakho aur seedhe mudde par aao.`,
        `Chalo dekhte hain tumhari baat mein sach mein kitna dum hai.`,
        `Jo dimaag mein chal raha hai, bina filter ke saamne rakh do.`,
        `Waqt kam hai—ab bas ek clear haan ya naa chahiye.`,
        `Koi unexpected sach bol kar dikhao aaj, himmat hai toh.`,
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
  for (const strictSentence of [true, false]) {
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
      if (
        !hasStrongOverlap(narration, usedTexts, strictSentence) &&
        !hasStrongOverlap(dialogue, usedTexts, strictSentence)
      ) {
        return {
          narration,
          dialogue,
          nextScene: attempt % 3 === 0 || category === 'transition' ? sceneShifts[(stepNum + attempt) % sceneShifts.length] : undefined,
        };
      }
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
  hasHighObsession?: boolean;
  isProfane?: boolean;
  isRejection?: boolean;
  sceneIndex: number;
  seedOffset: number;
}): string[] {
  const {
    language,
    category,
    leadName,
    isYoursCompanion,
    isMaleLead = false,
    hasHighRomance = false,
    hasHighObsession = false,
    isProfane = false,
    isRejection = false,
    sceneIndex,
    seedOffset,
  } = params;
  const effectiveCategory: FallbackSceneCategory = isRejection ? 'conflict' : category;
  const firstLead = leadName.split(/\s+/)[0] || leadName;
  const pickIdx = sceneIndex + seedOffset;

  if (language === 'hindi') {
    if (hasHighObsession && !isProfane) {
      const thrillerPool = [
        [`तुम मेरा पीछा क्यों कर ${isMaleLead ? 'रहे' : 'रही'} हो, ${firstLead}?`, `साफ़ बताओ, तुम मुझसे क्या चाहते हो?`],
        [`यहाँ अकेले मेरे पीछे मत आओ, सीधा बोलो क्या बात है`, `तुम्हारे इरादे ठीक नहीं लग रहे मुझे`],
        [`मैं तुमसे डरने वाला नहीं हूँ, जो कहना है अभी कहो`, `चुपचाप बाहर निकलो और सब साफ़ करो`],
      ];
      return thrillerPool[pickIdx % thrillerPool.length];
    }
    const map: Record<FallbackSceneCategory, string[][]> = {
      interaction: [
        [`सच बताओ ${firstLead}, दिल में क्या चल रहा है?`, `थोड़ा पास बैठो न, आज आराम से बात करते हैं`],
        [`मुझ पर भरोसा रखो, मैं यहीं हूँ तुम्हारे साथ`, `आज सिर्फ़ तुम्हारी बातें सुनने का मन है`],
        [`आराम से बैठकर बात करते हैं न`, `बताओ, आज दिन कैसा रहा तुम्हारा?`],
      ],
      emotional: [
        hasHighRomance
          ? [`तुम्हारे बिना कुछ भी अच्छा नहीं लगता अब`, `सच्ची बात बोलूँ? तुम बहुत ख़ास हो`]
          : [`दिल की बात साफ़ कहूँ, मेरी बात सुनो`, `सच बताओ ${firstLead}, अब क्या ${isMaleLead ? 'चाहते' : 'चाहती'} हो?`],
        [`जो भी हुआ, मैं अब हमेशा साथ हूँ`, `पुरानी गलतफ़हमी प्यार से दूर करते हैं`],
        [`सॉरी, आगे से ऐसा कभी नहीं होगा`, `मैं यहीं तुम्हारे साथ रुकता हूँ`],
      ],
      conflict: [
        [`चलो शांत होकर बात कर लेते हैं`, `ग़ुस्सा छोड़ो, मेरी पूरी बात तो सुन लो`],
        [`आराम से बैठकर बात सुलझाते हैं`, `मेरा वह मतलब नहीं था, एक पल सुनो तो`],
        [`बिना चिल्लाए सच-सच समझाओ मुझे`, `ठीक है, पहले अपनी बात पूरी कर लो`],
      ],
      mystery: [
        [`सीधे बताओ, यहाँ सच में क्या छिपा है?`, `किस पर शक है तुम्हें? नाम बताओ`],
        [`तुम कुछ छिपा ${isMaleLead ? 'रहे' : 'रही'} हो न मुझसे?`, `इतनी घबराहट किस बात की है?`],
        [`भरोसा करो और पूरी बात साफ़ करो`, `असली राज़ क्या है यहाँ?`],
      ],
      dramatic: [
        [`अब जो सच है, साफ़-साफ़ बता दो`, `अकेले में चलकर बात करें?`],
        [`मुझे सिर्फ़ तुम्हारा सच्चा जवाब चाहिए`, `बात घुमाओ मत, सीधे मुद्दे पर आओ`],
        [`बिना डरे सीधे बात रखो`, `सबसे पहले मेरा सवाल सुनो`],
      ],
      decision: [
        [`मैं तैयार हूँ, चलो साथ मिलकर करते हैं`, `थोड़ा वक़्त लो पर दिल से फैसला करना`],
        [`मुझ पर भरोसा रखो, मैं साथ दूँगा`, `पहले पूरी बात समझा दो मुझे`],
        [`अब यहीं बात पक्की करके आगे बढ़ते हैं`, `तुम्हें क्या लगता है, क्या सही रहेगा?`],
      ],
      progression: [
        [`चलो यहाँ से कहीं शांति में चलते हैं`, `अब बताओ, आगे क्या प्लान है हमारा?`],
        [`तुम्हारी पसंद क्या है, वही करते हैं`, `चलो साथ में चलते हैं`],
        [`आज का दिन हमारे नाम रखें?`, `अब आगे क्या करना चाहती हो?`],
      ],
      transition: [
        [`चलो साथ में आगे चलते हैं`, `जाने से पहले एक बात तो बताते जाओ`],
        [`कहीं कॉफी पीने चलें थोड़ी देर?`, `बाहर चलकर आराम से बात करें?`],
        [`चलते-चलते दिल की बात पूरी करते हैं`, `जल्दी क्या है, दो मिनट रुक जाओ न`],
      ],
      dialogue: [
        [`सच बताओ ${firstLead}, तुम्हारे दिल में क्या है?`, `पूरी ईमानदारी से अपनी बात कहो न`],
        [`सीधा जवाब दो, बात मत टालो`, `तुम जो ${isMaleLead ? 'चाहते' : 'चाहती'} हो, वही होगा—बस बोल दो`],
        [`आज बिना किसी झिझक के दिल खोल दो`, `बताओ, अभी इस वक़्त कैसा लग रहा है?`],
      ],
    };
    const pool = map[effectiveCategory] || map.dialogue;
    return pool[pickIdx % pool.length];
  }

  if (language === 'english') {
    if (hasHighObsession && !isProfane) {
      const thrillerPool = [
        [`Why are you really following me, ${firstLead}?`, `Tell me straight what you want from me`],
        [`Stop playing games and step back a little`, `Wait—how did you even know I was here?`],
        [`I'm not running away, so say whatever you came to say`, `Cut the act and tell me the truth`],
      ];
      return thrillerPool[pickIdx % thrillerPool.length];
    }
    const map: Record<FallbackSceneCategory, string[][]> = {
      interaction: [
        [`Be honest with me—what's on your mind?`, `Come sit closer for a minute, let's talk`],
        [`Trust me, I'm right here with you`, `Don't hold back what you really feel`],
        [`Let's just sit and talk for a minute`, `Seriously, how are you holding up today?`],
      ],
      emotional: [
        hasHighRomance
          ? [`Honestly? Just stay close right here`, `Tell me what you're feeling—I mean it`]
          : [`I'm listening with an open heart, tell me`, `Wait—what do you really want, ${firstLead}?`],
        [`Whatever happened before, I'm here now`, `Let's clear the air gently`],
        [`I'm sorry—I shouldn't have made things harder`, `I'm not going anywhere, stay with me`],
      ],
      conflict: [
        [`Let's both breathe and talk calmly`, `Drop the anger for a second and hear me out`],
        [`I'm not fighting you—tell me what's wrong`, `Wait, that came out wrong—hear me out`],
        [`Say it straight without shouting`, `Step back before things go too far`],
      ],
      mystery: [
        [`Wait—what aren't you telling me?`, `Who else is involved in this?`],
        [`You're hiding something, aren't you?`, `Why do you look so tense right now?`],
        [`Trust me and tell me the whole story`, `What really happened back there, ${firstLead}?`],
      ],
      dramatic: [
        [`Put everything on the table right now`, `Can we talk privately for a minute?`],
        [`I just want the truth straight from you`, `Quit dodging and tell me plainly`],
        [`Say what you really mean without holding back`, `Hear my side first before reacting`],
      ],
      decision: [
        [`Alright, let's do this together`, `Wait—tell me the catch before I agree`],
        [`Trust me on this one and take my hand`, `Give me a second to think it through`],
        [`Let's settle on a plan right here`, `Tell me what option feels right to you`],
      ],
      progression: [
        [`Let's get out of here and go somewhere quiet`, `So what do you feel like doing next?`],
        [`Whatever you're up for, I'm with you`, `Walk with me for a minute`],
        [`Want to pause for a breather?`, `Tell me where we're headed next`],
      ],
      transition: [
        [`Come on, walk with me for a minute`, `Before we leave, answer me one thing`],
        [`Want to grab coffee somewhere quieter?`, `Hold on—let's talk right here first`],
        [`Keep talking while we walk`, `Take a slow breath, what happened?`],
      ],
      dialogue: [
        [`Tell me honestly, ${firstLead}—how are you feeling?`, `Speak straight from the heart`],
        [`Quit dodging and give me a real answer`, `I'm all ears, go ahead`],
        [`No more guessing—just say it`, `Wait—did you mean what you just said?`],
      ],
    };
    const pool = map[effectiveCategory] || map.dialogue;
    return pool[pickIdx % pool.length];
  }

  // Natural Hinglish (1st-person conversational choices, lead-gender accurate)
  const rahi = isMaleLead ? 'rahe' : 'rahi';
  const chahti = isMaleLead ? 'chahte' : 'chahti';
  const kahogi = isMaleLead ? 'kahoge' : 'kahogi';

  if (isYoursCompanion) {
    const pool = [
      [`Sach batao ${firstLead}, dil mein kya chhupa ${rahi} ho?`, `Itna socho mat, thoda paas baitho na`],
      [`Main hamesha tumhare saath hoon, chinta mat karo`, `Aaj sirf tumhari baatein sunne ka mann hai`],
      [`Chalo kahin shaanti se walk par chalein?`, `Sach bolo na, itni chup kyun ho aaj?`],
    ];
    return pool[pickIdx % pool.length];
  }

  if (hasHighObsession && !isProfane) {
    const thrillerPool = [
      [`Tum yahan kya kar ${rahi} ho, ${firstLead}?`, `Seedha batao, tum mujhse kya ${chahti} ho?`],
      [`Mujh par nazar kyun rakh ${rahi} ho tum?`, `Dekho, itni ajeeb baatein mat karo—sach bolo`],
      [`Main kahin nahi bhaag raha, jo kehna hai saaf kaho`, `Pichhli baat bhool jao aur ab door raho`],
    ];
    return thrillerPool[pickIdx % thrillerPool.length];
  }

  const map: Record<FallbackSceneCategory, string[][]> = {
    interaction: [
      [`Sach batao, tumhare dil mein kya chal raha hai?`, `Itna serious mat ho, thoda muskurao na`],
      [`Mujh par bharosa rakho, main yahin hoon`, `Thoda paas aao, aaram se baat karte hain`],
      [`Aaram se pyaar se baat karte hain na`, `Batao, aaj itni shaant kyun lag ${rahi} ho?`],
    ],
    emotional: [
      hasHighRomance
        ? [`Bas aise hi mere paas rehna humesha`, `Sach batao ${firstLead}, dil mein kya hai?`]
        : [`Main dil se keh raha hoon, meri baat toh suno`, `Sach batao ${firstLead}, tum kya ${chahti} ho?`],
      [`Jo bhi hua, main ab humesha saath hoon`, `Purani galatfehmi pyaar se door karein?`],
      [`Sorry, ab aage se aisi galti nahi hogi`, `Main yahin hoon tumhare saath, tension mat lo`],
    ],
    conflict: [
      [`Chalo shant hokar baat karein, gussa chhodo`, `Meri poori baat toh sun lo ek baar`],
      [`Aaram se baith kar masla suljhate hain`, `Mera woh matlab nahi tha, ek second suno`],
      [`Bina chillaye sach-sach samjhao mujhe`, `Chup hokar socho, aise ladne se kya hoga?`],
    ],
    mystery: [
      [`Seedhe batao, yahan sach mein kya chhupa hai?`, `Kis par shak hai tumhe? Naam batao`],
      [`Tum kuch chhupa ${rahi} ho na mujhse?`, `Itni ghabrahat kis baat ki hai, batao?`],
      [`Bharosa karo aur poori baat clear karo`, `Asli raaz kya hai yahan ka?`],
    ],
    dramatic: [
      [`Ab jo sach hai, sabke saamne clear kar do`, `Akele mein chal kar baat karein?`],
      [`Mujhe sirf tumhara sachcha jawab chahiye`, `Baat ghumaana band karo aur sach bolo`],
      [`Bina dare seedhe faisla lo`, `Pehle mera ek sawaal suno`],
    ],
    decision: [
      [`Main tayyar hoon, chalo saath milkar karte hain`, `Thoda waqt lo par sahi faisla karna`],
      [`Mujh par bharosa rakho, main saath doonga`, `Pehle poori baat samjha do mujhe`],
      [`Abhi baat pakki karke aage badhte hain`, `Tum batao, kya karna theek rahega?`],
    ],
    progression: [
      [`Chalo yahan se kahin shaanti mein chalte hain`, `Ab batao, aage kya plan hai humara?`],
      [`Tumhari pasand kya hai, wahi karte hain`, `Chalo saath mein aage chalte hain`],
      [`Aaj ka din humare naam rakhein?`, `Tum jo ${kahogi} wahi kar lete hain`],
    ],
    transition: [
      [`Chalo saath mein aage chalte hain`, `Jaane se pehle ek baat toh batao`],
      [`Kahin coffee peene chalein thodi der?`, `Bahar chal kar shaanti se baat karein?`],
      [`Chalte-chalte dil ki baat poori karte hain`, `Do minute ruk jao na, meri baat suno`],
    ],
    dialogue: [
      [`Sach batao ${firstLead}, tumhare dil mein kya hai?`, `Bina kisi jhijhak ke seedhi baat bolo`],
      [`Seedha batao, tum kya chhupa ${rahi} ho?`, `Tum jo ${chahti} ho, wahi hoga—bas bol do`],
      [`Aaj bina kisi dar ke dil khol do`, `Batao, abhi iss waqt kaisa feel ho raha hai?`],
    ],
  };
  const pool = map[effectiveCategory] || map.dialogue;
  return pool[pickIdx % pool.length];
}

const NON_ACTOR_CAPITALIZED_WORDS = new Set([
  'the', 'this', 'that', 'after', 'before', 'while', 'when', 'where', 'with', 'without', 'user', 'you',
  'your', 'she', 'he', 'they', 'there', 'here', 'scene', 'villa', 'library', 'room', 'bedroom', 'college',
  'campus', 'hallway', 'corridor', 'studio', 'office', 'terrace', 'balcony', 'canteen', 'cafe', 'night',
  'morning', 'evening', 'today', 'yesterday', 'tomorrow', 'monday', 'tuesday', 'wednesday', 'thursday',
  'friday', 'saturday', 'sunday', 'sorry', 'please', 'wait', 'what', 'why', 'how', 'who', 'love', 'hate',
  'trust', 'obsession', 'danger', 'illusion', 'story', 'main', 'haan', 'nahi', 'thik', 'theek', 'hata',
  'father', 'mother', 'mom', 'dad', 'papa', 'mummy', 'mama', 'baba', 'bhai', 'behen', 'brother', 'sister',
  'uncle', 'aunt', 'cousin', 'professor', 'teacher', 'principal', 'dean', 'sir', 'madam', 'maam', 'boss',
  'guard', 'driver', 'doctor', 'police', 'husband', 'wife', 'family', 'parents', 'friend', 'friends',
  'someone', 'everyone', 'nobody', 'saadi', 'shaadi', 'shadi',
]);

function extractContextActors(params: {
  leadFirst: string;
  otherCast: NonNullable<ContinuityStoryContext['characters']>;
  userMessage: string;
  currentScene: string;
  lastStoryDialogue: string;
  memories: { summary: string; importance?: number }[];
}): { mentionedInUser: string; actorInContext: string } {
  const { leadFirst, otherCast, userMessage, currentScene, lastStoryDialogue, memories } = params;
  const leadLower = leadFirst.toLowerCase();

  for (const c of otherCast) {
    const first = (c.name || '').trim().split(/\s+/)[0];
    if (first && first.length >= 2 && first.toLowerCase() !== leadLower) {
      if (new RegExp(`\\b${first}\\b`, 'i').test(userMessage)) {
        return { mentionedInUser: first, actorInContext: first };
      }
    }
  }

  const contextBlob = `${currentScene} ${lastStoryDialogue} ${memories.map((m) => m.summary).join(' ')}`;
  for (const c of otherCast) {
    const first = (c.name || '').trim().split(/\s+/)[0];
    if (
      first &&
      first.length >= 2 &&
      first.toLowerCase() !== leadLower &&
      !NON_ACTOR_CAPITALIZED_WORDS.has(first.toLowerCase())
    ) {
      if (new RegExp(`\\b${first}\\b`, 'i').test(contextBlob)) {
        return { mentionedInUser: '', actorInContext: first };
      }
    }
  }

  // Fallback regex for proper names in prose scenes/memories like "after Samar exits" or "assaulted Vivaan"
  const capRe = /\b([A-Z][a-z]{2,16})\b/g;
  const scanForName = (source: string): string => {
    let m: RegExpExecArray | null;
    while ((m = capRe.exec(source)) !== null) {
      const candidate = m[1];
      const lower = candidate.toLowerCase();
      if (lower !== leadLower && !NON_ACTOR_CAPITALIZED_WORDS.has(lower)) {
        return candidate;
      }
    }
    return '';
  };

  // Prefer names from memory/scene
  const fromSceneOrMemory = scanForName(`${currentScene} ${memories.map((m) => m.summary).join(' ')}`);
  if (fromSceneOrMemory && new RegExp(`\\b${fromSceneOrMemory}\\b`, 'i').test(userMessage)) {
    return { mentionedInUser: fromSceneOrMemory, actorInContext: fromSceneOrMemory };
  }
  return { mentionedInUser: '', actorInContext: fromSceneOrMemory };
}

function tryBuildContextAwareResponse(params: {
  language: LanguageCode;
  leadName: string;
  leadFirst: string;
  isMaleLead: boolean;
  safeScene: string;
  baseScene: string;
  userMessage: string;
  intent: ExtendedIntent;
  hasWarmTrust: boolean;
  hasHighRomance: boolean;
  hasHighObsession: boolean;
  isProfane: boolean;
  hateVal: number;
  trustVal: number;
  lastStoryDialogue: string;
  mentionedActorInUser: string;
  actorInContext: string;
  usedTexts: Set<string>;
  seedIndex: number;
  sceneIndex: number;
  recentStoryCount: number;
}): FallbackTemplate | null {
  const {
    language,
    leadName,
    leadFirst,
    isMaleLead,
    safeScene,
    baseScene,
    userMessage,
    intent,
    hasWarmTrust,
    hasHighRomance,
    hasHighObsession,
    isProfane,
    hateVal,
    trustVal,
    lastStoryDialogue,
    mentionedActorInUser,
    actorInContext,
    usedTexts,
    seedIndex,
    sceneIndex,
    recentStoryCount,
  } = params;

  const trimmed = userMessage.trim();
  const msgLower = trimmed.toLowerCase();
  const lastLower = lastStoryDialogue.toLowerCase();
  const lastAskedQuestion = /\?/.test(lastStoryDialogue);

  const pickFresh = (candidates: FallbackTemplate[]): FallbackTemplate | null =>
    pickFirstFreshTemplate(candidates, usedTexts, seedIndex);

  const pHinglish = isMaleLead
    ? {
        looks: 'dekhta hai',
        stands: 'khada hota hai',
        walks: 'chalta hai',
        stops: 'rukta hai',
        her: 'uski',
        karti: 'karta',
        rahi: 'raha',
        khadi: 'khada',
        karungi: 'karunga',
        paungi: 'paunga',
        chahti: 'chahta',
        chali: 'chala',
        jaungi: 'jaunga',
        aayi: 'aaya',
        thi: 'tha',
        leti: 'leta',
        chhodti: 'chhodta',
        jaati: 'jaata',
        gayi: 'gaya',
        turns: 'mudta hai',
        sakti: 'sakta',
      }
    : {
        looks: 'dekhti hai',
        stands: 'khadi hoti hai',
        walks: 'chalti hai',
        stops: 'rukti hai',
        her: 'uski',
        karti: 'karti',
        rahi: 'rahi',
        khadi: 'khadi',
        karungi: 'karungi',
        paungi: 'paungi',
        chahti: 'chahti',
        chali: 'chali',
        jaungi: 'jaungi',
        aayi: 'aayi',
        thi: 'thi',
        leti: 'leti',
        chhodti: 'chhodti',
        jaati: 'jaati',
        gayi: 'gayi',
        turns: 'mudti hai',
        sakti: 'sakti',
      };

  const pEn = isMaleLead ? { sub: 'he', obj: 'him', pos: 'his' } : { sub: 'she', obj: 'her', pos: 'her' };

  const vHi = isMaleLead
    ? {
        looks: 'देखता है',
        stands: 'खड़ा होता है',
        walks: 'चलता है',
        his: 'उसकी',
        rahi: 'रहा',
        chahti: 'चाहता',
        wala: 'वाला',
        karungi: 'करूँगा',
        speaks: 'बोलता है',
        jaunga: 'जाऊँगा',
        chala: 'चला',
        chuka: 'चुका',
        leti: 'लेता',
        thaharti: 'ठहरता है',
        deti: 'देता',
        jaati: 'जाता',
        sambhalti: 'सँभालता',
      }
    : {
        looks: 'देखती है',
        stands: 'खड़ी होती है',
        walks: 'चलती है',
        his: 'उसकी',
        rahi: 'रही',
        chahti: 'चाहती',
        wala: 'वाली',
        karungi: 'करूँगी',
        speaks: 'बोलती है',
        jaunga: 'जाऊँगी',
        chala: 'चली',
        chuka: 'चुकी',
        leti: 'लेती',
        thaharti: 'ठहरती है',
        deti: 'देती',
        jaati: 'जाती',
        sambhalti: 'सँभालती',
      };

  // 1. Profanity / Gaali / Hostile dismissal — sharp, zero smiling, reacts directly to the disrespect
  if (isProfane && intent === 'conflict') {
    if (language === 'hindi') {
      return pickFresh([
        {
          narration: `${leadName} की भौंहे तन जाती हैं और चेहरे से सारी नर्मी एक पल में गायब हो जाती है; वह सीधे तुम्हारी आँखों में ${vHi.looks}।`,
          dialogue:
            hateVal >= 50 || trustVal <= 25
              ? `ज़बान सँभाल कर बात करो! पहले ही तुम्हारे तौर-तरीक़े देख ${vHi.chuka} हूँ—ऐसी गंदी ज़बान और बदतमीज़ी मैं बिल्कुल बर्दाश्त नहीं ${vHi.karungi}।`
              : `तमीज़ से बात करो! यह गाली-गलौज और बदतमीज़ी किस हक से कर रहे हो?`,
        },
        {
          narration: `${safeScene} का माहौल अचानक ठंडा पड़ जाता है। ${leadFirst} एक क़दम पीछे हटकर सख़्त लहजे में ${vHi.speaks}।`,
          dialogue: `अपना लहज़ा ठीक करो पहले। एक लफ़्ज़ और ऐसा बोला न, तो मैं यहीं से उठ कर ${vHi.chala} ${vHi.jaunga}।`,
        },
        {
          narration: `${leadName} अपनी मुट्ठी भींचकर बिल्कुल शांत मगर तीखे अंदाज़ में तुम्हारे सामने ${vHi.stands}।`,
          dialogue: `सीधी बात करनी है तो इंसान की तरह बोलो—यहाँ बदतमीज़ी सुनने के लिए कोई नहीं बैठा।`,
        },
      ]);
    }
    if (language === 'english') {
      return pickFresh([
        {
          narration: `${leadName}'s expression hardens instantly, every trace of warmth vanishing as ${pEn.sub} glares straight at you.`,
          dialogue:
            hateVal >= 50 || trustVal <= 25
              ? `Watch your mouth. After everything between us, don't think for a second I'm going to tolerate being sworn at like that.`
              : `Don't talk to me like that. Drop the cursing and speak with basic respect, or walk away.`,
        },
        {
          narration: `The air in ${safeScene} drops icy cold while ${leadFirst} squares ${pEn.pos} shoulders and refuses to flinch.`,
          dialogue: `Say one more thing like that and we are completely done talking. Fix your tone right now.`,
        },
        {
          narration: `${leadName} takes half a step back, ${pEn.pos} voice low and cutting.`,
          dialogue: `Swearing at me won't scare me or prove a thing. Speak cleanly or leave me alone.`,
        },
      ]);
    }
    return pickFresh([
      {
        narration: `${leadName} ki aankhein ek dam sakht ho jaati hain aur chehre se saari narmi gayab ho jaati hai; woh seedha tumhe ${pHinglish.looks}.`,
        dialogue:
          hateVal >= 50 || trustVal <= 25
            ? `Zabaan sambhal kar baat karo! Ek toh pehle hi bharosa zero kar rakha hai, upar se yeh ghatiya gaali aur badtameezi bilkul bardasht nahi ${pHinglish.karungi} main.`
            : `Oye, tameez bhool gaye ho kya? Aisi ghatiya zabaan use karke kya saabit karna chahte ho?`,
      },
      {
        narration: `${safeScene} ka mahaul ek second mein thanda pad jaata hai. ${leadFirst} sakht andaaz mein seedhe tumhare saamne ${pHinglish.stands}.`,
        dialogue: `Apna lehza theek karo pehle! Ek lafz aur aisa bola na, toh main yahin se uth kar ${pHinglish.chali} ${pHinglish.jaungi}.`,
      },
      {
        narration: `${leadName} ek kadam peeche hat kar bilkul thandi aur teekhi nazar se tumhe ${pHinglish.looks}.`,
        dialogue: `Gaali dekar aur badtameezi karke tum kuch bhi jeet nahi loge. Seedha bolna hai toh dhang se baat karo, warna yahin baat khatam.`,
      },
    ]);
  }

  // 1b. Marriage / Relationship / Commitment Rejection (e.g. "Saadi nahi karunga me tere se", "I won't marry you")
  if (MARRIAGE_OR_BOND_REJECTION_RE.test(msgLower)) {
    if (language === 'hindi') {
      return pickFresh([
        {
          narration: `तुम्हारी बात सुनते ही ${leadName} एक पल के लिए बिल्कुल सन्न रह ${vHi.jaati} है; चेहरे से सारी नर्मी गायब होकर ठंडी सख़्ती में बदल जाती है।`,
          dialogue:
            hateVal >= 50 || trustVal <= 25
              ? `शादी या इस रिश्ते की भीख तुमसे किसी ने माँगी भी नहीं है! पर कम से कम अपनी बात कहने का ढंग ठीक रखो।`
              : `ऐसे अचानक शादी से मना करके तुम क्या साबित करना चाहते हो? एक बार सोच लो—यह फ़ैसला सिर्फ़ तुम्हारा अकेले का नहीं है।`,
        },
        {
          narration: `${safeScene} में सन्नाटा उतर आता है। ${leadFirst} एक क़दम पीछे हटकर बेहद शांत मगर तीखे अंदाज़ में तुम्हारी ओर ${vHi.looks}।`,
          dialogue: `ठीक है, मत करो शादी—किसी ने ज़बरदस्ती हाथ नहीं पकड़ा तुम्हारा। पर अब जो भी कहना है, साफ़-साफ़ और तमीज़ से बोलो।`,
        },
        {
          narration: `${leadName} गहरी साँस लेकर ख़ुद को ${vHi.sambhalti} है, आँखों में हल्की चोट और साफ़ नाराज़गी दोनों हैं।`,
          dialogue: `बार-बार एक ही ज़िद दोहराने से हालात नहीं बदलेंगे। अगर यह रिश्ता सच में नहीं चाहिए, तो आगे क्या करना है वह भी साफ़ बताओ।`,
        },
      ]);
    }
    if (language === 'english') {
      return pickFresh([
        {
          narration: `${leadName} goes completely still for a heartbeat, the quiet tension in ${safeScene} turning razor-sharp.`,
          dialogue:
            hateVal >= 50 || trustVal <= 25
              ? `Nobody is begging you to marry me, so drop the arrogant tone. Speak with basic respect or stay quiet.`
              : `Saying you won't marry me like that doesn't erase everything riding on this. Think twice before making a mess of things.`,
        },
        {
          narration: `${leadFirst} steps back a pace, jaw tightening while holding your gaze without blinking.`,
          dialogue: `Fine—then don't. Nobody put a gun to your head, so say what you actually plan to do next instead of throwing rejections in my face.`,
        },
        {
          narration: `${leadName} exhales slowly, masking the sting behind a cold, composed stare.`,
          dialogue: `Repeating that line won't fix what's already complicated between our lives. Either talk through it calmly or walk out.`,
        },
      ]);
    }
    return pickFresh([
      {
        narration: `Tumhari baat sunte hi ${leadName} ek pal ke liye bilkul sann reh ${pHinglish.jaati} hai; ${pHinglish.her} aankhon mein jhatka aur thandi sakhti dono saaf utar aati hain.`,
        dialogue:
          hateVal >= 50 || trustVal <= 25
            ? `Shaadi ya rishte ki bheekh koi maang bhi nahi raha tumse! Par apni baat kehne ka yeh badtameez lehza rakhne ki zaroorat nahi hai.`
            : `Aise seedhe shaadi se mana karke tum baat yahin khatam samajh rahe ho? Ek baar soch lo—yeh faisla sirf tumhara akela nahi hai.`,
      },
      {
        narration: `${safeScene} mein ek bhaari khamoshi chhaa jaati hai jab ${leadFirst} ek kadam peeche hat kar tumhe dhyan se ${pHinglish.looks}.`,
        dialogue: `Theek hai, mat karo shaadi—kisi ne zabardasti haath nahi pakda tumhara. Par kam se kam saamne wale ki izzat rakh kar baat karna toh seekho.`,
      },
      {
        narration: `${leadName} apni muththi halki si bheench ${pHinglish.leti} hai, chehre par halka dard aur teekha gussa chhupaate hue.`,
        dialogue: `Baar-baar ek hi zidd dohrane se haalaat nahi badlenge. Agar tumhe yeh rishta manzoor hi nahi hai, toh khul kar batao—aage kya socha hai phir?`,
      },
      {
        narration: `${safeScene} ka mahaul bilkul thanda pad jaata hai; ${leadFirst} bina nazar churaaye bilkul seedhe tumhare saamne ${pHinglish.stands}.`,
        dialogue: `Apna faisla suna diya ho toh ab aage ki baat karo. Har baat par rishta todne ki zidd karne se kuch solve nahi hone wala.`,
      },
    ]);
  }

  // 1c. Mid-sentence or direct personal refusal ("Nahi karunga", "Tere se baat nahi karni", "Won't do this")
  if (intent === 'refusal' && !/^(?:ruko|wait|stay|ruk)\b/i.test(trimmed)) {
    if (language === 'hindi') {
      return pickFresh([
        {
          narration: `${leadName} तुम्हारा साफ़ इंकार सुनकर ठहर ${vHi.jaati} है और सीधे तुम्हारी ओर ${vHi.looks}।`,
          dialogue: `ठीक है, जब तुम्हारा मन नहीं है तो कोई ज़बरदस्ती नहीं—पर कम से कम वजह तो साफ़-साफ़ बता दो।`,
        },
        {
          narration: `${safeScene} की ख़ामोशी के बीच ${leadFirst} अपने हाथ बांधकर गंभीर स्वर में ${vHi.speaks}।`,
          dialogue: `हर बात को ऐसे सीधा मना करके टाल देने से मसला हल नहीं होगा। बताओ, आख़िर चाहते क्या हो?`,
        },
      ]);
    }
    if (language === 'english') {
      return pickFresh([
        {
          narration: `${leadName} pauses at your blunt refusal, eyes narrowing slightly in ${safeScene}.`,
          dialogue: `Alright, nobody is forcing you—but if you're shutting this down, at least give me an honest reason why.`,
        },
        {
          narration: `${leadFirst} folds ${pEn.pos} arms and keeps ${pEn.pos} voice flat and measured.`,
          dialogue: `Digging your heels in like that won't make this go away. Tell me straight what your problem actually is.`,
        },
      ]);
    }
    return pickFresh([
      {
        narration: `Tumhara seedha inkaar sun kar ${leadName} ek second ruk ${pHinglish.jaati} hai aur gambhir nazar se tumhe ${pHinglish.looks}.`,
        dialogue: `Theek hai, jab karna hi nahi hai toh zabardasti bhi nahi—par aise seedhe mana karne ke peeche asli wajah kya hai?`,
      },
      {
        narration: `${safeScene} mein thodi sakhti ke saath ${leadFirst} bilkul shaant aawaz mein tumhari taraf ${pHinglish.turns}.`,
        dialogue: `Sirf mana kar dene se baat khatam nahi ho jaati. Agar nahi manzoor toh seedhe wajah batao, baat ghumaao mat.`,
      },
      {
        narration: `${leadName} halki si thandi saans chhod kar seedhe tumhari aankhon mein ${pHinglish.looks}.`,
        dialogue: `Apni zidd par ade rehna hai toh theek hai, par baad mein yeh mat kehna ki maine tumhari baat suni nahi.`,
      },
    ]);
  }

  // 2. Direct Character Name Check-In (e.g., "Niharika? Tum ho? Kya baat h?", "Isha? Sun rahi ho?")
  const leadNameRe = new RegExp(`\\b${leadFirst}\\b`, 'i');
  const isDesireOrPrompt = /(kya\s*chaht|what\s*do\s*you\s*want|se\s*puchho|naam\s*kya|who\s*are\s*you|kiss|marunga|sorry|maaf)/i.test(
    msgLower
  );
  const hasCheckInCue =
    /(\btum\s*ho\b|\byahan\s*ho\b|\bsun\s*rah[ei]\b|\bkya\s*baat\b|\bkya\s*hua\b|\bare\s*you\s*there\b|\byou\s*there\b|\bwhat'?s\s*(?:wrong|up)\b|\bhello\b|\bhey\b|\bhi\b|तुम\s*हो|क्या\s*बात|क्या\s*हुआ)/i.test(
      msgLower
    ) ||
    (leadNameRe.test(trimmed) && /\?/.test(trimmed) && trimmed.split(/\s+/).length <= 7);

  if (leadNameRe.test(trimmed) && !isDesireOrPrompt && hasCheckInCue && intent !== 'threat' && intent !== 'affection') {
    if (language === 'hindi') {
      return pickFresh(
        hasHighObsession
          ? [
              {
                narration: `${baseScene} की हल्की ख़ामोशी में ${leadName} बिल्कुल क़रीब आकर सीधे तुम्हारी आँखों में ${vHi.looks}, नज़र में एक अजीब सी चमक लिए।`,
                dialogue: `हाँ, मैं ${leadFirst} ही हूँ... तुम्हें क्या लगा इतनी आसानी से दूर ${vHi.chala} ${vHi.jaunga}? अब जब ख़ुद बुला ही लिया है, तो बताओ—इतना घबरा क्यों रहे हो?`,
              },
              {
                narration: `तुम्हारी आवाज़ सुनते ही ${leadFirst} एक क़दम और पास ${vHi.walks}, चेहरे पर शांत मगर बेहद गहरा भाव लिए।`,
                dialogue: `मैं यहीं हूँ, और मेरी बात बस इतनी है कि तुम मुझसे नज़रें बचाकर कहीं नहीं जा सकते। कुछ छुपाने की सोच रहे थे क्या?`,
              },
            ]
          : hasHighRomance
          ? [
              {
                narration: `${leadName} हल्की मुस्कान के साथ थोड़ा और क़रीब आकर तुम्हारी तरफ़ ${vHi.looks}।`,
                dialogue: `हाँ, मैं ${leadFirst} ही हूँ... क्या बात है, आवाज़ में इतनी बेचैनी क्यों लग रही है? सब ठीक तो है न?`,
              },
            ]
          : [
              {
                narration: `${leadName} तुम्हारी आवाज़ पर ठहरकर सीधे तुम्हारी ओर ${vHi.looks}।`,
                dialogue: `हाँ, मैं ${leadFirst} ही हूँ—कहो क्या बात है, अचानक ऐसे क्यों पूछ रहे हो?`,
              },
            ]
      );
    }
    if (language === 'english') {
      return pickFresh(
        hasHighObsession
          ? [
              {
                narration: `Out of the quiet edge of ${safeScene}, ${leadName} steps right into your space, ${pEn.pos} eyes locked onto yours without blinking.`,
                dialogue: `Yes, it's me—${leadFirst}. Did you really think I wouldn't be right here? Now stop looking so startled and tell me why you were checking.`,
              },
              {
                narration: `${leadFirst} tilts ${pEn.pos} head slightly with an unsettlingly calm smile.`,
                dialogue: `I'm right here where I always am. Why do you sound nervous just saying my name?`,
              },
            ]
          : hasHighRomance
          ? [
              {
                narration: `${leadName} softens immediately at the sound of ${pEn.pos} name and steps a fraction closer.`,
                dialogue: `Yeah, it's just me, ${leadFirst}. What's going on—you sound a little tense?`,
              },
            ]
          : [
              {
                narration: `${leadName} pauses and turns fully toward you in ${safeScene}.`,
                dialogue: `Yes, I'm ${leadFirst}—I'm right here. What's on your mind?`,
              },
            ]
      );
    }
    return pickFresh(
      hasHighObsession
        ? [
            {
              narration: `${baseScene} ke sannate mein ${leadName} bilkul paas aakar tumhe ek tak ${pHinglish.looks}, aankhon mein ajeeb si chamak aur junoon liye.`,
              dialogue: `Haan, main ${leadFirst} hi hoon... tumhe kya laga, main tumhe akela chhod kar ${pHinglish.chali} ${pHinglish.jaungi}? Baat bas itni hai ki tum mujhse door nahi reh sakte—itna ghabra kyun rahe ho?`,
            },
            {
              narration: `Tumhari aawaz sunte hi ${leadFirst} ek kadam aur qareeb ${pHinglish.walks}, itna paas ki ${pHinglish.her} maujoodgi saaf mehsoos ho sake.`,
              dialogue: `Main yahin hoon, aur kahin ${pHinglish.gayi} bhi nahi ${pHinglish.thi}. Asli sawaal yeh hai ki aise ghabra kar mera naam kyun le rahe ho?`,
            },
            {
              narration: `${leadName} halka sa sar jhuka kar thandi muskaan ke saath tumhari aankhon mein ${pHinglish.looks}.`,
              dialogue: `Haan, ${leadFirst} hi hoon—shukar hai pehchaan toh liya... baat kuch khaas nahi, bas yeh yaad dilaane ${pHinglish.aayi} ${pHinglish.thi} ki meri nazar hamesha tum par rehti hai.`,
            },
          ]
        : hasHighRomance
        ? [
            {
              narration: `${leadName} apna naam sun kar halki si narm muskaan ke saath paas ${pHinglish.walks}.`,
              dialogue: `Haan, main ${leadFirst} hi hoon... batao kya baat hai, itne pareshan kyun lag rahe ho?`,
            },
            {
              narration: `${safeScene} mein ${leadFirst} thoda aur qareeb aakar pyaar se tumhari taraf ${pHinglish.looks}.`,
              dialogue: `Main yahin hoon tumhare saamne. Kya hua, itni jaldi check kyun kar rahe ho?`,
            },
          ]
        : [
            {
              narration: `${leadName} tumhari aawaz sun kar ruk ${pHinglish.jaati} hai aur seedha tumhari taraf ${pHinglish.looks}.`,
              dialogue: `Haan, main ${leadFirst} hi hoon. Kya baat hai, aise achanak kyun puchh rahe ho?`,
            },
            {
              narration: `${safeScene} mein ${leadFirst} thoda paas aakar seedhe tumhe ${pHinglish.looks}.`,
              dialogue: `Main yahin hoon—kaho, kya hua? Koi zaroori baat thi kya?`,
            },
          ]
    );
  }

  // 3. Phone / Call / Message mention in user message
  if (/\b(phone|call|msg|message|text|ring|missed\s*call|notification)\b|फ़ोन|कॉल|मैसेज/i.test(msgLower)) {
    if (language === 'hindi') {
      return pickFresh([
        {
          narration: `फ़ोन का ज़िक्र सुनते ही ${leadName} की निगाहें एक सेकंड को ठहर जाती हैं।`,
          dialogue: hasHighObsession
            ? `किसका फ़ोन या मैसेज देख रहे थे? मुझे हर बात का पता होना चाहिए।`
            : `फ़ोन पर किससे बात चल रही थी इतनी देर से? साफ़ बताओ।`,
        },
      ]);
    }
    if (language === 'english') {
      return pickFresh([
        {
          narration: `${leadName}'s eyes flick down briefly at the mention of the phone, posture tightening.`,
          dialogue: hasHighObsession
            ? `Who was calling or texting you just now? Don't pretend it wasn't important.`
            : `Who's on your phone right now? Let's not hide things here.`,
        },
      ]);
    }
    return pickFresh([
      {
        narration: `Phone ka zikr sunte hi ${leadName} ki nazar ek second ke liye teekhi ho jaati hai.`,
        dialogue: hasHighObsession
          ? `Kiska call ya message check kar rahe the abhi? Mujhse kuch chhupane ki zaroorat nahi hai.`
          : `Phone par kis-se baat chal rahi thi ya kiska message tha? Saaf batao na.`,
      },
    ]);
  }

  // 4. Mentioning another cast/context character by name (e.g. Samar, Vivaan, Kabir)
  if (mentionedActorInUser && !/(kya\s*chaht|marunga|kiss|sorry)/i.test(msgLower)) {
    if (language === 'hindi') {
      return pickFresh([
        {
          narration: `${mentionedActorInUser} का नाम सुनते ही ${leadName} के चेहरे का रंग हल्का सा बदल जाता है।`,
          dialogue: `इस वक़्त ${mentionedActorInUser} की बात बीच में क्यों ला रहे हो? अभी जो बात हम दोनों के बीच है, उस पर ध्यान दो।`,
        },
      ]);
    }
    if (language === 'english') {
      return pickFresh([
        {
          narration: `At the mention of ${mentionedActorInUser}, ${leadName}'s jaw tightens slightly.`,
          dialogue: `Why bring ${mentionedActorInUser} up right now? ${mentionedActorInUser} isn't the one standing in front of you—talk to me directly.`,
        },
      ]);
    }
    return pickFresh([
      {
        narration: `${mentionedActorInUser} ka naam sunte hi ${leadName} ek second ruk kar tumhe dhyan se ${pHinglish.looks}.`,
        dialogue: `Abhi ${mentionedActorInUser} ki baat beech mein kyun laaye? Woh jahan bhi ho, is waqt tumhare saamne main ${pHinglish.khadi} hoon—seedhe mujhse baat karo.`,
      },
      {
        narration: `${safeScene} mein ${leadFirst} ke chehre par halki tension aati hai jab tum ${mentionedActorInUser} ka zikr karte ho.`,
        dialogue: `${mentionedActorInUser} ko chhodo—pehle yeh batao tumhare aur mere beech abhi kya chal raha hai?`,
      },
    ]);
  }

  // 4b. Pushing away ("Door hato", "Peeche hato", "Back off")
  if (/\b(?:door\s*hat[eo]?|peeche\s*hat[eo]?|door\s*raho|back\s*off|stay\s*away|get\s*away)\b|दूर\s*हट/i.test(msgLower)) {
    if (language === 'hindi') {
      return pickFresh([
        {
          narration: `तुम्हारा लहज़ा सुनकर ${leadName} एक पल के लिए ठिठक ${vHi.chala === 'चला' ? 'जाता' : 'जाती'} है, चेहरे पर हल्की चोट और सख़्ती दोनों हैं।`,
          dialogue: `ठीक है, पीछे हट ${vHi.rahi} हूँ—पर मुझे दूर हटा देने से जो सच है वह बदल नहीं जाएगा।`,
        },
      ]);
    }
    if (language === 'english') {
      return pickFresh([
        {
          narration: `${leadName} freezes for a second, ${pEn.pos} shoulders stiffening before taking a slow step back.`,
          dialogue: `Fine, I'll step back—but pushing me away won't make what happened disappear.`,
        },
      ]);
    }
    return pickFresh([
      {
        narration: `Tumhara lehza sun kar ${leadName} ek kadam peeche hat ${pHinglish.jaati} hai, chehre par halki narazgi aur sakhti saaf hai.`,
        dialogue: hasHighObsession
          ? `Mujhe door hataane ki koshish mat karo—jitna peeche dhakeloge, main utni hi qareeb milungi.`
          : `Theek hai, peeche hat ${pHinglish.rahi} hoon... par aise door bhaag kar kuch bhi sulajhne wala nahi hai.`,
      },
    ]);
  }

  // 4c. Asking where the character is going ("Kahan ja rahi ho?", "Where are you going?")
  if (/\b(?:kahan\s*ja\s*rah[aei]?|kidhar\s*ja\s*rah[aei]?|where\s*are\s*you\s*going)\b|कहाँ\s*जा\s*रह/i.test(msgLower)) {
    if (language === 'hindi') {
      return pickFresh([
        {
          narration: `${leadName} दरवाज़े की तरफ़ देखते-देखते रुककर वापस तुम्हारी तरफ़ ${vHi.looks}।`,
          dialogue: `कहीं नहीं जा ${vHi.rahi}—यहीं ${safeScene} में हूँ। बस थोड़ी सी ताज़ा हवा लेने की सोच ${vHi.rahi} थी, तुम क्यों पूछ रहे हो?`,
        },
      ]);
    }
    if (language === 'english') {
      return pickFresh([
        {
          narration: `${leadName} pauses mid-step and glances back at you inside ${safeScene}.`,
          dialogue: `I'm not going anywhere—I'm right here. Why, did you think I'd walk out without finishing this?`,
        },
      ]);
    }
    return pickFresh([
      {
        narration: `${leadName} chalte-chalte ruk ${pHinglish.jaati} hai aur mud kar seedhe tumhari taraf ${pHinglish.looks}.`,
        dialogue: hasHighObsession
          ? `Tumhe lagta hai main tumhe chhod kar kahin jaungi? Yahin ${safeScene} mein hoon—aur kahin nahi ja ${pHinglish.rahi}.`
          : `Kahin nahi ja ${pHinglish.rahi}, bas yahin ${safeScene} mein ruki hoon. Kya hua, rokna chahte ho kya?`,
      },
    ]);
  }

  // 4d. Physical closeness cue ("Paas aao na", "Mere paas baitho", "Come closer")
  if (/\b(?:paas\s*aao|pass\s*aao|qareeb\s*aao|kareeb\s*aao|paas\s*baitho|come\s*closer|sit\s*with\s*me)\b|पास\s*आओ|क़रीब\s*आओ/i.test(msgLower) && !/\bkiss\b/i.test(msgLower)) {
    if (language === 'hindi') {
      return pickFresh([
        {
          narration: `तुम्हारी बात सुनकर ${leadName} धीरे से क़दम बढ़ाकर तुम्हारे पास आ ${vHi.chala === 'चला' ? 'जाता' : 'जाती'} है।`,
          dialogue: hasHighRomance
            ? `लो, आ ${vHi.chala} पास... अब बताओ इतनी बेचैनी से क्यों बुला रहे थे?`
            : `पास तो आ ${vHi.rahi} हूँ, पर इतनी नज़दीकी के बाद भी मुझे पूरा सच चाहिए तुमसे।`,
        },
      ]);
    }
    if (language === 'english') {
      return pickFresh([
        {
          narration: `${leadName} hesitates only a fraction of a second before closing the distance between you.`,
          dialogue: hasHighRomance
            ? `I'm right here beside you now... don't hold back what you wanted to say.`
            : `Okay, I'm closer—now stop stalling and talk to me honestly.`,
        },
      ]);
    }
    return pickFresh([
      {
        narration: `Tumhari baat sun kar ${leadName} ek gehri saans ${pHinglish.leti} hai aur dheere se chal kar bilkul tumhare paas aa ${pHinglish.jaati} hai.`,
        dialogue: hasHighRomance
          ? `Lo, aa ${pHinglish.gayi} tumhare paas... ab koi doori nahi, kaho kya kehna chahte the?`
          : hasHighObsession
          ? `Yeh toh main khud hi chahti thi... ab itne paas aane ke baad nazar mat churaana.`
          : `Paas toh aa ${pHinglish.rahi} hoon, par aankhon mein dekh kar seedhe batao—dil mein kya hai tumhare?`,
      },
    ]);
  }

  // 4e. Asking about past event ("Kal raat kya hua tha?", "What happened last night?")
  if (/(?:kal\s*raat|pichhli\s*baar|kya\s*hua\s*tha|what\s*happened\s*(?:last\s*night|earlier|yesterday))/i.test(msgLower)) {
    if (language === 'hindi') {
      return pickFresh([
        {
          narration: `पिछली बात का ज़िक्र होते ही ${leadName} के चेहरे पर गंभीरता छा जाती है।`,
          dialogue: actorInContext
            ? `कल जो कुछ भी ${actorInContext} की वजह से हुआ, उसके बाद से माहौल ऐसे ही भारी है—पर मैं सच से मुँह नहीं मोड़ ${vHi.rahi}।`
            : `जो कल हुआ वह कोई छोटी बात नहीं थी—इसलिए आज हर लफ़्ज़ सोच-समझ कर बोलना पड़ रहा है।`,
        },
      ]);
    }
    if (language === 'english') {
      return pickFresh([
        {
          narration: `At the mention of what happened earlier, ${leadName}'s expression sobers immediately.`,
          dialogue: actorInContext
            ? `After everything with ${actorInContext}, you really expect us to act like nothing happened? Let's clear the air right now.`
            : `What happened isn't something either of us can brush under the rug—that's why things still feel this tense.`,
        },
      ]);
    }
    return pickFresh([
      {
        narration: `Pichhli baat ka zikr sunte hi ${leadName} ek second chup ho ${pHinglish.jaati} hai aur gaur se tumhe ${pHinglish.looks}.`,
        dialogue: actorInContext
          ? `Kal ${actorInContext} ke saath jo scene hua tha, uske baad se hi saara tension bana hua hai—ab batao tumhara irada kya hai?`
          : `Kal raat jo hua woh itni chhoti baat nahi thi ki subah hote hi bhula diya jaaye. Sach bolna hai toh abhi bolo.`,
      },
    ]);
  }

  // 4f. Everyday human needs: Hunger vs Sleep vs Water
  if (/\b(?:bhook|hungry)\b|भूख/i.test(msgLower)) {
    if (language === 'english') {
      return pickFresh([
        {
          narration: `${leadName}'s stern expression eases slightly at your sudden confession.`,
          dialogue: `If you're actually hungry, stop sitting there—let's grab something to eat first before talking more.`,
        },
      ]);
    }
    if (language === 'hindi') {
      return pickFresh([
        {
          narration: `${leadName} थोड़ी नर्म पड़ती है और तुम्हारी तरफ़ ${vHi.looks}।`,
          dialogue: `भूख लगी है तो पहले कुछ खा लो—खाली पेट बहस करने का कोई फ़ायदा नहीं। बताओ क्या मँगवाऊँ?`,
        },
      ]);
    }
    return pickFresh([
      {
        narration: `${leadName} thoda sa ruk kar halki narmi se tumhari taraf ${pHinglish.looks}.`,
        dialogue: `Bhook lagi hai toh pehle kuch kha lo na! Khaali pet aise baatein karne se kya fayda—chalo kuch order karein ya kitchen se le aayein?`,
      },
    ]);
  }

  if (/\b(?:neend|sleep|sleepy|tired|thak|sona)\b|नींद|थक/i.test(msgLower) && !/\b(?:mere\s*room|soyi|soya)\b/i.test(msgLower)) {
    if (language === 'english') {
      return pickFresh([
        {
          narration: `${leadName} softens ${pEn.pos} voice, noticing how exhausted you look.`,
          dialogue: `You look worn out. Lie down and get some rest for a bit—we can finish talking once you're awake.`,
        },
      ]);
    }
    if (language === 'hindi') {
      return pickFresh([
        {
          narration: `${leadName} तुम्हारे चेहरे की थकान देखकर अपनी आवाज़ धीमी कर ${vHi.leti} है।`,
          dialogue: `बहुत थक गए हो तो थोड़ी देर आराम कर लो—नींद पूरी कर लो, हम बाक़ी बात बाद में भी कर लेंगे।`,
        },
      ]);
    }
    return pickFresh([
      {
        narration: `${leadName} tumhari thakaan samajh kar apni aawaz bilkul narm kar ${pHinglish.leti} hai.`,
        dialogue: `Bahut neend aa rahi hai toh thodi der let kar aaram kar lo na—main yahin hoon, baaki baat baad mein aaram se kar lenge.`,
      },
    ]);
  }

  if (/\b(?:paani|pani|water|pyaas|thirsty)\b|पानी|प्यास/i.test(msgLower)) {
    if (language === 'english') {
      return pickFresh([
        {
          narration: `${leadName} nods briefly and reaches toward the table pitcher in ${safeScene}.`,
          dialogue: `Sure, give me two seconds—here's a glass of water. Drink slowly.`,
        },
      ]);
    }
    if (language === 'hindi') {
      return pickFresh([
        {
          narration: `${leadName} सिर हिलाकर पास रखे जग से पानी का गिलास भरकर तुम्हारी ओर बढ़ा ${vHi.deti} है।`,
          dialogue: `यह लो पानी—आराम से पी लो, इतनी जल्दी किस बात की है।`,
        },
      ]);
    }
    return pickFresh([
      {
        narration: `${leadName} ek second bina kuch bole paas rakhe jug se paani ka glass bhar kar tumhari taraf ${pHinglish.looks}.`,
        dialogue: `Haan bilkul, yeh lo paani—pehle aaram se pee lo, phir aage baat karte hain.`,
      },
    ]);
  }

  // 4g. Mood checks, "why aren't you listening?", and plain "tell the truth"
  if (/\b(?:mood\s*kharab|mood\s*off|mood\s*theek|mood\s*thik|upset\s*ho)\b/i.test(msgLower)) {
    if (language === 'english') {
      return pickFresh([
        {
          narration: `${leadName} lets out a quiet sigh and glances away for half a beat.`,
          dialogue: `I'm not sulking for no reason—it's just hard to stay relaxed with everything still unresolved between us.`,
        },
      ]);
    }
    if (language === 'hindi') {
      return pickFresh([
        {
          narration: `${leadName} हल्की सी साँस छोड़कर सीधे तुम्हारी आँखों में ${vHi.looks}।`,
          dialogue: `मेरा मूड बिना वजह ख़राब नहीं है—जब इतनी बातें अनसुलझी हों, तो इंसान कैसे शांत रहे?`,
        },
      ]);
    }
    return pickFresh([
      {
        narration: `${leadName} ek halki si saans chhod kar seedhe tumhari aankhon mein ${pHinglish.looks}.`,
        dialogue: hasHighRomance
          ? `Tum paas ho toh mood kharab kaise reh ${pHinglish.sakti}... bas thodi si tension thi dimaag mein.`
          : `Mera mood bina baat ke kharab nahi hai—jab itni tension chal rahi ho toh koi aise hi normal kaise rahe?`,
      },
    ]);
  }

  if (/\b(?:baat\s*kyun\s*nahi\s*sun|kyun\s*nahi\s*sun|nahi\s*sunti|nahi\s*sunte|not\s*listening)\b/i.test(msgLower)) {
    if (language === 'english') {
      return pickFresh([
        {
          narration: `${leadName} stops everything else and turns squarely toward you.`,
          dialogue: `I am listening—every single word. Stop trailing off halfway and just tell me plainly.`,
        },
      ]);
    }
    return pickFresh([
      {
        narration: `${leadName} apni saari baatein rok kar seedhe tumhari taraf ${pHinglish.turns}.`,
        dialogue: `Sun toh ${pHinglish.rahi} hoon tumhari har baat! Par jab tum khud ghumaa-phiraa kar bolte ho toh main kya samjhoon? Chalo bolo, poori dhyan se sun ${pHinglish.rahi} hoon.`,
      },
    ]);
  }

  if (/^(?:sach\s*(?:bolo|batao|bata\s*do)\s*(?:abhi|yaar|na|plz|please)?|tell\s*me\s*the\s*truth)[.! ]*$/i.test(trimmed)) {
    if (language === 'english') {
      return pickFresh([
        {
          narration: `${leadName} meets your eyes cleanly without looking away.`,
          dialogue: hasWarmTrust
            ? `I'm telling you the truth—there's nothing left I'm hiding from you now.`
            : `If you want the honest truth, stop dodging my questions and I'll lay everything out.`,
        },
      ]);
    }
    return pickFresh([
      {
        narration: `${leadName} bina nazar churaaye bilkul saaf aur seedhe andaaz mein tumhe ${pHinglish.looks}.`,
        dialogue: hasWarmTrust
          ? `Sach hi bol ${pHinglish.rahi} hoon—ab tumhare aur mere beech koi chhupaane wali baat nahi bachi hai.`
          : `Sach sunne ki himmat hai toh suno—main kisi se darr kar kuch nahi chhupa ${pHinglish.rahi}, bas sahi waqt ka intezaar tha.`,
      },
    ]);
  }

  // 5. Short contextual probes anchored to what the character JUST said in recentMessages ("Kyun?", "Kaun?", "Kya matlab?", "Thik", "Haan", "Ok")
  if (lastStoryDialogue) {
    const isShortWho = /^(?:kaun|kon|who|kisne|kisko|किसने|कौन)[?!. ]*$/i.test(trimmed);
    const isShortWhy = /^(?:kyun|kyu|kyon|why|kisliye|क्यों)[?!. ]*$/i.test(trimmed);
    const allowHighFreqProbe = sceneIndex < 6 && recentStoryCount < 6;
    const isExplicitClarify = /^(?:kya\s*matlab|matlab|what\s*do\s*you\s*mean|explain|sach\s*mein|really|क्या\s*मतलब)[?!. ]*$/i.test(
      trimmed
    );
    const isShortClarify =
      isExplicitClarify ||
      (allowHighFreqProbe &&
        /^(?:sach|kya\s*hua|kya\s*baat\s*hai|batao|bolo|phir|क्या\s*हुआ)[?!. ]*$/i.test(trimmed));
    const isShortAck =
      allowHighFreqProbe &&
      /^(?:haan|ha|han|yes|yep|yeah|ok|okay|okk|thik|theek|thik\s*hai|theek\s*hai|sahi|hmm+|hm+|achha|acha|accha|done|fine|ठीक|ঠিক\s*है|हाँ|अच्छा)[.! ]*$/i.test(
        trimmed
      );

    const lastHadTruthOrTrust = /(sach|bharosa|trust|truth|sunni|sun|chhupa|secret|hide|honest|clear)/i.test(lastLower);
    const lastHadTensionOrExit = /(gussa|door|leave|exit|chale|nikal|khatam|stop|limit)/i.test(lastLower);

    if (isShortWho) {
      if (language === 'english') {
        return pickFresh([
          {
            narration: `${leadName} drops ${pEn.pos} voice, glancing briefly over one shoulder at ${safeScene}.`,
            dialogue: actorInContext
              ? `I'm talking about ${actorInContext}—and anyone else pretending they aren't involved right now.`
              : `No one outside this room needs to know. Right now it's just between you and me.`,
          },
        ]);
      }
      if (language === 'hindi') {
        return pickFresh([
          {
            narration: `${leadName} आवाज़ धीमी कर ${vHi.leti} है और एक पल तुम्हारी आँखों में ${vHi.looks}।`,
            dialogue: actorInContext
              ? `${actorInContext} की ही बात कर ${vHi.rahi} हूँ—और बाक़ी सब जो बाहर दिखावा कर रहे हैं।`
              : `किसी और की नहीं, बात सिर्फ़ हम दोनों के बीच की है—बाहर वालों को बीच में मत लाओ।`,
          },
        ]);
      }
      return pickFresh([
        {
          narration: `${leadName} ek pal aas-paas dekh kar apni aawaz thodi dheemi kar ${pHinglish.leti} hai.`,
          dialogue: actorInContext
            ? `${actorInContext} ke alawa aur kaun hoga? Par abhi un sab ko side rakho aur meri baat suno.`
            : hasHighObsession
            ? `Kaun aur hoga? Yahan sirf tum aur main hain—kisi teesre ki fikr karne ki zaroorat nahi hai.`
            : `Kisi aur ka naam lene ki zaroorat nahi—jo chal raha hai woh hum dono ke beech hi hai.`,
        },
      ]);
    }

    if (isShortWhy) {
      if (language === 'english') {
        return pickFresh([
          {
            narration: `${leadName} exhales slowly, keeping ${pEn.pos} gaze steady on yours.`,
            dialogue: hasHighObsession
              ? `Because I don't let go of things that matter to me—and right now, you're the only thing on my mind.`
              : hasHighRomance
              ? `Because after everything between us, I don't want more silence or distance tonight.`
              : `Because pretending nothing happened only makes the tension worse between us.`,
          },
        ]);
      }
      if (language === 'hindi') {
        return pickFresh([
          {
            narration: `${leadName} गहरी साँस लेकर सीधे तुम्हारी आँखों में ${vHi.looks}।`,
            dialogue: hasHighObsession
              ? `क्योंकि मुझे अपने क़रीब रहने वालों की हर बात जाननी होती है—और तुम अब अलग नहीं हो।`
              : hasHighRomance
              ? `क्योंकि इतनी दूर आने के बाद अब मैं तुम्हारे और मेरे बीच कोई दूरी नहीं ${vHi.chahti}।`
              : `क्योंकि सच को टालने से बात ख़त्म नहीं होती, बल्कि और उलझती जाती है।`,
          },
        ]);
      }
      return pickFresh([
        {
          narration: `${leadName} bina palke jhapkaye seedha tumhari aankhon mein ${pHinglish.looks}.`,
          dialogue: hasHighObsession
            ? `Kyunki main kisi bhi cheez ko adhoora nahi ${pHinglish.chhodti}—aur tumhe toh bilkul bhi nahi.`
            : hasHighRomance
            ? `Kyunki itna sab hone ke baad ab mujhe aur doori nahi chahiye hum dono ke beech.`
            : `Kyunki baat chhupa kar kuch theek nahi hota—jo sawaal hai woh aaj yahin clear hona chahiye.`,
        },
      ]);
    }

    if (isShortClarify) {
      if (language === 'english') {
        return pickFresh([
          {
            narration: `${leadFirst} steps half a pace closer in ${safeScene}, lowering ${pEn.pos} voice.`,
            dialogue: hasHighObsession
              ? `I meant every word—stop acting clueless when we both know why things feel this tense.`
              : hasHighRomance
              ? `I mean I'm tired of holding back what I feel when you're right here in front of me.`
              : `I mean don't shrug it off—what I just said actually matters to us.`,
          },
        ]);
      }
      if (language === 'hindi') {
        return pickFresh([
          {
            narration: `${leadFirst} थोड़ा और पास आकर साफ़ और धीमे स्वर में ${vHi.looks}।`,
            dialogue: hasHighObsession
              ? `मेरा मतलब बिल्कुल साफ़ है—अनजान बनने का नाटक मत करो, तुम सब समझ रहे हो।`
              : hasHighRomance
              ? `मेरा मतलब इतना ही है कि अब मैं तुम्हारे सामने अपनी बात और छुपाना नहीं ${vHi.chahti}।`
              : `मतलब साफ़ है—मैंने जो अभी कहा, उसे हल्के में मत लो।`,
          },
        ]);
      }
      return pickFresh([
        {
          narration: `${leadFirst} thoda sa paas aakar aawaz dheemi ${pHinglish.karti} hai aur seedha tumhe ${pHinglish.looks}.`,
          dialogue: hasHighObsession
            ? `Mera matlab bilkul seedha hai—anjaan mat bano, tumhe achhe se pata hai main kis baare mein bol ${pHinglish.rahi} hoon.`
            : hasHighRomance
            ? `Matlab bas itna ki ab jab hum akele hain, toh dil ki baat chhupane ka koi fayda nahi.`
            : `Matlab saaf hai—jo maine abhi kaha usse lightly mat lo, mujhe tumhara poora dhyaan chahiye.`,
        },
      ]);
    }

    if (isShortAck) {
      if (language === 'english') {
        return pickFresh([
          {
            narration: `${leadName} catches your short reply, leaning slightly against the edge of the table with a knowing look.`,
            dialogue: lastAskedQuestion
              ? `A one-word dodge isn't getting you off the hook—answer what I actually just asked.`
              : lastHadTruthOrTrust
              ? `If you really mean that, stop testing the water and tell me what changed your mind.`
              : `Saying "okay" like that only tells me you're still holding back the real part.`,
          },
          {
            narration: `${leadFirst} taps ${pEn.pos} fingers once against ${pEn.pos} phone screen and glances toward the quiet corner of ${safeScene}.`,
            dialogue: hasHighObsession
              ? `Cute. One syllable and you think we're done—let's talk about what you were really hiding.`
              : hasHighRomance
              ? `Just "okay"? Come on, you usually have way more trouble staying quiet around me.`
              : `Alright then—before anyone walks into ${safeScene}, here's what I actually wanted to show you.`,
          },
        ]);
      }
      if (language === 'hindi') {
        return pickFresh([
          {
            narration: `तुम्हारा छोटा सा जवाब सुनकर ${leadName} पल भर ${vHi.thaharti} है और ध्यान से तुम्हारी तरफ़ ${vHi.looks}।`,
            dialogue: lastAskedQuestion
              ? `सिर्फ़ एक शब्द कह कर बात मत टालो—मैंने जो अभी पूछा था, उसका पूरा जवाब दो।`
              : lastHadTruthOrTrust
              ? `अगर सच में मान रहे हो, तो अब बिना किसी झिझक के अपनी असली बात रखो।`
              : actorInContext
              ? `${actorInContext} के जाने के बाद कम से कम अब तुम खुलकर बोल सकते हो।`
              : `सिर्फ़ 'ठीक है' से काम नहीं चलेगा—इतनी देर से जो मैं छुपाकर रख ${vHi.rahi} ${isMaleLead ? 'था' : 'थी'}, अब वह सुन लो।`,
          },
          {
            narration: `${leadFirst} हल्का सा क़रीब आकर मेज़ पर रखे लिफ़ाफ़े की तरफ़ इशारा ${isMaleLead ? 'करता' : 'करती'} है।`,
            dialogue: hasHighObsession
              ? `इतना छोटा जवाब? लगता है तुम्हें अब भी लग रहा है तुम बात टाल पाओगे।`
              : hasHighRomance
              ? `सिर्फ़ हाँ कहकर बात ख़त्म कर रहे हो? थोड़ा मुस्कुरा कर बताओ, इतनी शांति किस बात की है।`
              : `चलो ठीक है—पर कमरे से निकलने से पहले एक आख़िरी सच और जान लो।`,
          },
        ]);
      }
      return pickFresh([
        {
          narration: `Tumhara chhota sa jawab sun kar ${leadName} thoda sa sar jhuka kar gaur se tumhe ${pHinglish.looks}.`,
          dialogue: lastAskedQuestion
            ? `Bas ek lafz bol kar baat mat taalo—maine jo abhi puchha tha, uska seedha aur poora jawab do na.`
            : lastHadTruthOrTrust
            ? `Chalo achha hai agar tum sach mein sunne ko tayyar ho—toh ab bina kuch chhupaye apni side clear karo.`
            : actorInContext
            ? `${actorInContext} ke jaane ke baad kam se kam ab toh hum dono bina kisi rukawat ke saaf baat kar sakte hain.`
            : lastHadTensionOrExit
            ? `Theek hai par aise chupchaap haan bolne se tension kam nahi hogi—khol kar bolo kya soch rahe ho.`
            : hasHighObsession
            ? `Bas itna hi? Sirf haan ya theek keh kar tum mujhse baat khatam nahi kar sakte.`
            : `Sirf ek word bol kar chup ho jaoge? Maine abhi ek note notice kiya hai yahan—pehle yeh dekho.`,
        },
        {
          narration: `${leadFirst} apne haath mein pakda phone screen niche ghumakar seedhe tumhari aankhon mein ${pHinglish.looks}.`,
          dialogue: hasHighObsession
            ? `Itne aaram se 'theek hai' bol rahe ho jaise kuch hua hi nahi—chal kya raha hai dimaag mein?`
            : hasHighRomance
            ? `Sirf 'haan' bol kar nikal jaoge? Mujhe laga tha itni der baad kam se kam ek sachcha reaction milega.`
            : `Chalo maan liya, par bahar jaane se pehle ek chhota sa twist toh sunte jao.`,
        },
      ]);
    }
  }

  return null;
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
          if (!first || first.length < 2) return false;
          const directlyPrompted =
            new RegExp(`^\\s*${first}\\s*[,?!:]`, 'i').test(msgLower) &&
            !new RegExp(`^\\s*${first}\\s+(?:ne|ko|ke|ki|ka|kahan|kyun|kya\\s+bol|kya\\s+kah)`, 'i').test(msgLower);
          const askOrTalkTo = new RegExp(
            `(?:\\b${first}\\s+se\\s+(?:puchho|poochho|bolo|kaho|baat)|\\b(?:ask|tell|talk\\s+to)\\s+${first}\\b)`,
            'i'
          ).test(msgLower);
          return directlyPrompted || askOrTalkTo;
        })
      : undefined;

  const lead = addressedSecondary || cast[0] || defaultLead;
  const otherCast = cast.filter((c) => c.name.toLowerCase() !== lead.name.toLowerCase());
  const second = !isYoursCompanion && otherCast.length > 0 ? otherCast[sceneIndex % otherCast.length] : undefined;

  const { category, intent } = classifyConversationalIntent({ story, userMessage, mode, sceneIndex });
  const isProfane = isProfaneOrHostileMessage(msgLower);
  const isSevere = intent === 'threat' || intent === 'conflict' || isProfane;
  const trimmedUser = cleanSnippet(userMessage, 110);
  const resolvedPlace = resolveShortScenePlace(currentScene, story.setting, language);
  const safeScene = resolvedPlace || 'the scene';
  const baseScene = safeScene;
  const leadFirst = lead.name.split(/\s+/)[0] || lead.name;
  const rawSecondFirst = second ? second.name.split(/\s+/)[0] || second.name : '';
  const secondFirst =
    rawSecondFirst && !NON_ACTOR_CAPITALIZED_WORDS.has(rawSecondFirst.toLowerCase()) ? rawSecondFirst : '';
  const isMaleLead = /^(male|man|boy|m)\b/i.test((lead.gender || '').trim());
  const roleShort = cleanSnippet(lead.role || lead.relationshipToUser || 'saathi', 55);

  const trustMeter =
    meters.find(
      (m) =>
        /(trust|bharosa|yakeen|faith)/i.test(`${m.id} ${m.label || ''}`) &&
        !/(relief|secrecy|secret|reputation|suspicion|mystery|drama)/i.test(`${m.id} ${m.label || ''}`)
    ) || meters.find((m) => /(trust|bharosa|yakeen|faith)/i.test(m.id));
  const loveMeter = meters.find((m) => /(love|affection|romance|bond|crush|closeness)/i.test(`${m.id} ${m.label || ''}`));
  const hateMeter = meters.find((m) => /(hate|fear|jealous|tension|anger|doubt|resent)/i.test(`${m.id} ${m.label || ''}`));
  const obsessionMeter = meters.find((m) => /(obsession|possessive|fixation)/i.test(`${m.id} ${m.label || ''}`));
  const dangerMeter = meters.find((m) => /(danger|threat|risk)/i.test(`${m.id} ${m.label || ''}`));
  const positiveMeter = meters.find(
    (m) =>
      !/(hate|fear|jealous|tension|anger|doubt|danger|obsession|threat|risk|relief|secrecy|secret|reputation|suspicion|mystery|drama)/i.test(
        `${m.id} ${m.label || ''}`
      )
  );

  const hateVal = hateMeter?.value ?? 0;
  const trustVal = trustMeter?.value ?? positiveMeter?.value ?? 40;
  const loveVal = loveMeter?.value ?? 0;
  const obsessionVal = obsessionMeter?.value ?? 0;
  const dangerVal = dangerMeter?.value ?? 0;

  const isRomanticGenre = /(romance|love|heart|passion|companion|crush|marriage)/i.test(
    `${story.primaryCategory || ''} ${(story.tags || []).join(' ')}`
  );
  const isThrillerGenre = /(thriller|obsess|stalk|dark|crime|psychological|suspense)/i.test(
    `${story.title || ''} ${story.primaryCategory || ''} ${(story.tags || []).join(' ')}`
  );
  const isRejectionTurn = isSevere || intent === 'refusal';
  const hasWarmTrust = !isRejectionTurn && trustVal >= 55 && hateVal < 55 && (!loveMeter || loveVal >= 35);
  const hasHighRomance =
    !isRejectionTurn &&
    hateVal <= 35 &&
    ((loveVal >= 60 && trustVal >= 35) ||
      (Boolean(story.isYoursCompanion) && (positiveMeter?.value ?? 0) >= 60) ||
      (isRomanticGenre && (positiveMeter?.value ?? 0) >= 75 && hateVal <= 25));
  const hasHighObsession = !isRejectionTurn && (obsessionVal >= 60 || dangerVal >= 60 || (isThrillerGenre && !hasHighRomance));

  const usedTexts = extractRecentUsedTexts(recentMessages);
  for (const excluded of excludeTexts) {
    const norm = normalizeForMatch(excluded);
    if (norm) usedTexts.add(norm);
    const paras = excluded.split(/\n{2,}/);
    if (paras.length > 1) {
      for (const para of paras) {
        const pNorm = normalizeForMatch(para);
        if (pNorm) usedTexts.add(pNorm);
      }
    }
  }
  const recentStoryMessages = recentMessages.filter((m) => m.role === 'story');
  const recentStoryCount = recentStoryMessages.length;
  const lastStoryMsg = recentStoryMessages[recentStoryMessages.length - 1];
  const lastStoryDialogue =
    lastStoryMsg?.beats
      ?.slice()
      .reverse()
      .find((b) => b?.type === 'dialogue' && typeof b.text === 'string' && b.text.trim().length > 0)?.text || '';

  const seedIndex =
    sceneIndex +
    recentStoryCount +
    usedTexts.size +
    hashSeed(trimmedUser) +
    (mode === 'regenerate' ? 7 : 0);

  const focusKeyword = extractFocusKeyword(userMessage);
  const questionFocus = detectQuestionFocus(msgLower);
  const topMemoryRaw =
    memories.length > 0
      ? cleanSnippet([...memories].sort((a, b) => (b.importance || 5) - (a.importance || 5))[0]?.summary, 65)
      : storySummary
      ? cleanSnippet(storySummary.split('|').slice(-1)[0], 65)
      : '';
  // Never interpolate raw English memory sentences inside Hindi/Hinglish narration
  const safeMemoryHook =
    language === 'english' && topMemoryRaw && !topMemoryRaw.endsWith('…')
      ? stripDoubleQuotes(topMemoryRaw)
      : '';

  const { mentionedInUser: mentionedActorInUser, actorInContext } = extractContextActors({
    leadFirst,
    otherCast,
    userMessage,
    currentScene,
    lastStoryDialogue,
    memories,
  });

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
    hasHighObsession,
    isProfane,
    focusKeyword,
    questionFocus,
    memoryHook: safeMemoryHook,
    memoryActor: actorInContext,
    seedIndex,
    sceneIndex,
    recentStoryCount,
  };

  let selected: FallbackTemplate | undefined;
  let nextScene = safeScene;

  if (mode !== 'continue') {
    const contextHit = tryBuildContextAwareResponse({
      language,
      leadName: lead.name,
      leadFirst,
      isMaleLead,
      safeScene,
      baseScene,
      userMessage,
      intent,
      hasWarmTrust,
      hasHighRomance,
      hasHighObsession,
      isProfane,
      hateVal,
      trustVal,
      lastStoryDialogue,
      mentionedActorInUser,
      actorInContext,
      usedTexts,
      seedIndex,
      sceneIndex,
      recentStoryCount,
    });
    if (contextHit) {
      selected = contextHit;
    }
  } else {
    const pickContinue = (candidates: FallbackTemplate[]) => {
      const fresh = candidates.filter((c) => {
        const dNorm = normalizeForMatch(c.dialogue);
        const nNorm = normalizeForMatch(c.narration);
        return (!dNorm || !usedTexts.has(dNorm)) && (!nNorm || !usedTexts.has(nNorm));
      });
      if (fresh.length === 0) return undefined;
      return fresh[seedIndex % fresh.length];
    };
    const continueVHi = isMaleLead
      ? { steps: 'बढ़ता है', holds: 'रखता है', leans: 'झुकता है', says: 'चाहता', takes: 'लेता है', looks: 'देखता है', stands: 'खड़ा होता है' }
      : { steps: 'बढ़ती है', holds: 'रखती है', leans: 'झुकती है', says: 'चाहती', takes: 'लेती है', looks: 'देखती है', stands: 'खड़ी होती है' };
    const continuePHi = isMaleLead
      ? { steps: 'badhta hai', keeps: 'rakhta hai', checks: 'dekhta hai', leans: 'jhukta hai', wants: 'chahta', stops: 'rukta hai', speaks: 'bolta hai', picks: 'uthata hai', holds: 'pakadta hai', takes: 'leta' }
      : { steps: 'badhti hai', keeps: 'rakhti hai', checks: 'dekhti hai', leans: 'jhukti hai', wants: 'chahti', stops: 'rukti hai', speaks: 'bolti hai', picks: 'uthati hai', holds: 'pakadti hai', takes: 'leti' };
    const continuePEn = isMaleLead ? { pos: 'his', subj: 'he' } : { pos: 'her', subj: 'she' };

    if (hasHighObsession) {
      const thrillerContinue: FallbackTemplate[] =
        language === 'english'
          ? [
              {
                narration: `Inside ${safeScene}, ${lead.name} shifts quietly toward the doorway, keeping ${continuePEn.pos} eyes locked on yours.`,
                dialogue: `Don't look toward the exit. Nobody else is coming here right now—and you still haven't answered me.`,
              },
              {
                narration: `${leadFirst} taps ${continuePEn.pos} phone screen against the table, the dim glow cutting across ${safeScene}.`,
                dialogue: `You thought I wouldn't notice where you went earlier? Tell me the truth before I lose my patience.`,
              },
              {
                narration: `Without blinking, ${lead.name} closes the last few steps of space across ${safeScene}.`,
                dialogue: `Stop pretending everything is normal. Look at me and say clearly what you're hiding.`,
              },
            ]
          : language === 'hindi'
          ? [
              {
                narration: `${safeScene} के बीच ${lead.name} चुपचाप दरवाज़े की तरफ़ ${continueVHi.steps} और अपनी नज़रें तुम पर टिकाए ${continueVHi.holds}।`,
                dialogue: `बाहर देखने की ज़रूरत नहीं है। यहाँ अभी कोई और नहीं आने वाला—पहले मेरी बात का जवाब दो।`,
              },
              {
                narration: `${leadFirst} मेज़ पर फ़ोन हल्के से थपथपाकर सीधे तुम्हारी ओर ${continueVHi.looks}।`,
                dialogue: `तुम्हें क्या लगा था कि मुझे पता नहीं चलेगा? सच बताओ, मुझसे क्या छुपा रहे हो?`,
              },
            ]
          : [
              {
                narration: `${safeScene} ke andar ${lead.name} chupchaap darwaze ki taraf ${continuePHi.steps} aur door jaane ka rasta rok kar ${continuePHi.stops}.`,
                dialogue: `Bahar ki taraf mat dekho. Abhi yahan koi teesra nahi aane wala—seedha batao kya chhupa rahe ho.`,
              },
              {
                narration: `${leadFirst} apna phone table par rakh kar bina palke jhapkaye tumhe ${continuePHi.checks}.`,
                dialogue: `Tumhe laga tha mujhe kuch pata nahi chalega? Jhooth mat bolo—subah se kis se baat kar rahe the?`,
              },
              {
                narration: `Khamoshi ke beech ${lead.name} ek kadam aur paas aakar aawaz bilkul dheemi kar ${continuePHi.takes} hai.`,
                dialogue: `Mujhse door jaane ki sochna bhi mat. Pehle meri baat suno aur clear jawab do.`,
              },
            ];
      selected = pickContinue(thrillerContinue);
    } else if (hasHighRomance) {
      const romanceContinue: FallbackTemplate[] =
        language === 'english'
          ? [
              {
                narration: `In the quiet of ${safeScene}, ${lead.name} steps closer and reaches gently toward your hand.`,
                dialogue: `Don't stay silent like that... tell me what's actually going on in your head right now.`,
              },
              {
                narration: `${leadFirst} exhales softly, ${continuePEn.pos} gaze warming as the noise outside fades.`,
                dialogue: `We finally have a minute alone—stop overthinking and just stay right here with me.`,
              },
            ]
          : language === 'hindi'
          ? [
              {
                narration: `${safeScene} की ख़ामोशी में ${lead.name} थोड़ा और पास आकर हल्की मुस्कान के साथ ${continueVHi.looks}।`,
                dialogue: `ऐसे चुप क्यों हो? जब हम दोनों साथ हैं, तो दिल की बात साफ़ कह दो न।`,
              },
              {
                narration: `${leadFirst} धीरे से तुम्हारी ओर ${continueVHi.leans} और अपनी बात धीमे स्वर में ${continueVHi.holds}।`,
                dialogue: `इतना मत सोचो... बस थोड़ी देर और यहीं मेरे पास रुको।`,
              },
            ]
          : [
              {
                narration: `${safeScene} ki khamoshi mein ${lead.name} thoda aur paas aakar narm nazar se tumhe ${continuePHi.checks}.`,
                dialogue: `Aise chup kyun ho gaye? Jab ab hum akele hain, toh dil mein jo hai seedha keh do na.`,
              },
              {
                narration: `${leadFirst} halki si muskaan ke saath apni baat aage badhate hue thoda paas ${continuePHi.steps}.`,
                dialogue: `Itna mat socho... aaj kam se kam thodi der sukoon se mere paas raho.`,
              },
            ];
      selected = pickContinue(romanceContinue);
    }
  }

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
    if (!selected) {
      selected = pickNonRepeatingTemplate(pools[intent] || pools.dialogue, overflowBank, usedTexts, synthCtx);
    }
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
    if (!selected) {
      selected = pickNonRepeatingTemplate(pools[intent] || pools.dialogue, overflowBank, usedTexts, synthCtx);
    }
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
    if (!selected) {
      selected = pickNonRepeatingTemplate(pools[intent] || pools.dialogue, overflowBank, usedTexts, synthCtx);
    }
  }

  if (selected.nextScene) {
    nextScene = selected.nextScene;
  }

  const formatBeatText = (text: string): string =>
    stripDoubleQuotes(text).replace(/^([a-z])/, (_, ch: string) => ch.toUpperCase());

  const enrichNarrationParagraphs = (baseRaw: string): string => {
    const cleanBase = formatBeatText(baseRaw);
    if (!cleanBase || cleanBase.includes('\n\n') || cleanBase.length >= 280) {
      return cleanBase;
    }

    const pEnObj = isMaleLead ? 'his' : 'her';
    const pEnSubj = isMaleLead ? 'he' : 'she';
    const vHiAtm = isMaleLead
      ? { looks: 'देखता है', stands: 'खड़ा होता है', leans: 'झुकता है', holds: 'रोक लेता है', breathes: 'लेता है', smiles: 'मुस्कुराता है', speaks: 'बोलने को होता है' }
      : { looks: 'देखती है', stands: 'खड़ी होती है', leans: 'झुकती है', holds: 'रोक लेती है', breathes: 'लेती है', smiles: 'मुस्कुराती है', speaks: 'बोलने को होती है' };
    const vHingAtm = isMaleLead
      ? { looks: 'dekhta hai', keeps: 'rakhta hai', steps: 'badhta hai', pauses: 'rukta hai', leans: 'jhukta hai', holds: 'sambhalta hai', hides: 'chhupata hai' }
      : { looks: 'dekhti hai', keeps: 'rakhti hai', steps: 'badhti hai', pauses: 'rukti hai', leans: 'jhukti hai', holds: 'sambhalti hai', hides: 'chhupati hai' };

    let pool: string[] = [];
    if (language === 'english') {
      if (isSevere) {
        pool = [
          `The air across ${safeScene} turns rigid, every small sound sharpening in the sudden quiet. ${leadFirst} keeps ${pEnObj} shoulders squared and jaw tight, holding steady eye contact without backing down an inch.`,
          `Heavy stillness settles between the walls of ${safeScene}. ${lead.name} folds ${pEnObj} arms slowly, letting the silence hang just long enough for ${pEnObj} warning to sink in before speaking.`,
        ];
      } else if (hasHighObsession) {
        pool = [
          `Dim light stretches shadows across ${safeScene}, making the space feel narrower than it was a moment ago. ${leadFirst} stays completely still for a beat, watching every small shift in front of ${isMaleLead ? 'him' : 'her'} as if memorizing the room.`,
          `An unsettling calm hangs over ${safeScene}, broken only by the faint hum outside. ${lead.name} tilts ${pEnObj} head slightly, ${pEnObj} voice dropping low and deliberate as ${pEnSubj} closes the distance.`,
        ];
      } else if (hasHighRomance) {
        pool = [
          `Soft warmth lingers in the quiet corners of ${safeScene}, slowing the rush of the evening. ${leadFirst} lets out a quiet breath and lets ${pEnObj} posture soften, gaze lingering a fraction longer than usual.`,
          `The outside noise fades to a dull hush around ${safeScene}. ${lead.name} shifts a little closer, ${pEnObj} tone turning unhurried and honest as the moment opens up between you.`,
        ];
      } else {
        pool = [
          `Quiet shadows and muted ambient noise settle around ${safeScene} while neither side rushes to break the pause. ${leadFirst} weighs ${pEnObj} next words carefully, keeping a steady, unreadable expression.`,
          `A brief, thoughtful hush fills ${safeScene}, drawing focus to the unspoken tension in the air. ${lead.name} adjusts ${pEnObj} stance slightly and meets your eyes head-on before answering.`,
        ];
      }
    } else if (language === 'hindi') {
      if (isSevere) {
        pool = [
          `${safeScene} की हवा में अचानक भारी और सख़्त ख़ामोशी उतर आती है। ${leadFirst} बिना एक क़दम पीछे हटे अपनी नज़रों में साफ़ चेतावनी लिए सीधी मुद्रा में ${vHiAtm.stands}।`,
          `आसपास का शोर मानो पल भर के लिए थम सा जाता है। ${lead.name} अपनी बात रखने से पहले गहरी साँस ${vHiAtm.breathes}, चेहरे पर बिना किसी नरमी के बिल्कुल सपाट और सधा हुआ भाव रखते हुए।`,
        ];
      } else if (hasHighObsession) {
        pool = [
          `${safeScene} की हल्की रोशनी में दूरी और भी कम लगने लगती है। ${leadFirst} बिना पलक झपकाए हर हरकत को बेहद ध्यान से ${vHiAtm.looks}, मानो इस पल का पूरा नियंत्रण अपने हाथ में रखना ${isMaleLead ? 'चाहता हो' : 'चाहती हो'}।`,
          `कमरे की शांत हवा में एक अजीब सा दबाव महसूस होता है। ${lead.name} धीमे और सधे क़दमों के साथ थोड़ा और क़रीब आकर आवाज़ को बिल्कुल निचले स्वर में ${vHiAtm.holds}।`,
        ];
      } else if (hasHighRomance) {
        pool = [
          `${safeScene} के शांत माहौल में एक सुकून भरी नर्मी घुल जाती है। ${leadFirst} हल्की सी साँस छोड़कर थोड़ा सहज अंदाज़ में तुम्हारी ओर ${vHiAtm.looks}, निगाहों में साफ़ अपनापन लिए।`,
          `बाहर की हल्की आवाज़ों के बीच यह पल थोड़ा ठहर सा जाता है। ${lead.name} बिना किसी जल्दबाज़ी के अपनी जगह संभालकर बिल्कुल साफ़ और नर्म लहज़े में ${vHiAtm.speaks}।`,
        ];
      } else {
        pool = [
          `${safeScene} के शांत कोने में कुछ पल के लिए हल्की सी चुप्पी छाई रहती है। ${leadFirst} अपनी बात कहने से पहले थोड़ा ठहरकर हर पहलू को ध्यान से तौलते हुए सीधे सामने ${vHiAtm.looks}।`,
          `आसपास की हलचल के बावजूद दोनों के बीच का माहौल ध्यान खींच लेता है। ${lead.name} हल्का सा ${vHiAtm.leans} और सधी हुई आवाज़ में अपनी बात आगे ${isMaleLead ? 'बढ़ाता है' : 'बढ़ाती है'}।`,
        ];
      }
    } else {
      if (isSevere) {
        pool = [
          `${safeScene} ke andar achanak ek bhaari sannata chha jaata hai. ${leadFirst} bina ek inch peeche hate seedhe posture mein ${vHingAtm.keeps === 'rakhta hai' ? 'khada rehta hai' : 'khadi rehti hai'}—aankhon mein gussa aur aawaz mein saaf chetaavani liye.`,
          `Aas-paas ki saari halchal pal bhar ke liye thamb si jaati hai. ${lead.name} apne chehre ke bhaav bilkul pathar jaise sakht ${vHingAtm.keeps} aur bina narmi dikhaye baat seedhi ${vHingAtm.keeps}.`,
          `Hawa mein ek sakht khichav utar aata hai, jaise ab baat sirf behas se kahin aage nikal chuki ho. ${leadFirst} peeche hatne ke bajaye wahi ruk kar seedha nazar milaye ${vHingAtm.keeps}.`,
        ];
      } else if (hasHighObsession) {
        pool = [
          `${safeScene} ki halki roshni mein aas-paas ki jagah aur bhi tang lagne lagti hai. ${leadFirst} ek second bhi nazar hataye bina har chhoti movement par gaur ${vHingAtm.keeps}, jaise abhi yahan se nikalne ka koi rasta na chhodna chahe.`,
          `Kamre ke sannate mein ek ajeeb sa tension tairta rehta hai, bas bahar se aati halki aawaz ke siva sab shant hai. ${lead.name} bina jaldbaazi dikhaye ek kadam aur aage ${vHingAtm.steps} aur aawaz bilkul dheemi kar ${vHingAtm.keeps}.`,
          `Har parchhai ${safeScene} ki deewaron par thodi aur lambi lagti hai. ${leadFirst} apni jagah se bina hile, bilkul shant aur chubhne wali nazar se har pal ka hisaab ${vHingAtm.keeps}.`,
        ];
      } else if (hasHighRomance) {
        pool = [
          `${safeScene} ke shaant mahaul mein ek halka sa sukoon aur apnapan utar aata hai. ${leadFirst} gehri saans chhod kar thoda aaram se ${vHingAtm.keeps === 'rakhta hai' ? 'khada rehta hai' : 'khadi rehti hai'}, aawaz aur andaaz dono pehle se kaafi kareeb aur sachche lagte hue.`,
          `Bahar ka shor dheeme-dheeme peeche chhoot jaata hai aur beech ka faasla kuch kam mehsoos hota hai. ${lead.name} bina kisi jhijhak ke narm nazar se seedhe tumhe ${vHingAtm.looks} aur dheeme lehze mein baat shuru ${vHingAtm.keeps === 'rakhta hai' ? 'karta hai' : 'karti hai'}.`,
          `Shaam ki halki roshni mein pal thoda thehar sa jaata hai, bina kisi bhaag-daud ke. ${leadFirst} thoda ${vHingAtm.leans} aur narm bhaav ke saath bilkul saaf andaaz mein aage ${vHingAtm.steps}.`,
        ];
      } else {
        pool = [
          `${safeScene} ke shaant mahaul mein kuch pal ke liye halki si chuppi chhayi rehti hai, jahan aas-paas ki chhoti-chhoti aawazein bhi saaf sunayi deti hain. ${leadFirst} bolne se pehle thoda ${vHingAtm.pauses} aur apne andaaz ko bilkul seedha ${vHingAtm.keeps}.`,
          `Kamre ki roshni aur beech ka sannata is baat ko aur gehra bana deta hai. ${lead.name} bina baat ghumaye apna dhyaan poori tarah saamne ${vHingAtm.keeps} aur sadi hui aawaz mein jawab dene ke liye aage ${vHingAtm.steps}.`,
          `Thodi der ke liye aas-paas ka shor bilkul peeche chhoot jaata hai. ${leadFirst} apne lafzon ko soch-samajh kar tole hue seedha tumhari aankhon mein ${vHingAtm.looks}.`,
        ];
      }
    }

    let picked = '';
    for (let offset = 0; offset < pool.length; offset += 1) {
      const candidate = pool[(seedIndex + recentStoryCount + offset) % pool.length];
      if (candidate && !hasStrongOverlap(candidate, usedTexts)) {
        picked = candidate;
        break;
      }
    }
    if (!picked) {
      picked = pool[(seedIndex + recentStoryCount) % pool.length] || '';
    }
    return picked ? `${cleanBase}\n\n${picked}` : cleanBase;
  };

  const beats: StoryBeat[] = [
    { type: 'narration', text: enrichNarrationParagraphs(selected.narration) },
    { type: 'dialogue', speakerName: lead.name, text: formatBeatText(selected.dialogue) },
  ];

  if (
    !isYoursCompanion &&
    second &&
    selected.secondDialogue &&
    second.name.toLowerCase() !== lead.name.toLowerCase()
  ) {
    beats.push({ type: 'dialogue', speakerName: second.name, text: formatBeatText(selected.secondDialogue) });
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
    hasHighObsession,
    isProfane,
    isRejection: isRejectionTurn,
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
  const trustMeter = meters.find((m) => /(trust|bharosa|yakeen|faith)/i.test(`${m.id} ${m.label || ''}`));
  const loveMeter = meters.find((m) => /(love|affection|romance|bond|crush|closeness)/i.test(`${m.id} ${m.label || ''}`));
  const hateMeter = meters.find((m) => /(hate|fear|jealous|tension|anger|doubt|resent)/i.test(`${m.id} ${m.label || ''}`));
  const obsessionMeter = meters.find((m) => /(obsession|possessive|fixation)/i.test(`${m.id} ${m.label || ''}`));
  const dangerMeter = meters.find((m) => /(danger|threat|risk)/i.test(`${m.id} ${m.label || ''}`));
  const positiveMeter = meters.find(
    (m) =>
      !/(hate|fear|jealous|tension|anger|doubt|danger|obsession|threat|risk|relief|secrecy|secret|reputation|suspicion|mystery|drama)/i.test(
        `${m.id} ${m.label || ''}`
      )
  );

  const hateVal = hateMeter?.value ?? 0;
  const loveVal = loveMeter?.value ?? 0;
  const trustVal = trustMeter?.value ?? positiveMeter?.value ?? 40;
  const hasHighRomance =
    hateVal <= 35 &&
    ((loveVal >= 60 && trustVal >= 35) ||
      (Boolean(params.story.isYoursCompanion) && (positiveMeter?.value ?? 0) >= 60));
  const isThrillerGenre = /(thriller|obsess|stalk|dark|crime|psychological|suspense)/i.test(
    `${params.story.title || ''} ${params.story.primaryCategory || ''} ${(params.story.tags || []).join(' ')}`
  );
  const hasHighObsession = (obsessionMeter?.value ?? 0) >= 60 || (dangerMeter?.value ?? 0) >= 60 || (isThrillerGenre && !hasHighRomance);
  const sceneIdx = (params.sceneIndex || 0) + (params.recentMessages?.length || 0);

  if (params.language === 'hindi') {
    const sets = hasHighObsession
      ? [
          [
            `तुम मेरा पीछा क्यों कर ${isMaleLead ? 'रहे' : 'रही'} हो, ${lead}?`,
            `साफ़ बताओ, तुम मुझसे क्या ${isMaleLead ? 'चाहते' : 'चाहती'} हो?`,
            `यहाँ मेरे इतने क़रीब मत आओ, सीधा बोलो क्या बात है`,
          ],
          [
            `मुझे डराने की कोशिश मत करो, जो कहना है अभी कहो`,
            `तुम्हारे इरादे क्या हैं, सच-सच बताओ`,
            `अभी के अभी यहाँ से चले जाओ`,
          ],
        ]
      : hasHighRomance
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
    const sets = hasHighObsession
      ? [
          [
            `Why are you following me, ${lead}?`,
            `Tell me straight—what do you want from me?`,
            `Don't come any closer, just say what you're hiding`,
          ],
          [
            `Stop playing games and tell me the truth`,
            `How did you even know I'd be here right now?`,
            `Leave me alone and back off`,
          ],
        ]
      : hasHighRomance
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
  const sets = hasHighObsession
    ? [
        [
          `Tum yahan kya kar ${isMaleLead ? 'rahe' : 'rahi'} ho, ${lead}?`,
          `Mujhse kya ${isMaleLead ? 'chahte' : 'chahti'} ho tum?`,
          `Seedha batao, tum itni ajeeb baatein kyun kar ${isMaleLead ? 'rahe' : 'rahi'} ho?`,
        ],
        [
          `Bina matlab mera peechha karna band karo, poori baat bolo`,
          `Mujh par nazar rakhna band karo`,
          `Abhi yahan se chale jao, mujhe akela chhodo`,
        ],
      ]
    : hasHighRomance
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
          `Baat ghumaao mat, seedhi baat bolo`,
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
