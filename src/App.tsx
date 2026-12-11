import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Mail, Moon, Sun } from 'lucide-react';
import { AiAnswerCard } from './components/AiAnswerCard';
import { AnimatedMatoreLogo } from './components/AnimatedMatoreLogo';
import { AppLauncherMenu } from './components/AppLauncherMenu';
import { ErrorBoundary } from './components/ErrorBoundary';
import { ImageResultsGrid } from './components/ImageResultsGrid';
import { MatoreAuthModal } from './components/MatoreAuthModal';
import { MtailApp } from './components/MtailApp';
import { PageReaderModal } from './components/PageReaderModal';
import { SearchBar } from './components/SearchBar';
import { SearchResultItem } from './components/SearchResultItem';
import { WebBrowserView } from './components/WebBrowserView';
import { WebmasterConsole } from './components/WebmasterConsole';
import { FirebaseProvider, useFirebase } from './context/FirebaseContext';
import {
  MatoreAccountProvider,
  useMatoreAccount,
} from './context/MatoreAccountContext';
import {
  fetchDataSavingAiAnswer,
  isAiSearchPaused,
  setAiSearchPaused,
  type AiSearchAnswer,
} from './services/aiSearchService';
import { edgeEngine, type SearchFilterTab } from './services/edgeEngine';
import {
  executeHybridSearch,
  resolveDirectWebsiteEntry,
  type ImageSearchResult,
  type UnifiedSearchResult,
} from './services/searchService';
import { shouldTriggerAiSearch } from './utils/aiIntent';

type AppView = 'home' | 'results' | 'console' | 'mail' | 'browser';

const THEME_STORAGE_KEY = 'matore_theme';

function getInitialTheme(): 'light' | 'dark' {
  try {
    const saved = localStorage.getItem(THEME_STORAGE_KEY);
    if (saved === 'dark' || saved === 'light') return saved;
    if (
      typeof window !== 'undefined' &&
      window.matchMedia('(prefers-color-scheme: dark)').matches
    ) {
      return 'dark';
    }
  } catch {
    // Ignore storage read errors
  }
  return 'light';
}

