import React, { useEffect, useState } from 'react';
import { Globe } from 'lucide-react';
import type { UnifiedSearchResult } from '../services/searchService';
import { toSafeHttpUrl } from '../utils/domainUtils';

interface SearchResultItemProps {
  result: UnifiedSearchResult;
  onOpenResult?: (result: UnifiedSearchResult) => void;
}

function getHostname(rawUrl: string): string {
  try {
    return new URL(rawUrl.startsWith('http') ? rawUrl : `https://${rawUrl}`)
      .hostname;
  } catch {
    return '';
  }
}

export const SearchResultItem: React.FC<SearchResultItemProps> = ({
  result,
  onOpenResult,
}) => {
  const [faviconFailed, setFaviconFailed] = useState(false);
  const isConDomain =
    result.isConDomain ||
    result.displayDomain.endsWith('.con') ||
    result.url.includes('.con');

  const rawHref =
    !isConDomain && result.targetUrl ? result.targetUrl : result.url;
  const hostname = getHostname(rawHref) || result.displayDomain;
  const cleanDomain = hostname.replace(/^https?:\/\//i, '').split('/')[0].toLowerCase();

  useEffect(() => {
    setFaviconFailed(false);
  }, [rawHref]);

  const iconUrl =
    hostname && !faviconFailed
      ? `/api/site-icon?url=${encodeURIComponent(rawHref)}`
      : '';

  const destinationHref = isConDomain
    ? `/hosted/${cleanDomain}/`
    : (toSafeHttpUrl(rawHref) || '#');

  return (
    <article className="group py-3.5">
      <div className="flex items-center justify-between gap-2 mb-1">
        <div className="flex items-center gap-2.5 text-[13px] text-zinc-600 dark:text-zinc-400 min-w-0">
          <span
            className="inline-flex items-center justify-center w-5 h-5 rounded-full bg-zinc-100 dark:bg-zinc-800/80 text-zinc-500 dark:text-zinc-400 shrink-0 overflow-hidden"
            aria-hidden="true"
          >
            {iconUrl ? (
              <img
                src={iconUrl}
                alt=""
                loading="lazy"
                onError={() => setFaviconFailed(true)}
                className="w-4 h-4 object-contain"
              />
            ) : (
              <Globe className="w-3 h-3" />
            )}
          </span>
          <span className="font-mono text-[12.5px] truncate">
            {result.displayDomain}
          </span>
        </div>

        {onOpenResult && (
          <button
            type="button"
            onClick={() => onOpenResult(result)}
            title="Preview summary & site info"
            className="text-[11px] px-2 py-0.5 rounded border border-zinc-200 dark:border-zinc-800 text-zinc-500 hover:text-zinc-900 dark:hover:text-zinc-200 hover:bg-zinc-100 dark:hover:bg-zinc-800/80 transition-opacity opacity-0 group-hover:opacity-100 shrink-0"
          >
            Quick View
          </button>
        )}
      </div>

      <h3 className="text-[19px] leading-snug font-medium tracking-[-0.01em] mb-1">
        <a
          href={destinationHref}
          target="_blank"
          rel="noopener noreferrer"
          className="text-blue-700 dark:text-blue-400 hover:underline underline-offset-2 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-500 rounded-sm"
        >
          {result.title}
        </a>
      </h3>

      <p className="text-[14.5px] leading-relaxed text-zinc-600 dark:text-zinc-300 max-w-[68ch] line-clamp-2">
        {result.snippet}
      </p>
    </article>
  );
};
