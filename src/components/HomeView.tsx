import React, { useCallback, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  ChevronLeft,
  ChevronRight,
  Download,
  Flame,
  Heart,
  Megaphone,
  MessageCircle,
  Search,
  Shield,
  Star,
  User as UserIcon,
} from 'lucide-react';
import { STORY_CATEGORIES } from '../data/stories';
import type { AppContentConfig, AppSettingsConfig } from '../types/appConfig';
import type { ConversationSummary, StoryCategory, StoryDefinition } from '../types/story';
import { BrandWordmark } from './BrandWordmark';
import { PortraitLightboxModal, type PortraitLightboxItem } from './PortraitLightboxModal';
import { StoryCard } from './StoryCard';
import { StoryImage } from './StoryImage';

interface HomeViewProps {
  stories: StoryDefinition[];
  yoursCompanions: StoryDefinition[];
  favoriteIds: Set<string>;
  conversations: ConversationSummary[];
  userDisplayName?: string;
  isSignedIn: boolean;
  isAdmin?: boolean;
  appSettings: AppSettingsConfig;
  appContent: AppContentConfig;
  isInstallable: boolean;
  onInstallApp: () => void;
  onOpenSearch: () => void;
  onOpenProfile: () => void;
  onOpenAdminDashboard?: () => void;
  onSelectStory: (story: StoryDefinition) => void;
  onResumeConversation: (story: StoryDefinition) => void;
  onToggleFavorite: (story: StoryDefinition) => void;
}

const MOOD_SHORTCUTS: { label: string; category: StoryCategory; subtitle: string; accent: string }[] = [
  { label: 'Romance', category: 'Romance', subtitle: 'Slow-burn & dil ki baatein', accent: 'from-rose-500/[0.08] to-transparent' },
  { label: 'College', category: 'College', subtitle: 'Campus, coaching & crushes', accent: 'from-amber-500/[0.08] to-transparent' },
  { label: 'Mafia', category: 'Mafia', subtitle: 'Power, danger & loyalty', accent: 'from-red-500/[0.08] to-transparent' },
  { label: 'Anime', category: 'Anime', subtitle: 'Shadow vows & neon battles', accent: 'from-sky-500/[0.08] to-transparent' },
  { label: 'Horror', category: 'Horror', subtitle: 'Midnight chills & haunted wings', accent: 'from-purple-500/[0.08] to-transparent' },
  { label: 'Fantasy', category: 'Fantasy', subtitle: 'Dragons, ranks & magic', accent: 'from-indigo-500/[0.08] to-transparent' },
  { label: 'Historical', category: 'Historical', subtitle: 'Palaces & royal intrigue', accent: 'from-yellow-500/[0.08] to-transparent' },
  { label: 'Thriller', category: 'Thriller', subtitle: 'Mystery, twists & secrets', accent: 'from-emerald-500/[0.08] to-transparent' },
];

function splitTitleWords(title: string): { lead: string; accent: string } {
  const words = title.trim().split(/\s+/);
  if (words.length <= 1) return { lead: title, accent: '' };
  return {
    lead: words.slice(0, -1).join(' '),
    accent: words[words.length - 1],
  };
}

