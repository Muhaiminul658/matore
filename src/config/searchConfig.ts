import firebaseAppletConfig from '../../firebase-applet-config.json';

/**
 * ============================================================================
 * MATORE SEARCH — CORE CONFIGURATION
 * ============================================================================
 * firebaseConfig: Loaded from the provisioned firebase-applet-config.json.
 * Web results are served directly with zero API keys via DuckDuckGo Instant
 * Answer + Wikipedia OpenSearch, blended with Firebase & Local Edge cache.
 * ============================================================================
 */
export const firebaseConfig = firebaseAppletConfig;

/**
 * Validation constants synchronized verbatim with firebase-blueprint.json & firestore.rules.
 */
export const BLUEPRINT_LIMITS = {
  ID_PATTERN: /^[a-zA-Z0-9_-]+$/,
  URL_PATTERN: /^https?:\/\/[a-zA-Z0-9.-]+(:[0-9]{1,5})?([/?#].*)?$/,
  DOMAIN_PATTERN: /^[a-z0-9.-]+$/,
  URL_MIN: 4,
  URL_MAX: 512,
  DOMAIN_MIN: 3,
  DOMAIN_MAX: 253,
  DISPLAY_NAME_MIN: 1,
  DISPLAY_NAME_MAX: 120,
  DESCRIPTION_MIN: 1,
  DESCRIPTION_MAX: 360,
  KEYWORDS_MAX_COUNT: 12,
  KEYWORD_MAX_LENGTH: 48,
} as const;
