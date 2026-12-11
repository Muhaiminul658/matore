import { edgeEngine, type SearchFilterTab } from './edgeEngine';
import { shouldTriggerAiSearch } from '../utils/aiIntent';

export interface AiSearchSource {
  title: string;
  url: string;
  domain: string;
}

export interface AiSearchAnswer {
  query: string;
  lines: string[];
  sources: AiSearchSource[];
  cached: boolean;
}

const AI_DISABLED_STORAGE_KEY = 'matore_ai_paused';

export function isAiSearchPaused(): boolean {
  try {
    return localStorage.getItem(AI_DISABLED_STORAGE_KEY) === '1';
  } catch {
    return false;
  }
}

export function setAiSearchPaused(paused: boolean): void {
  try {
    if (paused) {
      localStorage.setItem(AI_DISABLED_STORAGE_KEY, '1');
    } else {
      localStorage.removeItem(AI_DISABLED_STORAGE_KEY);
    }
  } catch {
    // Ignore storage errors
  }
}

export async function fetchDataSavingAiAnswer(
  rawQuery: string,
  tab: SearchFilterTab,
  signal?: AbortSignal
): Promise<AiSearchAnswer | null> {
  const trimmed = rawQuery.trim();
  if (isAiSearchPaused() || !shouldTriggerAiSearch(trimmed, tab)) {
    return null;
  }

  const normalizedKey = `ai_v2:${trimmed.toLowerCase().replace(/\s+/g, ' ')}`;
  const localCached = await edgeEngine.getCachedWebResults<AiSearchAnswer>(normalizedKey);
  if (localCached && Array.isArray(localCached[0]?.lines) && localCached[0].lines.length > 0) {
    return {
      ...localCached[0],
      cached: true,
    };
  }

  const timeoutController = new AbortController();
  const timeoutId = window.setTimeout(() => timeoutController.abort(), 14000);
  const onParentAbort = () => timeoutController.abort();
  signal?.addEventListener('abort', onParentAbort, { once: true });

  try {
    const res = await fetch('/api/ai-search', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ query: trimmed }),
      signal: timeoutController.signal,
    });

    const data = (await res.json().catch(() => ({}))) as {
      skipped?: boolean;
      lines?: unknown[];
      sources?: Array<{ title?: unknown; url?: unknown; domain?: unknown }>;
      cached?: boolean;
      error?: string;
    };

    if (!res.ok) {
      throw new Error(data.error || 'Unable to load AI answer.');
    }

    const lines = Array.isArray(data.lines)
      ? data.lines.map((l) => String(l || '').trim()).filter(Boolean).slice(0, 3)
      : [];

    if (data.skipped || lines.length === 0) {
      return null;
    }

    const sources: AiSearchSource[] = Array.isArray(data.sources)
      ? data.sources
          .map((s) => ({
            title: String(s?.title || '').trim(),
            url: String(s?.url || '').trim(),
            domain: String(s?.domain || '').trim(),
          }))
          .filter((s) => Boolean(s.url && s.domain))
          .slice(0, 3)
      : [];

    const result: AiSearchAnswer = {
      query: trimmed,
      lines,
      sources,
      cached: Boolean(data.cached),
    };

    await edgeEngine.setCachedWebResults(normalizedKey, [result]);
    return result;
  } catch (err) {
    if ((err as Error)?.name === 'AbortError') {
      if (signal?.aborted) {
        throw err;
      }
      throw new Error('AI answer timed out.');
    }
    throw err;
  } finally {
    window.clearTimeout(timeoutId);
    signal?.removeEventListener('abort', onParentAbort);
  }
}