function MatoreSearchApp() {
  const { user: googleUser } = useFirebase();
  const { matoreAccount, unreadInboxCount } = useMatoreAccount();

  const [theme, setTheme] = useState<'light' | 'dark'>(getInitialTheme);
  const [view, setView] = useState<AppView>('home');
  const [inputValue, setInputValue] = useState('');
  const [activeQuery, setActiveQuery] = useState('');
  const [activeTab, setActiveTab] = useState<SearchFilterTab>('all');

  const [results, setResults] = useState<UnifiedSearchResult[]>([]);
  const [images, setImages] = useState<ImageSearchResult[]>([]);
  const [searching, setSearching] = useState(false);
  const [elapsedSec, setElapsedSec] = useState('0.01');
  const [searchError, setSearchError] = useState<string | null>(null);
  const [selectedResult, setSelectedResult] =
    useState<UnifiedSearchResult | null>(null);
  const [browserUrl, setBrowserUrl] = useState('');

  const [authModalOpen, setAuthModalOpen] = useState(false);
  const [authModalMode, setAuthModalMode] = useState<'signin' | 'signup'>(
    'signin'
  );

  const [aiPaused, setAiPaused] = useState<boolean>(isAiSearchPaused);
  const [aiLoading, setAiLoading] = useState(false);
  const [aiAnswer, setAiAnswer] = useState<AiSearchAnswer | null>(null);
  const [aiError, setAiError] = useState<string | null>(null);

  const abortControllerRef = useRef<AbortController | null>(null);
  const requestSeqRef = useRef(0);

  useEffect(() => {
    const root = document.documentElement;
    if (theme === 'dark') {
      root.classList.add('dark');
    } else {
      root.classList.remove('dark');
    }
    try {
      localStorage.setItem(THEME_STORAGE_KEY, theme);
    } catch {
      // Ignore storage write errors
    }
  }, [theme]);

  const toggleTheme = useCallback(() => {
    setTheme((prev) => (prev === 'dark' ? 'light' : 'dark'));
  }, []);

  const openAuthModal = useCallback((mode: 'signin' | 'signup') => {
    setAuthModalMode(mode);
    setAuthModalOpen(true);
  }, []);

  const openBrowser = useCallback((targetUrl: string) => {
    const trimmed = targetUrl.trim();
    if (!trimmed.startsWith('/hosted/') && !/^https?:\/\//i.test(trimmed)) {
      return;
    }
    abortControllerRef.current?.abort();
    setSearching(false);
    setSelectedResult(null);
    setBrowserUrl(trimmed);
    setView('browser');
    window.history.pushState(
      {},
      '',
      `/?view=browser&url=${encodeURIComponent(trimmed)}`
    );
  }, []);

  const runSearch = useCallback(
    async (
      rawQuery: string,
      tab: SearchFilterTab,
      options?: { pushUrl?: boolean; allowDirectNavigation?: boolean }
    ) => {
      const trimmed = rawQuery.trim();

      if (!trimmed && tab !== 'con') {
        setView('home');
        setActiveQuery('');
        setActiveTab(tab);
        setSelectedResult(null);
        setResults([]);
        setImages([]);
        setAiLoading(false);
        setAiAnswer(null);
        setAiError(null);
        if (options?.pushUrl !== false) {
          window.history.pushState({}, '', '/');
        }
        return;
      }

      if (trimmed) {
        edgeEngine.recordSearchHistory(trimmed);
      }

      abortControllerRef.current?.abort();
      const controller = new AbortController();
      abortControllerRef.current = controller;
      const reqId = ++requestSeqRef.current;

      let directModalResult: UnifiedSearchResult | null = null;
      if (options?.allowDirectNavigation && trimmed && tab !== 'images') {
        setSearching(true);
        setSearchError(null);
        try {
          const directResolution = await resolveDirectWebsiteEntry(
            trimmed,
            controller.signal
          );
          if (reqId !== requestSeqRef.current) return;
          if (directResolution?.action === 'navigate') {
            let opened: Window | null = null;
            try {
              opened = window.open(
                directResolution.url,
                '_blank',
                'noopener,noreferrer'
              );
            } catch {
              opened = null;
            }
            if (!opened && directResolution.url.startsWith('/hosted/')) {
              window.location.assign(directResolution.url);
              return;
            }
          }
          if (directResolution?.action === 'open_modal') {
            directModalResult = directResolution.result;
          }
        } catch (err) {
          if ((err as Error)?.name === 'AbortError') return;
        }
      }

      setView('results');
      setInputValue(trimmed);
      setActiveQuery(trimmed);
      setActiveTab(tab);
      setSearchError(null);

      if (options?.pushUrl !== false) {
        const params = new URLSearchParams();
        if (trimmed) params.set('q', trimmed);
        if (tab !== 'all') params.set('tab', tab);
        const qs = params.toString();
        window.history.pushState({}, '', qs ? `/?${qs}` : '/');
      }

      setSearching(true);
      setResults(directModalResult ? [directModalResult] : []);
      setImages([]);
      setAiAnswer(null);
      setAiError(null);
      if (directModalResult) {
        setSelectedResult(directModalResult);
      }

      if (!isAiSearchPaused() && shouldTriggerAiSearch(trimmed, tab)) {
        setAiLoading(true);
        void fetchDataSavingAiAnswer(trimmed, tab, controller.signal)
          .then((ans) => {
            if (reqId === requestSeqRef.current) {
              setAiAnswer(ans);
            }
          })
          .catch((err) => {
            if ((err as Error)?.name === 'AbortError') return;
            if (reqId === requestSeqRef.current) {
              setAiError(
                err instanceof Error ? err.message : 'Unable to load AI answer.'
              );
            }
          })
          .finally(() => {
            if (reqId === requestSeqRef.current) {
              setAiLoading(false);
            }
          });
      } else {
        setAiLoading(false);
      }

      try {
        const response = await executeHybridSearch(trimmed, tab, {
          signal: controller.signal,
          onLocalReady: (localMatches) => {
            if (reqId === requestSeqRef.current) {
              setResults(localMatches);
            }
          },
        });

        if (reqId !== requestSeqRef.current) return;
        setResults(response.results);
        setImages(response.images);
        setElapsedSec((response.elapsedMs / 1000).toFixed(2));
      } catch (err) {
        if ((err as Error)?.name === 'AbortError') return;
        if (reqId !== requestSeqRef.current) return;
        setSearchError(
          'Live lookup encountered a temporary interruption. Local indexed results remain available.'
        );
      } finally {
        if (reqId === requestSeqRef.current) {
          setSearching(false);
        }
      }
    },
    [openBrowser]
  );

  useEffect(() => {
    const syncFromUrl = () => {
      const params = new URLSearchParams(window.location.search);
      const q = params.get('q') || '';
      const tabParam = params.get('tab');
      const tab: SearchFilterTab =
        tabParam === 'web' || tabParam === 'con' || tabParam === 'images'
          ? tabParam
          : 'all';
      const urlView = params.get('view');

      if (urlView === 'console') {
        setView('console');
        return;
      }
      if (urlView === 'mail') {
        setView('mail');
        return;
      }
      if (urlView === 'browser') {
        const rawTarget = params.get('url') || '';
        if (
          rawTarget.startsWith('/hosted/') ||
          /^https?:\/\//i.test(rawTarget)
        ) {
          setBrowserUrl(rawTarget);
          setView('browser');
          return;
        }
      }

      if (q.trim() || tab === 'con') {
        setActiveTab(tab);
        void runSearch(q, tab, { pushUrl: false });
      } else {
        setView('home');
        setInputValue('');
        setActiveQuery('');
        setActiveTab(tab);
        setResults([]);
        setImages([]);
      }
    };

    syncFromUrl();
    window.addEventListener('popstate', syncFromUrl);
    return () => window.removeEventListener('popstate', syncFromUrl);
  }, [runSearch]);

  const navigateHome = useCallback(() => {
    abortControllerRef.current?.abort();
    setView('home');
    setInputValue('');
    setActiveQuery('');
    setActiveTab('all');
    setSelectedResult(null);
    setBrowserUrl('');
    setResults([]);
    setImages([]);
    setSearchError(null);
    setAiLoading(false);
    setAiAnswer(null);
    setAiError(null);
    window.history.pushState({}, '', '/');
  }, []);

  const toggleAiPaused = useCallback(() => {
    const nextPaused = !aiPaused;
    setAiPaused(nextPaused);
    setAiSearchPaused(nextPaused);

    if (nextPaused) {
      setAiLoading(false);
      setAiAnswer(null);
      setAiError(null);
      return;
    }

    if (
      view === 'results' &&
      activeQuery.trim() &&
      shouldTriggerAiSearch(activeQuery, activeTab)
    ) {
      const reqId = requestSeqRef.current;
      const signal = abortControllerRef.current?.signal;
      setAiLoading(true);
      setAiError(null);
      void fetchDataSavingAiAnswer(activeQuery, activeTab, signal)
        .then((ans) => {
          if (reqId === requestSeqRef.current) {
            setAiAnswer(ans);
          }
        })
        .catch((err) => {
          if ((err as Error)?.name === 'AbortError') return;
          if (reqId === requestSeqRef.current) {
            setAiError(
              err instanceof Error ? err.message : 'Unable to load AI answer.'
            );
          }
        })
        .finally(() => {
          if (reqId === requestSeqRef.current) {
            setAiLoading(false);
          }
        });
    }
  }, [aiPaused, view, activeQuery, activeTab]);

  const openWebmasterConsole = useCallback(() => {
    abortControllerRef.current?.abort();
    setSelectedResult(null);
    setBrowserUrl('');
    setView('console');
    window.history.pushState({}, '', '/?view=console');
  }, []);

  const openMtail = useCallback(() => {
    abortControllerRef.current?.abort();
    setSelectedResult(null);
    setBrowserUrl('');
    setView('mail');
    window.history.pushState({}, '', '/?view=mail');
  }, []);

  const browseConSites = useCallback(() => {
    void runSearch('', 'con');
  }, [runSearch]);

  const browseImages = useCallback(() => {
    if (inputValue.trim() || activeQuery.trim()) {
      void runSearch(inputValue || activeQuery, 'images');
    } else {
      setActiveTab('images');
      setView('home');
    }
  }, [inputValue, activeQuery, runSearch]);

  const handleTabChange = (nextTab: SearchFilterTab) => {
    setActiveTab(nextTab);
    if (view === 'results') {
      void runSearch(activeQuery || inputValue, nextTab);
    } else if (nextTab === 'con' && !inputValue.trim()) {
      void runSearch('', 'con');
    }
  };

  const activeUserLabel =
    matoreAccount?.fullName ||
    googleUser?.displayName ||
    matoreAccount?.mtailEmail ||
    googleUser?.email ||
    null;

  const activeUserInitial = activeUserLabel
    ? activeUserLabel.charAt(0).toUpperCase()
    : 'M';

  const resultCount = activeTab === 'images' ? images.length : results.length;

  return (
    <>
      {view === 'console' ? (
        <WebmasterConsole
          onBackToSearch={navigateHome}
          onTestSearch={(domainQuery) => {
            void runSearch(domainQuery, 'all');
          }}
          onOpenAuthModal={openAuthModal}
        />
      ) : view === 'mail' ? (
        <MtailApp
          onBackToSearch={navigateHome}
          onOpenAuthModal={openAuthModal}
        />
      ) : view === 'browser' && browserUrl ? (
        <WebBrowserView
          url={browserUrl}
          onBackToSearch={() => {
            if (activeQuery.trim()) {
              void runSearch(activeQuery, activeTab);
            } else {
              navigateHome();
            }
          }}
          onNavigateQueryOrUrl={(input) => {
            void runSearch(input, 'all', { allowDirectNavigation: true });
          }}
          onUrlChange={(nextUrl) => {
            setBrowserUrl(nextUrl);
            window.history.replaceState(
              {},
              '',
              `/?view=browser&url=${encodeURIComponent(nextUrl)}`
            );
          }}
        />
      ) : (
        <div className="min-h-screen flex flex-col bg-white dark:bg-[#0B0D11] text-zinc-900 dark:text-zinc-100 transition-colors duration-150">
          {view === 'home' ? (
            <>
              <header className="w-full px-5 sm:px-8 py-4 flex items-center justify-end gap-2">
                <button
                  type="button"
                  onClick={openMtail}
                  className="inline-flex items-center gap-1.5 px-3 py-2 rounded-full text-xs font-medium text-zinc-600 dark:text-zinc-300 hover:bg-zinc-100 dark:hover:bg-zinc-800/80 transition-colors whitespace-nowrap shrink-0"
                >
                  <Mail className="w-4 h-4" />
                  <span>Mtail</span>
                  {unreadInboxCount > 0 && (
                    <span className="tabular-nums text-blue-600 dark:text-blue-400 font-semibold">
                      ({unreadInboxCount})
                    </span>
                  )}
                </button>

                <button
                  type="button"
                  onClick={toggleTheme}
                  aria-label={
                    theme === 'dark'
                      ? 'Switch to light mode'
                      : 'Switch to dark mode'
                  }
                  className="inline-flex items-center justify-center w-10 h-10 rounded-full text-zinc-600 dark:text-zinc-300 hover:bg-zinc-100 dark:hover:bg-zinc-800/80 transition-colors"
                >
                  {theme === 'dark' ? (
                    <Sun className="w-[18px] h-[18px]" />
                  ) : (
                    <Moon className="w-[18px] h-[18px]" />
                  )}
                </button>

                <AppLauncherMenu
                  theme={theme}
                  onToggleTheme={toggleTheme}
                  onNavigateHome={navigateHome}
                  onBrowseConSites={browseConSites}
                  onBrowseImages={browseImages}
                  onOpenMtail={openMtail}
                  onOpenWebmasterConsole={openWebmasterConsole}
                />

                {activeUserLabel ? (
                  <button
                    type="button"
                    onClick={matoreAccount ? openMtail : openWebmasterConsole}
                    title={
                      matoreAccount?.mtailEmail ||
                      googleUser?.email ||
                      'Matore Account'
                    }
                    className="ml-1 inline-flex items-center gap-2 px-3 py-1.5 rounded-full border border-zinc-200 dark:border-zinc-800 hover:bg-zinc-100 dark:hover:bg-zinc-800/70 text-xs font-medium text-zinc-700 dark:text-zinc-200 transition-colors whitespace-nowrap shrink-0"
                  >
                    <span className="w-5 h-5 rounded-full bg-blue-600 text-white inline-flex items-center justify-center text-[11px] font-semibold">
                      {activeUserInitial}
                    </span>
                    <span className="hidden sm:inline max-w-[140px] truncate">
                      {matoreAccount?.mtailEmail || activeUserLabel}
                    </span>
                  </button>
                ) : (
                  <button
                    type="button"
                    onClick={() => openAuthModal('signin')}
                    className="ml-1 px-4 py-2 rounded-full bg-zinc-900 dark:bg-zinc-100 text-white dark:text-zinc-900 text-xs font-semibold hover:opacity-90 transition-opacity whitespace-nowrap shrink-0"
                  >
                    Sign in
                  </button>
                )}
              </header>

              <main className="flex-1 flex flex-col items-center justify-center px-4 sm:px-6 pb-20">
                <div className="w-full max-w-[640px] flex flex-col items-center">
                  <AnimatedMatoreLogo />

                  <SearchBar
                    value={inputValue}
                    onChange={setInputValue}
                    onSubmit={(q) =>
                      void runSearch(q, activeTab, {
                        allowDirectNavigation: true,
                      })
                    }
                    autoFocus
                  />

                  <div
                    role="tablist"
                    aria-label="Search scope"
                    className="mt-5 flex items-center gap-1 p-1 rounded-xl bg-zinc-100 dark:bg-zinc-900 border border-zinc-200/70 dark:border-zinc-800"
                  >
                    {(
                      [
                        { id: 'all', label: 'All' },
                        { id: 'images', label: 'Images' },
                        { id: 'web', label: 'Web' },
                        { id: 'con', label: '.con Sites' },
                      ] as const
                    ).map((tab) => {
                      const selected = activeTab === tab.id;
                      return (
                        <button
                          key={tab.id}
                          type="button"
                          role="tab"
                          aria-selected={selected}
                          onClick={() => handleTabChange(tab.id)}
                          className={`px-4 py-1.5 text-xs font-medium rounded-lg transition-colors whitespace-nowrap shrink-0 ${
                            selected
                              ? 'bg-white dark:bg-zinc-800 text-zinc-900 dark:text-zinc-100 shadow-xs'
                              : 'text-zinc-600 dark:text-zinc-400 hover:text-zinc-900 dark:hover:text-zinc-200'
                          }`}
                        >
                          {tab.label}
                        </button>
                      );
                    })}
                  </div>

                  <div className="mt-8 flex flex-wrap items-center justify-center gap-x-4 gap-y-2 text-xs text-zinc-500 dark:text-zinc-400">
                    <span>Try:</span>
                    {[
                      'aurora.con',
                      'app.kesug.com',
                      'Quantum computing',
                      'Why is the sky blue?',
                    ].map((sample) => (
                      <button
                        key={sample}
                        type="button"
                        onClick={() => void runSearch(sample, 'all')}
                        className="hover:text-zinc-900 dark:hover:text-zinc-100 underline underline-offset-4 decoration-zinc-300 dark:decoration-zinc-700 transition-colors"
                      >
                        {sample}
                      </button>
                    ))}
                    <button
                      type="button"
                      onClick={() => void runSearch('Himalayas', 'images')}
                      className="hover:text-zinc-900 dark:hover:text-zinc-100 underline underline-offset-4 decoration-zinc-300 dark:decoration-zinc-700 transition-colors"
                    >
                      Himalayas Photos
                    </button>
                  </div>
                </div>
              </main>

              <footer className="w-full px-6 py-4 flex flex-wrap items-center justify-between gap-4 text-xs text-zinc-400 dark:text-zinc-500 border-t border-zinc-100 dark:border-zinc-900">
                <span>Matore Search</span>
                <div className="flex items-center gap-5">
                  <button
                    type="button"
                    onClick={() => openAuthModal('signup')}
                    className="hover:text-zinc-700 dark:hover:text-zinc-300 transition-colors"
                  >
                    Create Matore Account
                  </button>
                  <button
                    type="button"
                    onClick={openMtail}
                    className="hover:text-zinc-700 dark:hover:text-zinc-300 transition-colors"
                  >
                    Mtail Mail
                  </button>
                  <button
                    type="button"
                    onClick={openWebmasterConsole}
                    className="hover:text-zinc-700 dark:hover:text-zinc-300 transition-colors"
                  >
                    Webmaster Console
                  </button>
                </div>
              </footer>
            </>
          ) : (
            <>
              <header className="sticky top-0 z-30 bg-white/95 dark:bg-[#0B0D11]/95 backdrop-blur-md border-b border-zinc-200 dark:border-zinc-800">
                <div className="max-w-6xl mx-auto px-4 sm:px-6 pt-3.5 pb-0">
                  <div className="flex items-center gap-3 sm:gap-6">
                    <button
                      type="button"
                      onClick={navigateHome}
                      aria-label="Return to Matore Search home"
                      className="font-display text-2xl font-bold tracking-[-0.04em] text-zinc-900 dark:text-zinc-50 shrink-0 whitespace-nowrap inline-flex items-baseline"
                    >
                      <span>Matore</span>
                      <span
                        aria-hidden="true"
                        className="inline-block w-2 h-2 ml-0.5 rounded-[1.5px] bg-blue-600 dark:bg-blue-400"
                      />
                    </button>

                    <div className="flex-1 max-w-[640px]">
                      <SearchBar
                        value={inputValue}
                        onChange={setInputValue}
                        onSubmit={(q) =>
                          void runSearch(q, activeTab, {
                            allowDirectNavigation: true,
                          })
                        }
                        compact
                      />
                    </div>

                    <div className="flex items-center gap-1.5 ml-auto shrink-0">
                      <button
                        type="button"
                        onClick={openMtail}
                        className="hidden sm:inline-flex items-center gap-1.5 px-3 py-2 rounded-full text-xs font-medium text-zinc-600 dark:text-zinc-300 hover:bg-zinc-100 dark:hover:bg-zinc-800/80 transition-colors whitespace-nowrap shrink-0"
                      >
                        <Mail className="w-4 h-4" />
                        <span>Mtail</span>
                        {unreadInboxCount > 0 && (
                          <span className="tabular-nums text-blue-600 dark:text-blue-400 font-semibold">
                            ({unreadInboxCount})
                          </span>
                        )}
                      </button>

                      <button
                        type="button"
                        onClick={toggleTheme}
                        aria-label={
                          theme === 'dark'
                            ? 'Switch to light mode'
                            : 'Switch to dark mode'
                        }
                        className="inline-flex items-center justify-center w-10 h-10 rounded-full text-zinc-600 dark:text-zinc-300 hover:bg-zinc-100 dark:hover:bg-zinc-800/80 transition-colors"
                      >
                        {theme === 'dark' ? (
                          <Sun className="w-[18px] h-[18px]" />
                        ) : (
                          <Moon className="w-[18px] h-[18px]" />
                        )}
                      </button>

                      <AppLauncherMenu
                        theme={theme}
                        onToggleTheme={toggleTheme}
                        onNavigateHome={navigateHome}
                        onBrowseConSites={browseConSites}
                        onBrowseImages={browseImages}
                        onOpenMtail={openMtail}
                        onOpenWebmasterConsole={openWebmasterConsole}
                      />

                      {activeUserLabel ? (
                        <button
                          type="button"
                          onClick={matoreAccount ? openMtail : openWebmasterConsole}
                          title={
                            matoreAccount?.mtailEmail ||
                            googleUser?.email ||
                            'Matore Account'
                          }
                          className="ml-0.5 inline-flex items-center justify-center w-8 h-8 rounded-full bg-blue-600 text-white text-xs font-semibold hover:opacity-90 transition-opacity shrink-0"
                        >
                          {activeUserInitial}
                        </button>
                      ) : (
                        <button
                          type="button"
                          onClick={() => openAuthModal('signin')}
                          className="hidden sm:inline-flex ml-0.5 px-3.5 py-1.5 rounded-full bg-zinc-900 dark:bg-zinc-100 text-white dark:text-zinc-900 text-xs font-semibold hover:opacity-90 transition-opacity whitespace-nowrap shrink-0"
                        >
                          Sign in
                        </button>
                      )}
                    </div>
                  </div>

                  <nav
                    aria-label="Result categories"
                    className="mt-2.5 sm:pl-[104px] flex items-center gap-6 overflow-x-auto"
                  >
                    {(
                      [
                        { id: 'all', label: 'All' },
                        { id: 'images', label: 'Images' },
                        { id: 'web', label: 'Web' },
                        { id: 'con', label: '.con Sites' },
                      ] as const
                    ).map((tab) => {
                      const selected = activeTab === tab.id;
                      return (
                        <button
                          key={tab.id}
                          type="button"
                          onClick={() => handleTabChange(tab.id)}
                          className={`pb-2.5 text-[13.5px] font-medium border-b-2 transition-colors whitespace-nowrap shrink-0 ${
                            selected
                              ? 'border-blue-600 dark:border-blue-400 text-blue-600 dark:text-blue-400'
                              : 'border-transparent text-zinc-500 dark:text-zinc-400 hover:text-zinc-900 dark:hover:text-zinc-100'
                          }`}
                        >
                          {tab.label}
                        </button>
                      );
                    })}
                  </nav>
                </div>
              </header>

              <main className="flex-1 max-w-6xl w-full mx-auto px-4 sm:px-6 py-5">
                <div
                  className={
                    activeTab === 'images'
                      ? 'w-full'
                      : 'sm:pl-[104px] max-w-[784px]'
                  }
                >
                  <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-zinc-500 dark:text-zinc-400 tabular-nums mb-3 min-h-[18px]">
                    {searching && resultCount === 0 ? (
                      <span>Searching...</span>
                    ) : (
                      <span>
                        {resultCount}{' '}
                        {resultCount === 1 ? 'result' : 'results'} ({elapsedSec}{' '}
                        seconds)
                      </span>
                    )}
                    {aiPaused && shouldTriggerAiSearch(activeQuery, activeTab) && (
                      <button
                        type="button"
                        onClick={toggleAiPaused}
                        className="text-blue-600 dark:text-blue-400 hover:underline underline-offset-2 font-medium"
                      >
                        Resume AI Answer
                      </button>
                    )}
                  </div>

                  {activeTab !== 'images' && (
                    <AiAnswerCard
                      loading={aiLoading}
                      answer={aiAnswer}
                      error={aiError}
                      paused={aiPaused}
                      onTogglePause={toggleAiPaused}
                    />
                  )}

                  {searchError && (
                    <div className="mb-4 text-sm text-amber-700 dark:text-amber-300 bg-amber-50 dark:bg-amber-950/30 border border-amber-200 dark:border-amber-900/50 rounded-xl px-4 py-2.5">
                      {searchError}
                    </div>
                  )}

                  {searching && resultCount === 0 && (
                    <div className="space-y-6 py-2" aria-busy="true">
                      {[0, 1, 2, 3].map((idx) => (
                        <div key={idx} className="space-y-2 animate-pulse">
                          <div className="h-3.5 w-48 bg-zinc-100 dark:bg-zinc-800 rounded" />
                          <div className="h-5 w-80 bg-zinc-200/70 dark:bg-zinc-800 rounded" />
                          <div className="h-4 w-full max-w-lg bg-zinc-100 dark:bg-zinc-800/70 rounded" />
                        </div>
                      ))}
                    </div>
                  )}

                  {activeTab === 'images' && images.length > 0 && (
                    <ImageResultsGrid images={images} />
                  )}

                  {activeTab !== 'images' && results.length > 0 && (
                    <div className="divide-y divide-zinc-100 dark:divide-zinc-900">
                      {results.map((item) => (
                        <SearchResultItem
                          key={item.id}
                          result={item}
                          onOpenResult={(resItem) => setSelectedResult(resItem)}
                        />
                      ))}
                    </div>
                  )}

                  {!searching && resultCount === 0 && (
                    <div className="py-10 space-y-4">
                      <p className="text-base text-zinc-800 dark:text-zinc-200">
                        No matching results found for{' '}
                        <span className="font-semibold">
                          &ldquo;{activeQuery || '.con sites'}&rdquo;
                        </span>
                        .
                      </p>
                      <p className="text-sm text-zinc-500 dark:text-zinc-400 leading-relaxed max-w-lg">
                        Try broader keywords, switch to the All tab, or register this domain directly in the Matore Webmaster Console.
                      </p>
                      <div className="flex flex-wrap items-center gap-3 pt-1">
                        {activeTab !== 'all' && (
                          <button
                            type="button"
                            onClick={() => handleTabChange('all')}
                            className="px-4 py-2 rounded-lg border border-zinc-200 dark:border-zinc-800 text-sm font-medium hover:bg-zinc-100 dark:hover:bg-zinc-800 transition-colors"
                          >
                            Search All Results
                          </button>
                        )}
                        <button
                          type="button"
                          onClick={openWebmasterConsole}
                          className="px-4 py-2 rounded-lg bg-blue-600 hover:bg-blue-700 text-white text-sm font-medium transition-colors"
                        >
                          Register Site in Console
                        </button>
                      </div>
                    </div>
                  )}
                </div>
              </main>
            </>
          )}

          <PageReaderModal
            result={selectedResult}
            onClose={() => setSelectedResult(null)}
            onOpenWebmaster={openWebmasterConsole}
            onOpenInBrowser={openBrowser}
          />
        </div>
      )}

      <MatoreAuthModal
        open={authModalOpen}
        initialMode={authModalMode}
        onClose={() => setAuthModalOpen(false)}
      />
    </>
  );
}

export default function App() {
  return (
    <ErrorBoundary>
      <FirebaseProvider>
        <MatoreAccountProvider>
          <MatoreSearchApp />
        </MatoreAccountProvider>
      </FirebaseProvider>
    </ErrorBoundary>
  );
}
