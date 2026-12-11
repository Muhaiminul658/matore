import { detectDirectWebInput } from './domainUtils';

const KNOWN_COMPANY_OR_BRAND_TERMS = new Set([
  'google',
  'openai',
  'apple',
  'microsoft',
  'meta',
  'facebook',
  'instagram',
  'whatsapp',
  'youtube',
  'amazon',
  'netflix',
  'tesla',
  'spacex',
  'nvidia',
  'amd',
  'intel',
  'samsung',
  'sony',
  'toyota',
  'honda',
  'nike',
  'adidas',
  'daraz',
  'bkash',
  'nagad',
  'rocket',
  'upay',
  'pathao',
  'foodpanda',
  'chaldal',
  'rokomari',
  'bikroy',
  'grameenphone',
  'robi',
  'airtel',
  'banglalink',
  'teletalk',
  'walton',
  'beximco',
  'aarong',
  'startech',
  'ryans',
  'matore',
  'mtail',
  'spotify',
  'discord',
  'telegram',
  'tiktok',
  'twitter',
  'x',
  'adobe',
  'oracle',
  'ibm',
  'paypal',
  'stripe',
  'vercel',
  'render',
  'firebase',
  'cloudflare',
  'github',
  'gitlab',
  'reddit',
  'linkedin',
  'wikipedia',
  'wikimedia',
  'zoom',
  'slack',
  'notion',
  'figma',
  'canva',
  'shopify',
  'wordpress',
  'airbnb',
  'uber',
  'grab',
  'anthropic',
  'perplexity',
  'deepseek',
  'mistral',
  'xiaomi',
  'vivo',
  'oppo',
  'realme',
  'oneplus',
  'asus',
  'lenovo',
  'dell',
  'hp',
  'acer',
  'msi',
  'starbucks',
  'walmart',
  'alibaba',
  'aliexpress',
  'shopee',
  'fedex',
  'dhl',
  'visa',
  'mastercard',
  'binance',
]);

const NAVIGATIONAL_SUFFIXES = new Set([
  'inc',
  'ltd',
  'limited',
  'corp',
  'corporation',
  'llc',
  'plc',
  'pvt',
  'co',
  'group',
  'motors',
  'bank',
  'pay',
  'app',
  'login',
  'signin',
  'signup',
  'official',
  'website',
  'site',
  'portal',
  'shop',
  'store',
  'mall',
  'bd',
  'bangladesh',
  'india',
  'usa',
  'uk',
  'global',
  'tech',
  'technologies',
  'systems',
  'solutions',
  'labs',
  'studio',
  'media',
  'cloud',
  'ai',
  'mail',
  'support',
  'care',
  'download',
  'online',
  'careers',
  'jobs',
]);

const ENGLISH_QUESTION_START =
  /^(what|whats|what's|why|how|when|where|who|who's|whom|whose|which|can|could|would|should|is|are|am|was|were|do|does|did|will|won't|explain|define|describe|compare|solve|calculate|compute|convert|translate|summarize|tell\s+me|teach\s+me|show\s+me|give\s+me|list|name\s+the|best\s+way\s+to|steps\s+to|how\s+to|why\s+do|why\s+does|why\s+is|why\s+are|what\s+is|what\s+are|difference\s+between|pros\s+and\s+cons|advantages\s+of|disadvantages\s+of|meaning\s+of|fix|debug|write)\b/i;

const ENGLISH_QUESTION_INLINE =
  /\b(what\s+is|what\s+are|what\s+does|why\s+is|why\s+are|why\s+do|why\s+does|how\s+to|how\s+do|how\s+does|how\s+can|how\s+much|how\s+many|how\s+long|how\s+old|how\s+far|difference\s+between|compared\s+to|versus|vs\.?|meaning\s+of|definition\s+of|pros\s+and\s+cons|step\s+by\s+step|cause\s+of|causes\s+of|symptoms\s+of|benefits\s+of|formula\s+for|example\s+of|examples\s+of)\b/i;

const BENGALI_UNICODE_QUESTION =
  /(?:^|[\s,।?!])(কী|কি|কেন|কিভাবে|কীভাবে|কখন|কোথায়|কোথায়|কবে|কে|কারা|কাদের|কোনটি|কোনটা|কত|কয়টি|কয়টা|কাকে|কিসের|ব্যাখ্যা|অর্থ|পার্থক্য|সমাধান|উপায়|উপায়|নিয়ম|নিয়ম|সংজ্ঞা|কারণ|সুবিধা|অসুবিধা|বলুন|বলো|জানাও|লিখুন|লেখো)(?:$|[\s,।?!])/u;

const BANGLISH_QUESTION =
  /\b(kivabe|kibhabe|ki\s+vabe|ki\s+bhabe|keno|kothay|kothai|kokhon|kobe|koto|koyta|koyti|konta|konti|kon\s+ta|mane\s+ki|artho\s+ki|parthokko|somadhan|shomadhan|upay|niyom|bujhao|bujhiye|bolo|bolun|lekho|ki\s+hoy|ki\s+kore|keno\s+hoy|ke\s+baniyeche|ke\s+banayeche|kar\s+malik|malik\s+ke)\b/i;

const BANGLISH_TRAILING_KI = /\b(ki|keno|kivabe|kibhabe|kothay|kokhon|koto)\??$/i;

const MATH_EXPRESSION =
  /^\s*[-+]?(?:\d+(?:\.\d+)?|\([^)]+\))(?:\s*(?:[+\-*/^%]|\bmod\b)\s*[-+]?(?:\d+(?:\.\d+)?|\([^)]+\)))+\s*\??\s*$/i;

