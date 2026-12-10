import {
  detectDirectWebInput,
  formatBreadcrumbUrl,
  parseAndValidateSiteUrl,
  stripHtml,
  toSafeHttpUrl,
} from '../utils/domainUtils';
import { edgeEngine, type SearchFilterTab } from './edgeEngine';
import type { IndexedSiteRecord } from '../data/starterSites';

export interface UnifiedSearchResult {
  id: string;
  title: string;
  url: string;
  displayDomain: string;
  snippet: string;
  source: 'edge' | 'web';
  isConDomain: boolean;
  targetUrl?: string;
  keywords?: string[];
  score: number;
}

export interface ImageSearchResult {
  id: string;
  title: string;
  thumbUrl: string;
  imageUrl: string;
  sourceUrl: string;
  sourceDomain: string;
}

export interface SearchResponse {
  results: UnifiedSearchResult[];
  images: ImageSearchResult[];
  elapsedMs: number;
  webProvider: 'duckduckgo' | 'duckduckgo+wikipedia' | 'wikimedia-images' | 'local-only';
  fromCache: boolean;
}

interface DuckDuckGoTopic {
  FirstURL?: string;
  Text?: string;
  Topics?: DuckDuckGoTopic[];
}

interface DuckDuckGoResponse {
  Heading?: string;
  AbstractText?: string;
  AbstractURL?: string;
  Results?: Array<{ FirstURL?: string; Text?: string }>;
  RelatedTopics?: DuckDuckGoTopic[];
}

type WikipediaOpenSearchResponse = [
  string,
  string[],
  string[],
  string[]
];

const DDG_SUPPLEMENT_THRESHOLD = 4;

function siteToUnifiedResult(site: IndexedSiteRecord, score: number): UnifiedSearchResult {
  const isCon = site.isConDomain || site.normalizedDomain.endsWith('.con');
  return {
    id: `edge_${site.normalizedDomain}`,
    title: site.displayName,
    url: isCon ? `/hosted/${site.normalizedDomain}/` : site.url,
    displayDomain: formatBreadcrumbUrl(site.url),
    snippet: site.description,
    source: 'edge',
    isConDomain: isCon,
    targetUrl: isCon ? `/hosted/${site.normalizedDomain}/` : (site.targetUrl || undefined),
    keywords: site.keywords,
    score,
  };
}

function extractTitleAndSnippet(rawText: string): { title: string; snippet: string } {
  const cleaned = stripHtml(rawText);
  const dashIdx = cleaned.indexOf(' - ');
  if (dashIdx > 0 && dashIdx <= 90) {
    return {
      title: cleaned.slice(0, dashIdx).trim(),
      snippet: cleaned,
    };
  }
  return {
    title: cleaned.slice(0, 88).trim(),
    snippet: cleaned,
  };
}

/**
 * Fetches live auto-suggestions from Wikipedia OpenSearch (zero API key).
 */
export async function fetchLiveAutocompleteSuggestions(
  queryText: string,
  signal?: AbortSignal
): Promise<string[]> {
  const cleaned = queryText.replace(/\.con\b/gi, '').trim();
  if (cleaned.length < 2) return [];

  try {
    const endpoint = `https://en.wikipedia.org/w/api.php?action=opensearch&search=${encodeURIComponent(
      cleaned
    )}&limit=6&format=json&origin=*`;
    const res = await fetch(endpoint, { signal });
    if (!res.ok) return [];
    const data = (await res.json()) as WikipediaOpenSearchResponse;
    if (!Array.isArray(data) || !Array.isArray(data[1])) return [];
    return data[1].map((s) => String(s).trim()).filter(Boolean).slice(0, 6);
  } catch {
    return [];
  }
}

/**
 * Fetches real photo/image search results via Wikimedia Commons & Wikipedia page images (zero API key).
 */
