import { BLUEPRINT_LIMITS } from '../config/searchConfig';

export interface ParsedSiteUrl {
  valid: boolean;
  error?: string;
  canonicalUrl: string;
  normalizedDomain: string;
  isConDomain: boolean;
  isSubdomain: boolean;
}

/**
 * Normalizes and validates a user-entered URL or domain (.con, root domain, or subdomain).
 */
export function parseAndValidateSiteUrl(rawInput: string): ParsedSiteUrl {
  const trimmed = rawInput.trim();
  if (!trimmed) {
    return {
      valid: false,
      error: 'Please enter a website URL or .con domain.',
      canonicalUrl: '',
      normalizedDomain: '',
      isConDomain: false,
      isSubdomain: false,
    };
  }

  // Reject dangerous or unsupported protocols immediately
  if (/^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(trimmed) && !/^https?:\/\//i.test(trimmed)) {
    return {
      valid: false,
      error: 'Only http:// or https:// URLs and domain names are supported.',
      canonicalUrl: '',
      normalizedDomain: '',
      isConDomain: false,
      isSubdomain: false,
    };
  }

  const withProtocol = /^https?:\/\//i.test(trimmed) ? trimmed : `https://${trimmed}`;

  let parsed: URL;
  try {
    parsed = new URL(withProtocol);
  } catch {
    return {
      valid: false,
      error: 'Enter a valid domain or URL (e.g. mybrand.con or app.kesug.com).',
      canonicalUrl: '',
      normalizedDomain: '',
      isConDomain: false,
      isSubdomain: false,
    };
  }

  const hostname = parsed.hostname.toLowerCase();

  if (
    hostname.length < BLUEPRINT_LIMITS.DOMAIN_MIN ||
    hostname.length > BLUEPRINT_LIMITS.DOMAIN_MAX ||
    !hostname.includes('.') ||
    hostname.startsWith('.') ||
    hostname.endsWith('.') ||
    hostname.includes('..') ||
    !BLUEPRINT_LIMITS.DOMAIN_PATTERN.test(hostname)
  ) {
    return {
      valid: false,
      error: 'Enter a valid domain with an extension (e.g. mybrand.con or blog.mybrand.con).',
      canonicalUrl: '',
      normalizedDomain: '',
      isConDomain: false,
      isSubdomain: false,
    };
  }

  const labels = hostname.split('.').filter(Boolean);
  if (labels.some((label) => label.startsWith('-') || label.endsWith('-'))) {
    return {
      valid: false,
      error: 'Domain labels cannot start or end with a hyphen.',
      canonicalUrl: '',
      normalizedDomain: '',
      isConDomain: false,
      isSubdomain: false,
    };
  }

  // Clean trailing slash on root paths for crisp display
  const pathPart = parsed.pathname === '/' && !parsed.search && !parsed.hash ? '' : `${parsed.pathname}${parsed.search}${parsed.hash}`;
  const canonicalUrl = `${parsed.protocol}//${hostname}${parsed.port ? `:${parsed.port}` : ''}${pathPart}`;

  if (
    canonicalUrl.length < BLUEPRINT_LIMITS.URL_MIN ||
    canonicalUrl.length > BLUEPRINT_LIMITS.URL_MAX ||
    !BLUEPRINT_LIMITS.URL_PATTERN.test(canonicalUrl)
  ) {
    return {
      valid: false,
      error: 'URL exceeds allowed length or contains unsupported characters.',
      canonicalUrl: '',
      normalizedDomain: '',
      isConDomain: false,
      isSubdomain: false,
    };
  }

  const isConDomain = hostname.endsWith('.con');
  const isSubdomain = labels.length >= 3;

  return {
    valid: true,
    canonicalUrl,
    normalizedDomain: hostname,
    isConDomain,
    isSubdomain,
  };
}

/**
 * Formats a full URL into a clean, readable search breadcrumb.
 * Example: https://docs.matore.con/guides/edge -> docs.matore.con › guides › edge
 */