const UNIT_OR_CURRENCY_CONVERT =
  /^\s*\d+(?:\.\d+)?\s*[a-z°$€£৳]+\s+(?:to|in|into)\s+[a-z°$€£৳]+\s*\??\s*$/i;

function looksLikeBareUrlOrDomain(trimmed: string): boolean {
  if (!trimmed) return true;
  if (/^https?:\/\//i.test(trimmed) || /^www\./i.test(trimmed)) return true;
  if (/^localhost(?::\d+)?(?:\/.*)?$/i.test(trimmed)) return true;
  if (/^\d{1,3}(?:\.\d{1,3}){3}(?::\d+)?(?:\/.*)?$/.test(trimmed)) return true;

  // Single token with dot/slash/email (strip trailing punctuation for safety)
  const stripped = trimmed.replace(/[?!.,;:]+$/, '');
  if (!/\s/.test(stripped)) {
    if (stripped.includes('@')) return true;
    if (stripped.includes('/') && /\.[a-z]{2,}/i.test(stripped)) return true;
    if (detectDirectWebInput(stripped)) return true;
    if (/^[a-z0-9-]+(?:\.[a-z0-9-]+)+$/i.test(stripped)) return true;
  }

  return false;
}

function isPureCompanyOrBrandQuery(trimmed: string): boolean {
  const withoutTrailingQ = trimmed.replace(/[?؟!.,]+$/, '').trim();
  if (!withoutTrailingQ) return true;

  const words = withoutTrailingQ
    .toLowerCase()
    .split(/\s+/)
    .map((w) => w.replace(/[^\p{L}\p{N}]/gu, ''))
    .filter(Boolean);

  if (words.length === 0) return false;
  if (words.length === 1 && KNOWN_COMPANY_OR_BRAND_TERMS.has(words[0])) {
    return true;
  }

  if (
    words.length <= 3 &&
    words.some((w) => KNOWN_COMPANY_OR_BRAND_TERMS.has(w)) &&
    words.every(
      (w) => KNOWN_COMPANY_OR_BRAND_TERMS.has(w) || NAVIGATIONAL_SUFFIXES.has(w)
    )
  ) {
    return true;
  }

  return false;
}

/**
 * Data-saving intent gate:
 * - Returns FALSE for direct URLs, domains (.con/.com/...), emails, company/brand names, and non-question keyword lookups.
 * - Returns TRUE only when the user actually asks a question, explanation, comparison, math, or how-to query.
 */
export function shouldTriggerAiSearch(rawQuery: string, tab: string = 'all'): boolean {
  if (tab !== 'all' && tab !== 'web') {
    return false;
  }

  const trimmed = rawQuery.trim();
  if (trimmed.length < 3 || trimmed.length > 500) {
    return false;
  }

  // 1. Direct URL, domain, email, or IP -> never invoke AI
  if (looksLikeBareUrlOrDomain(trimmed)) {
    return false;
  }

  // 2. Pure company / brand / navigational phrase -> never invoke AI
  if (isPureCompanyOrBrandQuery(trimmed)) {
    return false;
  }

  // 3. Explicit math or unit/currency conversion -> invoke AI
  if (MATH_EXPRESSION.test(trimmed) || UNIT_OR_CURRENCY_CONVERT.test(trimmed)) {
    return true;
  }

  // 4. Question punctuation with >= 2 words (or non-company Bengali/question token)
  const words = trimmed.split(/\s+/).filter(Boolean);
  const endsWithQuestionMark = /[?؟]$/.test(trimmed);

  if (BENGALI_UNICODE_QUESTION.test(trimmed)) {
    return words.length >= 2 || endsWithQuestionMark;
  }

  if (BANGLISH_QUESTION.test(trimmed) || (words.length >= 2 && BANGLISH_TRAILING_KI.test(trimmed))) {
    return true;
  }

  if (ENGLISH_QUESTION_START.test(trimmed) && words.length >= 2) {
    return true;
  }

  if (ENGLISH_QUESTION_INLINE.test(trimmed) && words.length >= 2) {
    return true;
  }

  if (endsWithQuestionMark && words.length >= 2) {
    // Reject "https://google.com ?" or "example.com ?"
    const firstNoQ = trimmed.replace(/[?؟]+$/, '').trim();
    if (!looksLikeBareUrlOrDomain(firstNoQ) && !isPureCompanyOrBrandQuery(firstNoQ)) {
      return true;
    }
  }

  return false;
}
