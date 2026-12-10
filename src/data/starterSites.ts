export interface IndexedSiteRecord {
  id: string;
  ownerId: string;
  url: string;
  normalizedDomain: string;
  isConDomain: boolean;
  isSubdomain: boolean;
  displayName: string;
  description: string;
  keywords: string[];
  targetUrl: string;
  visibility: 'public' | 'private';
  updatedAtMs: number;
  isStarter?: boolean;
}

export const STARTER_SITES: IndexedSiteRecord[] = [
  {
    id: 'starter_matore_con',
    ownerId: 'system',
    url: 'https://matore.con',
    normalizedDomain: 'matore.con',
    isConDomain: true,
    isSubdomain: false,
    displayName: 'Matore Network — Hybrid Search & .con Directory',
    description:
      'Discover independent .con websites, subdomains, and open web knowledge through a fast local-edge hybrid search engine.',
    keywords: ['matore', 'search', 'con', 'directory', 'hybrid', 'index'],
    targetUrl: '',
    visibility: 'public',
    updatedAtMs: 1765363200000,
    isStarter: true,
  },
  {
    id: 'starter_docs_matore_con',
    ownerId: 'system',
    url: 'https://docs.matore.con',
    normalizedDomain: 'docs.matore.con',
    isConDomain: true,
    isSubdomain: true,
    displayName: 'Matore Webmaster Docs — Registering .con Domains & Subdomains',
    description:
      'Step-by-step documentation on claiming custom .con domains, configuring display titles, and syncing with the browser edge cache.',
    keywords: ['docs', 'webmaster', 'con', 'subdomain', 'guide', 'seo'],
    targetUrl: '',
    visibility: 'public',
    updatedAtMs: 1765363200000,
    isStarter: true,
  },
  {
    id: 'starter_aurora_con',
    ownerId: 'system',
    url: 'https://aurora.con',
    normalizedDomain: 'aurora.con',
    isConDomain: true,
    isSubdomain: false,
    displayName: 'Aurora Studio — Editorial Typography & Interface Architecture',
    description:
      'Independent design laboratory crafting restrained digital typography systems, readable web layouts, and neutral color palettes.',
    keywords: ['aurora', 'design', 'typography', 'ui', 'editorial', 'con'],
    targetUrl: '',
    visibility: 'public',
    updatedAtMs: 1765363200000,
    isStarter: true,
  },
  {
    id: 'starter_blog_aurora_con',
    ownerId: 'system',
    url: 'https://blog.aurora.con',
    normalizedDomain: 'blog.aurora.con',
    isConDomain: true,
    isSubdomain: true,
    displayName: 'Aurora Journal — Notes on Minimalist Web Engineering',
    description:
      'Essays on zero-latency browser indexing, lightweight static architecture, and distraction-free reading experiences.',
    keywords: ['aurora', 'blog', 'journal', 'web', 'minimalism'],
    targetUrl: '',
    visibility: 'public',
    updatedAtMs: 1765363200000,
    isStarter: true,
  },
  {
    id: 'starter_pulse_con',
    ownerId: 'system',
    url: 'https://pulse.con',
    normalizedDomain: 'pulse.con',
    isConDomain: true,
    isSubdomain: false,
    displayName: 'Pulse Weather & Climate Almanac',
    description:
      'Clean regional atmospheric observations, seasonal climate normals, and zero-tracker weather summaries.',
    keywords: ['pulse', 'weather', 'climate', 'forecast', 'almanac'],
    targetUrl: '',
    visibility: 'public',
    updatedAtMs: 1765363200000,
    isStarter: true,
  },
  {
    id: 'starter_atlas_con',
    ownerId: 'system',
    url: 'https://atlas.con',
    normalizedDomain: 'atlas.con',
    isConDomain: true,
    isSubdomain: false,
    displayName: 'Atlas Open Reference — Science, History & Computing',
    description:
      'Curated reference entries covering distributed systems, astronomy, mathematics, and modern browser runtimes.',
    keywords: ['atlas', 'reference', 'science', 'computing', 'encyclopedia'],
    targetUrl: '',
    visibility: 'public',
    updatedAtMs: 1765363200000,
    isStarter: true,
  },
  {
    id: 'starter_app_kesug_com',
    ownerId: 'system',
    url: 'https://app.kesug.com',
    normalizedDomain: 'app.kesug.com',
    isConDomain: false,
    isSubdomain: true,
    displayName: 'Kesug App Portal — Community Subdomain Showcase',
    description:
      'Directory of independent developer utilities, lightweight web apps, and student projects hosted on custom subdomains.',
    keywords: ['kesug', 'subdomain', 'hosting', 'apps', 'developer'],
    targetUrl: 'https://kesug.com',
    visibility: 'public',
    updatedAtMs: 1765363200000,
    isStarter: true,
  },
  {
    id: 'starter_studio_42web_io',
    ownerId: 'system',
    url: 'https://studio.42web.io',
    normalizedDomain: 'studio.42web.io',
    isConDomain: false,
    isSubdomain: true,
    displayName: '42Web Studio — Static Microsites & Portfolio Index',
    description:
      'Fast, portable static websites and personal portfolios deployed on custom 42web.io subdomains.',
    keywords: ['42web', 'studio', 'portfolio', 'static', 'subdomain'],
    targetUrl: 'https://42web.io',
    visibility: 'public',
    updatedAtMs: 1765363200000,
    isStarter: true,
  },
];
