import React, { useEffect, useRef, useState } from 'react';
import {
  AlertCircle,
  ArrowLeft,
  ExternalLink,
  Globe,
  Lock,
  RefreshCw,
} from 'lucide-react';

interface WebBrowserViewProps {
  url: string;
  onBackToSearch: () => void;
  onNavigateQueryOrUrl: (input: string) => void;
  onUrlChange?: (nextUrl: string) => void;
}

interface SitePreviewMeta {
  title: string;
  description: string;
  image: string;
  url: string;
  hostname: string;
}

function isHostedPath(rawUrl: string): boolean {
  return rawUrl.startsWith('/hosted/');
}

function isValidBrowserTarget(rawUrl: string): boolean {
  return isHostedPath(rawUrl) || /^https?:\/\//i.test(rawUrl);
}

export const WebBrowserView: React.FC<WebBrowserViewProps> = ({
  url,
  onBackToSearch,
  onNavigateQueryOrUrl,
  onUrlChange,
}) => {
  const [historyStack, setHistoryStack] = useState<string[]>(() =>
    isValidBrowserTarget(url) ? [url] : []
  );
  const [historyIndex, setHistoryIndex] = useState(0);
  const [addressInput, setAddressInput] = useState(url);
  const [reloadNonce, setReloadNonce] = useState(0);
  const [loading, setLoading] = useState(true);
  const [blockedReason, setBlockedReason] = useState<string | null>(null);
  const [previewMeta, setPreviewMeta] = useState<SitePreviewMeta | null>(null);
  const [iconFailed, setIconFailed] = useState(false);

  const iframeRef = useRef<HTMLIFrameElement>(null);
  const bridgeAckRef = useRef(false);
  const blockCheckTimerRef = useRef<number | null>(null);
  const lastReportedUrlRef = useRef<string | null>(null);

  const currentUrl = historyStack[historyIndex] || url;
  const hosted = isHostedPath(currentUrl);

  const resetLoadState = () => {
    bridgeAckRef.current = false;
    setBlockedReason(null);
    setPreviewMeta(null);
    setLoading(true);
    if (blockCheckTimerRef.current !== null) {
      window.clearTimeout(blockCheckTimerRef.current);
      blockCheckTimerRef.current = null;
    }
  };

  // Sync only when parent navigates to a genuinely new external URL (ignore echoes from onUrlChange)
  useEffect(() => {
    if (!isValidBrowserTarget(url)) return;
    if (lastReportedUrlRef.current === url) {
      lastReportedUrlRef.current = null;
      return;
    }
    setHistoryStack([url]);
    setHistoryIndex(0);
    setAddressInput(url);
    setIconFailed(false);
    resetLoadState();
    setReloadNonce((n) => n + 1);
  }, [url]);

  useEffect(() => {
    setIconFailed(false);
  }, [currentUrl]);

  // Safety timeout so loading bar never hangs indefinitely
  useEffect(() => {
    if (!loading) return;
    const timer = window.setTimeout(() => setLoading(false), 10000);
    return () => window.clearTimeout(timer);
  }, [loading, currentUrl, reloadNonce]);

  // Fetch rich site preview card info whenever embedded view cannot render
  useEffect(() => {
    if (!blockedReason || hosted || !/^https?:\/\//i.test(currentUrl)) return;
    const controller = new AbortController();
    fetch(`/api/site-preview?url=${encodeURIComponent(currentUrl)}`, {
      signal: controller.signal,
    })
      .then((r) => (r.ok ? r.json() : null))
      .then((data: SitePreviewMeta | null) => {
        if (data && !controller.signal.aborted) {
          setPreviewMeta(data);
        }
      })
      .catch(() => undefined);
    return () => controller.abort();
  }, [blockedReason, hosted, currentUrl]);

  useEffect(() => {
    return () => {
      if (blockCheckTimerRef.current !== null) {
        window.clearTimeout(blockCheckTimerRef.current);
      }
    };
  }, []);

  // Listen for bridge messages from /api/browse sandboxed iframe
  useEffect(() => {
    const handleMessage = (event: MessageEvent) => {
      if (
        iframeRef.current?.contentWindow &&
        event.source !== iframeRef.current.contentWindow
      ) {
        return;
      }

      const data = event.data as {
        type?: unknown;
        url?: unknown;
        hasContent?: unknown;
      } | null;
      if (!data || typeof data !== 'object' || typeof data.url !== 'string') {
        return;
      }
      if (!/^https?:\/\//i.test(data.url)) return;

      if (data.type === 'matore-browse-loaded') {
        bridgeAckRef.current = true;
        if (blockCheckTimerRef.current !== null) {
          window.clearTimeout(blockCheckTimerRef.current);
          blockCheckTimerRef.current = null;
        }
        setBlockedReason(null);
        setAddressInput(data.url);
        setLoading(false);
      } else if (data.type === 'matore-browse-state') {
        bridgeAckRef.current = true;
        if (data.hasContent === true) {
          setBlockedReason(null);
        } else if (data.hasContent === false) {
          setBlockedReason(
            'This website relies on restricted scripts, cookies, or top-level navigation and stayed blank in embedded mode.'
          );
        }
      } else if (data.type === 'matore-browse-navigate') {
        const nextUrl = data.url;
        resetLoadState();
        setHistoryStack((prev) => {
          const sliced = prev.slice(0, historyIndex + 1);
          if (sliced[sliced.length - 1] === nextUrl) return sliced;
          const updated = [...sliced, nextUrl];
          setHistoryIndex(updated.length - 1);
          return updated;
        });
        setAddressInput(nextUrl);
        lastReportedUrlRef.current = nextUrl;
        onUrlChange?.(nextUrl);
      }
    };

    window.addEventListener('message', handleMessage);
    return () => window.removeEventListener('message', handleMessage);
  }, [historyIndex, onUrlChange]);

  const handleIframeLoad = () => {
    setLoading(false);
    if (hosted) return;

    if (blockCheckTimerRef.current !== null) {
      window.clearTimeout(blockCheckTimerRef.current);
    }
    blockCheckTimerRef.current = window.setTimeout(() => {
      if (!bridgeAckRef.current) {
        setBlockedReason(
          'This website redirected externally or refused embedded viewing.'
        );
      }
    }, 550);
  };

  const handleBack = () => {
    if (historyIndex > 0) {
      const prevIdx = historyIndex - 1;
      const prevUrl = historyStack[prevIdx];
      resetLoadState();
      setHistoryIndex(prevIdx);
      setAddressInput(prevUrl);
      lastReportedUrlRef.current = prevUrl;
      onUrlChange?.(prevUrl);
      return;
    }
    onBackToSearch();
  };

  const handleReload = () => {
    resetLoadState();
    setReloadNonce((n) => n + 1);
  };

  const handleAddressSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    const trimmed = addressInput.trim();
    if (!trimmed) return;
    onNavigateQueryOrUrl(trimmed);
  };

  const iframeSrc = hosted
    ? `${currentUrl}${currentUrl.includes('?') ? '&' : '?'}_r=${reloadNonce}`
    : `/api/browse?url=${encodeURIComponent(currentUrl)}&_r=${reloadNonce}`;

  const safeExternalHref = isValidBrowserTarget(currentUrl)
    ? currentUrl
    : undefined;

  const iconUrl =
    !hosted && /^https?:\/\//i.test(currentUrl)
      ? `/api/site-icon?url=${encodeURIComponent(currentUrl)}`
      : '';

  return (
    <div className="fixed inset-0 z-40 flex flex-col bg-white dark:bg-[#0B0D11] text-zinc-900 dark:text-zinc-100">
      <header className="relative shrink-0 bg-white dark:bg-[#13161C] border-b border-zinc-200 dark:border-zinc-800 px-3 sm:px-4 py-2.5 flex items-center gap-2 sm:gap-3">
        <button
          type="button"
          onClick={onBackToSearch}
          aria-label="Return to Matore Search"
          className="font-display text-xl font-bold tracking-[-0.04em] text-zinc-900 dark:text-zinc-50 shrink-0 px-1.5 py-1 rounded-lg hover:bg-zinc-100 dark:hover:bg-zinc-800 transition-colors"
        >
          M<span className="text-blue-600 dark:text-blue-400">.</span>
        </button>

        <button
          type="button"
          onClick={handleBack}
          title={historyIndex > 0 ? 'Previous page' : 'Back to search'}
          aria-label={historyIndex > 0 ? 'Previous page' : 'Back to search'}
          className="inline-flex items-center justify-center w-9 h-9 rounded-full text-zinc-600 dark:text-zinc-300 hover:bg-zinc-100 dark:hover:bg-zinc-800 transition-colors shrink-0"
        >
          <ArrowLeft className="w-4 h-4" />
        </button>

        <button
          type="button"
          onClick={handleReload}
          title="Reload page"
          aria-label="Reload page"
          className="inline-flex items-center justify-center w-9 h-9 rounded-full text-zinc-600 dark:text-zinc-300 hover:bg-zinc-100 dark:hover:bg-zinc-800 transition-colors shrink-0"
        >
          <RefreshCw
            className={`w-4 h-4 ${loading ? 'animate-spin text-blue-600 dark:text-blue-400' : ''}`}
          />
        </button>

        <form onSubmit={handleAddressSubmit} className="flex-1 min-w-0">
          <div className="flex items-center gap-2 h-9 px-3.5 rounded-full bg-zinc-100 dark:bg-zinc-900 border border-zinc-200 dark:border-zinc-800 focus-within:border-blue-500 focus-within:bg-white dark:focus-within:bg-zinc-950 transition-colors">
            {iconUrl && !iconFailed ? (
              <img
                src={iconUrl}
                alt=""
                onError={() => setIconFailed(true)}
                className="w-4 h-4 rounded-sm object-contain shrink-0"
              />
            ) : currentUrl.startsWith('https://') || hosted ? (
              <Lock className="w-3.5 h-3.5 text-emerald-600 dark:text-emerald-400 shrink-0" />
            ) : (
              <Globe className="w-3.5 h-3.5 text-zinc-400 shrink-0" />
            )}
            <input
              type="text"
              value={addressInput}
              onChange={(e) => setAddressInput(e.target.value)}
              onFocus={(e) => e.currentTarget.select()}
              aria-label="Website address or search"
              placeholder="Enter URL or search Matore..."
              className="w-full bg-transparent text-xs sm:text-[13px] font-mono text-zinc-800 dark:text-zinc-200 focus:outline-none truncate"
            />
          </div>
        </form>

        {safeExternalHref && (
          <a
            href={safeExternalHref}
            target="_blank"
            rel="noopener noreferrer"
            title="Open directly in new browser tab"
            className="inline-flex items-center gap-1.5 px-3 py-2 rounded-full border border-zinc-200 dark:border-zinc-700 text-xs font-medium text-zinc-700 dark:text-zinc-200 hover:bg-zinc-100 dark:hover:bg-zinc-800 transition-colors shrink-0 whitespace-nowrap"
          >
            <span className="hidden sm:inline">Open External</span>
            <ExternalLink className="w-3.5 h-3.5" />
          </a>
        )}

        {loading && (
          <div className="absolute left-0 right-0 bottom-0 h-0.5 bg-blue-600/20 overflow-hidden">
            <div className="h-full w-1/2 bg-blue-600 animate-pulse" />
          </div>
        )}
      </header>

      <main className="relative flex-1 min-h-0 w-full bg-white overflow-hidden">
        {hosted ? (
          <iframe
            ref={iframeRef}
            key={`hosted-${reloadNonce}-${currentUrl}`}
            title={currentUrl}
            src={iframeSrc}
            sandbox="allow-scripts allow-forms allow-popups allow-popups-to-escape-sandbox allow-modals"
            onLoad={handleIframeLoad}
            className="absolute inset-0 w-full h-full border-0 bg-white"
          />
        ) : (
          <iframe
            ref={iframeRef}
            key={`proxy-${reloadNonce}-${currentUrl}`}
            title={currentUrl}
            src={iframeSrc}
            sandbox="allow-scripts allow-forms allow-popups allow-popups-to-escape-sandbox"
            onLoad={handleIframeLoad}
            className="absolute inset-0 w-full h-full border-0 bg-white"
          />
        )}

        {blockedReason && (
          <div className="absolute inset-0 z-10 flex items-center justify-center bg-zinc-50/95 dark:bg-[#0B0D11]/95 p-6 overflow-y-auto">
            <div className="max-w-lg w-full bg-white dark:bg-[#13161C] border border-zinc-200 dark:border-zinc-800 rounded-2xl overflow-hidden shadow-xl">
              {previewMeta?.image && (
                <img
                  src={previewMeta.image}
                  alt={previewMeta.title || currentUrl}
                  referrerPolicy="no-referrer"
                  className="w-full h-44 object-cover border-b border-zinc-200 dark:border-zinc-800"
                />
              )}

              <div className="p-6 space-y-4">
                <div className="flex items-start gap-3">
                  <div className="w-10 h-10 rounded-xl bg-zinc-100 dark:bg-zinc-800 flex items-center justify-center shrink-0 overflow-hidden">
                    {iconUrl && !iconFailed ? (
                      <img
                        src={iconUrl}
                        alt=""
                        onError={() => setIconFailed(true)}
                        className="w-6 h-6 object-contain"
                      />
                    ) : (
                      <AlertCircle className="w-5 h-5 text-amber-600 dark:text-amber-400" />
                    )}
                  </div>
                  <div className="min-w-0">
                    <h2 className="font-display text-lg font-semibold text-zinc-900 dark:text-zinc-100 truncate">
                      {previewMeta?.title || 'Direct Browser Tab Needed'}
                    </h2>
                    <p className="text-xs font-mono text-blue-600 dark:text-blue-400 truncate mt-0.5">
                      {currentUrl}
                    </p>
                  </div>
                </div>

                {previewMeta?.description && (
                  <p className="text-sm text-zinc-700 dark:text-zinc-300 leading-relaxed">
                    {previewMeta.description}
                  </p>
                )}

                <p className="text-xs text-zinc-500 dark:text-zinc-400 leading-relaxed">
                  {blockedReason}
                </p>

                <div className="flex flex-wrap items-center gap-2.5 pt-1">
                  {safeExternalHref && (
                    <a
                      href={safeExternalHref}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="inline-flex items-center gap-2 px-4 py-2 rounded-lg bg-blue-600 hover:bg-blue-700 text-white text-sm font-medium transition-colors"
                    >
                      <span>Open Website Directly</span>
                      <ExternalLink className="w-4 h-4" />
                    </a>
                  )}
                  <button
                    type="button"
                    onClick={handleReload}
                    className="px-4 py-2 rounded-lg border border-zinc-200 dark:border-zinc-700 text-sm font-medium text-zinc-700 dark:text-zinc-200 hover:bg-zinc-100 dark:hover:bg-zinc-800 transition-colors"
                  >
                    Retry
                  </button>
                  <button
                    type="button"
                    onClick={onBackToSearch}
                    className="px-4 py-2 rounded-lg text-sm font-medium text-zinc-500 hover:text-zinc-900 dark:hover:text-zinc-100 transition-colors"
                  >
                    Back
                  </button>
                </div>
              </div>
            </div>
          </div>
        )}
      </main>
    </div>
  );
};