export function formatBreadcrumbUrl(rawUrl: string): string {
  try {
    const parsed = new URL(rawUrl.startsWith('http') ? rawUrl : `https://${rawUrl}`);
    const host = parsed.hostname.replace(/^www\./, '');
    const segments = parsed.pathname
      .split('/')
      .map((s) => {
        try {
          return decodeURIComponent(s);
        } catch {
          return s;
        }
      })
      .filter(Boolean);

    if (segments.length === 0) return host;
    const shown = segments.slice(0, 3).join(' › ');
    return `${host} › ${shown}${segments.length > 3 ? ' › …' : ''}`;
  } catch {
    return rawUrl.replace(/^https?:\/\//, '').replace(/\/$/, '');
  }
}

/**
 * Safely strips HTML tags and decodes common entities from external search snippets.
 */
export function stripHtml(input: string): string {
  if (!input) return '';
  return input
    .replace(/<[^>]*>/g, ' ')
    .replace(/&quot;/g, '"')
    .replace(/&#039;|&apos;/g, "'")
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&nbsp;/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * Normalizes a comma-separated keywords string into a bounded array matching Firestore rules.
 */
export function parseKeywordsInput(rawKeywords: string): string[] {
  const seen = new Set<string>();
  const result: string[] = [];

  for (const part of rawKeywords.split(',')) {
    const cleaned = part.trim().slice(0, BLUEPRINT_LIMITS.KEYWORD_MAX_LENGTH);
    if (!cleaned) continue;
    const lower = cleaned.toLowerCase();
    if (seen.has(lower)) continue;
    seen.add(lower);
    result.push(cleaned);
    if (result.length >= BLUEPRINT_LIMITS.KEYWORDS_MAX_COUNT) break;
  }

  return result;
}

/**
 * Generates a Firestore-safe deterministic document ID from a normalized domain.
 */
export function domainToDocId(normalizedDomain: string): string {
  const cleaned = normalizedDomain
    .toLowerCase()
    .replace(/[^a-z0-9_-]/g, '_')
    .replace(/_+/g, '_')
    .slice(0, 110);
  return `site_${cleaned}`;
}

/**
 * Ensures an external URL uses http:// or https:// before rendering in href/src attributes.
 */
export function toSafeHttpUrl(rawUrl?: string | null): string {
  const trimmed = (rawUrl || '').trim();
  if (!trimmed) return '';
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol === 'http:' || parsed.protocol === 'https:') {
      return parsed.toString();
    }
  } catch {
    // Reject relative/malformed strings unless clearly domain-like
  }
  return '';
}

const KNOWN_WEB_TLDS = new Set([
  'com', 'org', 'net', 'edu', 'gov', 'mil', 'int', 'io', 'co', 'ai', 'app',
  'dev', 'me', 'info', 'biz', 'xyz', 'site', 'online', 'store', 'shop', 'tech',
  'cloud', 'club', 'pro', 'live', 'news', 'blog', 'wiki', 'tv', 'gg', 'fm',
  'cc', 'to', 'ly', 'icu', 'top', 'vip', 'fun', 'world', 'space', 'studio',
  'design', 'agency', 'digital', 'media', 'network', 'solutions', 'systems',
  'services', 'academy', 'school', 'center', 'group', 'team', 'work', 'life',
  'zone', 'page', 'link', 'click', 'email', 'uk', 'us', 'ca', 'au', 'de',
  'fr', 'jp', 'cn', 'in', 'bd', 'pk', 'sg', 'my', 'id', 'ph', 'vn', 'th',
  'kr', 'tw', 'hk', 'ru', 'br', 'mx', 'ar', 'cl', 'za', 'ng', 'ke', 'eg',
  'ae', 'sa', 'tr', 'it', 'es', 'pt', 'nl', 'be', 'ch', 'at', 'se', 'no',
  'dk', 'fi', 'pl', 'cz', 'gr', 'ie', 'nz', 'eu', 'asia', 'con',
  'gd', 'nf', 'tk', 'ml', 'ga', 'cf', 'gq', 'pw', 'buzz', 'lol',
]);

/**
 * Detects whether a search bar submission is a direct website URL or domain name.
 */
export function detectDirectWebInput(rawInput: string): ParsedSiteUrl | null {
  const trimmed = rawInput.trim();
  if (!trimmed || /\s/.test(trimmed) || trimmed.includes('@')) {
    return null;
  }

  const hasExplicitScheme = /^https?:\/\//i.test(trimmed);
  const hasWwwPrefix = /^www\./i.test(trimmed);
  const parsed = parseAndValidateSiteUrl(trimmed);
  if (!parsed.valid) {
    if (hasExplicitScheme && trimmed.length <= 2048) {
      try {
        const u = new URL(trimmed);
        const host = u.hostname.toLowerCase();
        if (host && host.includes('.')) {
          return {
            valid: true,
            canonicalUrl: u.toString(),
            normalizedDomain: host,
            isConDomain: host.endsWith('.con'),
            isSubdomain: host.split('.').length >= 3,
          };
        }
      } catch {
        return null;
      }
    }
    return null;
  }

  const tld = parsed.normalizedDomain.split('.').pop() || '';
  if (!hasExplicitScheme && !hasWwwPrefix && !KNOWN_WEB_TLDS.has(tld)) {
    return null;
  }

  return parsed;
}

/**
 * Extracts the real hostname from either a regular URL (https://aurora.con)
 * or an internal Matore hosted route (/hosted/aurora.con/).
 */
export function extractDomainFromResultUrl(
  rawUrl: string,
  fallbackDomain?: string
): string {
  const trimmed = (rawUrl || '').trim();
  const hostedMatch = /(?:^|\/)hosted\/([^/?#]+)/i.exec(trimmed);
  if (hostedMatch?.[1]) {
    try {
      return decodeURIComponent(hostedMatch[1]).toLowerCase();
    } catch {
      return hostedMatch[1].toLowerCase();
    }
  }

  if (trimmed) {
    try {
      const candidate = /^https?:\/\//i.test(trimmed)
        ? trimmed
        : `https://${trimmed.replace(/^\/+/, '')}`;
      const host = new URL(candidate).hostname.toLowerCase();
      if (host && host !== 'hosted') {
        return host;
      }
    } catch {
      // Fall through to fallback
    }
  }

  if (fallbackDomain) {
    const firstPart = fallbackDomain.split('›')[0].trim().toLowerCase();
    return firstPart.replace(/^https?:\/\//i, '').split('/')[0];
  }

  return '';
}