export async function executeImageSearch(
  queryText: string,
  signal?: AbortSignal
): Promise<{ images: ImageSearchResult[]; fromCache: boolean }> {
  const cleaned = queryText.replace(/\.con\b/gi, '').trim();
  if (!cleaned) return { images: [], fromCache: false };

  const cacheKey = `img_v1:${cleaned.toLowerCase()}`;
  const cached = await edgeEngine.getCachedWebResults<ImageSearchResult>(cacheKey);
  if (cached) {
    return { images: cached, fromCache: true };
  }

  const images: ImageSearchResult[] = [];
  const seenUrls = new Set<string>();

  const timeoutController = new AbortController();
  const timeoutId = setTimeout(() => timeoutController.abort(), 7000);
  const onParentAbort = () => timeoutController.abort();
  signal?.addEventListener('abort', onParentAbort, { once: true });

  try {
    const [commonsRes, wikiImgRes] = await Promise.allSettled([
      fetch(
        `https://commons.wikimedia.org/w/api.php?action=query&generator=search&gsrnamespace=6&gsrsearch=${encodeURIComponent(
          cleaned
        )}&gsrlimit=18&prop=imageinfo&iiprop=url|mime|extmetadata&iiurlwidth=640&format=json&origin=*`,
        { signal: timeoutController.signal }
      ).then((r) => (r.ok ? r.json() : null)),
      fetch(
        `https://en.wikipedia.org/w/api.php?action=query&generator=search&gsrsearch=${encodeURIComponent(
          cleaned
        )}&gsrlimit=10&prop=pageimages|info&inprop=url&pithumbsize=640&format=json&origin=*`,
        { signal: timeoutController.signal }
      ).then((r) => (r.ok ? r.json() : null)),
    ]);

    if (wikiImgRes.status === 'fulfilled' && wikiImgRes.value?.query?.pages) {
      const pages = Object.values(
        wikiImgRes.value.query.pages as Record<
          string,
          {
            pageid: number;
            title?: string;
            fullurl?: string;
            thumbnail?: { source?: string };
          }
        >
      );
      for (const page of pages) {
        const src = page.thumbnail?.source;
        if (!src || seenUrls.has(src)) continue;
        seenUrls.add(src);
        const pageUrl =
          page.fullurl ||
          `https://en.wikipedia.org/wiki/${encodeURIComponent(
            (page.title || cleaned).replace(/\s+/g, '_')
          )}`;
        images.push({
          id: `wimg_${page.pageid}`,
          title: stripHtml(page.title || cleaned),
          thumbUrl: src,
          imageUrl: src,
          sourceUrl: pageUrl,
          sourceDomain: 'en.wikipedia.org',
        });
      }
    }

    if (commonsRes.status === 'fulfilled' && commonsRes.value?.query?.pages) {
      const pages = Object.values(
        commonsRes.value.query.pages as Record<
          string,
          {
            pageid: number;
            title?: string;
            imageinfo?: Array<{
              url?: string;
              thumburl?: string;
              descriptionurl?: string;
              mime?: string;
            }>;
          }
        >
      );
      for (const page of pages) {
        const info = page.imageinfo?.[0];
        if (!info) continue;
        if (
          info.mime &&
          !['image/jpeg', 'image/png', 'image/webp', 'image/gif'].includes(
            info.mime
          )
        ) {
          continue;
        }
        const thumb = info.thumburl || info.url;
        const full = info.url || info.thumburl;
        if (!thumb || !full || seenUrls.has(thumb)) continue;
        seenUrls.add(thumb);
        const cleanTitle = (page.title || '')
          .replace(/^File:/i, '')
          .replace(/\.[a-z0-9]+$/i, '')
          .replace(/_/g, ' ')
          .trim();
        images.push({
          id: `cimg_${page.pageid}`,
          title: cleanTitle || cleaned,
          thumbUrl: thumb,
          imageUrl: full,
          sourceUrl:
            info.descriptionurl ||
            `https://commons.wikimedia.org/wiki/${encodeURIComponent(
              page.title || ''
            )}`,
          sourceDomain: 'commons.wikimedia.org',
        });
      }
    }
  } finally {
    clearTimeout(timeoutId);
    signal?.removeEventListener('abort', onParentAbort);
  }

  if (images.length > 0) {
    await edgeEngine.setCachedWebResults(cacheKey, images);
  }

  return { images: images.slice(0, 24), fromCache: false };
}

