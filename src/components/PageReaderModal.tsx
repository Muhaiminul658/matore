import React, { useEffect, useState } from 'react';
import { ArrowLeft, Code2, ExternalLink, FileText, Globe, X } from 'lucide-react';
import { edgeEngine } from '../services/edgeEngine';
import { fetchHostedBundleFromFirestore } from '../services/hostedSitesSync';
import type { UnifiedSearchResult } from '../services/searchService';
import { extractDomainFromResultUrl, toSafeHttpUrl } from '../utils/domainUtils';

interface PageReaderModalProps {
  result: UnifiedSearchResult | null;
  onClose: () => void;
  onOpenWebmaster: () => void;
  onOpenInBrowser?: (url: string) => void;
}

interface WikiSummary {
  title: string;
  extract: string;
  description?: string;
  thumbnail?: { source: string };
}

function getWikipediaSlug(rawUrl: string): string | null {
  try {
    const parsed = new URL(rawUrl);
    if (
      parsed.hostname.endsWith('wikipedia.org') &&
      parsed.pathname.startsWith('/wiki/')
    ) {
      return decodeURIComponent(parsed.pathname.replace(/^\/wiki\//, ''));
    }
  } catch {
    // Ignore parse errors
  }
  return null;
}


export const PageReaderModal: React.FC<PageReaderModalProps> = ({
  result,
  onClose,
  onOpenWebmaster,
  onOpenInBrowser,
}) => {
  const [wikiSummary, setWikiSummary] = useState<WikiSummary | null>(null);
  const [loadingExtract, setLoadingExtract] = useState(false);

  const [hostedEntryUrl, setHostedEntryUrl] = useState<string | null>(null);
  const [deviceBundleHtml, setDeviceBundleHtml] = useState<string | null>(null);
  const [loadingHostedSite, setLoadingHostedSite] = useState(false);
  const [viewMode, setViewMode] = useState<'website' | 'summary'>('website');
  const [iconFailed, setIconFailed] = useState(false);

  useEffect(() => {
    if (!result) return;
    const handleKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    document.addEventListener('keydown', handleKey);
    return () => document.removeEventListener('keydown', handleKey);
  }, [result, onClose]);

  useEffect(() => {
    setWikiSummary(null);
    setHostedEntryUrl(null);
    setDeviceBundleHtml(null);
    setLoadingHostedSite(false);
    setViewMode('website');
    setIconFailed(false);

    if (!result) return;

    const controller = new AbortController();

    // 1. Check if this Matore-indexed domain hosts custom HTML/CSS/SVG files via File Manager
    const host = extractDomainFromResultUrl(result.url, result.displayDomain);
    const isConTarget =
      result.isConDomain ||
      result.displayDomain.endsWith('.con') ||
      host.endsWith('.con');
    if ((result.source === 'edge' || isConTarget) && host) {
      setLoadingHostedSite(true);
      fetch(`/api/hosted-manifest/${encodeURIComponent(host)}`, {
        signal: controller.signal,
      })
        .then((r) => (r.ok ? r.json() : null))
        .then(
          async (
            manifest: {
              hasHostedSite?: boolean;
              hasCustomFiles?: boolean;
              entryUrl?: string;
              updatedAtMs?: number;
            } | null
          ) => {
            if (controller.signal.aborted) return;
            if (manifest?.hasHostedSite && manifest.hasCustomFiles && manifest.entryUrl) {
              setHostedEntryUrl(
                `${manifest.entryUrl}${
                  manifest.entryUrl.includes('?') ? '&' : '?'
                }v=${manifest.updatedAtMs || Date.now()}`
              );
              // Also sync temporary user-device cache bundle in background
              fetch(`/api/hosted-bundle/${encodeURIComponent(host)}`, {
                signal: controller.signal,
              })
                .then((rb) => (rb.ok ? rb.json() : null))
                .then((bundleData: { entryHtml?: string; hasCustomFiles?: boolean; updatedAtMs?: number } | null) => {
                  if (bundleData?.entryHtml && bundleData.hasCustomFiles !== false) {
                    void edgeEngine.cacheHostedSiteBundle(host, {
                      entryHtml: bundleData.entryHtml,
                      updatedAtMs: bundleData.updatedAtMs || Date.now(),
                    });
                  }
                })
                .catch(() => undefined);
              return;
            }

            // Fallback to device edge cache or Firestore hostedSites if server disk has no custom files
            const cachedBundle = await edgeEngine.getCachedHostedSiteBundle(host);
            if (!controller.signal.aborted && cachedBundle?.entryHtml) {
              setDeviceBundleHtml(cachedBundle.entryHtml);
              return;
            }

            const cloudBundle = await fetchHostedBundleFromFirestore(host);
            if (!controller.signal.aborted && cloudBundle?.entryHtml) {
              setDeviceBundleHtml(cloudBundle.entryHtml);
              return;
            }

            if (!controller.signal.aborted && (manifest?.entryUrl || isConTarget)) {
              const fallbackUrl =
                manifest?.entryUrl || `/hosted/${encodeURIComponent(host)}/`;
              setHostedEntryUrl(fallbackUrl);
            }
          }
        )
        .catch(async () => {
          const cachedBundle = await edgeEngine.getCachedHostedSiteBundle(host);
          if (!controller.signal.aborted && cachedBundle?.entryHtml) {
            setDeviceBundleHtml(cachedBundle.entryHtml);
            return;
          }
          const cloudBundle = await fetchHostedBundleFromFirestore(host);
          if (!controller.signal.aborted && cloudBundle?.entryHtml) {
            setDeviceBundleHtml(cloudBundle.entryHtml);
            return;
          }
          if (!controller.signal.aborted && isConTarget) {
            setHostedEntryUrl(`/hosted/${encodeURIComponent(host)}/`);
          }
        })
        .finally(() => {
          if (!controller.signal.aborted) {
            setLoadingHostedSite(false);
          }
        });
    }

    // 2. Load rich Wikipedia extract for Wikipedia results
    if (!result.isConDomain) {
      const slug = getWikipediaSlug(result.url);
      if (slug) {
        setLoadingExtract(true);
        fetch(
          `https://en.wikipedia.org/api/rest_v1/page/summary/${encodeURIComponent(
            slug
          )}`,
          { signal: controller.signal }
        )
          .then((r) => (r.ok ? r.json() : null))
          .then((data: WikiSummary | null) => {
            if (data && data.extract) {
              setWikiSummary(data);
            }
          })
          .catch(() => undefined)
          .finally(() => {
            if (!controller.signal.aborted) {
              setLoadingExtract(false);
            }
          });
      }
    }

    return () => controller.abort();
  }, [result]);

  if (!result) return null;

  const isCon =
    result.isConDomain ||
    result.displayDomain.endsWith('.con') ||
    result.url.includes('.con');
  const cleanDomain = extractDomainFromResultUrl(
    result.url,
    result.displayDomain
  );

  const rawDestinationUrl =
    isCon && cleanDomain
      ? `/hosted/${encodeURIComponent(cleanDomain)}/`
      : !result.isConDomain && result.targetUrl
      ? result.targetUrl
      : result.targetUrl || result.url;
  const safeDestinationUrl =
    isCon && cleanDomain
      ? `/hosted/${encodeURIComponent(cleanDomain)}/`
      : toSafeHttpUrl(rawDestinationUrl);

  const iconLookupUrl =
    isCon && cleanDomain
      ? `https://${cleanDomain}`
      : safeDestinationUrl || result.url;

  const hasHostedWebsite = Boolean(hostedEntryUrl || deviceBundleHtml || isCon);

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 backdrop-blur-[2px] p-4"
      onClick={onClose}
      role="dialog"
      aria-modal="true"
      aria-labelledby="page-reader-title"
    >
      <div
        className={`w-full ${
          hasHostedWebsite && viewMode === 'website' ? 'max-w-4xl' : 'max-w-2xl'
        } max-h-[88vh] flex flex-col bg-white dark:bg-[#13161C] border border-zinc-200 dark:border-zinc-800 rounded-2xl shadow-2xl overflow-hidden transition-all`}
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-center justify-between gap-3 px-5 py-3.5 border-b border-zinc-200 dark:border-zinc-800 bg-zinc-50 dark:bg-zinc-900/50 shrink-0">
          <div className="flex items-center gap-2.5 min-w-0">
            <button
              type="button"
              onClick={onClose}
              aria-label="Back to search results"
              className="inline-flex items-center justify-center w-8 h-8 rounded-lg text-zinc-500 hover:text-zinc-900 dark:hover:text-zinc-100 hover:bg-zinc-200/60 dark:hover:bg-zinc-800 transition-colors shrink-0"
            >
              <ArrowLeft className="w-4 h-4" />
            </button>
            {!iconFailed && iconLookupUrl ? (
              <img
                src={`/api/site-icon?url=${encodeURIComponent(iconLookupUrl)}`}
                alt=""
                onError={() => setIconFailed(true)}
                className="w-4 h-4 rounded-sm object-contain shrink-0"
              />
            ) : (
              <Globe className="w-4 h-4 text-blue-600 dark:text-blue-400 shrink-0" />
            )}
            <span className="font-mono text-xs text-zinc-700 dark:text-zinc-300 truncate">
              {result.url}
            </span>
          </div>

          <div className="flex items-center gap-2 shrink-0">
            {hasHostedWebsite && (
              <div className="flex items-center p-0.5 rounded-lg bg-zinc-200/70 dark:bg-zinc-800 text-xs">
                <button
                  type="button"
                  onClick={() => setViewMode('website')}
                  className={`inline-flex items-center gap-1 px-2.5 py-1 rounded-md font-medium transition-colors ${
                    viewMode === 'website'
                      ? 'bg-white dark:bg-zinc-700 text-zinc-900 dark:text-zinc-100 shadow-xs'
                      : 'text-zinc-600 dark:text-zinc-400'
                  }`}
                >
                  <Code2 className="w-3.5 h-3.5" />
                  <span>Site</span>
                </button>
                <button
                  type="button"
                  onClick={() => setViewMode('summary')}
                  className={`inline-flex items-center gap-1 px-2.5 py-1 rounded-md font-medium transition-colors ${
                    viewMode === 'summary'
                      ? 'bg-white dark:bg-zinc-700 text-zinc-900 dark:text-zinc-100 shadow-xs'
                      : 'text-zinc-600 dark:text-zinc-400'
                  }`}
                >
                  <FileText className="w-3.5 h-3.5" />
                  <span>Info</span>
                </button>
              </div>
            )}

            <button
              type="button"
              onClick={onClose}
              aria-label="Close page viewer"
              className="inline-flex items-center justify-center w-8 h-8 rounded-lg text-zinc-500 hover:text-zinc-900 dark:hover:text-zinc-100 hover:bg-zinc-200/60 dark:hover:bg-zinc-800 transition-colors shrink-0"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        </div>

        {hasHostedWebsite && viewMode === 'website' ? (
          <div className="flex-1 flex flex-col min-h-0">
            <h2 id="page-reader-title" className="sr-only">
              {result.title}
            </h2>
            {deviceBundleHtml ? (
              <iframe
                title={result.title}
                srcDoc={deviceBundleHtml}
                sandbox="allow-scripts allow-forms allow-popups allow-popups-to-escape-sandbox"
                className="w-full h-[65vh] bg-white border-0"
              />
            ) : hostedEntryUrl ? (
              <iframe
                title={result.title}
                src={hostedEntryUrl}
                sandbox="allow-scripts allow-forms allow-popups allow-popups-to-escape-sandbox"
                className="w-full h-[65vh] bg-white border-0"
              />
            ) : loadingHostedSite ? (
              <div className="w-full h-[65vh] flex items-center justify-center text-sm text-zinc-500 dark:text-zinc-400">
                Loading {cleanDomain || 'hosted site'}...
              </div>
            ) : (
              <iframe
                title={result.title}
                src={`/hosted/${encodeURIComponent(cleanDomain)}/`}
                sandbox="allow-scripts allow-forms allow-popups allow-popups-to-escape-sandbox"
                className="w-full h-[65vh] bg-white border-0"
              />
            )}
          </div>
        ) : (
          <div className="p-6 overflow-y-auto space-y-4">
            <div className="flex flex-col sm:flex-row gap-5 items-start">
              <div className="space-y-3 flex-1 min-w-0">
                <h2
                  id="page-reader-title"
                  className="font-display text-2xl font-semibold text-zinc-900 dark:text-zinc-100 tracking-tight"
                >
                  {wikiSummary?.title || result.title}
                </h2>

                {wikiSummary?.description && (
                  <p className="text-xs font-medium text-zinc-500 dark:text-zinc-400">
                    {wikiSummary.description}
                  </p>
                )}

                {loadingExtract ? (
                  <div className="space-y-2 py-1 animate-pulse">
                    <div className="h-3.5 w-full bg-zinc-100 dark:bg-zinc-800 rounded" />
                    <div className="h-3.5 w-5/6 bg-zinc-100 dark:bg-zinc-800 rounded" />
                    <div className="h-3.5 w-2/3 bg-zinc-100 dark:bg-zinc-800 rounded" />
                  </div>
                ) : (
                  <p className="text-[15px] leading-relaxed text-zinc-700 dark:text-zinc-300">
                    {wikiSummary?.extract || result.snippet}
                  </p>
                )}
              </div>

              {toSafeHttpUrl(wikiSummary?.thumbnail?.source) && (
                <img
                  src={toSafeHttpUrl(wikiSummary?.thumbnail?.source)}
                  alt={wikiSummary?.title || result.title}
                  referrerPolicy="no-referrer"
                  className="w-full sm:w-44 h-36 object-cover rounded-xl border border-zinc-200 dark:border-zinc-800 shrink-0"
                />
              )}
            </div>

            {result.keywords && result.keywords.length > 0 && (
              <div className="text-xs text-zinc-500 dark:text-zinc-400 pt-1">
                {result.keywords.join(' · ')}
              </div>
            )}

            <div className="pt-4 border-t border-zinc-100 dark:border-zinc-800 flex flex-wrap items-center justify-between gap-3">
              {result.source === 'edge' ? (
                <button
                  type="button"
                  onClick={() => {
                    onClose();
                    onOpenWebmaster();
                  }}
                  className="text-sm font-medium text-zinc-600 dark:text-zinc-300 hover:text-zinc-900 dark:hover:text-zinc-100 underline-offset-4 hover:underline"
                >
                  Manage in Webmaster Console
                </button>
              ) : (
                <span className="text-xs text-zinc-500 dark:text-zinc-400 font-mono truncate max-w-xs">
                  {result.displayDomain}
                </span>
              )}

              <div className="flex items-center gap-2.5 ml-auto">
                <button
                  type="button"
                  onClick={onClose}
                  className="px-4 py-2 rounded-lg border border-zinc-200 dark:border-zinc-700 text-sm font-medium hover:bg-zinc-100 dark:hover:bg-zinc-800 transition-colors"
                >
                  Back to Results
                </button>

                {safeDestinationUrl &&
                  (onOpenInBrowser ? (
                    <button
                      type="button"
                      onClick={() => {
                        onClose();
                        onOpenInBrowser(safeDestinationUrl);
                      }}
                      className="inline-flex items-center gap-2 px-4 py-2 rounded-lg bg-blue-600 hover:bg-blue-700 text-white text-sm font-medium transition-colors"
                    >
                      <span>Visit Page</span>
                      <ExternalLink className="w-3.5 h-3.5" />
                    </button>
                  ) : (
                    <a
                      href={safeDestinationUrl}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="inline-flex items-center gap-2 px-4 py-2 rounded-lg bg-blue-600 hover:bg-blue-700 text-white text-sm font-medium transition-colors"
                    >
                      <span>Visit Page</span>
                      <ExternalLink className="w-3.5 h-3.5" />
                    </a>
                  ))}
              </div>
            </div>
          </div>
        )}
      </div>
    </div>
  );
};