export const HomeView: React.FC<HomeViewProps> = React.memo(({
  stories,
  yoursCompanions,
  favoriteIds,
  conversations,
  userDisplayName,
  isSignedIn,
  isAdmin = false,
  appSettings,
  appContent,
  isInstallable,
  onInstallApp,
  onOpenSearch,
  onOpenProfile,
  onOpenAdminDashboard,
  onSelectStory,
  onResumeConversation,
  onToggleFavorite,
}) => {
  const [activeCategory, setActiveCategory] = useState<StoryCategory>('For You');
  const [showAllRecommended, setShowAllRecommended] = useState(false);
  const [spotlightIndex, setSpotlightIndex] = useState<number | null>(null);
  const posterDeckRef = useRef<HTMLDivElement | null>(null);

  const handleCategoryChange = useCallback((cat: StoryCategory) => {
    setActiveCategory(cat);
    window.scrollTo({ top: 0, behavior: 'auto' });
  }, []);

  const posterDeckStories = useMemo(() => {
    const priorityIds = [
      'ajnabi_raste_alag_soch',
      'professor_secret_wife',
      'she_hates_me',
      'time_traveller_mahabharat',
      'mafia_queen',
    ];
    const seen = new Set<string>();
    const list: StoryDefinition[] = [];

    for (const pid of priorityIds) {
      const found = stories.find((s) => s.id === pid);
      if (found && !seen.has(found.id)) {
        seen.add(found.id);
        list.push(found);
      }
    }
    for (const s of stories) {
      if (list.length >= 10) break;
      if ((s.isFeatured || s.isNew || s.isTrending) && !seen.has(s.id)) {
        seen.add(s.id);
        list.push(s);
      }
    }
    for (const s of stories) {
      if (list.length >= 10) break;
      if (!seen.has(s.id)) {
        seen.add(s.id);
        list.push(s);
      }
    }
    return list;
  }, [stories]);

  const scrollPosterDeck = (direction: -1 | 1) => {
    const el = posterDeckRef.current;
    if (!el) return;
    const step = Math.max(260, Math.round(el.clientWidth * 0.72));
    el.scrollBy({ left: direction * step, behavior: 'smooth' });
  };

  const activeChatIds = useMemo(
    () => new Set(conversations.map((c) => c.storyId)),
    [conversations]
  );

  const continueReadingItems = useMemo(() => {
    const storyMap = new Map([...stories, ...yoursCompanions].map((s) => [s.id, s]));
    return conversations
      .map((conv) => ({ conv, story: storyMap.get(conv.storyId) }))
      .filter((item): item is { conv: ConversationSummary; story: StoryDefinition } => Boolean(item.story));
  }, [conversations, stories, yoursCompanions]);

  const filteredStories = useMemo(() => {
    if (activeCategory === 'For You') return stories;
    if (activeCategory === 'Top 50') {
      return [...stories]
        .sort((a, b) => {
          const rankDiff =
            (a.rank ?? Number.MAX_SAFE_INTEGER) - (b.rank ?? Number.MAX_SAFE_INTEGER);
          if (rankDiff !== 0) return rankDiff;
          return b.chatCountNumeric - a.chatCountNumeric;
        })
        .slice(0, 50);
    }
    if (activeCategory === 'New') {
      return stories.filter((s) => s.isNew || s.categories.includes('New'));
    }
    if (activeCategory === 'By Fans') {
      return stories.filter((s) => s.isByFans || s.categories.includes('By Fans'));
    }
    return stories.filter(
      (s) => s.primaryCategory === activeCategory || s.categories.includes(activeCategory)
    );
  }, [stories, activeCategory]);

  const topTenTrending = useMemo(
    () =>
      [...stories]
        .sort((a, b) => b.chatCountNumeric - a.chatCountNumeric)
        .slice(0, 10),
    [stories]
  );

  const recentlyAdded = useMemo(
    () => [...stories].filter((s) => s.isNew).reverse(),
    [stories]
  );

  const spotlightCharacters = useMemo(() => {
    const list: { character: StoryDefinition['characters'][0]; story: StoryDefinition }[] = [];
    const seenPortraits = new Set<string>();
    for (const story of stories) {
      const lead = story.characters[0];
      if (lead && !seenPortraits.has(lead.portrait)) {
        seenPortraits.add(lead.portrait);
        list.push({ character: lead, story });
      }
    }
    for (const story of stories) {
      if (list.length >= 26) break;
      const support = story.characters[2];
      if (support && !seenPortraits.has(support.portrait)) {
        seenPortraits.add(support.portrait);
        list.push({ character: support, story });
      }
    }
    return list.slice(0, 26);
  }, [stories]);

  const recommendedList = useMemo(
    () => (showAllRecommended ? stories : stories.slice(0, 15)),
    [stories, showAllRecommended]
  );

  const spotlightLightboxItems: PortraitLightboxItem[] = useMemo(
    () =>
      spotlightCharacters.map(({ character, story }) => ({
        character,
        subtitle: story.title,
        ctaLabel: `Play ${story.title}`,
        onCtaClick: () => onSelectStory(story),
      })),
    [spotlightCharacters, onSelectStory]
  );

  const announcementTone =
    appSettings.announcementType === 'warning'
      ? 'bg-amber-500/10 border-amber-500/30 text-amber-800 dark:text-amber-200'
      : appSettings.announcementType === 'success'
      ? 'bg-emerald-500/10 border-emerald-500/30 text-emerald-800 dark:text-emerald-200'
      : 'bg-sky-500/10 border-sky-500/30 text-sky-800 dark:text-sky-200';

  return (
    <div className="min-h-dvh bg-[var(--bg-canvas)] text-[var(--text-primary)] pb-28">
      {/* Sleek Glassmorphic Top Header */}
      <header className="sticky top-0 z-30 bg-[var(--bg-canvas)]/92 backdrop-blur-md border-b border-zinc-200/80 dark:border-white/[0.06] pt-safe">
        <div className="max-w-7xl mx-auto px-4 h-15 flex items-center justify-between gap-4">
          <button
            type="button"
            onClick={() => handleCategoryChange('For You')}
            className="flex items-center whitespace-nowrap shrink-0 focus:outline-none"
          >
            <BrandWordmark
              appName={appSettings.appName}
              logoUrl={appSettings.logoUrl}
              size="md"
              tone="auto"
            />
          </button>

          <div className="flex items-center gap-2 shrink-0">
            {isAdmin && onOpenAdminDashboard && (
              <button
                type="button"
                onClick={onOpenAdminDashboard}
                className="min-h-[40px] px-3.5 rounded-full bg-zinc-900 dark:bg-white/[0.08] hover:opacity-90 border border-zinc-700 dark:border-white/15 text-xs font-semibold text-white inline-flex items-center gap-1.5 transition-opacity whitespace-nowrap"
              >
                <Shield className="w-3.5 h-3.5 text-[#F43F5E]" />
                <span className="hidden sm:inline">Admin</span>
              </button>
            )}
            {isInstallable && (
              <button
                type="button"
                onClick={onInstallApp}
                className="min-h-[40px] px-3.5 rounded-full bg-[var(--app-accent)] hover:opacity-90 text-xs font-semibold text-white inline-flex items-center gap-1.5 transition-opacity whitespace-nowrap"
              >
                <Download className="w-3.5 h-3.5" />
                <span className="hidden sm:inline">Install</span>
              </button>
            )}
            <button
              type="button"
              onClick={onOpenSearch}
              aria-label="Search stories and characters"
              className="min-w-[44px] min-h-[44px] rounded-full bg-zinc-200/80 dark:bg-white/[0.07] hover:bg-zinc-300 dark:hover:bg-white/[0.14] border border-zinc-300/70 dark:border-white/[0.10] flex items-center justify-center text-zinc-700 dark:text-zinc-200 transition-colors"
            >
              <Search className="w-5 h-5" />
            </button>
            <button
              type="button"
              onClick={onOpenProfile}
              aria-label="Open profile and settings"
              className="min-w-[44px] min-h-[44px] rounded-full bg-zinc-900 dark:bg-[#191A22] border border-zinc-700/80 dark:border-white/[0.14] flex items-center justify-center text-sm font-bold text-white hover:border-rose-400/50 transition-colors"
            >
              {isSignedIn && userDisplayName ? (
                <span>{userDisplayName.charAt(0).toUpperCase()}</span>
              ) : (
                <UserIcon className="w-5 h-5 text-zinc-200" />
              )}
            </button>
          </div>
        </div>

        {/* Horizontal Category Tabs */}
        <nav
          aria-label="Story categories"
          className="max-w-7xl mx-auto px-4 flex items-center gap-6 overflow-x-auto no-scrollbar scroll-x-smooth"
        >
          {STORY_CATEGORIES.map((category) => {
            const isActive = category === activeCategory;
            return (
              <button
                key={category}
                type="button"
                onClick={() => handleCategoryChange(category)}
                className={`relative py-2.5 text-[13.5px] font-semibold whitespace-nowrap shrink-0 transition-colors ${
                  isActive
                    ? 'text-zinc-950 dark:text-white'
                    : 'text-zinc-500 dark:text-zinc-400 hover:text-zinc-900 dark:hover:text-zinc-200'
                }`}
              >
                {category}
                {isActive && (
                  <span
                    className="absolute bottom-0 left-1/2 -translate-x-1/2 w-6 h-[3px] rounded-full"
                    style={{ backgroundColor: 'var(--app-accent)' }}
                  />
                )}
              </button>
            );
          })}
        </nav>
      </header>

      <main className="max-w-7xl mx-auto px-4 pt-5 space-y-8">
        {/* Global Admin Announcement Banner */}
        {appSettings.announcementEnabled &&
          (appSettings.announcementTitle || appSettings.announcementMessage) && (
            <div className={`rounded-2xl border px-4 py-3 flex items-start gap-3 ${announcementTone}`}>
              {appSettings.announcementType === 'warning' ? (
                <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" />
              ) : appSettings.announcementType === 'success' ? (
                <CheckCircle2 className="w-4 h-4 shrink-0 mt-0.5" />
              ) : (
                <Megaphone className="w-4 h-4 shrink-0 mt-0.5" />
              )}
              <div className="min-w-0">
                {appSettings.announcementTitle && (
                  <div className="text-xs font-bold">{appSettings.announcementTitle}</div>
                )}
                {appSettings.announcementMessage && (
                  <p className="text-xs opacity-90 mt-0.5 leading-relaxed">
                    {appSettings.announcementMessage}
                  </p>
                )}
              </div>
            </div>
          )}

        {activeCategory === 'For You' ? (
          <>
            {/* Editorial Welcome Strip */}
            <section className="flex items-end justify-between gap-3 animate-view-enter">
              <div>
                <h2 className="font-display text-xl sm:text-2xl font-extrabold tracking-tight text-zinc-950 dark:text-white">
                  {isSignedIn && userDisplayName
                    ? `Welcome back, ${userDisplayName}`
                    : appContent.welcomeHeading || 'Choose Your Story World'}
                </h2>
                <p className="text-xs sm:text-sm text-zinc-600 dark:text-zinc-400 mt-0.5">
                  {stories.length} Interactive Worlds · Swipe posters left & right
                </p>
              </div>
              {posterDeckStories.length > 2 && (
                <div className="hidden sm:flex items-center gap-1.5 shrink-0">
                  <button
                    type="button"
                    onClick={() => scrollPosterDeck(-1)}
                    aria-label="Scroll featured posters left"
                    className="min-w-[38px] min-h-[38px] rounded-full bg-white dark:bg-[#171720] border border-zinc-200 dark:border-white/15 flex items-center justify-center text-zinc-800 dark:text-white hover:border-rose-400/50 transition-colors"
                  >
                    <ChevronLeft className="w-4 h-4" />
                  </button>
                  <button
                    type="button"
                    onClick={() => scrollPosterDeck(1)}
                    aria-label="Scroll featured posters right"
                    className="min-w-[38px] min-h-[38px] rounded-full bg-white dark:bg-[#171720] border border-zinc-200 dark:border-white/15 flex items-center justify-center text-zinc-800 dark:text-white hover:border-rose-400/50 transition-colors"
                  >
                    <ChevronRight className="w-4 h-4" />
                  </button>
                </div>
              )}
            </section>

            {/* Kavana-Style Compact Classic Collector Poster Carousel */}
            {posterDeckStories.length > 0 && (
              <section aria-label="Featured Story Posters" className="-mx-4 px-4">
                <div
                  ref={posterDeckRef}
                  className="flex gap-3 overflow-x-auto snap-x snap-mandatory no-scrollbar scroll-x-smooth pb-2"
                >
                  {posterDeckStories.map((story, idx) => {
                    const { lead, accent } = splitTitleWords(story.title);
                    const isFav = favoriteIds.has(story.id);
                    const hasActiveChat = activeChatIds.has(story.id);
                    const editionNo = String(idx + 1).padStart(2, '0');

                    return (
                      <article
                        key={`poster-${story.id}`}
                        className="group relative w-[46vw] max-w-[184px] sm:w-[174px] md:w-[188px] aspect-[3/4] shrink-0 snap-start rounded-[20px] p-[4px] bg-gradient-to-b from-amber-200/75 via-zinc-200/70 to-rose-200/60 dark:from-[#3A2E28] dark:via-[#16151C] dark:to-[#2B1820] border border-amber-900/20 dark:border-amber-200/20 shadow-[0_10px_24px_rgba(0,0,0,0.22)] dark:shadow-[0_14px_28px_rgba(0,0,0,0.48)]"
                      >
                        <div className="relative w-full h-full rounded-[16px] overflow-hidden bg-[#0E0F15] border border-black/15 dark:border-white/[0.14]">
                          <button
                            type="button"
                            onClick={() => onSelectStory(story)}
                            aria-label={`Open ${story.title} details`}
                            className="w-full h-full block text-left focus:outline-none focus-visible:ring-2 focus-visible:ring-[#E5233D]"
                          >
                            <StoryImage
                              src={story.coverImage}
                              alt={story.title}
                              fallbackTitle={story.title}
                              loading={idx < 4 ? 'eager' : 'lazy'}
                              className="w-full h-full object-cover object-top contrast-[1.05] saturate-[1.06] transition-transform duration-200 ease-out group-hover:scale-[1.03]"
                            />
                            <div className="absolute inset-0 bg-gradient-to-t from-[#05060A] via-[#05060A]/45 to-black/20 pointer-events-none" />
                            <div className="absolute inset-x-0 top-0 h-14 bg-gradient-to-b from-black/55 to-transparent pointer-events-none" />
                            <div className="absolute inset-1.5 rounded-[12px] border border-amber-100/15 pointer-events-none" />
                          </button>

                          <div className="absolute top-2.5 left-2.5 flex items-center gap-1 text-[10px] font-bold tracking-wider pointer-events-none">
                            <span className="font-editorial italic text-amber-200/95 drop-shadow">
                              No.{editionNo}
                            </span>
                            {story.isNew && (
                              <>
                                <span className="text-white/50" aria-hidden="true">·</span>
                                <span className="uppercase text-rose-300 drop-shadow">New</span>
                              </>
                            )}
                          </div>

                          <button
                            type="button"
                            onClick={(e) => {
                              e.stopPropagation();
                              onToggleFavorite(story);
                            }}
                            aria-label={isFav ? `Remove ${story.title} from favourites` : `Save ${story.title} to favourites`}
                            className="absolute top-1.5 right-1.5 min-w-[40px] min-h-[40px] flex items-center justify-center transition-transform duration-150 active:scale-95"
                          >
                            <span className="w-7 h-7 rounded-full bg-black/60 border border-amber-100/25 flex items-center justify-center text-white">
                              <Heart
                                className={`w-3.5 h-3.5 transition-colors duration-150 ${
                                  isFav ? 'fill-[#E5233D] text-[#E5233D]' : 'text-white/95'
                                }`}
                              />
                            </span>
                          </button>

                          <div
                            onClick={() => onSelectStory(story)}
                            className="absolute inset-x-0 bottom-0 p-2.5 pt-8 space-y-2 cursor-pointer"
                          >
                            <div className="space-y-0.5">
                              <div className="flex items-center gap-1 text-[10px] font-medium text-zinc-200/90 tabular-nums truncate">
                                <span className="text-amber-200/95 font-semibold truncate">
                                  {story.primaryCategory}
                                </span>
                                <span aria-hidden="true">·</span>
                                <span className="inline-flex items-center gap-0.5 text-amber-300 shrink-0">
                                  <Star className="w-2.5 h-2.5 fill-amber-400 text-amber-400" />
                                  {story.rating.toFixed(1)}
                                </span>
                              </div>

                              <h3 className="leading-[1.08] tracking-tight line-clamp-2 drop-shadow-[0_2px_10px_rgba(0,0,0,0.95)] text-balance">
                                <span className="font-editorial italic font-bold text-[15px] sm:text-[16px] text-white">
                                  {lead}
                                </span>
                                {accent && (
                                  <>
                                    {' '}
                                    <span className="font-display font-extrabold text-[14px] sm:text-[15px] text-[#FDA4AF]">
                                      {accent}
                                    </span>
                                  </>
                                )}
                              </h3>
                            </div>

                            <button
                              type="button"
                              onClick={(e) => {
                                e.stopPropagation();
                                onResumeConversation(story);
                              }}
                              className="w-full min-h-[40px] rounded-xl bg-[#FDFBF7] text-[#0A0A0D] hover:bg-amber-50 border border-amber-200/70 font-display text-[11.5px] font-bold inline-flex items-center justify-center gap-1.5 whitespace-nowrap shadow-lg transition-transform duration-150 active:scale-[0.98]"
                            >
                              <MessageCircle className="w-3.5 h-3.5 shrink-0 text-[#BE123C]" />
                              {hasActiveChat ? 'Continue' : 'Chat now'}
                            </button>
                          </div>
                        </div>
                      </article>
                    );
                  })}
                </div>
              </section>
            )}

            {/* Quick Moods / Vibe Discovery Cards */}
            <section className="space-y-3">
              <div className="flex items-center justify-between">
                <h2 className="font-display text-lg font-bold text-zinc-950 dark:text-white">
                  Explore by Vibe
                </h2>
                <button
                  type="button"
                  onClick={() => handleCategoryChange('New')}
                  className="text-xs font-semibold hover:opacity-80 inline-flex items-center gap-0.5"
                  style={{ color: 'var(--app-accent)' }}
                >
                  Fresh Releases <ChevronRight className="w-4 h-4" />
                </button>
              </div>
              <div className="flex gap-3 overflow-x-auto no-scrollbar scroll-x-smooth pb-1">
                {MOOD_SHORTCUTS.map((mood) => (
                  <button
                    key={mood.category}
                    type="button"
                    onClick={() => handleCategoryChange(mood.category)}
                    className={`min-w-[148px] text-left rounded-2xl bg-gradient-to-br ${mood.accent} bg-white dark:bg-[#14141C] border border-zinc-200/80 dark:border-white/[0.09] hover:border-zinc-400/60 dark:hover:border-white/25 px-4 py-3.5 shrink-0 transition-transform duration-150 active:scale-[0.98] shadow-sm dark:shadow-none`}
                  >
                    <div className="font-display text-sm font-bold text-zinc-950 dark:text-white">
                      {mood.label}
                    </div>
                    <div className="text-[11px] text-zinc-500 dark:text-zinc-400 truncate mt-0.5">
                      {mood.subtitle}
                    </div>
                  </button>
                ))}
              </div>
            </section>

            {/* Continue Reading */}
            {continueReadingItems.length > 0 && (
              <section className="space-y-3">
                <div className="flex items-center justify-between">
                  <h2 className="font-display text-lg font-bold text-zinc-950 dark:text-white">
                    Continue Reading
                  </h2>
                  <span className="text-xs text-zinc-500 dark:text-zinc-400 tabular-nums">
                    {continueReadingItems.length} active
                  </span>
                </div>
                <div className="flex gap-3 overflow-x-auto no-scrollbar scroll-x-smooth pb-1">
                  {continueReadingItems.map(({ conv, story }) => (
                    <button
                      key={conv.conversationId}
                      type="button"
                      onClick={() => onResumeConversation(story)}
                      className="flex items-center gap-3 p-2.5 pr-4 rounded-2xl bg-white dark:bg-[#14141C] hover:bg-zinc-50 dark:hover:bg-[#1B1B25] border border-zinc-200/85 dark:border-white/[0.09] hover:border-rose-400/40 shrink-0 w-[290px] sm:w-[320px] text-left transition-transform duration-150 active:scale-[0.98] shadow-sm dark:shadow-none"
                    >
                      <StoryImage
                        src={story.coverImage}
                        alt={story.title}
                        className="w-14 h-16 rounded-xl object-cover object-top shrink-0"
                      />
                      <div className="min-w-0 flex-1 space-y-0.5">
                        <div className="font-display text-sm font-semibold text-zinc-950 dark:text-white truncate">
                          {story.title}
                        </div>
                        <div className="text-[11px] font-medium truncate" style={{ color: 'var(--app-accent)' }}>
                          {conv.lastSpeaker || story.primaryCategory}
                        </div>
                        <p className="text-xs text-zinc-500 dark:text-zinc-400 line-clamp-1">
                          {conv.lastMessage}
                        </p>
                      </div>
                      <ChevronRight className="w-4 h-4 text-zinc-400 shrink-0" />
                    </button>
                  ))}
                </div>
              </section>
            )}

            {/* Newly Added Stories */}
            {recentlyAdded.length > 0 && (
              <section className="space-y-3.5 cv-section">
                <div className="flex items-center justify-between">
                  <div className="flex items-center gap-2">
                    <Flame className="w-4 h-4 text-[#E5233D]" />
                    <h2 className="font-display text-lg sm:text-xl font-bold text-zinc-950 dark:text-white">
                      Fresh Releases
                    </h2>
                  </div>
                <button
                  type="button"
                  onClick={() => handleCategoryChange('New')}
                  className="text-xs font-semibold hover:opacity-80 inline-flex items-center gap-0.5 transition-opacity"
                  style={{ color: 'var(--app-accent)' }}
                >
                  See All <ChevronRight className="w-4 h-4" />
                </button>
              </div>
              <div className="flex gap-3.5 overflow-x-auto no-scrollbar scroll-x-smooth pb-2">
                {recentlyAdded.slice(0, 14).map((story) => (
                  <div key={`fresh-${story.id}`} className="w-[156px] sm:w-[178px] shrink-0">
                    <StoryCard
                      story={story}
                      isFavorite={favoriteIds.has(story.id)}
                      onSelect={onSelectStory}
                      onToggleFavorite={onToggleFavorite}
                    />
                  </div>
                ))}
              </div>
            </section>
            )}

            {/* Spotlight Characters Carousel */}
            <section className="space-y-3.5 cv-section">
              <div className="flex items-center justify-between">
                <h2 className="font-display text-lg sm:text-xl font-bold text-zinc-950 dark:text-white">
                  Spotlight Characters
                </h2>
                <span className="text-xs text-zinc-500 dark:text-zinc-400 font-medium">
                  Tap portrait to view
                </span>
              </div>
              <div className="flex gap-4 overflow-x-auto no-scrollbar scroll-x-smooth pb-2">
                {spotlightCharacters.map(({ character, story }, idx) => (
                  <button
                    key={`${story.id}-${character.id}`}
                    type="button"
                    onClick={() => setSpotlightIndex(idx)}
                    className="flex flex-col items-center w-24 shrink-0 text-center group space-y-2"
                  >
                    <div className="w-20 h-20 rounded-full p-[1.5px] bg-gradient-to-br from-rose-400/50 via-white/25 to-white/10 group-hover:scale-105 transition-transform duration-150 shadow-md">
                      <StoryImage
                        src={character.portrait}
                        alt={character.name}
                        className="w-full h-full rounded-full object-cover object-top bg-[#141419]"
                      />
                    </div>
                    <div className="w-full">
                      <div className="text-xs font-semibold text-zinc-950 dark:text-white truncate">
                        {character.name}
                      </div>
                      <div className="text-[11px] text-zinc-500 truncate">{story.title}</div>
                    </div>
                  </button>
                ))}
              </div>
            </section>

            {/* Top 10 Ranked Row */}
            <section className="space-y-3.5 cv-section">
              <div className="flex items-center justify-between">
                <h2 className="font-display text-lg sm:text-xl font-bold text-zinc-950 dark:text-white">
                  Top 10 Charts
                </h2>
                <button
                  type="button"
                  onClick={() => handleCategoryChange('Top 50')}
                  className="text-xs font-semibold hover:opacity-80 inline-flex items-center gap-0.5 transition-opacity"
                  style={{ color: 'var(--app-accent)' }}
                >
                  Top 50 <ChevronRight className="w-4 h-4" />
                </button>
              </div>
              <div className="flex gap-3.5 overflow-x-auto no-scrollbar scroll-x-smooth pb-2">
                {topTenTrending.map((story, idx) => (
                  <div key={`top10-${story.id}`} className="w-[156px] sm:w-[178px] shrink-0">
                    <StoryCard
                      story={story}
                      isFavorite={favoriteIds.has(story.id)}
                      onSelect={onSelectStory}
                      onToggleFavorite={onToggleFavorite}
                      rankNumber={idx + 1}
                    />
                  </div>
                ))}
              </div>
            </section>

            {/* Recommended / Complete Interactive Library Grid */}
            <section className="space-y-4 cv-section">
              <div className="flex items-center justify-between">
                <h2 className="font-display text-lg sm:text-xl font-bold text-zinc-950 dark:text-white">
                  {appContent.homeFeaturedTitle || 'All Interactive Stories'}
                </h2>
                <button
                  type="button"
                  onClick={() => setShowAllRecommended((p) => !p)}
                  className="text-xs font-semibold hover:opacity-80 inline-flex items-center gap-0.5 transition-opacity"
                  style={{ color: 'var(--app-accent)' }}
                >
                  {showAllRecommended ? 'Show Less' : `View All (${stories.length})`}
                </button>
              </div>
              <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-5 gap-4">
                {recommendedList.map((story) => (
                  <StoryCard
                    key={story.id}
                    story={story}
                    isFavorite={favoriteIds.has(story.id)}
                    onSelect={onSelectStory}
                    onToggleFavorite={onToggleFavorite}
                  />
                ))}
              </div>
              {!showAllRecommended && stories.length > 15 && (
                <div className="pt-2 flex justify-center">
                  <button
                    type="button"
                    onClick={() => setShowAllRecommended(true)}
                    className="min-h-[44px] px-7 rounded-full bg-zinc-900 dark:bg-white/[0.08] hover:opacity-90 border border-zinc-700 dark:border-white/[0.14] text-xs font-bold text-white transition-transform duration-150 active:scale-95"
                  >
                    Load All {stories.length} Stories
                  </button>
                </div>
              )}
            </section>

            {appContent.footerNote && (
              <footer className="pt-2 pb-4 text-center text-xs text-zinc-500">
                {appContent.footerNote}
              </footer>
            )}
          </>
        ) : (
          <section className="space-y-4 animate-view-enter">
            <div className="flex items-center justify-between">
              <h1 className="font-display text-xl font-bold text-zinc-950 dark:text-white">
                {activeCategory === 'Top 50' ? 'Top 50 Stories' : activeCategory}
              </h1>
              <span className="text-xs text-zinc-500 dark:text-zinc-400 tabular-nums">
                {filteredStories.length} {filteredStories.length === 1 ? 'story' : 'stories'}
              </span>
            </div>

            {filteredStories.length === 0 ? (
              <div className="rounded-2xl bg-white dark:bg-[#141419] border border-zinc-200 dark:border-white/[0.09] p-8 text-center space-y-3">
                <p className="text-sm text-zinc-600 dark:text-zinc-300">
                  No stories in {activeCategory} yet. Explore all stories or try another category.
                </p>
                <button
                  type="button"
                  onClick={() => handleCategoryChange('For You')}
                  className="px-5 py-2.5 rounded-full bg-[var(--app-accent)] text-xs font-semibold text-white"
                >
                  Back to For You
                </button>
              </div>
            ) : (
              <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-5 gap-4">
                {filteredStories.map((story, idx) => (
                  <StoryCard
                    key={story.id}
                    story={story}
                    isFavorite={favoriteIds.has(story.id)}
                    onSelect={onSelectStory}
                    onToggleFavorite={onToggleFavorite}
                    rankNumber={activeCategory === 'Top 50' ? idx + 1 : undefined}
                  />
                ))}
              </div>
            )}
          </section>
        )}
      </main>

      <PortraitLightboxModal
        items={spotlightLightboxItems}
        activeIndex={spotlightIndex}
        onClose={() => setSpotlightIndex(null)}
        onChangeIndex={(idx) => setSpotlightIndex(idx)}
      />
    </div>
  );
});