/**
 * Fetches live web results with zero API keys:
 * 1. Queries DuckDuckGo Instant Answer API (AbstractText, AbstractURL, Heading, RelatedTopics).
 * 2. If DuckDuckGo returns few or empty results, supplements with Wikipedia OpenSearch API.
 */
async function fetchWebResults(
  queryText: string,
  signal?: AbortSignal
): Promise<{
  items: UnifiedSearchResult[];
  provider: 'duckduckgo' | 'duckduckgo+wikipedia';
  fromCache: boolean;
}> {
  const normalizedQuery = queryText.trim();
  if (!normalizedQuery) {
    return { items: [], provider: 'duckduckgo', fromCache: false };
  }

  const cacheKey = `ddg_v2:${normalizedQuery.toLowerCase()}`;
  const cached = await edgeEngine.getCachedWebResults<UnifiedSearchResult>(cacheKey);
  if (cached) {
    return { items: cached, provider: 'duckduckgo+wikipedia', fromCache: true };
  }

  const cleanWebQuery =
    normalizedQuery.replace(/\.con\b/gi, '').trim() || normalizedQuery;
  const results: UnifiedSearchResult[] = [];
  const seenUrls = new Set<string>();
  let usedWikipedia = false;

  const timeoutController = new AbortController();
  const timeoutId = setTimeout(() => timeoutController.abort(), 6500);
  const onParentAbort = () => timeoutController.abort();
  signal?.addEventListener('abort', onParentAbort, { once: true });

  try {
    try {
      const ddgEndpoint = `https://api.duckduckgo.com/?q=${encodeURIComponent(
        cleanWebQuery
      )}&format=json&no_html=1&skip_disambig=1`;

      const ddgRes = await fetch(ddgEndpoint, {
        signal: timeoutController.signal,
      });

      if (ddgRes.ok) {
        const ddg = (await ddgRes.json()) as DuckDuckGoResponse;

        if (ddg.AbstractURL && (ddg.Heading || ddg.AbstractText)) {
          const urlKey = ddg.AbstractURL.replace(/\/$/, '').toLowerCase();
          if (!seenUrls.has(urlKey)) {
            seenUrls.add(urlKey);
            const heading = stripHtml(ddg.Heading || cleanWebQuery);
            const snippet =
              stripHtml(ddg.AbstractText || '') ||
              `Overview and reference details for ${heading}.`;
            results.push({
              id: `ddg_abs_${ddg.AbstractURL}`,
              title: heading,
              url: ddg.AbstractURL,
              displayDomain: formatBreadcrumbUrl(ddg.AbstractURL),
              snippet,
              source: 'web',
              isConDomain: false,
              score: 120,
            });
          }
        }

        for (const direct of ddg.Results || []) {
          if (!direct.FirstURL || !direct.Text) continue;
          const urlKey = direct.FirstURL.replace(/\/$/, '').toLowerCase();
          if (seenUrls.has(urlKey)) continue;
          seenUrls.add(urlKey);
          const { title, snippet } = extractTitleAndSnippet(direct.Text);
          results.push({
            id: `ddg_res_${direct.FirstURL}`,
            title,
            url: direct.FirstURL,
            displayDomain: formatBreadcrumbUrl(direct.FirstURL),
            snippet,
            source: 'web',
            isConDomain: false,
            score: 110,
          });
        }

        const flatTopics: Array<{ FirstURL: string; Text: string }> = [];
        for (const topic of ddg.RelatedTopics || []) {
          if (topic.FirstURL && topic.Text) {
            flatTopics.push({ FirstURL: topic.FirstURL, Text: topic.Text });
          } else if (Array.isArray(topic.Topics)) {
            for (const nested of topic.Topics) {
              if (nested.FirstURL && nested.Text) {
                flatTopics.push({ FirstURL: nested.FirstURL, Text: nested.Text });
              }
            }
          }
        }

        for (const topic of flatTopics.slice(0, 8)) {
          const urlKey = topic.FirstURL.replace(/\/$/, '').toLowerCase();
          if (seenUrls.has(urlKey)) continue;
          seenUrls.add(urlKey);
          const { title, snippet } = extractTitleAndSnippet(topic.Text);
          results.push({
            id: `ddg_top_${topic.FirstURL}`,
            title,
            url: topic.FirstURL,
            displayDomain: formatBreadcrumbUrl(topic.FirstURL),
            snippet,
            source: 'web',
            isConDomain: false,
            score: 95,
          });
        }
      }
    } catch (err) {
      if ((err as Error)?.name === 'AbortError' && signal?.aborted) {
        throw err;
      }
    }

    if (results.length < DDG_SUPPLEMENT_THRESHOLD) {
      try {
        const wikiEndpoint = `https://en.wikipedia.org/w/api.php?action=opensearch&search=${encodeURIComponent(
          cleanWebQuery
        )}&limit=6&format=json&origin=*`;

        const wikiRes = await fetch(wikiEndpoint, {
          signal: timeoutController.signal,
        });

        if (wikiRes.ok) {
          const wikiData = (await wikiRes.json()) as WikipediaOpenSearchResponse;
          const titles = Array.isArray(wikiData?.[1]) ? wikiData[1] : [];
          const descriptions = Array.isArray(wikiData?.[2]) ? wikiData[2] : [];
          const urls = Array.isArray(wikiData?.[3]) ? wikiData[3] : [];

          for (let i = 0; i < titles.length; i++) {
            const title = stripHtml(String(titles[i] || ''));
            const url = String(urls[i] || '').trim();
            if (!title || !url) continue;

            const urlKey = url.replace(/\/$/, '').toLowerCase();
            if (seenUrls.has(urlKey)) continue;
            seenUrls.add(urlKey);
            usedWikipedia = true;

            const rawDesc = stripHtml(String(descriptions[i] || ''));
            results.push({
              id: `wiki_os_${i}_${url}`,
              title: `${title} — Wikipedia`,
              url,
              displayDomain: formatBreadcrumbUrl(url),
              snippet:
                rawDesc ||
                `Reference encyclopedia entry for ${title} on Wikipedia.`,
              source: 'web',
              isConDomain: false,
              score: 90 - i,
            });
          }
        }
      } catch (err) {
        if ((err as Error)?.name === 'AbortError' && signal?.aborted) {
          throw err;
        }
      }
    }
  } finally {
    clearTimeout(timeoutId);
    signal?.removeEventListener('abort', onParentAbort);
  }

  if (results.length > 0) {
    await edgeEngine.setCachedWebResults(cacheKey, results);
  }

  return {
    items: results,
    provider: usedWikipedia ? 'duckduckgo+wikipedia' : 'duckduckgo',
    fromCache: false,
  };
}

/**
 * Performs unified hybrid search across web, photos, and local .con/Firebase sites.
 */
export async function executeHybridSearch(
  queryText: string,
  filter: SearchFilterTab,
  options?: {
    signal?: AbortSignal;
    onLocalReady?: (localResults: UnifiedSearchResult[]) => void;
  }
): Promise<SearchResponse> {
  const startedAt = performance.now();
  await edgeEngine.init();

  if (filter === 'images') {
    const imgResponse = await executeImageSearch(queryText, options?.signal);
    return {
      results: [],
      images: imgResponse.images,
      elapsedMs: Math.max(1, Math.round(performance.now() - startedAt)),
      webProvider: 'wikimedia-images',
      fromCache: imgResponse.fromCache,
    };
  }

  const localMatches = edgeEngine
    .searchLocal(queryText, filter)
    .map(({ site, score }) => siteToUnifiedResult(site, score));

  if (options?.onLocalReady && localMatches.length > 0) {
    options.onLocalReady(localMatches);
  }

  if (filter === 'con') {
    return {
      results: localMatches,
      images: [],
      elapsedMs: Math.max(1, Math.round(performance.now() - startedAt)),
      webProvider: 'local-only',
      fromCache: true,
    };
  }

  const trimmed = queryText.trim();
  if (!trimmed) {
    return {
      results: localMatches,
      images: [],
      elapsedMs: Math.max(1, Math.round(performance.now() - startedAt)),
      webProvider: 'local-only',
      fromCache: true,
    };
  }

  const webResponse = await fetchWebResults(trimmed, options?.signal);

  const seenDomainsOrUrls = new Set<string>(
    localMatches.map((item) => item.url.replace(/\/$/, '').toLowerCase())
  );

  const blended: UnifiedSearchResult[] = [...localMatches];
  for (const webItem of webResponse.items) {
    const key = webItem.url.replace(/\/$/, '').toLowerCase();
    if (!seenDomainsOrUrls.has(key)) {
      seenDomainsOrUrls.add(key);
      blended.push(webItem);
    }
  }

  return {
    results: blended,
    images: [],
    elapsedMs: Math.max(1, Math.round(performance.now() - startedAt)),
    webProvider: webResponse.provider,
    fromCache: webResponse.fromCache,
  };
}

export type DirectWebsiteResolution =
  | { action: 'navigate'; url: string }
  | { action: 'open_modal'; result: UnifiedSearchResult };

/**
 * Resolves a direct URL or domain query so searching with a URL enters the target website immediately.
 */
export async function resolveDirectWebsiteEntry(
  rawQuery: string,
  signal?: AbortSignal
): Promise<DirectWebsiteResolution | null> {
  const trimmed = rawQuery.trim();
  if (!trimmed || /\s/.test(trimmed) || trimmed.includes('@')) {
    return null;
  }

  await edgeEngine.init();

  const parsedAny = parseAndValidateSiteUrl(trimmed);
  if (!parsedAny.valid) {
    return null;
  }

  const edgeSite = edgeEngine.getSiteByDomain(parsedAny.normalizedDomain);
  const directWeb = detectDirectWebInput(trimmed);

  if (!edgeSite && !directWeb) {
    return null;
  }

  const targetDomain = edgeSite?.normalizedDomain || parsedAny.normalizedDomain;

  // Check if this domain has a hosted File Manager site on Matore
  try {
    const manifestController = new AbortController();
    const timeoutId = window.setTimeout(() => manifestController.abort(), 1500);
    const onParentAbort = () => manifestController.abort();
    signal?.addEventListener('abort', onParentAbort, { once: true });

    try {
      const res = await fetch(
        `/api/hosted-manifest/${encodeURIComponent(targetDomain)}`,
        { signal: manifestController.signal }
      );
      if (res.ok) {
        const manifest = (await res.json()) as {
          hasHostedSite?: boolean;
          entryUrl?: string;
        };
        if (manifest.hasHostedSite && manifest.entryUrl) {
          return { action: 'navigate', url: manifest.entryUrl };
        }
      }
    } finally {
      window.clearTimeout(timeoutId);
      signal?.removeEventListener('abort', onParentAbort);
    }
  } catch (err) {
    if ((err as Error)?.name === 'AbortError' && signal?.aborted) {
      throw err;
    }
  }

  if (edgeSite) {
    if (edgeSite.isConDomain || edgeSite.normalizedDomain.endsWith('.con')) {
      return {
        action: 'navigate',
        url: `/hosted/${edgeSite.normalizedDomain}/`,
      };
    }
    const safeTarget = toSafeHttpUrl(edgeSite.targetUrl);
    if (safeTarget) {
      return { action: 'navigate', url: safeTarget };
    }
  }

  // Any .con domain entered directly (e.g. "aurora.con", "mysite.con") navigates directly to hosted viewer
  if (parsedAny.isConDomain) {
    return {
      action: 'navigate',
      url: `/hosted/${parsedAny.normalizedDomain}/`,
    };
  }

  const safeDirectUrl = toSafeHttpUrl(parsedAny.canonicalUrl);
  if (!safeDirectUrl) {
    return null;
  }

  return { action: 'navigate', url: safeDirectUrl };
}

