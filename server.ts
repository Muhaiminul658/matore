import crypto from 'node:crypto';
import dns from 'node:dns/promises';
import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import dotenv from 'dotenv';
import express from 'express';
import type { NextFunction, Request, Response } from 'express';
import nodemailer from 'nodemailer';
import { GoogleGenAI, Type } from '@google/genai';

dotenv.config();

const PORT = 3000;
const IS_PROD = process.env.NODE_ENV === 'production';

const DATA_DIR = process.env.MATORE_DATA_DIR?.trim()
  ? path.resolve(process.env.MATORE_DATA_DIR.trim())
  : path.resolve(process.cwd(), '.data');
const STORE_PATH = path.resolve(DATA_DIR, 'matore_store.json');
const SITE_FILES_ROOT = path.resolve(DATA_DIR, 'site_files');
const SESSION_KEY_PATH = path.resolve(DATA_DIR, 'session_secret.key');
const MAX_USER_STORAGE_BYTES = 6 * 1024 * 1024; // 6 MB per user

function resolveSessionSecret(): string {
  if (process.env.SESSION_SECRET && process.env.SESSION_SECRET.length >= 16) {
    return process.env.SESSION_SECRET;
  }
  try {
    if (!fs.existsSync(DATA_DIR)) {
      fs.mkdirSync(DATA_DIR, { recursive: true });
    }
    if (fs.existsSync(SESSION_KEY_PATH)) {
      const existing = fs.readFileSync(SESSION_KEY_PATH, 'utf8').trim();
      if (existing.length >= 32) {
        return existing;
      }
    }
    const generated = crypto.randomBytes(32).toString('hex');
    fs.writeFileSync(SESSION_KEY_PATH, generated, { encoding: 'utf8', mode: 0o600 });
    return generated;
  } catch {
    return crypto.randomBytes(32).toString('hex');
  }
}

const SESSION_SECRET = resolveSessionSecret();

interface MatoreAccountRecord {
  id: string;
  firstName: string;
  lastName: string;
  fullName: string;
  mtailEmail: string;
  mtailDomain: 'mtail.com' | 'mtail.con';
  recoveryType: 'email' | 'phone';
  recoveryContact: string;
  recoveryPhone?: string;
  dob: string;
  gender: string;
  passwordHash: string;
  passwordSalt: string;
  googleUid?: string;
  createdAt: number;
}

interface MailMessageRecord {
  id: string;
  ownerEmail: string;
  fromEmail: string;
  fromName: string;
  toEmail: string;
  subject: string;
  body: string;
  box: 'inbox' | 'sent' | 'drafts' | 'trash';
  isRead: boolean;
  isStarred: boolean;
  replyToId?: string;
  createdAt: number;
}

interface ServerSiteRecord {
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
}

interface SiteFileRecord {
  id: string;
  ownerId: string;
  domain: string;
  path: string;
  mimeType: string;
  sizeBytes: number;
  updatedAtMs: number;
}

interface MatoreStore {
  accounts: MatoreAccountRecord[];
  messages: MailMessageRecord[];
  customSites: ServerSiteRecord[];
  siteFiles: SiteFileRecord[];
  domainClaims: Record<string, { ownerId: string; visibility: 'public' | 'private' }>;
}

interface OtpEntry {
  codeHash: string;
  contactType: 'email' | 'phone';
  contact: string;
  expiresAt: number;
  sentAt: number;
  attempts: number;
}

const otpStore = new Map<string, OtpEntry>();

function buildTeamSystemAccount(): MatoreAccountRecord {
  const teamSalt = crypto.randomBytes(16).toString('hex');
  const teamHash = crypto
    .scryptSync(crypto.randomBytes(32).toString('hex'), teamSalt, 64)
    .toString('hex');
  return {
    id: 'matore_team_system',
    firstName: 'Matore',
    lastName: 'Team',
    fullName: 'Matore Team',
    mtailEmail: 'team@mtail.con',
    mtailDomain: 'mtail.con',
    recoveryType: 'email',
    recoveryContact: 'support@matore.con',
    dob: '2026-01-01',
    gender: 'other',
    passwordHash: teamHash,
    passwordSalt: teamSalt,
    createdAt: Date.now(),
  };
}

function ensureStoreLoaded(): MatoreStore {
  if (!fs.existsSync(DATA_DIR)) {
    fs.mkdirSync(DATA_DIR, { recursive: true });
  }
  if (!fs.existsSync(SITE_FILES_ROOT)) {
    fs.mkdirSync(SITE_FILES_ROOT, { recursive: true });
  }
  if (!fs.existsSync(STORE_PATH)) {
    const initial: MatoreStore = {
      accounts: [buildTeamSystemAccount()],
      messages: [],
      customSites: [],
      siteFiles: [],
      domainClaims: {},
    };
    fs.writeFileSync(STORE_PATH, JSON.stringify(initial, null, 2), 'utf8');
    return initial;
  }

  try {
    const raw = fs.readFileSync(STORE_PATH, 'utf8');
    const parsed = JSON.parse(raw) as Partial<MatoreStore>;
    const loadedAccounts = Array.isArray(parsed.accounts) ? parsed.accounts : [];
    const seenEmails = new Set<string>();
    const dedupedAccounts: MatoreAccountRecord[] = [];
    for (const acc of loadedAccounts) {
      if (!acc || typeof acc.mtailEmail !== 'string') continue;
      const normEmail = acc.mtailEmail.trim().toLowerCase();
      if (!normEmail || seenEmails.has(normEmail)) continue;
      seenEmails.add(normEmail);
      dedupedAccounts.push({ ...acc, mtailEmail: normEmail });
    }
    if (!seenEmails.has('team@mtail.con')) {
      dedupedAccounts.unshift(buildTeamSystemAccount());
    }
    return {
      accounts: dedupedAccounts,
      messages: Array.isArray(parsed.messages) ? parsed.messages : [],
      customSites: Array.isArray(parsed.customSites) ? parsed.customSites : [],
      siteFiles: Array.isArray(parsed.siteFiles) ? parsed.siteFiles : [],
      domainClaims:
        parsed.domainClaims && typeof parsed.domainClaims === 'object'
          ? parsed.domainClaims
          : {},
    };
  } catch {
    return {
      accounts: [buildTeamSystemAccount()],
      messages: [],
      customSites: [],
      siteFiles: [],
      domainClaims: {},
    };
  }
}

let store: MatoreStore = ensureStoreLoaded();

function findAccountByMtailEmail(rawEmail: string): MatoreAccountRecord | undefined {
  const norm = rawEmail.trim().toLowerCase();
  if (!norm) return undefined;
  return store.accounts.find((a) => a.mtailEmail.trim().toLowerCase() === norm);
}

// Backfill domainClaims for any pre-existing customSites missing claims
let backfilledClaims = false;
for (const site of store.customSites) {
  if (site.normalizedDomain && !store.domainClaims[site.normalizedDomain]) {
    store.domainClaims[site.normalizedDomain] = {
      ownerId: site.ownerId,
      visibility: site.visibility === 'private' ? 'private' : 'public',
    };
    backfilledClaims = true;
  }
}
if (backfilledClaims) {
  saveStore();
}

async function lookupFirebaseUser(firebaseIdToken: string): Promise<{
  ok: boolean;
  status: number;
  error?: string;
  user?: {
    localId: string;
    email?: string;
    emailVerified?: boolean;
    displayName?: string;
  };
}> {
  const cfgPath = path.resolve(process.cwd(), 'firebase-applet-config.json');
  if (!fs.existsSync(cfgPath)) {
    return { ok: false, status: 500, error: 'Firebase configuration missing.' };
  }
  const fbCfg = JSON.parse(fs.readFileSync(cfgPath, 'utf8')) as { apiKey?: string };
  if (!fbCfg.apiKey) {
    return { ok: false, status: 500, error: 'Firebase API key missing.' };
  }

  const lookupRes = await fetch(
    `https://identitytoolkit.googleapis.com/v1/accounts:lookup?key=${encodeURIComponent(
      fbCfg.apiKey
    )}`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ idToken: firebaseIdToken }),
    }
  );
  if (!lookupRes.ok) {
    return { ok: false, status: 401, error: 'Invalid or expired Google session.' };
  }
  const lookupData = (await lookupRes.json()) as {
    users?: Array<{
      localId: string;
      email?: string;
      emailVerified?: boolean;
      displayName?: string;
    }>;
  };
  const fbUser = lookupData.users?.[0];
  if (!fbUser || !fbUser.localId) {
    return { ok: false, status: 401, error: 'Unable to verify Google user.' };
  }
  return { ok: true, status: 200, user: fbUser };
}

function saveStore(): void {
  if (!fs.existsSync(DATA_DIR)) {
    fs.mkdirSync(DATA_DIR, { recursive: true });
  }
  const tmpPath = `${STORE_PATH}.tmp`;
  fs.writeFileSync(tmpPath, JSON.stringify(store, null, 2), 'utf8');
  fs.renameSync(tmpPath, STORE_PATH);
}

function toPublicAccount(acc: MatoreAccountRecord) {
  return {
    id: acc.id,
    firstName: acc.firstName,
    lastName: acc.lastName,
    fullName: acc.fullName,
    mtailEmail: acc.mtailEmail,
    mtailDomain: acc.mtailDomain,
    recoveryType: acc.recoveryType,
    recoveryContact: acc.recoveryContact,
    dob: acc.dob,
    gender: acc.gender,
    createdAt: acc.createdAt,
  };
}

function hashPassword(password: string, salt: string): string {
  return crypto.scryptSync(password, salt, 64).toString('hex');
}

function verifyPassword(password: string, salt: string, expectedHex: string): boolean {
  const actualBuf = Buffer.from(hashPassword(password, salt), 'hex');
  const expectedBuf = Buffer.from(expectedHex, 'hex');
  if (actualBuf.length !== expectedBuf.length) return false;
  return crypto.timingSafeEqual(actualBuf, expectedBuf);
}

function signPayload(payloadObj: Record<string, unknown>): string {
  const encoded = Buffer.from(JSON.stringify(payloadObj), 'utf8').toString('base64url');
  const sig = crypto
    .createHmac('sha256', SESSION_SECRET)
    .update(encoded)
    .digest('base64url');
  return `${encoded}.${sig}`;
}

function verifySignedToken<T extends Record<string, unknown>>(token: string): T | null {
  const parts = token.split('.');
  if (parts.length !== 2) return null;
  const [encoded, sig] = parts;
  if (!encoded || !sig) return null;

  const expectedSig = crypto
    .createHmac('sha256', SESSION_SECRET)
    .update(encoded)
    .digest('base64url');

  const sigBuf = Buffer.from(sig, 'utf8');
  const expectedBuf = Buffer.from(expectedSig, 'utf8');
  if (sigBuf.length !== expectedBuf.length) return null;
  if (!crypto.timingSafeEqual(sigBuf, expectedBuf)) return null;

  try {
    const parsed = JSON.parse(
      Buffer.from(encoded, 'base64url').toString('utf8')
    ) as T & { exp?: number };
    if (typeof parsed.exp === 'number' && Date.now() > parsed.exp) {
      return null;
    }
    return parsed;
  } catch {
    return null;
  }
}

function normalizeHandle(raw: string): string {
  const cleaned = raw.trim().toLowerCase();
  const atIdx = cleaned.indexOf('@');
  return atIdx >= 0 ? cleaned.slice(0, atIdx) : cleaned;
}

function isValidHandle(handle: string): boolean {
  return (
    /^[a-z0-9][a-z0-9._-]{1,28}[a-z0-9]$/.test(handle) &&
    !handle.includes('..')
  );
}

function normalizeContact(
  type: 'email' | 'phone',
  raw: string
): { valid: boolean; value: string; masked: string } {
  const trimmed = raw.trim();
  if (type === 'email') {
    const lower = trimmed.toLowerCase();
    const ok = /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(lower) && lower.length <= 254;
    if (!ok) return { valid: false, value: '', masked: '' };
    const [local, domain] = lower.split('@');
    const maskedLocal =
      local.length <= 2 ? `${local[0] || '*'}*` : `${local.slice(0, 2)}***`;
    return { valid: true, value: lower, masked: `${maskedLocal}@${domain}` };
  }

  const digits = trimmed.replace(/[\s\-().]/g, '');
  const ok = /^\+?[0-9]{7,15}$/.test(digits);
  if (!ok) return { valid: false, value: '', masked: '' };
  const masked = `***${digits.slice(-4)}`;
  return { valid: true, value: digits, masked };
}

function validateSafeUrl(rawInput: string): {
  valid: boolean;
  canonicalUrl: string;
  normalizedDomain: string;
  isConDomain: boolean;
  isSubdomain: boolean;
} {
  const trimmed = rawInput.trim();
  if (!trimmed) {
    return {
      valid: false,
      canonicalUrl: '',
      normalizedDomain: '',
      isConDomain: false,
      isSubdomain: false,
    };
  }
  if (/^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(trimmed) && !/^https?:\/\//i.test(trimmed)) {
    return {
      valid: false,
      canonicalUrl: '',
      normalizedDomain: '',
      isConDomain: false,
      isSubdomain: false,
    };
  }
  const withProto = /^https?:\/\//i.test(trimmed) ? trimmed : `https://${trimmed}`;
  try {
    const parsed = new URL(withProto);
    const host = parsed.hostname.toLowerCase();
    if (!host.includes('.') || !/^[a-z0-9.-]+$/.test(host) || host.length > 253) {
      return {
        valid: false,
        canonicalUrl: '',
        normalizedDomain: '',
        isConDomain: false,
        isSubdomain: false,
      };
    }
    const labels = host.split('.').filter(Boolean);
    const pathPart =
      parsed.pathname === '/' && !parsed.search && !parsed.hash
        ? ''
        : `${parsed.pathname}${parsed.search}${parsed.hash}`;
    const canonicalUrl = `${parsed.protocol}//${host}${
      parsed.port ? `:${parsed.port}` : ''
    }${pathPart}`;
    return {
      valid: canonicalUrl.length <= 512,
      canonicalUrl,
      normalizedDomain: host,
      isConDomain: host.endsWith('.con'),
      isSubdomain: labels.length >= 3,
    };
  } catch {
    return {
      valid: false,
      canonicalUrl: '',
      normalizedDomain: '',
      isConDomain: false,
      isSubdomain: false,
    };
  }
}

interface AuthedRequest extends Request {
  matoreAccount?: MatoreAccountRecord;
  webmasterOwner?: { id: string; label: string };
}

function requireMatoreAuth(req: AuthedRequest, res: Response, next: NextFunction): void {
  const header = req.headers.authorization || '';
  if (!header.startsWith('Bearer ')) {
    res.status(401).json({ error: 'Authentication required.' });
    return;
  }
  const token = header.slice('Bearer '.length).trim();
  const payload = verifySignedToken<{ sub: string; email: string }>(token);
  if (!payload || !payload.sub) {
    res.status(401).json({ error: 'Session expired or invalid.' });
    return;
  }
  const account = store.accounts.find((a) => a.id === payload.sub);
  if (!account) {
    res.status(401).json({ error: 'Account not found.' });
    return;
  }
  req.matoreAccount = account;
  req.webmasterOwner = { id: account.id, label: account.mtailEmail };
  next();
}

function requireAnyWebmasterAuth(
  req: AuthedRequest,
  res: Response,
  next: NextFunction
): void {
  const header = req.headers.authorization || '';
  if (!header.startsWith('Bearer ')) {
    res.status(401).json({ error: 'Webmaster authentication required.' });
    return;
  }
  const token = header.slice('Bearer '.length).trim();
  const payload = verifySignedToken<{
    sub: string;
    kind?: string;
    email?: string;
  }>(token);
  if (!payload || !payload.sub) {
    res.status(401).json({ error: 'Webmaster session expired or invalid.' });
    return;
  }
  if (payload.kind === 'firebase_webmaster') {
    req.webmasterOwner = {
      id: payload.sub,
      label: payload.email || payload.sub,
    };
    next();
    return;
  }
  const account = store.accounts.find((a) => a.id === payload.sub);
  if (!account) {
    res.status(401).json({ error: 'Account not found.' });
    return;
  }
  req.matoreAccount = account;
  req.webmasterOwner = { id: account.id, label: account.mtailEmail };
  next();
}

const MIME_BY_EXT: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.htm': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.svg': 'image/svg+xml; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.txt': 'text/plain; charset=utf-8',
  '.md': 'text/markdown; charset=utf-8',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.gif': 'image/gif',
  '.ico': 'image/x-icon',
};

const TEXT_EDITABLE_EXTS = new Set([
  '.html',
  '.htm',
  '.css',
  '.js',
  '.svg',
  '.json',
  '.txt',
  '.md',
]);

function isSafeDomainName(rawDomain: string): string | null {
  const cleaned = rawDomain.trim().toLowerCase();
  if (
    !cleaned ||
    cleaned.length > 253 ||
    cleaned.includes('..') ||
    !/^[a-z0-9.-]+$/.test(cleaned) ||
    !cleaned.includes('.')
  ) {
    return null;
  }
  return cleaned;
}

function validateSafeRelativeFilePath(rawPath: string): {
  valid: boolean;
  cleanPath: string;
  ext: string;
  mimeType: string;
  error?: string;
} {
  const trimmed = rawPath.trim().replace(/^\/+/, '');
  if (!trimmed || trimmed.length > 120) {
    return {
      valid: false,
      cleanPath: '',
      ext: '',
      mimeType: '',
      error: 'Enter a valid file name (1–120 characters).',
    };
  }
  if (trimmed.includes('\\') || trimmed.includes('\0') || trimmed.includes('..')) {
    return {
      valid: false,
      cleanPath: '',
      ext: '',
      mimeType: '',
      error: 'Invalid file path characters.',
    };
  }
  const segments = trimmed.split('/').filter(Boolean);
  if (segments.length === 0 || segments.length > 4) {
    return {
      valid: false,
      cleanPath: '',
      ext: '',
      mimeType: '',
      error: 'File path supports up to 4 folder levels.',
    };
  }
  if (segments.some((seg) => !/^[a-zA-Z0-9._-]+$/.test(seg) || seg === '.' || seg === '..')) {
    return {
      valid: false,
      cleanPath: '',
      ext: '',
      mimeType: '',
      error: 'Use only letters, numbers, dots, hyphens, and underscores in file names.',
    };
  }
  const cleanPath = segments.join('/');
  const ext = path.extname(cleanPath).toLowerCase();
  const mimeType = MIME_BY_EXT[ext];
  if (!mimeType) {
    return {
      valid: false,
      cleanPath: '',
      ext: '',
      mimeType: '',
      error:
        'Supported formats: HTML, CSS, JS, SVG, JSON, TXT, MD, PNG, JPG, WEBP, GIF, ICO.',
    };
  }
  return { valid: true, cleanPath, ext, mimeType };
}

function resolveConfinedSiteFile(
  ownerId: string,
  domain: string,
  relPath: string
): { domainDir: string; filePath: string } | null {
  const ownerHash = crypto
    .createHash('sha256')
    .update(ownerId)
    .digest('hex')
    .slice(0, 24);
  const safeDomain = isSafeDomainName(domain);
  if (!safeDomain) return null;

  const ownerDir = path.resolve(SITE_FILES_ROOT, ownerHash);
  const domainDir = path.resolve(ownerDir, safeDomain);
  if (!domainDir.startsWith(ownerDir + path.sep)) return null;

  const filePath = path.resolve(domainDir, relPath);
  if (!filePath.startsWith(domainDir + path.sep)) return null;

  return { domainDir, filePath };
}

function getUserUsedBytes(ownerId: string): number {
  return store.siteFiles
    .filter((f) => f.ownerId === ownerId)
    .reduce((sum, f) => sum + f.sizeBytes, 0);
}

function getDomainVisibility(domain: string): 'public' | 'private' {
  const serverSite = store.customSites.find((s) => s.normalizedDomain === domain);
  if (serverSite) return serverSite.visibility;
  const claim = store.domainClaims[domain];
  return claim?.visibility || 'public';
}

function escapeHtmlBasic(input: string): string {
  return input
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function escapeInlineClosingTag(code: string, tagName: string): string {
  const re = new RegExp(`</(${tagName})`, 'gi');
  return code.replace(re, '<\\/$1');
}

interface ConSiteInfo {
  displayName: string;
  description: string;
  keywords: string[];
  ownerLabel?: string;
}

const BUILTIN_CON_SITES: Record<string, ConSiteInfo> = {
  'matore.con': {
    displayName: 'Matore Network — Hybrid Search & .con Directory',
    description:
      'Discover independent .con websites, subdomains, and open web knowledge through a fast local-edge hybrid search engine.',
    keywords: ['matore', 'search', 'con', 'directory', 'hybrid', 'index'],
    ownerLabel: 'Matore Team',
  },
  'docs.matore.con': {
    displayName: 'Matore Webmaster Docs — Registering .con Domains & Subdomains',
    description:
      'Step-by-step documentation on claiming custom .con domains, configuring display titles, and syncing with the browser edge cache.',
    keywords: ['docs', 'webmaster', 'con', 'subdomain', 'guide', 'seo'],
    ownerLabel: 'Matore Team',
  },
  'aurora.con': {
    displayName: 'Aurora Studio — Editorial Typography & Interface Architecture',
    description:
      'Independent design laboratory crafting restrained digital typography systems, readable web layouts, and neutral color palettes.',
    keywords: ['aurora', 'design', 'typography', 'ui', 'editorial', 'con'],
    ownerLabel: 'Aurora Design Lab',
  },
  'blog.aurora.con': {
    displayName: 'Aurora Journal — Notes on Minimalist Web Engineering',
    description:
      'Essays on zero-latency browser indexing, lightweight static architecture, and distraction-free reading experiences.',
    keywords: ['aurora', 'blog', 'journal', 'web', 'minimalism'],
    ownerLabel: 'Aurora Design Lab',
  },
  'pulse.con': {
    displayName: 'Pulse Weather & Climate Almanac',
    description:
      'Clean regional atmospheric observations, seasonal climate normals, and zero-tracker weather summaries.',
    keywords: ['pulse', 'weather', 'climate', 'forecast', 'almanac'],
    ownerLabel: 'Pulse Weather Service',
  },
  'atlas.con': {
    displayName: 'Atlas World Cartography & Geodata',
    description:
      'Open coordinate reference systems, continental topography layers, and lightweight vector tiles for offline geography.',
    keywords: ['atlas', 'cartography', 'geodata', 'maps', 'gis'],
    ownerLabel: 'Atlas Cartography',
  },
};

function renderDefaultConSiteHtml(domain: string, info: ConSiteInfo): string {
  const safeTitle = escapeHtmlBasic(info.displayName || domain);
  const safeDesc = escapeHtmlBasic(
    info.description || 'Welcome to this .con website hosted on Matore Network.'
  );
  const safeOwner = escapeHtmlBasic(info.ownerLabel || 'Registered Webmaster');
  const tagChips = (info.keywords || [])
    .map(
      (k) =>
        `<span style="display:inline-block;padding:3px 10px;margin:3px;background:rgba(59,130,246,0.1);color:#3b82f6;border:1px solid rgba(59,130,246,0.25);border-radius:12px;font-size:12px;font-family:ui-monospace,monospace;">#${escapeHtmlBasic(
          k
        )}</span>`
    )
    .join('');

  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <title>${safeTitle}</title>
  <style>
    *, *::before, *::after { box-sizing: border-box; margin: 0; padding: 0; }
    body {
      font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, "Helvetica Neue", Arial, sans-serif;
      background: #0b0d11;
      color: #e4e4e7;
      min-height: 100vh;
      display: flex;
      flex-direction: column;
      align-items: center;
      justify-content: center;
      padding: 24px 16px;
    }
    .card {
      max-width: 680px;
      width: 100%;
      background: #13161c;
      border: 1px solid #27272a;
      border-radius: 16px;
      padding: 36px 32px;
      box-shadow: 0 20px 40px rgba(0,0,0,0.45);
    }
    .badge {
      display: inline-flex;
      align-items: center;
      gap: 6px;
      background: rgba(37,99,235,0.12);
      border: 1px solid rgba(59,130,246,0.3);
      color: #60a5fa;
      padding: 4px 12px;
      border-radius: 9999px;
      font-size: 12px;
      font-family: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace;
      margin-bottom: 20px;
    }
    .badge-dot {
      width: 6px;
      height: 6px;
      border-radius: 50%;
      background: #3b82f6;
    }
    h1 {
      font-size: 26px;
      line-height: 1.3;
      font-weight: 700;
      color: #f4f4f5;
      margin-bottom: 12px;
    }
    .domain-pill {
      display: inline-block;
      font-family: ui-monospace, monospace;
      color: #93c5fd;
      font-size: 14px;
      margin-bottom: 16px;
    }
    p {
      color: #a1a1aa;
      font-size: 15px;
      line-height: 1.6;
      margin-bottom: 24px;
    }
    .meta-box {
      border-top: 1px solid #27272a;
      padding-top: 20px;
      margin-top: 20px;
      display: flex;
      flex-direction: column;
      gap: 10px;
    }
    .tags {
      display: flex;
      flex-wrap: wrap;
      gap: 4px;
      margin-bottom: 8px;
    }
    .footer {
      margin-top: 28px;
      text-align: center;
      font-size: 12px;
      color: #71717a;
      font-family: ui-monospace, monospace;
    }
  </style>
</head>
<body>
  <div class="card">
    <div class="badge"><span class="badge-dot"></span> Matore Virtual TLD (.con)</div>
    <div class="domain-pill">https://${escapeHtmlBasic(domain)}</div>
    <h1>${safeTitle}</h1>
    <p>${safeDesc}</p>
    ${tagChips ? `<div class="tags">${tagChips}</div>` : ''}
    <div class="meta-box">
      <div style="font-size: 13px; color: #71717a;">Webmaster: <strong style="color: #d4d4d8;">${safeOwner}</strong></div>
      <div style="font-size: 12px; color: #52525b;">To upload your custom HTML, CSS, SVG, or JS files (up to 6 MB), open the Matore Webmaster Console.</div>
    </div>
  </div>
  <div class="footer">
    Powered by Matore Engine · Sandboxed .con Web Services
  </div>
</body>
</html>`;
}

function domainToFirestoreId(normalizedDomain: string): string {
  const cleaned = normalizedDomain
    .toLowerCase()
    .replace(/[^a-z0-9_-]/g, '_')
    .replace(/_+/g, '_')
    .slice(0, 110);
  return `site_${cleaned}`;
}

interface FirestoreHostedBundle {
  resolvedDomain: string;
  entryPath: string;
  entryHtml: string;
  filesCount: number;
  updatedAtMs: number;
}

const firestoreHostedCache = new Map<
  string,
  { expiresAt: number; data: FirestoreHostedBundle | null }
>();

function invalidateFirestoreHostedCache(domain: string): void {
  const clean = domain.trim().toLowerCase();
  if (!clean) return;
  const bare = clean.replace(/^www\./, '');
  firestoreHostedCache.delete(clean);
  firestoreHostedCache.delete(bare);
  firestoreHostedCache.delete(`www.${bare}`);
}

let cachedFirebasePublicCfg: {
  projectId: string;
  firestoreDatabaseId: string;
  apiKey: string;
} | null = null;

function getFirebasePublicCfg(): {
  projectId: string;
  firestoreDatabaseId: string;
  apiKey: string;
} | null {
  if (cachedFirebasePublicCfg) return cachedFirebasePublicCfg;
  try {
    const cfgPath = path.resolve(process.cwd(), 'firebase-applet-config.json');
    if (!fs.existsSync(cfgPath)) return null;
    const raw = JSON.parse(fs.readFileSync(cfgPath, 'utf8')) as {
      projectId?: string;
      firestoreDatabaseId?: string;
      apiKey?: string;
    };
    if (!raw.projectId || !raw.firestoreDatabaseId || !raw.apiKey) return null;
    cachedFirebasePublicCfg = {
      projectId: raw.projectId,
      firestoreDatabaseId: raw.firestoreDatabaseId,
      apiKey: raw.apiKey,
    };
    return cachedFirebasePublicCfg;
  } catch {
    return null;
  }
}

async function fetchPublicFirestoreHostedBundle(
  domain: string
): Promise<FirestoreHostedBundle | null> {
  const clean = isSafeDomainName(domain);
  if (!clean) return null;

  const cfg = getFirebasePublicCfg();
  if (!cfg) return null;

  const candidates = clean.startsWith('www.')
    ? [clean, clean.slice(4)]
    : [clean, `www.${clean}`];

  for (const cand of candidates) {
    const cached = firestoreHostedCache.get(cand);
    if (cached && cached.expiresAt > Date.now()) {
      if (cached.data) return cached.data;
      continue;
    }

    const docId = domainToFirestoreId(cand);
    const url = `https://firestore.googleapis.com/v1/projects/${encodeURIComponent(
      cfg.projectId
    )}/databases/${encodeURIComponent(
      cfg.firestoreDatabaseId
    )}/documents/hostedSites/${encodeURIComponent(docId)}?key=${encodeURIComponent(
      cfg.apiKey
    )}`;

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 3500);
    try {
      const resp = await fetch(url, { signal: controller.signal });
      if (!resp.ok) {
        firestoreHostedCache.set(cand, {
          expiresAt: Date.now() + 20 * 1000,
          data: null,
        });
        continue;
      }
      const docJson = (await resp.json()) as {
        fields?: {
          normalizedDomain?: { stringValue?: string };
          entryPath?: { stringValue?: string };
          entryHtml?: { stringValue?: string };
          filesCount?: { integerValue?: string | number };
          visibility?: { stringValue?: string };
          updatedAt?: { timestampValue?: string };
        };
      };

      const fields = docJson.fields;
      const entryHtml = fields?.entryHtml?.stringValue || '';
      const vis = fields?.visibility?.stringValue || 'public';
      if (!entryHtml || vis !== 'public') {
        firestoreHostedCache.set(cand, {
          expiresAt: Date.now() + 20 * 1000,
          data: null,
        });
        continue;
      }

      const parsedTime = fields?.updatedAt?.timestampValue
        ? Date.parse(fields.updatedAt.timestampValue)
        : NaN;
      const bundle: FirestoreHostedBundle = {
        resolvedDomain: fields?.normalizedDomain?.stringValue || cand,
        entryPath: fields?.entryPath?.stringValue || 'index.html',
        entryHtml,
        filesCount: Number(fields?.filesCount?.integerValue || 1) || 1,
        updatedAtMs: Number.isFinite(parsedTime) ? parsedTime : Date.now(),
      };
      firestoreHostedCache.set(cand, {
        expiresAt: Date.now() + 60 * 1000,
        data: bundle,
      });
      return bundle;
    } catch {
      // Non-fatal network fallback
    } finally {
      clearTimeout(timer);
    }
  }

  return null;
}

const HOSTED_STORAGE_SHIM =
  '<script>(function(){var m=function(){var s=Object.create(null);return{getItem:function(k){return Object.prototype.hasOwnProperty.call(s,k)?s[k]:null;},setItem:function(k,v){s[String(k)]=String(v);},removeItem:function(k){delete s[String(k)];},clear:function(){s=Object.create(null);},key:function(i){return Object.keys(s)[i]||null;},get length(){return Object.keys(s).length;}};};try{void window.localStorage;}catch(_e){try{Object.defineProperty(window,"localStorage",{value:m(),configurable:true});}catch(_e2){}}try{void window.sessionStorage;}catch(_e){try{Object.defineProperty(window,"sessionStorage",{value:m(),configurable:true});}catch(_e2){}}})();</script>';

function prepareHostedHtmlForServing(rawHtml: string, domain: string): string {
  const basePath = `/hosted/${encodeURIComponent(domain)}/`;

  // Rewrite root-relative links/assets (/style.css, /app.js, /img.png, /about.html)
  // so they resolve inside /hosted/<domain>/ instead of hitting the parent SPA fallback.
  let html = rawHtml.replace(
    /(<(?:link|script|img|source|video|audio|a|form|iframe|embed|object)\b[^>]*?\b(?:href|src|action|poster|data)\s*=\s*)(["'])\/(?!\/|hosted\/)([^"']*)\2/gi,
    `$1$2${basePath}$3$2`
  );
  html = html.replace(
    /url\(\s*(["']?)\/(?!\/|hosted\/)([^)'"\s]+)\1\s*\)/gi,
    `url($1${basePath}$2$1)`
  );

  const hasBaseTag = /<base\b/i.test(html);
  const headInjection = `${hasBaseTag ? '' : `<base href="${basePath}" />`}${HOSTED_STORAGE_SHIM}`;

  if (/<head\b[^>]*>/i.test(html)) {
    html = html.replace(/<head\b[^>]*>/i, (match) => `${match}\n${headInjection}`);
  } else if (/<html\b[^>]*>/i.test(html)) {
    html = html.replace(/<html\b[^>]*>/i, (match) => `${match}\n<head>${headInjection}</head>`);
  } else {
    html = `${headInjection}\n${html}`;
  }

  return html;
}

function resolveDomainFilesWithFallback(
  domain: string,
  preferredOwnerId?: string
): { resolvedDomain: string; files: SiteFileRecord[] } {
  const candidates = domain.startsWith('www.')
    ? [domain, domain.slice(4)]
    : [domain, `www.${domain}`];

  for (const cand of candidates) {
    const matched = preferredOwnerId
      ? store.siteFiles.filter((f) => f.ownerId === preferredOwnerId && f.domain === cand)
      : store.siteFiles.filter((f) => f.domain === cand);
    if (matched.length > 0) {
      return { resolvedDomain: cand, files: matched };
    }
  }
  return { resolvedDomain: domain, files: [] };
}

function findEntryHtmlFile(files: SiteFileRecord[]): SiteFileRecord | undefined {
  return (
    files.find((f) => f.path.toLowerCase() === 'index.html') ||
    files.find((f) => f.path.toLowerCase() === 'index.htm') ||
    files.find((f) => /\.html?$/i.test(f.path))
  );
}

function normalizeAssetRef(rawRef: string): string {
  return rawRef
    .trim()
    .split('#')[0]
    .split('?')[0]
    .replace(/^\.\//, '')
    .replace(/^\/+/, '');
}

function buildInlineHostedBundleHtml(domain: string, preferredOwnerId?: string): string | null {
  const { resolvedDomain, files } = resolveDomainFilesWithFallback(domain, preferredOwnerId);
  const indexRec = findEntryHtmlFile(files);
  if (!indexRec) return null;

  const loc = resolveConfinedSiteFile(indexRec.ownerId, resolvedDomain, indexRec.path);
  if (!loc || !fs.existsSync(loc.filePath)) return null;

  let html = fs.readFileSync(loc.filePath, 'utf8');

  // Inline local CSS links & SVG/IMG/JS assets for portable offline & Firestore snapshot caching
  html = html.replace(/<link\b[^>]*>/gi, (tag) => {
    const hrefMatch = /\bhref=["']([^"']+)["']/i.exec(tag);
    if (!hrefMatch) return tag;
    const rawHref = hrefMatch[1];
    if (/^(https?:|data:|blob:|\/\/)/i.test(rawHref)) return tag;
    const cleanRef = normalizeAssetRef(rawHref).toLowerCase();
    const match = files.find((f) => f.path.toLowerCase() === cleanRef);
    if (!match) return tag;
    const assetLoc = resolveConfinedSiteFile(match.ownerId, resolvedDomain, match.path);
    if (!assetLoc || !fs.existsSync(assetLoc.filePath)) return tag;

    if (/\brel=["'][^"']*stylesheet[^"']*["']/i.test(tag)) {
      const cssText = escapeInlineClosingTag(fs.readFileSync(assetLoc.filePath, 'utf8'), 'style');
      return `<style>\n${cssText}\n</style>`;
    }
    if (/\brel=["'][^"']*icon[^"']*["']/i.test(tag) && match.sizeBytes <= 128 * 1024) {
      const rawBuf = fs.readFileSync(assetLoc.filePath);
      const mime = match.mimeType.split(';')[0];
      return tag.replace(rawHref, `data:${mime};base64,${rawBuf.toString('base64')}`);
    }
    return tag;
  });

  html = html.replace(
    /<script\b[^>]*\bsrc=["']([^"']+)["'][^>]*>\s*<\/script>/gi,
    (tag, src: string) => {
      if (/^(https?:|data:|blob:|\/\/)/i.test(src)) return tag;
      const cleanRef = normalizeAssetRef(src).toLowerCase();
      const match = files.find((f) => f.path.toLowerCase() === cleanRef);
      if (!match) return tag;
      const jsLoc = resolveConfinedSiteFile(match.ownerId, resolvedDomain, match.path);
      if (!jsLoc || !fs.existsSync(jsLoc.filePath)) return tag;
      const jsText = escapeInlineClosingTag(fs.readFileSync(jsLoc.filePath, 'utf8'), 'script');
      return `<script>\n${jsText}\n</script>`;
    }
  );

  html = html.replace(
    /(<img\b[^>]*\bsrc=["'])([^"']+)(["'][^>]*>)/gi,
    (full, prefix: string, src: string, suffix: string) => {
      if (/^(https?:|data:|blob:|\/\/)/i.test(src)) return full;
      const cleanRef = normalizeAssetRef(src).toLowerCase();
      const match = files.find((f) => f.path.toLowerCase() === cleanRef);
      if (!match || match.sizeBytes > 512 * 1024) return full;
      const imgLoc = resolveConfinedSiteFile(match.ownerId, resolvedDomain, match.path);
      if (!imgLoc || !fs.existsSync(imgLoc.filePath)) return full;
      const rawBuf = fs.readFileSync(imgLoc.filePath);
      const mime = match.mimeType.split(';')[0];
      return `${prefix}data:${mime};base64,${rawBuf.toString('base64')}${suffix}`;
    }
  );

  return html;
}

function deliverWelcomeEmail(account: MatoreAccountRecord): void {
  const welcomeId = `msg_${crypto.randomUUID()}`;
  store.messages.unshift({
    id: welcomeId,
    ownerEmail: account.mtailEmail,
    fromEmail: 'team@mtail.con',
    fromName: 'Matore Team',
    toEmail: account.mtailEmail,
    subject: `Welcome to Matore & Mtail, ${account.firstName}`,
    body: [
      `Hi ${account.fullName},`,
      '',
      `Your Matore Account (${account.mtailEmail}) is active and ready to use across Matore Search, Mtail Mail, and the Webmaster Console.`,
      '',
      'Here is what you can do now:',
      '• Send and receive messages with any @mtail.com or @mtail.con user.',
      '• Register and manage custom .con domains and subdomains.',
      '• Search the web, images, and custom domains seamlessly.',
      '',
      'Reply to this message anytime if you want to test your inbox!',
      '',
      '— Matore Team (team@mtail.con)',
    ].join('\n'),
    box: 'inbox',
    isRead: false,
    isStarred: false,
    createdAt: Date.now(),
  });
}

async function startServer() {
  const app = express();
  app.use('/api/site-files', express.json({ limit: '8mb' }));
  app.use(express.json({ limit: '1mb' }));

  // 1. Direct Google Account Identity Verification (Google-style Step 4 — no email OTP required)
  app.post('/api/auth/verify-google', async (req: Request, res: Response) => {
    const firebaseIdToken = String(req.body?.firebaseIdToken || '').trim();
    const rawRecoveryPhone = String(req.body?.recoveryPhone || '').trim();

    if (!firebaseIdToken) {
      res.status(401).json({ error: 'Please complete Google verification.' });
      return;
    }

    let validPhone = '';
    if (rawRecoveryPhone) {
      const normalizedPhone = normalizeContact('phone', rawRecoveryPhone);
      if (!normalizedPhone.valid) {
        res.status(400).json({
          error: 'Please enter a valid phone number (7–15 digits, optional + country code).',
        });
        return;
      }
      validPhone = normalizedPhone.value;
    }

    try {
      const lookup = await lookupFirebaseUser(firebaseIdToken);
      if (!lookup.ok || !lookup.user) {
        res.status(lookup.status).json({ error: lookup.error || 'Google verification failed.' });
        return;
      }

      const email = String(lookup.user.email || '').trim().toLowerCase();
      if (!email || !lookup.user.emailVerified) {
        res.status(400).json({
          error: 'Please verify with a Google account that has a verified email address.',
        });
        return;
      }

      const normalizedEmail = normalizeContact('email', email);
      if (!normalizedEmail.valid) {
        res.status(400).json({ error: 'Verified Google email address is invalid.' });
        return;
      }

      const verificationToken = signPayload({
        purpose: 'matore_signup_verified',
        contactType: 'email',
        contact: normalizedEmail.value,
        googleUid: lookup.user.localId,
        recoveryPhone: validPhone || undefined,
        exp: Date.now() + 20 * 60 * 1000,
      });

      res.json({
        ok: true,
        verificationToken,
        verifiedEmail: normalizedEmail.value,
        maskedContact: normalizedEmail.masked,
        recoveryPhone: validPhone,
      });
    } catch {
      res.status(500).json({ error: 'Unable to verify Google account right now.' });
    }
  });

  // 1a. Direct Recovery Identity Verification (No popup/Firebase blocker fallback)
  app.post('/api/auth/verify-direct', (req: Request, res: Response) => {
    const recoveryType: 'email' | 'phone' =
      req.body?.recoveryType === 'phone' ? 'phone' : 'email';
    const rawContact = String(req.body?.recoveryContact || '').trim();
    const rawRecoveryPhone = String(req.body?.recoveryPhone || '').trim();

    const normalized = normalizeContact(recoveryType, rawContact);
    if (!normalized.valid) {
      res.status(400).json({
        error:
          recoveryType === 'email'
            ? 'Please enter a valid recovery email address.'
            : 'Please enter a valid recovery phone number (7–15 digits).',
      });
      return;
    }

    let validPhone = '';
    if (rawRecoveryPhone) {
      const normalizedPhone = normalizeContact('phone', rawRecoveryPhone);
      if (normalizedPhone.valid) {
        validPhone = normalizedPhone.value;
      }
    }

    const verificationToken = signPayload({
      purpose: 'matore_signup_verified',
      contactType: recoveryType,
      contact: normalized.value,
      recoveryPhone: validPhone || undefined,
      exp: Date.now() + 30 * 60 * 1000,
    });

    res.json({
      ok: true,
      verificationToken,
      verifiedEmail: recoveryType === 'email' ? normalized.value : '',
      maskedContact: normalized.masked,
      recoveryContact: normalized.value,
      recoveryPhone: validPhone,
    });
  });

  // 1b. Optional OTP code delivery (Mtail internal recovery inbox, server SMTP, Resend, or Twilio)
  app.post('/api/auth/send-code', async (req: Request, res: Response) => {
    const contactType = req.body?.contactType === 'phone' ? 'phone' : 'email';
    const rawContact = String(req.body?.contact || '');
    const normalized = normalizeContact(contactType, rawContact);

    if (!normalized.valid) {
      res.status(400).json({
        error:
          contactType === 'email'
            ? 'Please enter a valid email address.'
            : 'Please enter a valid phone number (7–15 digits, optional + country code).',
      });
      return;
    }

    const now = Date.now();
    if (otpStore.size > 500) {
      for (const [k, v] of otpStore.entries()) {
        if (now > v.expiresAt) otpStore.delete(k);
      }
    }

    const key = `${contactType}:${normalized.value}`;
    const existingOtp = otpStore.get(key);
    if (existingOtp && now - existingOtp.sentAt < 15_000) {
      res.status(429).json({
        error: 'Please wait a few seconds before requesting another verification code.',
      });
      return;
    }

    const code = String(crypto.randomInt(100000, 1000000));
    const codeHash = crypto
      .createHmac('sha256', SESSION_SECRET)
      .update(`${contactType}:${normalized.value}:${code}`)
      .digest('hex');

    otpStore.set(key, {
      codeHash,
      contactType,
      contact: normalized.value,
      expiresAt: now + 10 * 60 * 1000,
      sentAt: now,
      attempts: 0,
    });

    // Channel 1: Registered Mtail recovery inbox (@mtail.com / @mtail.con)
    if (contactType === 'email') {
      const mtailTarget = store.accounts.find((a) => a.mtailEmail === normalized.value);
      if (mtailTarget) {
        store.messages.unshift({
          id: `msg_${crypto.randomUUID()}`,
          ownerEmail: mtailTarget.mtailEmail,
          fromEmail: 'team@mtail.con',
          fromName: 'Matore Security',
          toEmail: mtailTarget.mtailEmail,
          subject: `${code} is your Matore verification code`,
          body: `Your 6-digit Matore Account verification code is:\n\n${code}\n\nThis code expires in 10 minutes. Do not share it with anyone.`,
          box: 'inbox',
          isRead: false,
          isStarred: false,
          createdAt: now,
        });
        saveStore();
        res.json({
          ok: true,
          deliveryChannel: 'mtail',
          maskedContact: normalized.masked,
        });
        return;
      }
    }

    // Channel 2: Optional SMTP delivery via Nodemailer if configured
    const smtpUser = process.env.SMTP_USER?.trim();
    const smtpPass = process.env.SMTP_PASS?.trim();
    if (contactType === 'email' && smtpUser && smtpPass) {
      try {
        const smtpHost = process.env.SMTP_HOST?.trim() || 'smtp.gmail.com';
        const smtpPort = Number(process.env.SMTP_PORT || 465);
        const transporter = nodemailer.createTransport({
          host: smtpHost,
          port: smtpPort,
          secure: smtpPort === 465,
          auth: { user: smtpUser, pass: smtpPass },
          connectionTimeout: 10000,
          greetingTimeout: 10000,
          socketTimeout: 15000,
        });
        await transporter.sendMail({
          from: `Matore Security <${smtpUser}>`,
          to: normalized.value,
          subject: `${code} is your Matore verification code`,
          text: `Your 6-digit Matore Account verification code is ${code}. It expires in 10 minutes.`,
          html: `<div style="font-family:sans-serif;max-width:480px;margin:0 auto;padding:24px;border:1px solid #e4e4e7;border-radius:12px;"><h2 style="margin:0 0 12px;color:#18181b;">Matore Verification Code</h2><p style="color:#52525b;font-size:14px;line-height:1.5;">Use the verification code below in your browser to finish creating your Matore Account:</p><div style="margin:20px 0;padding:16px;background:#f4f4f5;border-radius:10px;text-align:center;font-size:28px;font-weight:700;letter-spacing:6px;color:#1d4ed8;">${code}</div><p style="color:#71717a;font-size:12px;">This code expires in 10 minutes. If you did not request this, you can safely ignore this email.</p></div>`,
        });
        res.json({
          ok: true,
          deliveryChannel: 'gmail_smtp',
          maskedContact: normalized.masked,
        });
        return;
      } catch (err) {
        console.error('SMTP email delivery failed:', err);
      }
    }

    // Channel 3: Resend Email API
    const resendKey = process.env.RESEND_API_KEY?.trim();
    const resendFrom = process.env.RESEND_FROM_EMAIL?.trim();
    if (contactType === 'email' && resendKey && resendFrom) {
      try {
        const resp = await fetch('https://api.resend.com/emails', {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${resendKey}`,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({
            from: resendFrom,
            to: [normalized.value],
            subject: `${code} is your Matore verification code`,
            text: `Your 6-digit Matore Account verification code is ${code}. It expires in 10 minutes.`,
          }),
        });
        if (resp.ok) {
          res.json({
            ok: true,
            deliveryChannel: 'resend',
            maskedContact: normalized.masked,
          });
          return;
        }
      } catch (err) {
        console.error('Resend email delivery failed:', err);
      }
    }

    // Channel 4: Twilio SMS API
    const twilioSid = process.env.TWILIO_ACCOUNT_SID?.trim();
    const twilioToken = process.env.TWILIO_AUTH_TOKEN?.trim();
    const twilioFrom = process.env.TWILIO_FROM_NUMBER?.trim();
    if (contactType === 'phone' && twilioSid && twilioToken && twilioFrom) {
      try {
        const authBasic = Buffer.from(`${twilioSid}:${twilioToken}`).toString('base64');
        const bodyParams = new URLSearchParams({
          To: normalized.value,
          From: twilioFrom,
          Body: `Your Matore Account verification code is ${code}. Valid for 10 minutes.`,
        });
        const resp = await fetch(
          `https://api.twilio.com/2010-04-01/Accounts/${encodeURIComponent(
            twilioSid
          )}/Messages.json`,
          {
            method: 'POST',
            headers: {
              Authorization: `Basic ${authBasic}`,
              'Content-Type': 'application/x-www-form-urlencoded',
            },
            body: bodyParams.toString(),
          }
        );
        if (resp.ok) {
          res.json({
            ok: true,
            deliveryChannel: 'twilio_sms',
            maskedContact: normalized.masked,
          });
          return;
        }
      } catch (err) {
        console.error('Twilio SMS delivery failed:', err);
      }
    }

    otpStore.delete(key);
    res.status(400).json({
      error: 'Use direct Google verification instead — no verification code needed.',
    });
  });

  // 2. Verify 6-digit Verification Code
  app.post('/api/auth/verify-code', (req: Request, res: Response) => {
    const contactType = req.body?.contactType === 'phone' ? 'phone' : 'email';
    const rawContact = String(req.body?.contact || '');
    const code = String(req.body?.code || '').trim();
    const normalized = normalizeContact(contactType, rawContact);

    if (!normalized.valid || !/^[0-9]{6}$/.test(code)) {
      res.status(400).json({ error: 'Enter the 6-digit verification code.' });
      return;
    }

    const key = `${contactType}:${normalized.value}`;
    const entry = otpStore.get(key);
    if (!entry) {
      res.status(400).json({ error: 'No active verification code found. Please request a new code.' });
      return;
    }

    if (Date.now() > entry.expiresAt) {
      otpStore.delete(key);
      res.status(400).json({ error: 'Verification code expired. Please request a new code.' });
      return;
    }

    if (entry.attempts >= 5) {
      otpStore.delete(key);
      res.status(429).json({ error: 'Too many invalid attempts. Please request a new code.' });
      return;
    }

    entry.attempts += 1;
    const candidateHash = crypto
      .createHmac('sha256', SESSION_SECRET)
      .update(`${contactType}:${normalized.value}:${code}`)
      .digest('hex');

    const a = Buffer.from(candidateHash, 'hex');
    const b = Buffer.from(entry.codeHash, 'hex');
    if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) {
      res.status(400).json({ error: 'Invalid verification code. Please check and try again.' });
      return;
    }

    otpStore.delete(key);
    const verificationToken = signPayload({
      purpose: 'matore_signup_verified',
      contactType,
      contact: normalized.value,
      exp: Date.now() + 20 * 60 * 1000,
    });

    res.json({ ok: true, verificationToken });
  });

  // 3. Check @mtail.com / @mtail.con uniqueness (like Gmail username availability)
  app.get('/api/accounts/check-handle', (req: Request, res: Response) => {
    const handle = normalizeHandle(String(req.query.handle || ''));
    const domain =
      req.query.domain === 'mtail.con' ? 'mtail.con' : 'mtail.com';

    if (!isValidHandle(handle)) {
      res.json({
        available: false,
        reason:
          'Use 3–30 characters: start and end with a letter or number; dots (.), hyphens (-), or underscores (_) allowed inside.',
      });
      return;
    }

    const candidateEmail = `${handle}@${domain}`;
    const taken = Boolean(findAccountByMtailEmail(candidateEmail));

    if (!taken) {
      res.json({ available: true, email: candidateEmail });
      return;
    }

    const suggestions: string[] = [];
    for (const suffix of ['24', '01', '.mail', '_hq', '99']) {
      const altHandle = `${handle.slice(0, 22)}${suffix}`;
      const altEmail = `${altHandle}@${domain}`;
      if (isValidHandle(altHandle) && !findAccountByMtailEmail(altEmail)) {
        suggestions.push(altHandle);
      }
      if (suggestions.length >= 3) break;
    }

    res.json({
      available: false,
      reason: `${candidateEmail} is already taken. Try another username or sign in.`,
      suggestions,
    });
  });

  // 4. Complete Gmail-style Matore Account Signup
  app.post('/api/accounts/signup', (req: Request, res: Response) => {
    const firstName = String(req.body?.firstName || '').trim().slice(0, 60);
    const lastName = String(req.body?.lastName || '').trim().slice(0, 60);
    const handle = normalizeHandle(String(req.body?.handle || ''));
    const domain: 'mtail.com' | 'mtail.con' =
      req.body?.domain === 'mtail.con' ? 'mtail.con' : 'mtail.com';
    const recoveryType: 'email' | 'phone' =
      req.body?.recoveryType === 'phone' ? 'phone' : 'email';
    const rawContact = String(req.body?.recoveryContact || '');
    const verificationToken = String(req.body?.verificationToken || '');
    const password = String(req.body?.password || '');
    const dob = String(req.body?.dob || '').trim().slice(0, 20);
    const gender = String(req.body?.gender || 'prefer_not_to_say').trim().slice(0, 32);

    if (!firstName) {
      res.status(400).json({ error: 'First name is required.' });
      return;
    }
    if (!isValidHandle(handle)) {
      res.status(400).json({ error: 'Choose a valid username (3–30 characters).' });
      return;
    }
    if (password.length < 8 || password.length > 128) {
      res.status(400).json({ error: 'Password must be between 8 and 128 characters.' });
      return;
    }

    const normalizedContact = normalizeContact(recoveryType, rawContact);
    if (!normalizedContact.valid) {
      res.status(400).json({ error: 'Invalid verification contact.' });
      return;
    }

    const verifiedPayload = verifySignedToken<{
      purpose: string;
      contactType: string;
      contact: string;
      googleUid?: string;
      recoveryPhone?: string;
    }>(verificationToken);

    if (
      !verifiedPayload ||
      verifiedPayload.purpose !== 'matore_signup_verified' ||
      verifiedPayload.contactType !== recoveryType ||
      verifiedPayload.contact !== normalizedContact.value
    ) {
      res.status(400).json({ error: 'Please complete verification first.' });
      return;
    }

    const mtailEmail = `${handle}@${domain}`;
    if (findAccountByMtailEmail(mtailEmail)) {
      res.status(409).json({
        error: `${mtailEmail} is already registered. Please choose a different username or sign in.`,
      });
      return;
    }

    const salt = crypto.randomBytes(16).toString('hex');
    const passwordHash = hashPassword(password, salt);
    const fullName = lastName ? `${firstName} ${lastName}` : firstName;

    const existingGoogleLink = verifiedPayload.googleUid
      ? store.accounts.some((a) => a.googleUid === verifiedPayload.googleUid)
      : false;

    const newAccount: MatoreAccountRecord = {
      id: `mat_${crypto.randomUUID()}`,
      firstName,
      lastName,
      fullName,
      mtailEmail,
      mtailDomain: domain,
      recoveryType,
      recoveryContact: normalizedContact.value,
      ...(verifiedPayload.recoveryPhone
        ? { recoveryPhone: verifiedPayload.recoveryPhone }
        : {}),
      ...(verifiedPayload.googleUid && !existingGoogleLink
        ? { googleUid: verifiedPayload.googleUid }
        : {}),
      dob,
      gender,
      passwordHash,
      passwordSalt: salt,
      createdAt: Date.now(),
    };

    store.accounts.push(newAccount);
    deliverWelcomeEmail(newAccount);
    saveStore();

    const token = signPayload({
      sub: newAccount.id,
      email: newAccount.mtailEmail,
      exp: Date.now() + 7 * 24 * 60 * 60 * 1000,
    });

    res.status(201).json({
      token,
      account: toPublicAccount(newAccount),
    });
  });

  // 5. Sign in with Matore Email (@mtail.com / @mtail.con) + Password
  app.post('/api/accounts/login', (req: Request, res: Response) => {
    const rawEmail = String(req.body?.mtailEmail || '').trim().toLowerCase();
    const password = String(req.body?.password || '');

    if (!rawEmail || !password) {
      res.status(400).json({ error: 'Enter your Matore email and password.' });
      return;
    }

    let account = store.accounts.find((a) => a.mtailEmail === rawEmail);
    if (!account && !rawEmail.includes('@')) {
      const candidates = store.accounts.filter(
        (a) =>
          a.mtailEmail === `${rawEmail}@mtail.com` ||
          a.mtailEmail === `${rawEmail}@mtail.con`
      );
      if (candidates.length > 1) {
        res.status(400).json({
          error: 'Both @mtail.com and @mtail.con exist for that name. Enter your full address.',
        });
        return;
      }
      account = candidates[0];
    }

    if (!account || !verifyPassword(password, account.passwordSalt, account.passwordHash)) {
      res.status(401).json({ error: 'Incorrect Matore email or password.' });
      return;
    }

    const token = signPayload({
      sub: account.id,
      email: account.mtailEmail,
      exp: Date.now() + 7 * 24 * 60 * 60 * 1000,
    });

    res.json({
      token,
      account: toPublicAccount(account),
    });
  });

  // 5b. Restore an existing linked @mtail mailbox for a Google-signed-in user
  app.post('/api/accounts/google-session', async (req: Request, res: Response) => {
    const firebaseIdToken = String(req.body?.firebaseIdToken || '').trim();
    if (!firebaseIdToken) {
      res.status(401).json({ error: 'Google token required.' });
      return;
    }

    const cfgPath = path.resolve(process.cwd(), 'firebase-applet-config.json');
    if (!fs.existsSync(cfgPath)) {
      res.json({ linked: false });
      return;
    }
    const fbCfg = JSON.parse(fs.readFileSync(cfgPath, 'utf8')) as { apiKey?: string };
    if (!fbCfg.apiKey) {
      res.json({ linked: false });
      return;
    }

    try {
      const lookupRes = await fetch(
        `https://identitytoolkit.googleapis.com/v1/accounts:lookup?key=${encodeURIComponent(
          fbCfg.apiKey
        )}`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ idToken: firebaseIdToken }),
        }
      );
      if (!lookupRes.ok) {
        res.status(401).json({ error: 'Invalid Google session.' });
        return;
      }
      const lookupData = (await lookupRes.json()) as {
        users?: Array<{ localId: string }>;
      };
      const fbUid = lookupData.users?.[0]?.localId;
      if (!fbUid) {
        res.json({ linked: false });
        return;
      }

      const existing = store.accounts.find((a) => a.googleUid === fbUid);
      if (!existing) {
        res.json({ linked: false });
        return;
      }

      const token = signPayload({
        sub: existing.id,
        email: existing.mtailEmail,
        exp: Date.now() + 7 * 24 * 60 * 60 * 1000,
      });
      res.json({
        linked: true,
        token,
        account: toPublicAccount(existing),
      });
    } catch {
      res.status(500).json({ error: 'Unable to check linked Mtail mailbox.' });
    }
  });

  // 6. Claim / Link an @mtail.com or @mtail.con mailbox for a Google-signed-in user
  app.post('/api/accounts/claim-google', async (req: Request, res: Response) => {
    const firebaseIdToken = String(req.body?.firebaseIdToken || '').trim();
    const handle = normalizeHandle(String(req.body?.handle || ''));
    const domain: 'mtail.com' | 'mtail.con' =
      req.body?.domain === 'mtail.con' ? 'mtail.con' : 'mtail.com';

    if (!firebaseIdToken) {
      res.status(401).json({ error: 'Google authentication token is required.' });
      return;
    }

    const cfgPath = path.resolve(process.cwd(), 'firebase-applet-config.json');
    if (!fs.existsSync(cfgPath)) {
      res.status(500).json({ error: 'Firebase configuration missing.' });
      return;
    }
    const fbCfg = JSON.parse(fs.readFileSync(cfgPath, 'utf8')) as { apiKey?: string };
    if (!fbCfg.apiKey) {
      res.status(500).json({ error: 'Firebase API key missing.' });
      return;
    }

    try {
      const lookupRes = await fetch(
        `https://identitytoolkit.googleapis.com/v1/accounts:lookup?key=${encodeURIComponent(
          fbCfg.apiKey
        )}`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ idToken: firebaseIdToken }),
        }
      );

      if (!lookupRes.ok) {
        res.status(401).json({ error: 'Invalid Google session.' });
        return;
      }

      const lookupData = (await lookupRes.json()) as {
        users?: Array<{
          localId: string;
          email?: string;
          displayName?: string;
        }>;
      };
      const fbUser = lookupData.users?.[0];
      if (!fbUser || !fbUser.localId) {
        res.status(401).json({ error: 'Unable to verify Google user.' });
        return;
      }

      // Return existing linked Matore mailbox if already claimed
      const existingByUid = store.accounts.find((a) => a.googleUid === fbUser.localId);
      if (existingByUid) {
        const token = signPayload({
          sub: existingByUid.id,
          email: existingByUid.mtailEmail,
          exp: Date.now() + 7 * 24 * 60 * 60 * 1000,
        });
        res.json({ token, account: toPublicAccount(existingByUid) });
        return;
      }

      if (!isValidHandle(handle)) {
        res.status(400).json({ error: 'Choose a valid @mtail handle (3–30 chars).' });
        return;
      }

      const mtailEmail = `${handle}@${domain}`;
      if (findAccountByMtailEmail(mtailEmail)) {
        res.status(409).json({ error: `${mtailEmail} is already taken.` });
        return;
      }

      const fullName = fbUser.displayName || 'Matore User';
      const [first, ...rest] = fullName.split(' ');
      const salt = crypto.randomBytes(16).toString('hex');
      const randomPassHash = hashPassword(crypto.randomBytes(24).toString('hex'), salt);

      const newAcc: MatoreAccountRecord = {
        id: `mat_${crypto.randomUUID()}`,
        firstName: first || 'Matore',
        lastName: rest.join(' '),
        fullName,
        mtailEmail,
        mtailDomain: domain,
        recoveryType: 'email',
        recoveryContact: (fbUser.email || '').toLowerCase(),
        dob: '',
        gender: 'prefer_not_to_say',
        passwordHash: randomPassHash,
        passwordSalt: salt,
        googleUid: fbUser.localId,
        createdAt: Date.now(),
      };

      store.accounts.push(newAcc);
      deliverWelcomeEmail(newAcc);
      saveStore();

      const token = signPayload({
        sub: newAcc.id,
        email: newAcc.mtailEmail,
        exp: Date.now() + 7 * 24 * 60 * 60 * 1000,
      });

      res.status(201).json({ token, account: toPublicAccount(newAcc) });
    } catch {
      res.status(500).json({ error: 'Failed to verify Google user.' });
    }
  });

  app.get('/api/accounts/me', requireMatoreAuth, (req: AuthedRequest, res: Response) => {
    res.json({ account: toPublicAccount(req.matoreAccount!) });
  });

  app.get('/api/accounts/directory', requireMatoreAuth, (req: AuthedRequest, res: Response) => {
    const q = String(req.query.q || '').trim().toLowerCase();
    const list = store.accounts
      .filter((a) => {
        if (!q) return true;
        return (
          a.mtailEmail.includes(q) || a.fullName.toLowerCase().includes(q)
        );
      })
      .slice(0, 20)
      .map((a) => ({
        mtailEmail: a.mtailEmail,
        fullName: a.fullName,
      }));
    res.json({ contacts: list });
  });

  // 7. Mtail Mail Routes
  app.get('/api/mail/messages', requireMatoreAuth, (req: AuthedRequest, res: Response) => {
    const owner = req.matoreAccount!.mtailEmail;
    const box = String(req.query.box || 'inbox');
    const q = String(req.query.q || '').trim().toLowerCase();

    const owned = store.messages.filter((m) => m.ownerEmail === owner);
    const unreadInbox = owned.filter((m) => m.box === 'inbox' && !m.isRead).length;

    const filtered = owned
      .filter((m) => {
        if (box === 'starred') return m.isStarred && m.box !== 'trash';
        return m.box === box;
      })
      .filter((m) => {
        if (!q) return true;
        return (
          m.subject.toLowerCase().includes(q) ||
          m.body.toLowerCase().includes(q) ||
          m.fromEmail.toLowerCase().includes(q) ||
          m.toEmail.toLowerCase().includes(q) ||
          m.fromName.toLowerCase().includes(q)
        );
      })
      .sort((a, b) => b.createdAt - a.createdAt);

    res.json({ messages: filtered, unreadInbox });
  });

  app.post('/api/mail/send', requireMatoreAuth, async (req: AuthedRequest, res: Response) => {
    const sender = req.matoreAccount!;
    const rawTo = String(req.body?.toEmail || '').trim().toLowerCase();
    const toEmail = rawTo.replace(/^<|>$/g, '').trim();
    const subject = String(req.body?.subject || '').trim().slice(0, 200) || '(no subject)';
    const body = String(req.body?.body || '').trim().slice(0, 10000);
    const replyToId = req.body?.replyToId ? String(req.body.replyToId) : undefined;
    const draftId = req.body?.draftId ? String(req.body.draftId) : undefined;

    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(toEmail) || toEmail.length > 254) {
      res.status(400).json({
        error: 'Enter a valid recipient email address (e.g. team@mtail.con or user@mtail.com).',
      });
      return;
    }

    if (!body) {
      res.status(400).json({ error: 'Message body cannot be empty.' });
      return;
    }

    const recipientAccount = findAccountByMtailEmail(toEmail);
    const isMtailDomain = toEmail.endsWith('@mtail.com') || toEmail.endsWith('@mtail.con');

    if (isMtailDomain && !recipientAccount) {
      res.status(404).json({
        error: `No Mtail inbox found for "${toEmail}". Check the address or choose an active contact from the list.`,
      });
      return;
    }

    let deliveredExternally = false;
    let externalProvider: 'smtp' | 'resend' | null = null;

    if (!isMtailDomain) {
      const smtpUser = process.env.SMTP_USER?.trim();
      const smtpPass = process.env.SMTP_PASS?.trim();
      const resendKey = process.env.RESEND_API_KEY?.trim();
      const resendFrom = process.env.RESEND_FROM_EMAIL?.trim();
      let externalAttempted = false;
      let lastExternalErr = '';

      if (smtpUser && smtpPass) {
        externalAttempted = true;
        try {
          const smtpHost = process.env.SMTP_HOST?.trim() || 'smtp.gmail.com';
          const smtpPort = Number(process.env.SMTP_PORT || 465);
          const transporter = nodemailer.createTransport({
            host: smtpHost,
            port: smtpPort,
            secure: smtpPort === 465,
            auth: { user: smtpUser, pass: smtpPass },
            connectionTimeout: 10000,
            greetingTimeout: 10000,
            socketTimeout: 15000,
          });
          await transporter.sendMail({
            from: `${sender.fullName} via Mtail <${smtpUser}>`,
            replyTo: sender.mtailEmail,
            to: toEmail,
            subject,
            text: `${body}\n\n---\nSent via Mtail (${sender.mtailEmail})`,
          });
          deliveredExternally = true;
          externalProvider = 'smtp';
        } catch (err) {
          lastExternalErr = err instanceof Error ? err.message : 'SMTP delivery failed.';
          console.error('Mtail external SMTP error:', err);
        }
      }

      if (!deliveredExternally && resendKey && resendFrom) {
        externalAttempted = true;
        try {
          const resp = await fetch('https://api.resend.com/emails', {
            method: 'POST',
            headers: {
              Authorization: `Bearer ${resendKey}`,
              'Content-Type': 'application/json',
            },
            body: JSON.stringify({
              from: resendFrom,
              reply_to: sender.mtailEmail,
              to: [toEmail],
              subject,
              text: `${body}\n\n---\nSent via Mtail (${sender.mtailEmail})`,
            }),
          });
          if (resp.ok) {
            deliveredExternally = true;
            externalProvider = 'resend';
          } else {
            lastExternalErr = `Resend returned status ${resp.status}`;
          }
        } catch (err) {
          lastExternalErr = err instanceof Error ? err.message : 'Resend delivery failed.';
          console.error('Mtail external Resend error:', err);
        }
      }

      if (!deliveredExternally) {
        res.status(externalAttempted ? 502 : 400).json({
          error: externalAttempted
            ? `Could not send external email to ${toEmail}: ${lastExternalErr}`
            : `External email delivery to "${toEmail}" requires SMTP_USER/SMTP_PASS or RESEND_API_KEY on the server. Direct Mtail delivery works immediately for registered @mtail.com and @mtail.con addresses.`,
        });
        return;
      }
    }

    const now = Date.now();
    // Remove draft if sending from a draft
    if (draftId) {
      store.messages = store.messages.filter(
        (m) => !(m.id === draftId && m.ownerEmail === sender.mtailEmail && m.box === 'drafts')
      );
    }

    // Copy in sender's Sent box
    const sentMsg: MailMessageRecord = {
      id: `msg_${crypto.randomUUID()}`,
      ownerEmail: sender.mtailEmail,
      fromEmail: sender.mtailEmail,
      fromName: sender.fullName,
      toEmail,
      subject,
      body,
      box: 'sent',
      isRead: true,
      isStarred: false,
      replyToId,
      createdAt: now,
    };
    store.messages.unshift(sentMsg);

    // Deliver to recipient's Inbox if registered in Mtail
    let deliveredInternally = false;
    if (recipientAccount) {
      deliveredInternally = true;
      store.messages.unshift({
        id: `msg_${crypto.randomUUID()}`,
        ownerEmail: recipientAccount.mtailEmail,
        fromEmail: sender.mtailEmail,
        fromName: sender.fullName,
        toEmail: recipientAccount.mtailEmail,
        subject,
        body,
        box: 'inbox',
        isRead: false,
        isStarred: false,
        replyToId,
        createdAt: now,
      });
    }

    saveStore();
    res.status(201).json({
      message: sentMsg,
      deliveredInternally,
      deliveredExternally,
      note: deliveredInternally
        ? `Delivered to ${toEmail}`
        : `Sent to ${toEmail}${externalProvider ? ` (${externalProvider.toUpperCase()})` : ''}`,
    });
  });

  app.post('/api/mail/draft', requireMatoreAuth, (req: AuthedRequest, res: Response) => {
    const sender = req.matoreAccount!;
    const toEmail = String(req.body?.toEmail || '').trim().toLowerCase().slice(0, 254);
    const subject = String(req.body?.subject || '').trim().slice(0, 200);
    const body = String(req.body?.body || '').trim().slice(0, 10000);
    const draftId = req.body?.draftId ? String(req.body.draftId) : undefined;

    if (draftId) {
      const existing = store.messages.find(
        (m) => m.id === draftId && m.ownerEmail === sender.mtailEmail && m.box === 'drafts'
      );
      if (existing) {
        existing.toEmail = toEmail;
        existing.subject = subject || '(no subject)';
        existing.body = body;
        existing.createdAt = Date.now();
        saveStore();
        res.json({ draft: existing });
        return;
      }
    }

    const draft: MailMessageRecord = {
      id: `msg_${crypto.randomUUID()}`,
      ownerEmail: sender.mtailEmail,
      fromEmail: sender.mtailEmail,
      fromName: sender.fullName,
      toEmail,
      subject: subject || '(no subject)',
      body,
      box: 'drafts',
      isRead: true,
      isStarred: false,
      createdAt: Date.now(),
    };
    store.messages.unshift(draft);
    saveStore();
    res.status(201).json({ draft });
  });

  app.patch('/api/mail/messages/:id', requireMatoreAuth, (req: AuthedRequest, res: Response) => {
    const owner = req.matoreAccount!.mtailEmail;
    const msg = store.messages.find((m) => m.id === req.params.id && m.ownerEmail === owner);
    if (!msg) {
      res.status(404).json({ error: 'Message not found.' });
      return;
    }

    if (typeof req.body?.isRead === 'boolean') msg.isRead = req.body.isRead;
    if (typeof req.body?.isStarred === 'boolean') msg.isStarred = req.body.isStarred;
    if (
      req.body?.box === 'inbox' ||
      req.body?.box === 'trash' ||
      req.body?.box === 'sent' ||
      req.body?.box === 'drafts'
    ) {
      msg.box = req.body.box;
    }
    saveStore();
    res.json({ message: msg });
  });

  app.delete('/api/mail/messages/:id', requireMatoreAuth, (req: AuthedRequest, res: Response) => {
    const owner = req.matoreAccount!.mtailEmail;
    const idx = store.messages.findIndex((m) => m.id === req.params.id && m.ownerEmail === owner);
    if (idx === -1) {
      res.status(404).json({ error: 'Message not found.' });
      return;
    }
    store.messages.splice(idx, 1);
    saveStore();
    res.json({ ok: true });
  });

  // 8. Custom Sites API (for Matore Account Webmasters, synced with Local Edge Engine)
  app.get('/api/custom-sites', (_req: Request, res: Response) => {
    const publicSites = store.customSites.filter((s) => s.visibility === 'public');
    res.json({ sites: publicSites });
  });

  app.get('/api/custom-sites/mine', requireMatoreAuth, (req: AuthedRequest, res: Response) => {
    const ownerId = req.matoreAccount!.id;
    const mine = store.customSites
      .filter((s) => s.ownerId === ownerId)
      .sort((a, b) => b.updatedAtMs - a.updatedAtMs);
    res.json({ sites: mine });
  });

  app.post('/api/custom-sites', requireMatoreAuth, (req: AuthedRequest, res: Response) => {
    const owner = req.matoreAccount!;
    const parsedUrl = validateSafeUrl(String(req.body?.url || ''));
    if (!parsedUrl.valid) {
      res.status(400).json({ error: 'Enter a valid domain or URL.' });
      return;
    }

    const displayName = String(req.body?.displayName || '').trim().slice(0, 120);
    const description = String(req.body?.description || '').trim().slice(0, 360);
    if (!displayName || !description) {
      res.status(400).json({ error: 'Display name and description are required.' });
      return;
    }

    let targetUrl = '';
    if (req.body?.targetUrl && String(req.body.targetUrl).trim()) {
      const parsedTarget = validateSafeUrl(String(req.body.targetUrl));
      if (!parsedTarget.valid) {
        res.status(400).json({ error: 'Invalid target URL.' });
        return;
      }
      targetUrl = parsedTarget.canonicalUrl;
    }

    const keywords = Array.isArray(req.body?.keywords)
      ? req.body.keywords.map((k: unknown) => String(k).trim().slice(0, 48)).filter(Boolean).slice(0, 12)
      : [];
    const visibility: 'public' | 'private' =
      req.body?.visibility === 'private' ? 'private' : 'public';

    const existingClaim = store.domainClaims[parsedUrl.normalizedDomain];
    if (existingClaim && existingClaim.ownerId !== owner.id) {
      res.status(409).json({
        error: `${parsedUrl.normalizedDomain} is already claimed by another Matore webmaster.`,
      });
      return;
    }

    const existing = store.customSites.find(
      (s) => s.ownerId === owner.id && s.normalizedDomain === parsedUrl.normalizedDomain
    );

    if (existing) {
      existing.url = parsedUrl.canonicalUrl;
      existing.isConDomain = parsedUrl.isConDomain;
      existing.isSubdomain = parsedUrl.isSubdomain;
      existing.displayName = displayName;
      existing.description = description;
      existing.keywords = keywords;
      existing.targetUrl = targetUrl;
      existing.visibility = visibility;
      existing.updatedAtMs = Date.now();
      store.domainClaims[parsedUrl.normalizedDomain] = {
        ownerId: owner.id,
        visibility,
      };
      saveStore();
      res.json({ site: existing });
      return;
    }

    const site: ServerSiteRecord = {
      id: `srv_${crypto.randomUUID()}`,
      ownerId: owner.id,
      url: parsedUrl.canonicalUrl,
      normalizedDomain: parsedUrl.normalizedDomain,
      isConDomain: parsedUrl.isConDomain,
      isSubdomain: parsedUrl.isSubdomain,
      displayName,
      description,
      keywords,
      targetUrl,
      visibility,
      updatedAtMs: Date.now(),
    };
    store.customSites.push(site);
    store.domainClaims[parsedUrl.normalizedDomain] = {
      ownerId: owner.id,
      visibility,
    };
    saveStore();
    res.status(201).json({ site });
  });

  app.put('/api/custom-sites/:id', requireMatoreAuth, (req: AuthedRequest, res: Response) => {
    const owner = req.matoreAccount!;
    const site = store.customSites.find((s) => s.id === req.params.id);
    if (!site || site.ownerId !== owner.id) {
      res.status(404).json({ error: 'Site not found.' });
      return;
    }

    const parsedUrl = validateSafeUrl(String(req.body?.url || ''));
    if (!parsedUrl.valid) {
      res.status(400).json({ error: 'Enter a valid domain or URL.' });
      return;
    }

    const claim = store.domainClaims[parsedUrl.normalizedDomain];
    if (claim && claim.ownerId !== owner.id) {
      res.status(409).json({
        error: `${parsedUrl.normalizedDomain} is already registered by another owner.`,
      });
      return;
    }

    const displayName = String(req.body?.displayName || '').trim().slice(0, 120);
    const description = String(req.body?.description || '').trim().slice(0, 360);
    if (!displayName || !description) {
      res.status(400).json({ error: 'Display name and description are required.' });
      return;
    }

    let targetUrl = '';
    if (req.body?.targetUrl && String(req.body.targetUrl).trim()) {
      const parsedTarget = validateSafeUrl(String(req.body.targetUrl));
      if (!parsedTarget.valid) {
        res.status(400).json({ error: 'Invalid target URL.' });
        return;
      }
      targetUrl = parsedTarget.canonicalUrl;
    }

    const keywords = Array.isArray(req.body?.keywords)
      ? req.body.keywords.map((k: unknown) => String(k).trim().slice(0, 48)).filter(Boolean).slice(0, 12)
      : [];
    const visibility: 'public' | 'private' =
      req.body?.visibility === 'private' ? 'private' : 'public';

    const previousDomain = site.normalizedDomain;
    site.url = parsedUrl.canonicalUrl;
    site.normalizedDomain = parsedUrl.normalizedDomain;
    site.isConDomain = parsedUrl.isConDomain;
    site.isSubdomain = parsedUrl.isSubdomain;
    site.displayName = displayName;
    site.description = description;
    site.keywords = keywords;
    site.targetUrl = targetUrl;
    site.visibility = visibility;
    site.updatedAtMs = Date.now();

    if (previousDomain !== site.normalizedDomain) {
      delete store.domainClaims[previousDomain];
      const filesToMove = store.siteFiles.filter(
        (f) => f.ownerId === owner.id && f.domain === previousDomain
      );
      for (const fileRec of filesToMove) {
        const oldLoc = resolveConfinedSiteFile(owner.id, previousDomain, fileRec.path);
        const newLoc = resolveConfinedSiteFile(owner.id, site.normalizedDomain, fileRec.path);
        if (oldLoc && newLoc && fs.existsSync(oldLoc.filePath)) {
          fs.mkdirSync(path.dirname(newLoc.filePath), { recursive: true });
          fs.renameSync(oldLoc.filePath, newLoc.filePath);
        }
        fileRec.domain = site.normalizedDomain;
      }
    }
    store.domainClaims[site.normalizedDomain] = {
      ownerId: owner.id,
      visibility,
    };

    saveStore();
    res.json({ site });
  });

  app.delete('/api/custom-sites/:id', requireMatoreAuth, (req: AuthedRequest, res: Response) => {
    const owner = req.matoreAccount!;
    const idx = store.customSites.findIndex((s) => s.id === req.params.id && s.ownerId === owner.id);
    if (idx === -1) {
      res.status(404).json({ error: 'Site not found.' });
      return;
    }
    const [removed] = store.customSites.splice(idx, 1);
    if (removed) {
      delete store.domainClaims[removed.normalizedDomain];
      const filesToDelete = store.siteFiles.filter(
        (f) => f.ownerId === owner.id && f.domain === removed.normalizedDomain
      );
      for (const fileRec of filesToDelete) {
        const loc = resolveConfinedSiteFile(owner.id, removed.normalizedDomain, fileRec.path);
        if (loc && fs.existsSync(loc.filePath)) {
          fs.unlinkSync(loc.filePath);
        }
      }
      store.siteFiles = store.siteFiles.filter(
        (f) => !(f.ownerId === owner.id && f.domain === removed.normalizedDomain)
      );
    }
    saveStore();
    res.json({ ok: true });
  });

  // 9. Firebase -> Webmaster Token Bridge (so Google-signed-in domain owners can also use the 6MB File Manager)
  app.post('/api/accounts/firebase-webmaster-session', async (req: Request, res: Response) => {
    const firebaseIdToken = String(req.body?.firebaseIdToken || '').trim();
    if (!firebaseIdToken) {
      res.status(401).json({ error: 'Google token required.' });
      return;
    }

    const cfgPath = path.resolve(process.cwd(), 'firebase-applet-config.json');
    if (!fs.existsSync(cfgPath)) {
      res.status(500).json({ error: 'Firebase configuration missing.' });
      return;
    }
    const fbCfg = JSON.parse(fs.readFileSync(cfgPath, 'utf8')) as { apiKey?: string };
    if (!fbCfg.apiKey) {
      res.status(500).json({ error: 'Firebase API key missing.' });
      return;
    }

    try {
      const lookupRes = await fetch(
        `https://identitytoolkit.googleapis.com/v1/accounts:lookup?key=${encodeURIComponent(
          fbCfg.apiKey
        )}`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ idToken: firebaseIdToken }),
        }
      );
      if (!lookupRes.ok) {
        res.status(401).json({ error: 'Invalid Google session.' });
        return;
      }
      const lookupData = (await lookupRes.json()) as {
        users?: Array<{ localId: string; email?: string; emailVerified?: boolean }>;
      };
      const fbUser = lookupData.users?.[0];
      if (!fbUser || !fbUser.localId) {
        res.status(401).json({ error: 'Unable to verify Google user.' });
        return;
      }

      const token = signPayload({
        sub: fbUser.localId,
        kind: 'firebase_webmaster',
        email: fbUser.email || '',
        exp: Date.now() + 7 * 24 * 60 * 60 * 1000,
      });
      res.json({ token, ownerId: fbUser.localId });
    } catch {
      res.status(500).json({ error: 'Failed to create webmaster session.' });
    }
  });

  // 10. 6MB Per-User Website File Manager APIs
  app.get('/api/site-files/quota', requireAnyWebmasterAuth, (req: AuthedRequest, res: Response) => {
    const ownerId = req.webmasterOwner!.id;
    const usedBytes = getUserUsedBytes(ownerId);
    res.json({
      usedBytes,
      maxBytes: MAX_USER_STORAGE_BYTES,
      remainingBytes: Math.max(0, MAX_USER_STORAGE_BYTES - usedBytes),
    });
  });

  app.post('/api/site-files/:domain/claim', requireAnyWebmasterAuth, async (req: AuthedRequest, res: Response) => {
    const ownerId = req.webmasterOwner!.id;
    const domain = isSafeDomainName(String(req.params.domain || ''));
    if (!domain) {
      res.status(400).json({ error: 'Invalid domain name.' });
      return;
    }

    const existingClaim = store.domainClaims[domain];
    if (existingClaim && existingClaim.ownerId !== ownerId) {
      res.status(403).json({ error: `${domain} is already owned by another account.` });
      return;
    }

    const visibility: 'public' | 'private' =
      req.body?.visibility === 'private' ? 'private' : 'public';

    // If Firebase doc proof is provided, verify ownership via Firestore REST API
    const siteDocId = String(req.body?.siteDocId || '').trim();
    const firebaseIdToken = String(req.body?.firebaseIdToken || '').trim();
    if (siteDocId && firebaseIdToken) {
      const cfgPath = path.resolve(process.cwd(), 'firebase-applet-config.json');
      if (fs.existsSync(cfgPath)) {
        const fbCfg = JSON.parse(fs.readFileSync(cfgPath, 'utf8')) as {
          projectId?: string;
          firestoreDatabaseId?: string;
        };
        if (fbCfg.projectId && fbCfg.firestoreDatabaseId) {
          try {
            const docRes = await fetch(
              `https://firestore.googleapis.com/v1/projects/${encodeURIComponent(
                fbCfg.projectId
              )}/databases/${encodeURIComponent(
                fbCfg.firestoreDatabaseId
              )}/documents/sites/${encodeURIComponent(siteDocId)}`,
              {
                headers: { Authorization: `Bearer ${firebaseIdToken}` },
              }
            );
            if (!docRes.ok) {
              res.status(403).json({ error: 'Could not verify domain ownership in Firestore.' });
              return;
            }
            const docJson = (await docRes.json()) as {
              fields?: {
                ownerId?: { stringValue?: string };
                normalizedDomain?: { stringValue?: string };
                visibility?: { stringValue?: string };
              };
            };
            if (
              docJson.fields?.ownerId?.stringValue !== ownerId ||
              docJson.fields?.normalizedDomain?.stringValue !== domain
            ) {
              res.status(403).json({ error: 'Domain ownership mismatch.' });
              return;
            }
            const fsVis =
              docJson.fields?.visibility?.stringValue === 'private'
                ? 'private'
                : 'public';
            store.domainClaims[domain] = { ownerId, visibility: fsVis };
            saveStore();
            res.json({ ok: true, domain, visibility: fsVis });
            return;
          } catch {
            res.status(500).json({ error: 'Failed to verify Firestore site ownership.' });
            return;
          }
        }
      }
    }

    const serverSite = store.customSites.find(
      (s) => s.normalizedDomain === domain && s.ownerId === ownerId
    );
    if (!serverSite && !existingClaim) {
      res.status(403).json({ error: 'Register this domain first before uploading files.' });
      return;
    }

    store.domainClaims[domain] = {
      ownerId,
      visibility: req.body?.visibility === 'private' || req.body?.visibility === 'public'
        ? visibility
        : serverSite
        ? serverSite.visibility
        : visibility,
    };
    saveStore();
    res.json({ ok: true, domain, visibility: store.domainClaims[domain].visibility });
  });

  app.post('/api/site-files/:domain/rename', requireAnyWebmasterAuth, (req: AuthedRequest, res: Response) => {
    const ownerId = req.webmasterOwner!.id;
    const oldDomain = isSafeDomainName(String(req.params.domain || ''));
    const newDomain = isSafeDomainName(String(req.body?.newDomain || ''));
    if (!oldDomain || !newDomain) {
      res.status(400).json({ error: 'Invalid domain name.' });
      return;
    }

    const oldClaim = store.domainClaims[oldDomain];
    if (oldClaim && oldClaim.ownerId !== ownerId) {
      res.status(403).json({ error: 'You do not own the source domain.' });
      return;
    }
    const newClaim = store.domainClaims[newDomain];
    if (newClaim && newClaim.ownerId !== ownerId) {
      res.status(403).json({ error: `${newDomain} is already claimed by another owner.` });
      return;
    }

    const visibility: 'public' | 'private' =
      req.body?.visibility === 'private' ? 'private' : 'public';

    if (oldDomain !== newDomain) {
      const filesToMove = store.siteFiles.filter(
        (f) => f.ownerId === ownerId && f.domain === oldDomain
      );
      for (const fileRec of filesToMove) {
        const oldLoc = resolveConfinedSiteFile(ownerId, oldDomain, fileRec.path);
        const newLoc = resolveConfinedSiteFile(ownerId, newDomain, fileRec.path);
        if (oldLoc && newLoc && fs.existsSync(oldLoc.filePath)) {
          fs.mkdirSync(path.dirname(newLoc.filePath), { recursive: true });
          fs.renameSync(oldLoc.filePath, newLoc.filePath);
        }
        fileRec.domain = newDomain;
      }
      if (oldClaim?.ownerId === ownerId) {
        delete store.domainClaims[oldDomain];
      }
    }

    store.domainClaims[newDomain] = { ownerId, visibility };
    saveStore();
    res.json({ ok: true, domain: newDomain, visibility });
  });

  app.get('/api/site-files/:domain', requireAnyWebmasterAuth, (req: AuthedRequest, res: Response) => {
    const ownerId = req.webmasterOwner!.id;
    const domain = isSafeDomainName(String(req.params.domain || ''));
    if (!domain) {
      res.status(400).json({ error: 'Invalid domain name.' });
      return;
    }

    const claim = store.domainClaims[domain];
    if (claim && claim.ownerId !== ownerId) {
      res.status(403).json({ error: 'You do not own this domain.' });
      return;
    }

    const files = store.siteFiles
      .filter((f) => f.ownerId === ownerId && f.domain === domain)
      .sort((a, b) => a.path.localeCompare(b.path));
    const usedBytes = getUserUsedBytes(ownerId);

    res.json({
      domain,
      files: files.map((f) => ({
        ...f,
        isTextEditable: TEXT_EDITABLE_EXTS.has(path.extname(f.path).toLowerCase()),
      })),
      usedBytes,
      maxBytes: MAX_USER_STORAGE_BYTES,
      remainingBytes: Math.max(0, MAX_USER_STORAGE_BYTES - usedBytes),
    });
  });

  app.get('/api/site-files/:domain/content', requireAnyWebmasterAuth, (req: AuthedRequest, res: Response) => {
    const ownerId = req.webmasterOwner!.id;
    const domain = isSafeDomainName(String(req.params.domain || ''));
    const pathCheck = validateSafeRelativeFilePath(String(req.query.path || ''));
    if (!domain || !pathCheck.valid) {
      res.status(400).json({ error: pathCheck.error || 'Invalid path.' });
      return;
    }

    const rec = store.siteFiles.find(
      (f) => f.ownerId === ownerId && f.domain === domain && f.path === pathCheck.cleanPath
    );
    if (!rec) {
      res.status(404).json({ error: 'File not found.' });
      return;
    }

    const loc = resolveConfinedSiteFile(ownerId, domain, rec.path);
    if (!loc || !fs.existsSync(loc.filePath)) {
      res.status(404).json({ error: 'File missing on disk.' });
      return;
    }

    if (!TEXT_EDITABLE_EXTS.has(pathCheck.ext)) {
      res.status(400).json({ error: 'Binary image files cannot be opened in the code editor.' });
      return;
    }

    const textContent = fs.readFileSync(loc.filePath, 'utf8');
    res.json({
      path: rec.path,
      mimeType: rec.mimeType,
      sizeBytes: rec.sizeBytes,
      textContent,
    });
  });

  app.post('/api/site-files/:domain', requireAnyWebmasterAuth, (req: AuthedRequest, res: Response) => {
    const ownerId = req.webmasterOwner!.id;
    const domain = isSafeDomainName(String(req.params.domain || ''));
    if (!domain) {
      res.status(400).json({ error: 'Invalid domain name.' });
      return;
    }

    const claim = store.domainClaims[domain];
    if (claim && claim.ownerId !== ownerId) {
      res.status(403).json({ error: `${domain} belongs to another webmaster.` });
      return;
    }
    if (!claim) {
      const serverSite = store.customSites.find(
        (s) => s.normalizedDomain === domain && s.ownerId === ownerId
      );
      if (!serverSite) {
        res.status(403).json({ error: 'Register and verify ownership of this domain first.' });
        return;
      }
      store.domainClaims[domain] = { ownerId, visibility: serverSite.visibility };
    }

    const pathCheck = validateSafeRelativeFilePath(String(req.body?.path || ''));
    if (!pathCheck.valid) {
      res.status(400).json({ error: pathCheck.error || 'Invalid file path.' });
      return;
    }

    let fileBuffer: Buffer;
    if (typeof req.body?.contentBase64 === 'string') {
      try {
        fileBuffer = Buffer.from(req.body.contentBase64, 'base64');
      } catch {
        res.status(400).json({ error: 'Invalid base64 file content.' });
        return;
      }
    } else if (typeof req.body?.textContent === 'string') {
      if (!TEXT_EDITABLE_EXTS.has(pathCheck.ext)) {
        res.status(400).json({ error: 'Binary file types must be uploaded directly.' });
        return;
      }
      fileBuffer = Buffer.from(req.body.textContent, 'utf8');
    } else {
      res.status(400).json({ error: 'File content is required.' });
      return;
    }

    const existing = store.siteFiles.find(
      (f) => f.ownerId === ownerId && f.domain === domain && f.path === pathCheck.cleanPath
    );

    const usedBytes = getUserUsedBytes(ownerId);
    const projectedBytes = usedBytes - (existing ? existing.sizeBytes : 0) + fileBuffer.length;
    if (projectedBytes > MAX_USER_STORAGE_BYTES) {
      res.status(413).json({
        error: `Storage limit exceeded: each user can host up to 6 MB total across all website files (${(
          MAX_USER_STORAGE_BYTES -
          (usedBytes - (existing ? existing.sizeBytes : 0))
        ).toLocaleString()} bytes remaining).`,
      });
      return;
    }

    const loc = resolveConfinedSiteFile(ownerId, domain, pathCheck.cleanPath);
    if (!loc) {
      res.status(400).json({ error: 'Invalid confined path.' });
      return;
    }

    fs.mkdirSync(path.dirname(loc.filePath), { recursive: true });
    fs.writeFileSync(loc.filePath, fileBuffer);

    const now = Date.now();
    if (existing) {
      existing.sizeBytes = fileBuffer.length;
      existing.mimeType = pathCheck.mimeType;
      existing.updatedAtMs = now;
    } else {
      store.siteFiles.push({
        id: `file_${crypto.randomUUID()}`,
        ownerId,
        domain,
        path: pathCheck.cleanPath,
        mimeType: pathCheck.mimeType,
        sizeBytes: fileBuffer.length,
        updatedAtMs: now,
      });
    }

    saveStore();
    invalidateFirestoreHostedCache(domain);
    const nextUsed = getUserUsedBytes(ownerId);
    res.status(existing ? 200 : 201).json({
      file: existing || store.siteFiles[store.siteFiles.length - 1],
      usedBytes: nextUsed,
      maxBytes: MAX_USER_STORAGE_BYTES,
      remainingBytes: Math.max(0, MAX_USER_STORAGE_BYTES - nextUsed),
    });
  });

  app.post('/api/site-files/:domain/starter', requireAnyWebmasterAuth, (req: AuthedRequest, res: Response) => {
    const ownerId = req.webmasterOwner!.id;
    const domain = isSafeDomainName(String(req.params.domain || ''));
    if (!domain) {
      res.status(400).json({ error: 'Invalid domain name.' });
      return;
    }

    const claim = store.domainClaims[domain];
    if (claim && claim.ownerId !== ownerId) {
      res.status(403).json({ error: `${domain} belongs to another owner.` });
      return;
    }
    if (!claim) {
      const serverSite = store.customSites.find(
        (s) => s.normalizedDomain === domain && s.ownerId === ownerId
      );
      if (!serverSite) {
        res.status(403).json({ error: 'Register this domain first before creating files.' });
        return;
      }
      store.domainClaims[domain] = { ownerId, visibility: serverSite.visibility };
    }

    const siteTitle = escapeHtmlBasic(
      String(req.body?.siteTitle || domain).trim().slice(0, 80) || domain
    );
    const siteSubtitle = escapeHtmlBasic(
      String(
        req.body?.siteSubtitle ||
          `Welcome to ${domain} — hosted on Matore Webmaster File Manager.`
      )
        .trim()
        .slice(0, 240)
    );

    const starterEntries: Array<{ path: string; mimeType: string; content: string }> = [
      {
        path: 'logo.svg',
        mimeType: MIME_BY_EXT['.svg'],
        content: `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64" fill="none">\n  <rect width="64" height="64" rx="16" fill="#2563EB"/>\n  <path d="M18 44V20l14 14 14-14v24" stroke="#FFFFFF" stroke-width="5" stroke-linecap="round" stroke-linejoin="round"/>\n</svg>\n`,
      },
      {
        path: 'styles.css',
        mimeType: MIME_BY_EXT['.css'],
        content: `:root {\n  color-scheme: light;\n  --bg: #fafafa;\n  --card: #ffffff;\n  --ink: #111827;\n  --muted: #52525b;\n  --accent: #2563eb;\n  --border: #e4e4e7;\n}\n* { box-sizing: border-box; }\nbody {\n  margin: 0;\n  font-family: system-ui, -apple-system, sans-serif;\n  background: var(--bg);\n  color: var(--ink);\n  line-height: 1.6;\n}\n.wrap {\n  max-width: 780px;\n  margin: 0 auto;\n  padding: 48px 24px;\n}\nheader {\n  display: flex;\n  align-items: center;\n  gap: 14px;\n  margin-bottom: 36px;\n}\nheader img { width: 42px; height: 42px; }\n.domain-tag {\n  font-family: ui-monospace, monospace;\n  font-size: 13px;\n  color: var(--accent);\n}\n.hero {\n  background: var(--card);\n  border: 1px solid var(--border);\n  border-radius: 18px;\n  padding: 36px;\n  box-shadow: 0 8px 30px rgba(0, 0, 0, 0.04);\n}\nh1 { margin: 0 0 12px; font-size: 32px; letter-spacing: -0.02em; }\np { color: var(--muted); margin: 0 0 20px; }\n.grid {\n  display: grid;\n  grid-template-columns: repeat(auto-fit, minmax(200px, 1fr));\n  gap: 16px;\n  margin-top: 28px;\n}\n.card {\n  background: var(--card);\n  border: 1px solid var(--border);\n  border-radius: 14px;\n  padding: 20px;\n}\n.card h3 { margin: 0 0 6px; font-size: 16px; }\n.card p { margin: 0; font-size: 14px; }\n`,
      },
      {
        path: 'index.html',
        mimeType: MIME_BY_EXT['.html'],
        content: `<!doctype html>\n<html lang="en">\n<head>\n  <meta charset="UTF-8" />\n  <meta name="viewport" content="width=device-width, initial-scale=1.0" />\n  <title>${siteTitle}</title>\n  <link rel="icon" type="image/svg+xml" href="logo.svg" />\n  <link rel="stylesheet" href="styles.css" />\n</head>\n<body>\n  <main class="wrap">\n    <header>\n      <img src="logo.svg" alt="${siteTitle} logo" />\n      <div>\n        <strong>${siteTitle}</strong>\n        <div class="domain-tag">${escapeHtmlBasic(domain)}</div>\n      </div>\n    </header>\n\n    <section class="hero">\n      <h1>${siteTitle}</h1>\n      <p>${siteSubtitle}</p>\n    </section>\n\n    <section class="grid">\n      <div class="card">\n        <h3>HTML + CSS + SVG</h3>\n        <p>Edit index.html, styles.css, and logo.svg anytime inside your File Manager.</p>\n      </div>\n      <div class="card">\n        <h3>Instant Search Discovery</h3>\n        <p>Indexed on Matore Search and cached locally for fast viewing.</p>\n      </div>\n    </section>\n  </main>\n</body>\n</html>\n`,
      },
    ];

    const starterBuffers = starterEntries.map((item) => ({
      ...item,
      buf: Buffer.from(item.content, 'utf8'),
    }));

    const existingSizeBeingReplaced = starterBuffers.reduce((sum, item) => {
      const prev = store.siteFiles.find(
        (f) => f.ownerId === ownerId && f.domain === domain && f.path === item.path
      );
      return sum + (prev ? prev.sizeBytes : 0);
    }, 0);

    const newTotalBytes = starterBuffers.reduce((sum, item) => sum + item.buf.length, 0);
    const currentUsed = getUserUsedBytes(ownerId);
    if (currentUsed - existingSizeBeingReplaced + newTotalBytes > MAX_USER_STORAGE_BYTES) {
      res.status(413).json({
        error: 'Not enough space in your 6 MB per-user storage quota for starter files.',
      });
      return;
    }

    const now = Date.now();
    for (const item of starterBuffers) {
      const loc = resolveConfinedSiteFile(ownerId, domain, item.path);
      if (!loc) continue;
      fs.mkdirSync(path.dirname(loc.filePath), { recursive: true });
      fs.writeFileSync(loc.filePath, item.buf);

      const existing = store.siteFiles.find(
        (f) => f.ownerId === ownerId && f.domain === domain && f.path === item.path
      );
      if (existing) {
        existing.sizeBytes = item.buf.length;
        existing.mimeType = item.mimeType;
        existing.updatedAtMs = now;
      } else {
        store.siteFiles.push({
          id: `file_${crypto.randomUUID()}`,
          ownerId,
          domain,
          path: item.path,
          mimeType: item.mimeType,
          sizeBytes: item.buf.length,
          updatedAtMs: now,
        });
      }
    }

    saveStore();
    invalidateFirestoreHostedCache(domain);
    const nextUsed = getUserUsedBytes(ownerId);
    res.status(201).json({
      files: store.siteFiles
        .filter((f) => f.ownerId === ownerId && f.domain === domain)
        .sort((a, b) => a.path.localeCompare(b.path)),
      usedBytes: nextUsed,
      maxBytes: MAX_USER_STORAGE_BYTES,
      remainingBytes: Math.max(0, MAX_USER_STORAGE_BYTES - nextUsed),
    });
  });

  app.get('/api/site-files/:domain/preview-bundle', requireAnyWebmasterAuth, (req: AuthedRequest, res: Response) => {
    const ownerId = req.webmasterOwner!.id;
    const domain = isSafeDomainName(String(req.params.domain || ''));
    if (!domain) {
      res.status(400).json({ error: 'Invalid domain name.' });
      return;
    }
    const claim = store.domainClaims[domain];
    if (claim && claim.ownerId !== ownerId) {
      res.status(403).json({ error: 'You do not own this domain.' });
      return;
    }
    const entryHtml = buildInlineHostedBundleHtml(domain, ownerId);
    if (!entryHtml) {
      res.status(404).json({ error: 'No HTML entry file hosted yet.' });
      return;
    }
    res.json({ domain, entryHtml, updatedAtMs: Date.now() });
  });

  app.delete('/api/site-files/:domain/all', requireAnyWebmasterAuth, (req: AuthedRequest, res: Response) => {
    const ownerId = req.webmasterOwner!.id;
    const domain = isSafeDomainName(String(req.params.domain || ''));
    if (!domain) {
      res.status(400).json({ error: 'Invalid domain name.' });
      return;
    }

    const claim = store.domainClaims[domain];
    if (claim && claim.ownerId !== ownerId) {
      res.status(403).json({ error: 'You do not own this domain.' });
      return;
    }

    const filesToDelete = store.siteFiles.filter(
      (f) => f.ownerId === ownerId && f.domain === domain
    );
    for (const fileRec of filesToDelete) {
      const loc = resolveConfinedSiteFile(ownerId, domain, fileRec.path);
      if (loc && fs.existsSync(loc.filePath)) {
        fs.unlinkSync(loc.filePath);
      }
    }
    store.siteFiles = store.siteFiles.filter(
      (f) => !(f.ownerId === ownerId && f.domain === domain)
    );
    if (claim && claim.ownerId === ownerId) {
      delete store.domainClaims[domain];
    }
    saveStore();
    invalidateFirestoreHostedCache(domain);
    const nextUsed = getUserUsedBytes(ownerId);
    res.json({
      ok: true,
      usedBytes: nextUsed,
      maxBytes: MAX_USER_STORAGE_BYTES,
      remainingBytes: Math.max(0, MAX_USER_STORAGE_BYTES - nextUsed),
    });
  });

  app.delete('/api/site-files/:domain', requireAnyWebmasterAuth, (req: AuthedRequest, res: Response) => {
    const ownerId = req.webmasterOwner!.id;
    const domain = isSafeDomainName(String(req.params.domain || ''));
    const pathCheck = validateSafeRelativeFilePath(String(req.query.path || ''));
    if (!domain || !pathCheck.valid) {
      res.status(400).json({ error: pathCheck.error || 'Invalid path.' });
      return;
    }

    const idx = store.siteFiles.findIndex(
      (f) => f.ownerId === ownerId && f.domain === domain && f.path === pathCheck.cleanPath
    );
    if (idx === -1) {
      res.status(404).json({ error: 'File not found.' });
      return;
    }

    const [removed] = store.siteFiles.splice(idx, 1);
    const loc = resolveConfinedSiteFile(ownerId, domain, removed.path);
    if (loc && fs.existsSync(loc.filePath)) {
      fs.unlinkSync(loc.filePath);
    }

    saveStore();
    invalidateFirestoreHostedCache(domain);
    const nextUsed = getUserUsedBytes(ownerId);
    res.json({
      ok: true,
      usedBytes: nextUsed,
      maxBytes: MAX_USER_STORAGE_BYTES,
      remainingBytes: Math.max(0, MAX_USER_STORAGE_BYTES - nextUsed),
    });
  });

  // 11. Public Hosted Website Manifest, Device Edge Bundle, & Sandboxed Asset Server
  app.get('/api/hosted-manifest/:domain', async (req: Request, res: Response) => {
    try {
      res.setHeader('Cache-Control', 'no-store');
      const domain = isSafeDomainName(String(req.params.domain || ''));
      if (!domain) {
        res.json({ hasHostedSite: false });
        return;
      }

      const { resolvedDomain, files: domainFiles } = resolveDomainFilesWithFallback(domain);
      const entry = findEntryHtmlFile(domainFiles);
      const entryLoc = entry
        ? resolveConfinedSiteFile(entry.ownerId, resolvedDomain, entry.path)
        : null;

      const bareDomain = domain.replace(/^www\./, '');
      const isCon =
        domain.endsWith('.con') ||
        Boolean(BUILTIN_CON_SITES[domain] || BUILTIN_CON_SITES[bareDomain]) ||
        store.customSites.some(
          (s) => s.normalizedDomain === domain || s.normalizedDomain === bareDomain
        );

      if (entry && entryLoc && fs.existsSync(entryLoc.filePath)) {
        const updatedAtMs = domainFiles.reduce(
          (max, f) => (f.updatedAtMs > max ? f.updatedAtMs : max),
          0
        );
        res.json({
          hasHostedSite: true,
          entryUrl: `/hosted/${resolvedDomain}/`,
          entryPath: entry.path,
          hasCustomFiles: true,
          filesCount: domainFiles.length,
          updatedAtMs,
        });
        return;
      }

      const fbBundle = await fetchPublicFirestoreHostedBundle(domain);
      if (fbBundle) {
        res.json({
          hasHostedSite: true,
          entryUrl: `/hosted/${fbBundle.resolvedDomain}/`,
          entryPath: fbBundle.entryPath,
          hasCustomFiles: true,
          filesCount: fbBundle.filesCount,
          updatedAtMs: fbBundle.updatedAtMs,
          source: 'firestore',
        });
        return;
      }

      if (isCon) {
        res.json({
          hasHostedSite: true,
          entryUrl: `/hosted/${domain}/`,
          hasCustomFiles: false,
          filesCount: 0,
          updatedAtMs: Date.now(),
        });
        return;
      }

      res.json({ hasHostedSite: false });
    } catch {
      res.json({ hasHostedSite: false });
    }
  });

  app.get('/api/hosted-bundle/:domain', async (req: Request, res: Response) => {
    try {
      res.setHeader('Cache-Control', 'no-store');
      const domain = isSafeDomainName(String(req.params.domain || ''));
      if (!domain) {
        res.status(404).json({ error: 'Not found.' });
        return;
      }

      const bareDomain = domain.replace(/^www\./, '');
      const isCon =
        domain.endsWith('.con') ||
        Boolean(BUILTIN_CON_SITES[domain] || BUILTIN_CON_SITES[bareDomain]) ||
        store.customSites.some(
          (s) => s.normalizedDomain === domain || s.normalizedDomain === bareDomain
        );

      const entryHtml = buildInlineHostedBundleHtml(domain);
      if (entryHtml) {
        res.json({
          domain,
          entryHtml,
          hasCustomFiles: true,
          updatedAtMs: Date.now(),
        });
        return;
      }

      const fbBundle = await fetchPublicFirestoreHostedBundle(domain);
      if (fbBundle) {
        res.json({
          domain: fbBundle.resolvedDomain,
          entryHtml: fbBundle.entryHtml,
          hasCustomFiles: true,
          updatedAtMs: fbBundle.updatedAtMs,
          source: 'firestore',
        });
        return;
      }

      if (isCon) {
        const siteInfo: ConSiteInfo =
          BUILTIN_CON_SITES[domain] ||
          BUILTIN_CON_SITES[bareDomain] ||
          store.customSites.find(
            (s) => s.normalizedDomain === domain || s.normalizedDomain === bareDomain
          ) || {
            displayName: `${domain} — Hosted Website`,
            description:
              'Discover this .con domain hosted on the sandboxed Matore Network.',
            keywords: ['matore', 'con', 'network'],
            ownerLabel: 'Webmaster',
          };
        res.json({
          domain,
          entryHtml: renderDefaultConSiteHtml(domain, siteInfo),
          hasCustomFiles: false,
          updatedAtMs: Date.now(),
        });
        return;
      }

      res.status(404).json({ error: 'No hosted website found.' });
    } catch {
      res.status(500).json({ error: 'Failed to load hosted website bundle.' });
    }
  });

  const HOSTED_HTML_CSP =
    "sandbox allow-scripts allow-forms allow-popups allow-popups-to-escape-sandbox allow-modals; default-src https: http: data: blob: 'unsafe-inline' 'unsafe-eval'; style-src https: http: data: blob: 'unsafe-inline'; script-src https: http: data: blob: 'unsafe-inline' 'unsafe-eval'; img-src https: http: data: blob:; font-src https: http: data: blob:; media-src https: http: data: blob:; connect-src https: http: data: blob:; frame-src https: http: data: blob:;";

  function sendHostedHtmlDocument(res: Response, rawHtml: string, resolvedDomain: string): void {
    const preparedHtml = prepareHostedHtmlForServing(rawHtml, resolvedDomain);
    res.setHeader('Content-Type', 'text/html; charset=utf-8');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Access-Control-Allow-Origin', '*');
    res.setHeader('Cache-Control', 'no-cache, no-store, must-revalidate');
    res.setHeader('Content-Security-Policy', HOSTED_HTML_CSP);
    res.send(preparedHtml);
  }

  async function serveHostedDomainAsset(
    domain: string,
    rawWildcard: string,
    res: Response
  ): Promise<void> {
    const bareDomain = domain.replace(/^www\./, '');
    const isCon =
      domain.endsWith('.con') ||
      Boolean(BUILTIN_CON_SITES[domain] || BUILTIN_CON_SITES[bareDomain]) ||
      store.customSites.some(
        (s) => s.normalizedDomain === domain || s.normalizedDomain === bareDomain
      );

    const cleanWildcard = rawWildcard.trim().replace(/^\/+/, '');
    const targetPath = cleanWildcard || 'index.html';
    const isRootHtmlRequest =
      !cleanWildcard ||
      cleanWildcard.toLowerCase() === 'index.html' ||
      cleanWildcard.toLowerCase() === 'index.htm';
    const pathCheck = validateSafeRelativeFilePath(targetPath);

    // 1. Check if owner/admin uploaded custom files for this domain (or www./root sibling)
    const { resolvedDomain, files: domainFiles } = resolveDomainFilesWithFallback(domain);
    if (domainFiles.length > 0) {
      let fileRec: SiteFileRecord | undefined;
      if (pathCheck.valid) {
        fileRec = domainFiles.find(
          (f) => f.path.toLowerCase() === pathCheck.cleanPath.toLowerCase()
        );
      }
      if (!fileRec && isRootHtmlRequest) {
        fileRec = findEntryHtmlFile(domainFiles);
      }

      if (fileRec) {
        const loc = resolveConfinedSiteFile(fileRec.ownerId, resolvedDomain, fileRec.path);
        if (loc && fs.existsSync(loc.filePath)) {
          const ext = path.extname(fileRec.path).toLowerCase();
          if (ext === '.html' || ext === '.htm') {
            const rawHtml = fs.readFileSync(loc.filePath, 'utf8');
            sendHostedHtmlDocument(res, rawHtml, resolvedDomain);
            return;
          }

          res.setHeader('Content-Type', fileRec.mimeType);
          res.setHeader('X-Content-Type-Options', 'nosniff');
          res.setHeader('Access-Control-Allow-Origin', '*');
          res.setHeader('Cache-Control', 'public, max-age=60');
          if (ext === '.svg') {
            res.setHeader(
              'Content-Security-Policy',
              "sandbox allow-scripts; default-src 'none'; style-src 'unsafe-inline'; img-src data:;"
            );
          }
          res.sendFile(loc.filePath);
          return;
        }
      }
    }

    // 2. Fallback to persistent Firestore hosted bundle (survives Render ephemeral restarts & deploys)
    if (isRootHtmlRequest) {
      const fbBundle = await fetchPublicFirestoreHostedBundle(domain);
      if (fbBundle) {
        sendHostedHtmlDocument(res, fbBundle.entryHtml, fbBundle.resolvedDomain);
        return;
      }
    }

    // 3. If no custom file on root entry (cleanWildcard is empty), serve default .con site template
    if (isRootHtmlRequest && isCon) {
      const siteInfo: ConSiteInfo =
        BUILTIN_CON_SITES[domain] ||
        BUILTIN_CON_SITES[bareDomain] ||
        store.customSites.find(
          (s) => s.normalizedDomain === domain || s.normalizedDomain === bareDomain
        ) || {
          displayName: `${domain} — Hosted Website`,
          description:
            'Discover this .con domain hosted on the sandboxed Matore Network.',
          keywords: ['matore', 'con', 'network'],
          ownerLabel: 'Webmaster',
        };

      const defaultHtml = renderDefaultConSiteHtml(domain, siteInfo);
      res.setHeader('Content-Type', 'text/html; charset=utf-8');
      res.setHeader('X-Content-Type-Options', 'nosniff');
      res.setHeader('Access-Control-Allow-Origin', '*');
      res.setHeader('Cache-Control', 'no-cache, no-store, must-revalidate');
      res.send(defaultHtml);
      return;
    }

    res.status(404).send('File not found.');
  }

  app.get('/hosted/:domain', async (req: Request, res: Response) => {
    const domain = isSafeDomainName(String(req.params.domain || ''));
    if (!domain) {
      res.status(404).send('Invalid hosted domain.');
      return;
    }
    if (!req.path.endsWith('/')) {
      res.redirect(302, `/hosted/${domain}/`);
      return;
    }
    try {
      await serveHostedDomainAsset(domain, '', res);
    } catch {
      res.status(500).send('Failed to load hosted website.');
    }
  });

  app.get('/hosted/:domain/*', async (req: Request, res: Response) => {
    const domain = isSafeDomainName(String(req.params.domain || ''));
    if (!domain) {
      res.status(404).send('Invalid hosted domain.');
      return;
    }
    const rawWildcard = String((req.params as Record<string, string>)[0] || '');
    try {
      await serveHostedDomainAsset(domain, rawWildcard, res);
    } catch {
      res.status(500).send('Failed to load hosted website asset.');
    }
  });

  // 11b. OpenSearch & Omnibox Autocomplete Engine Endpoints for Browsers
  app.get('/opensearch.xml', (_req: Request, res: Response) => {
    const xmlPath = path.resolve(process.cwd(), 'public', 'opensearch.xml');
    if (fs.existsSync(xmlPath)) {
      res.setHeader('Content-Type', 'application/opensearchdescription+xml; charset=utf-8');
      res.sendFile(xmlPath);
      return;
    }
    res.status(404).end();
  });

  app.get('/api/suggestions', async (req: Request, res: Response) => {
    const q = String(req.query.q || '').trim();
    if (!q) {
      res.setHeader('Content-Type', 'application/x-suggestions+json; charset=utf-8');
      res.setHeader('Access-Control-Allow-Origin', '*');
      res.json([q, []]);
      return;
    }
    const clean = q.replace(/\.con\b/gi, '').trim();
    const candidates: string[] = [];

    // Check custom and hosted .con domains
    for (const s of store.customSites) {
      if (
        s.visibility === 'public' &&
        s.normalizedDomain.toLowerCase().includes(q.toLowerCase())
      ) {
        if (!candidates.includes(s.normalizedDomain)) {
          candidates.push(s.normalizedDomain);
        }
      }
    }

    // Live Wikipedia OpenSearch suggestions (OpenSearch standard)
    if (clean.length >= 2 && candidates.length < 8) {
      try {
        const wikiRes = await fetch(
          `https://en.wikipedia.org/w/api.php?action=opensearch&search=${encodeURIComponent(
            clean
          )}&limit=8&format=json&origin=*`,
          { signal: AbortSignal.timeout(2500) }
        );
        if (wikiRes.ok) {
          const wikiData = (await wikiRes.json()) as [string, string[]];
          if (Array.isArray(wikiData) && Array.isArray(wikiData[1])) {
            for (const item of wikiData[1]) {
              const str = String(item || '').trim();
              if (str && !candidates.includes(str)) {
                candidates.push(str);
              }
            }
          }
        }
      } catch {
        // Non-fatal
      }
    }

    res.setHeader('Content-Type', 'application/x-suggestions+json; charset=utf-8');
    res.setHeader('Access-Control-Allow-Origin', '*');
    res.json([q, candidates.slice(0, 8)]);
  });

  app.get('/api/search', (req: Request, res: Response) => {
    const q = String(req.query.q || '').trim();
    const tab = String(req.query.tab || 'all').toLowerCase();
    const lower = q.toLowerCase();
    const customMatches = store.customSites
      .filter(
        (s) =>
          s.visibility === 'public' &&
          (s.normalizedDomain.toLowerCase().includes(lower) ||
            s.displayName.toLowerCase().includes(lower) ||
            s.description.toLowerCase().includes(lower) ||
            s.keywords.some((k) => k.toLowerCase().includes(lower)))
      )
      .slice(0, 15);

    res.setHeader('Content-Type', 'application/json; charset=utf-8');
    res.setHeader('Access-Control-Allow-Origin', '*');
    res.json({
      engine: 'Matore',
      query: q,
      tab,
      totalCustom: customMatches.length,
      customSites: customMatches,
      webUrl: `/?q=${encodeURIComponent(q)}&tab=${encodeURIComponent(tab)}`,
    });
  });

  // 12. SSRF-Safe Live Web Browser Proxy (bypasses X-Frame-Options inside iframe while keeping origin sandboxed)
  function isPrivateOrReservedIp(ipRaw: string): boolean {
    let ip = ipRaw.trim().toLowerCase();
    if (ip.startsWith('::ffff:')) {
      ip = ip.slice('::ffff:'.length);
    }
    const ipVersion = net.isIP(ip);
    if (ipVersion === 4) {
      const parts = ip.split('.').map((n) => Number(n));
      if (parts.length !== 4 || parts.some((n) => Number.isNaN(n) || n < 0 || n > 255)) {
        return true;
      }
      const [a, b] = parts;
      if (a === 0 || a === 10 || a === 127) return true;
      if (a === 169 && b === 254) return true;
      if (a === 172 && b >= 16 && b <= 31) return true;
      if (a === 192 && b === 168) return true;
      if (a === 100 && b >= 64 && b <= 127) return true;
      if (a === 192 && b === 0) return true;
      if (a >= 224) return true;
      return false;
    }
    if (ipVersion === 6) {
      if (ip === '::' || ip === '::1') return true;
      if (ip.startsWith('fc') || ip.startsWith('fd')) return true;
      if (ip.startsWith('fe80') || ip.startsWith('ff')) return true;
      return false;
    }
    return true;
  }

  async function assertPublicHttpTarget(rawUrl: string): Promise<URL> {
    const parsed = new URL(rawUrl);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      throw new Error('Only http:// and https:// URLs are supported.');
    }
    const host = parsed.hostname.toLowerCase();
    if (
      !host ||
      host === 'localhost' ||
      host.endsWith('.localhost') ||
      host.endsWith('.local') ||
      host.endsWith('.internal')
    ) {
      throw new Error('Private or local network hosts cannot be opened.');
    }
    if (net.isIP(host)) {
      if (isPrivateOrReservedIp(host)) {
        throw new Error('Private IP addresses cannot be opened.');
      }
      return parsed;
    }
    const records = await dns.lookup(host, { all: true });
    if (!records || records.length === 0) {
      throw new Error(`Could not resolve domain ${host}.`);
    }
    for (const rec of records) {
      if (isPrivateOrReservedIp(rec.address)) {
        throw new Error('Target resolves to a restricted private IP address.');
      }
    }
    return parsed;
  }

  function renderBrowseFallbackHtml(targetUrl: string, title: string, reason: string): string {
    const safeUrl = escapeHtmlBasic(targetUrl);
    return `<!doctype html>
<html lang="en">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>${escapeHtmlBasic(title)}</title>
  <style>
    body { margin: 0; font-family: system-ui, -apple-system, sans-serif; background: #f8fafc; color: #0f172a; display: flex; min-height: 100vh; align-items: center; justify-content: center; padding: 24px; }
    .card { max-width: 520px; width: 100%; background: #ffffff; border: 1px solid #e2e8f0; border-radius: 16px; padding: 28px; box-shadow: 0 10px 30px rgba(15, 23, 42, 0.06); }
    .url { font-family: ui-monospace, monospace; font-size: 12px; color: #2563eb; word-break: break-all; margin-bottom: 10px; }
    h1 { margin: 0 0 10px; font-size: 20px; }
    p { margin: 0 0 20px; font-size: 14px; line-height: 1.6; color: #475569; }
    .btn { display: inline-block; padding: 10px 18px; border-radius: 10px; background: #2563eb; color: #ffffff; text-decoration: none; font-weight: 600; font-size: 14px; }
  </style>
  <script>
    try { window.parent.postMessage({ type: 'matore-browse-loaded', url: ${JSON.stringify(targetUrl)} }, '*'); } catch(e) {}
    try { window.parent.postMessage({ type: 'matore-browse-state', url: ${JSON.stringify(targetUrl)}, hasContent: true }, '*'); } catch(e) {}
  </script>
</head>
<body>
  <div class="card">
    <div class="url">${safeUrl}</div>
    <h1>${escapeHtmlBasic(title)}</h1>
    <p>${escapeHtmlBasic(reason)}</p>
    <a class="btn" href="${safeUrl}" target="_blank" rel="noopener noreferrer">Open Website in Browser</a>
  </div>
</body>
</html>`;
  }

  function isEmptyRedirectOrChallengeHtml(html: string): boolean {
    const visibleText = html
      .replace(/<head[\s\S]*?<\/head>/gi, ' ')
      .replace(/<script[\s\S]*?<\/script>/gi, ' ')
      .replace(/<style[\s\S]*?<\/style>/gi, ' ')
      .replace(/<noscript[\s\S]*?<\/noscript>/gi, ' ')
      .replace(/<svg[\s\S]*?<\/svg>/gi, ' ')
      .replace(/<[^>]+>/g, ' ')
      .replace(/&nbsp;/gi, ' ')
      .replace(/\s+/g, ' ')
      .trim();

    if (visibleText.length >= 45) return false;
    if (/<(canvas|video|iframe|form|input|article|main|table)\b/i.test(html)) {
      if (!/cf-challenge|challenge-platform/i.test(html)) return false;
    }
    if (/\bid=["'](?:root|app|__next|__nuxt|svelte)["']/i.test(html)) {
      return false;
    }
    const hasRedirectOrChallenge =
      /location\.(?:href|replace|assign)|aes\.js|document\.cookie\s*=|cf-browser-verification|Just a moment\.\.\./i.test(
        html
      );
    return hasRedirectOrChallenge;
  }

  function injectHeadIntoHtml(rawHtml: string, injection: string): string {
    if (/<head[^>]*>/i.test(rawHtml)) {
      return rawHtml.replace(/<head([^>]*)>/i, `<head$1>\n${injection}`);
    }
    if (/<html[^>]*>/i.test(rawHtml)) {
      return rawHtml.replace(/<html([^>]*)>/i, `<html$1>\n<head>\n${injection}\n</head>`);
    }
    if (/<body[^>]*>/i.test(rawHtml)) {
      return rawHtml.replace(/<body([^>]*)>/i, `<head>\n${injection}\n</head>\n<body$1>`);
    }
    return `<!doctype html><html><head>\n${injection}\n</head><body>${rawHtml}</body></html>`;
  }

  app.get('/api/browse', async (req: Request, res: Response) => {
    const rawUrl = String(req.query.url || '').trim();
    if (!rawUrl || rawUrl.length > 2048) {
      res
        .status(400)
        .setHeader('Content-Type', 'text/html; charset=utf-8')
        .setHeader('Content-Security-Policy', 'sandbox allow-scripts allow-popups allow-popups-to-escape-sandbox;')
        .send(renderBrowseFallbackHtml('about:blank', 'Invalid URL', 'Please enter a valid http:// or https:// website URL.'));
      return;
    }

    let currentUrl = rawUrl;
    const timeoutController = new AbortController();
    const timer = setTimeout(() => timeoutController.abort(), 11000);

    try {
      let upstreamResp: globalThis.Response | null = null;
      let finalUrl = currentUrl;

      for (let hop = 0; hop < 6; hop++) {
        const validated = await assertPublicHttpTarget(currentUrl);
        finalUrl = validated.toString();

        const resp = await fetch(finalUrl, {
          method: 'GET',
          redirect: 'manual',
          signal: timeoutController.signal,
          headers: {
            'User-Agent':
              'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36',
            Accept:
              'text/html,application/xhtml+xml,application/xml;q=0.9,image/webp,*/*;q=0.8',
            'Accept-Language': 'en-US,en;q=0.9',
            'Upgrade-Insecure-Requests': '1',
            'Sec-Fetch-Dest': 'document',
            'Sec-Fetch-Mode': 'navigate',
            'Sec-Fetch-Site': 'none',
          },
        });

        if (resp.status >= 300 && resp.status < 400) {
          const location = resp.headers.get('location');
          if (!location) {
            upstreamResp = resp;
            break;
          }
          currentUrl = new URL(location, finalUrl).toString();
          continue;
        }

        upstreamResp = resp;
        break;
      }

      if (!upstreamResp) {
        res
          .status(200)
          .setHeader('Content-Type', 'text/html; charset=utf-8')
          .setHeader('Content-Security-Policy', 'sandbox allow-scripts allow-popups allow-popups-to-escape-sandbox;')
          .send(
            renderBrowseFallbackHtml(
              finalUrl,
              'Too many redirects',
              'This website redirected too many times. You can open it directly in your browser.'
            )
          );
        return;
      }

      const contentType = (upstreamResp.headers.get('content-type') || 'text/html').toLowerCase();
      const rawBytes = Buffer.from(await upstreamResp.arrayBuffer());
      if (rawBytes.length > 5 * 1024 * 1024) {
        res
          .status(200)
          .setHeader('Content-Type', 'text/html; charset=utf-8')
          .setHeader('Content-Security-Policy', 'sandbox allow-scripts allow-popups allow-popups-to-escape-sandbox;')
          .send(
            renderBrowseFallbackHtml(
              finalUrl,
              'Page too large for preview',
              'This page exceeds the 5 MB preview limit. Open it directly in your browser below.'
            )
          );
        return;
      }

      if (contentType.startsWith('image/')) {
        res.setHeader('Content-Type', contentType);
        res.setHeader('X-Content-Type-Options', 'nosniff');
        res.send(rawBytes);
        return;
      }

      if (
        !contentType.includes('text/html') &&
        !contentType.includes('application/xhtml+xml')
      ) {
        const textPreview = rawBytes.toString('utf8');
        res
          .setHeader('Content-Type', 'text/html; charset=utf-8')
          .setHeader('Content-Security-Policy', 'sandbox allow-scripts;')
          .send(
            `<!doctype html><html><head><meta charset="utf-8"><title>${escapeHtmlBasic(
              finalUrl
            )}</title><script>try{window.parent.postMessage({type:'matore-browse-loaded',url:${JSON.stringify(
              finalUrl
            )}},'*');window.parent.postMessage({type:'matore-browse-state',url:${JSON.stringify(
              finalUrl
            )},hasContent:true},'*');}catch(e){}</script></head><body style="margin:0;padding:20px;font-family:ui-monospace,monospace;font-size:13px;white-space:pre-wrap;word-break:break-word;">${escapeHtmlBasic(
              textPreview
            )}</body></html>`
          );
        return;
      }

      let html = rawBytes.toString('utf8');
      if (upstreamResp.status === 403 || upstreamResp.status === 429 || upstreamResp.status === 503) {
        const lower = html.toLowerCase();
        if (lower.includes('cloudflare') || lower.includes('cf-browser-verification') || html.length < 4000) {
          res
            .setHeader('Content-Type', 'text/html; charset=utf-8')
            .setHeader('Content-Security-Policy', 'sandbox allow-scripts allow-popups allow-popups-to-escape-sandbox;')
            .send(
              renderBrowseFallbackHtml(
                finalUrl,
                'Direct Browser Required',
                `${new URL(finalUrl).hostname} restricts embedded viewing (${upstreamResp.status}). Click below to open it directly.`
              )
            );
          return;
        }
      }

      if (isEmptyRedirectOrChallengeHtml(html)) {
        res
          .setHeader('Content-Type', 'text/html; charset=utf-8')
          .setHeader('Content-Security-Policy', 'sandbox allow-scripts allow-popups allow-popups-to-escape-sandbox;')
          .send(
            renderBrowseFallbackHtml(
              finalUrl,
              'Browser Verification Required',
              `${new URL(finalUrl).hostname} requires interactive browser verification or cookies before showing content. Click below to open it directly.`
            )
          );
        return;
      }

      // Rewrite <meta http-equiv="refresh"> into safe postMessage navigation so iframe never exits /api/browse
      html = html.replace(
        /<meta[^>]*http-equiv=["']?refresh["']?[^>]*content=["']?\s*\d+\s*;\s*url=([^"'>\s]+)["']?[^>]*>/gi,
        (_match, refreshTarget: string) => {
          try {
            const resolvedRefresh = new URL(refreshTarget, finalUrl).toString();
            if (/^https?:\/\//i.test(resolvedRefresh)) {
              return `<script>setTimeout(function(){try{window.parent.postMessage({type:'matore-browse-navigate',url:${JSON.stringify(
                resolvedRefresh
              )}},'*');}catch(e){}},150);</script>`;
            }
          } catch {
            // Ignore invalid refresh URL
          }
          return '';
        }
      );

      // Strip meta policies and existing <base>; rewrite target=_top/_parent to _self; strip crossorigin/integrity on stylesheet links and classic scripts
      html = html
        .replace(/<meta[^>]*http-equiv=["']?(?:X-Frame-Options|Content-Security-Policy|X-Content-Security-Policy)["']?[^>]*>/gi, '')
        .replace(/<base\b[^>]*>/gi, '')
        .replace(/\btarget=(["']?)_(?:top|parent)\1/gi, 'target="_self"')
        .replace(/<link\b([^>]*)>/gi, (full, attrs: string) => {
          const cleanedAttrs = attrs
            .replace(/\s+crossorigin(?:=(?:"[^"]*"|'[^']*'|[^\s>]*))?/gi, '')
            .replace(/\s+integrity=(?:"[^"]*"|'[^']*'|[^\s>]*)/gi, '');
          return `<link${cleanedAttrs}>`;
        })
        .replace(/<script\b([^>]*)>/gi, (full, attrs: string) => {
          if (/\btype=["']?module\b/i.test(attrs)) return full;
          const cleanedAttrs = attrs
            .replace(/\s+crossorigin(?:=(?:"[^"]*"|'[^']*'|[^\s>]*))?/gi, '')
            .replace(/\s+integrity=(?:"[^"]*"|'[^']*'|[^\s>]*)/gi, '');
          return `<script${cleanedAttrs}>`;
        });

      const bridgeInjection = `<base href="${escapeHtmlBasic(finalUrl)}" />
<script>
(function(){
  var __matoreFinalUrl = ${JSON.stringify(finalUrl)};
  try {
    var makeMemStore = function() {
      var bag = Object.create(null);
      return {
        getItem: function(k) { k = String(k); return Object.prototype.hasOwnProperty.call(bag, k) ? bag[k] : null; },
        setItem: function(k, v) { bag[String(k)] = String(v); },
        removeItem: function(k) { delete bag[String(k)]; },
        clear: function() { for (var k in bag) delete bag[k]; },
        key: function(i) { return Object.keys(bag)[i] || null; },
        get length() { return Object.keys(bag).length; }
      };
    };
    try { void window.localStorage.length; } catch(e) {
      try { Object.defineProperty(window, 'localStorage', { configurable: true, value: makeMemStore() }); } catch(_) {}
    }
    try { void window.sessionStorage.length; } catch(e) {
      try { Object.defineProperty(window, 'sessionStorage', { configurable: true, value: makeMemStore() }); } catch(_) {}
    }
    try { void document.cookie; } catch(e) {
      var __cookieJar = '';
      try {
        Object.defineProperty(document, 'cookie', {
          configurable: true,
          get: function() { return __cookieJar; },
          set: function(v) {
            var part = String(v || '').split(';')[0].trim();
            if (!part) return;
            __cookieJar = __cookieJar ? (__cookieJar + '; ' + part) : part;
          }
        });
      } catch(_) {}
    }
    try {
      var _origPush = history.pushState.bind(history);
      var _origReplace = history.replaceState.bind(history);
      history.pushState = function(s, t, u) { try { return _origPush(s, t, u); } catch(_) {} };
      history.replaceState = function(s, t, u) { try { return _origReplace(s, t, u); } catch(_) {} };
    } catch(_) {}
  } catch(e) {}

  try {
    var _origFetch = window.fetch ? window.fetch.bind(window) : null;
    var __matoreOrigin = (window.location.ancestorOrigins && window.location.ancestorOrigins[0]) || ${JSON.stringify(
      process.env.APP_URL || `${req.protocol}://${req.get('host') || 'localhost:3000'}`
    )};
    if (_origFetch) {
      var __matoreWrappedFetch = function(input, init) {
        var reqUrl = typeof input === 'string' ? input : (input && input.url ? input.url : '');
        var method = ((init && init.method) || (input && input.method) || 'GET').toUpperCase();
        return _origFetch(input, init).catch(function(err) {
          if (method === 'GET' && reqUrl) {
            try {
              var resolvedFetch = new URL(reqUrl, __matoreFinalUrl).toString();
              if (/^https?:\\/\\//i.test(resolvedFetch)) {
                return _origFetch(__matoreOrigin + '/api/browse-res?url=' + encodeURIComponent(resolvedFetch));
              }
            } catch(_) {}
          }
          throw err;
        });
      };
      try {
        window.fetch = __matoreWrappedFetch;
      } catch(_) {
        try {
          Object.defineProperty(window, 'fetch', {
            configurable: true,
            writable: true,
            value: __matoreWrappedFetch
          });
        } catch(__) {}
      }
    }
  } catch(_) {}

  try { window.parent.postMessage({ type: 'matore-browse-loaded', url: __matoreFinalUrl }, '*'); } catch(e) {}

  function isVisiblyShown(el) {
    if (!el) return false;
    try {
      var st = window.getComputedStyle(el);
      if (!st || st.display === 'none' || st.visibility === 'hidden' || parseFloat(st.opacity) === 0) return false;
      var rect = el.getBoundingClientRect();
      return rect.width > 2 && rect.height > 2;
    } catch(e) { return true; }
  }

  function reportContentState() {
    try {
      var docEl = document.documentElement;
      var body = document.body;
      if (!body || !isVisiblyShown(docEl) || !isVisiblyShown(body)) {
        window.parent.postMessage({ type: 'matore-browse-state', url: __matoreFinalUrl, hasContent: false }, '*');
        return;
      }
      var visibleTxt = String(body.innerText || '').trim();
      var imgs = document.querySelectorAll('img');
      var hasVisibleImage = false;
      for (var i = 0; i < imgs.length; i++) {
        if (imgs[i].complete && imgs[i].naturalWidth > 10 && isVisiblyShown(imgs[i])) {
          hasVisibleImage = true;
          break;
        }
      }
      var hasVisibleHeadingOrCopy = false;
      if (visibleTxt.length > 0) {
        var blocks = document.querySelectorAll('h1,h2,h3,p,article,main,section,div,span,a,li,td');
        for (var j = 0; j < blocks.length && j < 80; j++) {
          if (String(blocks[j].textContent || '').trim().length > 0 && isVisiblyShown(blocks[j])) {
            hasVisibleHeadingOrCopy = true;
            break;
          }
        }
      }
      var hasCanvas = false;
      var canvases = document.querySelectorAll('canvas,video');
      for (var k = 0; k < canvases.length; k++) {
        if (isVisiblyShown(canvases[k])) { hasCanvas = true; break; }
      }
      window.parent.postMessage({
        type: 'matore-browse-state',
        url: __matoreFinalUrl,
        hasContent: hasVisibleHeadingOrCopy || hasVisibleImage || hasCanvas
      }, '*');
    } catch(e) {}
  }
  window.addEventListener('DOMContentLoaded', reportContentState);
  window.addEventListener('load', function() {
    reportContentState();
    setTimeout(reportContentState, 1200);
    setTimeout(reportContentState, 2600);
  });

  document.addEventListener('click', function(e) {
    var el = e.target;
    while (el && el.tagName !== 'A') el = el.parentElement;
    if (!el) return;
    var rawHref = el.getAttribute('href') || '';
    if (!rawHref || rawHref.charAt(0) === '#') return;
    if (/^(mailto:|tel:|javascript:)/i.test(rawHref)) return;
    var resolved = el.href;
    if (resolved && /^https?:\\/\\//i.test(resolved)) {
      e.preventDefault();
      window.parent.postMessage({ type: 'matore-browse-navigate', url: resolved }, '*');
    }
  }, true);

  document.addEventListener('submit', function(e) {
    var form = e.target;
    if (!form || form.tagName !== 'FORM') return;
    var method = (form.getAttribute('method') || 'get').toLowerCase();
    if (method !== 'get') return;
    e.preventDefault();
    try {
      var target = new URL(form.action || __matoreFinalUrl);
      var fd = new FormData(form);
      fd.forEach(function(val, key) { target.searchParams.set(key, String(val)); });
      window.parent.postMessage({ type: 'matore-browse-navigate', url: target.toString() }, '*');
    } catch(err) {}
  }, true);
})();
</script>`;

      html = injectHeadIntoHtml(html, bridgeInjection);

      res.setHeader('Content-Type', 'text/html; charset=utf-8');
      res.setHeader('X-Content-Type-Options', 'nosniff');
      // Opaque sandbox (no allow-same-origin) keeps Matore origin/tokens completely isolated from external page scripts
      res.setHeader(
        'Content-Security-Policy',
        "sandbox allow-scripts allow-forms allow-popups allow-popups-to-escape-sandbox; default-src * https: http: data: blob: ws: wss: 'unsafe-inline' 'unsafe-eval';"
      );
      res.send(html);
    } catch (err) {
      const msg =
        err instanceof Error && err.name === 'AbortError'
          ? 'The website took too long to respond.'
          : err instanceof Error
          ? err.message
          : 'Could not connect to website.';
      res
        .status(200)
        .setHeader('Content-Type', 'text/html; charset=utf-8')
        .setHeader('Content-Security-Policy', 'sandbox allow-scripts allow-popups allow-popups-to-escape-sandbox;')
        .send(renderBrowseFallbackHtml(currentUrl, 'Could not load website preview', msg));
    } finally {
      clearTimeout(timer);
    }
  });

  // SSRF-safe read-only resource CORS fallback for sandboxed pages
  app.get('/api/browse-res', async (req: Request, res: Response) => {
    const rawUrl = String(req.query.url || '').trim();
    if (!rawUrl || rawUrl.length > 2048) {
      res.status(400).end();
      return;
    }
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 8000);
    try {
      let cur = rawUrl;
      let resp: globalThis.Response | null = null;
      for (let hop = 0; hop < 4; hop++) {
        const validated = await assertPublicHttpTarget(cur);
        const r = await fetch(validated.toString(), {
          method: 'GET',
          redirect: 'manual',
          signal: controller.signal,
          headers: {
            'User-Agent':
              'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36',
          },
        });
        if (r.status >= 300 && r.status < 400) {
          const loc = r.headers.get('location');
          if (!loc) {
            resp = r;
            break;
          }
          cur = new URL(loc, validated.toString()).toString();
          continue;
        }
        resp = r;
        break;
      }
      if (!resp) {
        res.status(502).end();
        return;
      }
      const ct = (resp.headers.get('content-type') || 'application/octet-stream').toLowerCase();
      if (ct.includes('text/html')) {
        res.status(403).end();
        return;
      }
      const buf = Buffer.from(await resp.arrayBuffer());
      if (buf.length > 4 * 1024 * 1024) {
        res.status(413).end();
        return;
      }
      res.status(resp.status);
      res.setHeader('Content-Type', resp.headers.get('content-type') || 'application/octet-stream');
      res.setHeader('Access-Control-Allow-Origin', '*');
      res.setHeader('Cross-Origin-Resource-Policy', 'cross-origin');
      res.setHeader('X-Content-Type-Options', 'nosniff');
      res.send(buf);
    } catch {
      res.status(502).end();
    } finally {
      clearTimeout(timer);
    }
  });

  // Rich site preview metadata for fallback cards when sites block iframe embedding
  app.get('/api/site-preview', async (req: Request, res: Response) => {
    const rawUrl = String(req.query.url || '').trim();
    if (!rawUrl || rawUrl.length > 2048) {
      res.status(400).json({ error: 'Invalid URL' });
      return;
    }
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 5000);
    try {
      let cur = rawUrl;
      let finalUrl = rawUrl;
      let resp: globalThis.Response | null = null;
      for (let hop = 0; hop < 4; hop++) {
        const validated = await assertPublicHttpTarget(cur);
        finalUrl = validated.toString();
        const r = await fetch(finalUrl, {
          method: 'GET',
          redirect: 'manual',
          signal: controller.signal,
          headers: {
            'User-Agent':
              'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36',
            Accept: 'text/html,application/xhtml+xml,*/*;q=0.8',
          },
        });
        if (r.status >= 300 && r.status < 400) {
          const loc = r.headers.get('location');
          if (!loc) { resp = r; break; }
          cur = new URL(loc, finalUrl).toString();
          continue;
        }
        resp = r;
        break;
      }
      const hostname = new URL(finalUrl).hostname;
      if (!resp || !resp.ok) {
        res.json({ title: hostname, description: '', image: '', url: finalUrl, hostname });
        return;
      }
      const html = (await resp.text()).slice(0, 120000);
      const titleMatch = /<title[^>]*>([\s\S]*?)<\/title>/i.exec(html);
      const title = titleMatch ? titleMatch[1].replace(/\s+/g, ' ').trim() : hostname;

      const metas = html.match(/<meta\b[^>]*>/gi) || [];
      let description = '';
      let image = '';
      for (const m of metas) {
        const name = (extractAttr(m, 'name') || extractAttr(m, 'property')).toLowerCase();
        const content = extractAttr(m, 'content');
        if (!content) continue;
        if (!description && (name === 'description' || name === 'og:description')) {
          description = content;
        }
        if (!image && (name === 'og:image' || name === 'twitter:image')) {
          try {
            const resolvedImg = new URL(content, finalUrl).toString();
            if (/^https?:\/\//i.test(resolvedImg)) image = resolvedImg;
          } catch {
            // Skip
          }
        }
      }
      res.json({ title: title || hostname, description, image, url: finalUrl, hostname });
    } catch {
      try {
        const u = new URL(rawUrl);
        res.json({ title: u.hostname, description: '', image: '', url: rawUrl, hostname: u.hostname });
      } catch {
        res.json({ title: rawUrl, description: '', image: '', url: rawUrl, hostname: '' });
      }
    } finally {
      clearTimeout(timer);
    }
  });

  // 13. Website <head> Icon / Favicon Resolver (Hosted Sites + Live Web <link rel="icon"> + Fallbacks)
  interface CachedIconEntry {
    ok: boolean;
    contentType: string;
    bytes: Buffer;
    expiresAt: number;
  }
  const siteIconCache = new Map<string, CachedIconEntry>();

  function setCachedIcon(key: string, entry: CachedIconEntry): void {
    if (siteIconCache.size >= 500) {
      const oldestKey = siteIconCache.keys().next().value;
      if (oldestKey) siteIconCache.delete(oldestKey);
    }
    siteIconCache.set(key, entry);
  }

  function extractAttr(tag: string, attrName: string): string {
    const doubleQ = new RegExp(`\\b${attrName}\\s*=\\s*"([^"]*)"`, 'i').exec(tag);
    if (doubleQ) return doubleQ[1].trim();
    const singleQ = new RegExp(`\\b${attrName}\\s*=\\s*'([^']*)'`, 'i').exec(tag);
    if (singleQ) return singleQ[1].trim();
    const unquoted = new RegExp(`\\b${attrName}\\s*=\\s*([^\\s>]+)`, 'i').exec(tag);
    return unquoted ? unquoted[1].trim() : '';
  }

  function extractHeadIconCandidates(html: string, baseUrl: string): string[] {
    const headMatch = /<head\b[^>]*>([\s\S]*?)<\/head>/i.exec(html);
    const searchSpace = headMatch ? headMatch[1] : html.slice(0, 65536);
    const links = searchSpace.match(/<link\b[^>]*>/gi) || [];

    const scored: Array<{ href: string; rank: number }> = [];
    for (const tag of links) {
      const rel = extractAttr(tag, 'rel').toLowerCase();
      if (!rel) continue;
      const tokens = rel.split(/\s+/);
      let rank = 0;
      if (tokens.includes('icon')) rank = 3;
      else if (rel.includes('shortcut') && tokens.includes('icon')) rank = 3;
      else if (tokens.includes('apple-touch-icon') || tokens.includes('apple-touch-icon-precomposed')) rank = 2;
      else if (tokens.includes('mask-icon')) rank = 1;
      if (rank === 0) continue;

      const rawHref = extractAttr(tag, 'href');
      if (!rawHref) continue;
      if (rawHref.startsWith('data:image/')) {
        scored.push({ href: rawHref, rank: rank + 1 });
        continue;
      }
      try {
        const resolved = new URL(rawHref, baseUrl).toString();
        if (/^https?:\/\//i.test(resolved)) {
          scored.push({ href: resolved, rank });
        }
      } catch {
        // Skip invalid href
      }
    }

    scored.sort((a, b) => b.rank - a.rank);
    const unique: string[] = [];
    for (const item of scored) {
      if (!unique.includes(item.href)) unique.push(item.href);
    }
    return unique;
  }

  function decodeDataImageUri(uri: string): { contentType: string; bytes: Buffer } | null {
    const match = /^data:(image\/[a-z0-9.+-]+)(?:;charset=[^;,]+)?(;base64)?,(.*)$/i.exec(uri);
    if (!match) return null;
    const contentType = match[1].toLowerCase();
    const isBase64 = Boolean(match[2]);
    const payload = match[3] || '';
    try {
      const bytes = isBase64
        ? Buffer.from(payload, 'base64')
        : Buffer.from(decodeURIComponent(payload), 'utf8');
      if (bytes.length === 0 || bytes.length > 512 * 1024) return null;
      return { contentType, bytes };
    } catch {
      return null;
    }
  }

  async function fetchPublicImageBytes(
    imageUrl: string,
    signal: AbortSignal
  ): Promise<{ contentType: string; bytes: Buffer } | null> {
    if (imageUrl.startsWith('data:image/')) {
      return decodeDataImageUri(imageUrl);
    }
    let current = imageUrl;
    for (let hop = 0; hop < 4; hop++) {
      const validated = await assertPublicHttpTarget(current);
      const resp = await fetch(validated.toString(), {
        method: 'GET',
        redirect: 'manual',
        signal,
        headers: {
          'User-Agent':
            'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36',
          Accept: 'image/avif,image/webp,image/apng,image/svg+xml,image/*,*/*;q=0.8',
        },
      });
      if (resp.status >= 300 && resp.status < 400) {
        const loc = resp.headers.get('location');
        if (!loc) return null;
        current = new URL(loc, validated.toString()).toString();
        continue;
      }
      if (!resp.ok) return null;
      const ct = (resp.headers.get('content-type') || '').split(';')[0].trim().toLowerCase();
      const buf = Buffer.from(await resp.arrayBuffer());
      if (buf.length === 0 || buf.length > 1024 * 1024) return null;
      if (ct.startsWith('image/')) {
        return { contentType: ct, bytes: buf };
      }
      if (
        (ct === 'application/octet-stream' || !ct) &&
        /\.(?:ico|png|svg|jpg|jpeg|webp|gif)(?:\?|$)/i.test(validated.pathname + validated.search)
      ) {
        const guessed = validated.pathname.toLowerCase().endsWith('.svg')
          ? 'image/svg+xml'
          : validated.pathname.toLowerCase().endsWith('.png')
          ? 'image/png'
          : 'image/x-icon';
        return { contentType: guessed, bytes: buf };
      }
      return null;
    }
    return null;
  }

  app.get('/api/site-icon', async (req: Request, res: Response) => {
    const rawTarget = String(req.query.url || '').trim();
    if (!rawTarget || rawTarget.length > 2048) {
      res.status(404).end();
      return;
    }

    const withScheme = /^https?:\/\//i.test(rawTarget) ? rawTarget : `https://${rawTarget}`;
    let parsedUrl: URL;
    try {
      parsedUrl = new URL(withScheme);
    } catch {
      res.status(404).end();
      return;
    }

    const domain = parsedUrl.hostname.toLowerCase();
    if (!domain || !domain.includes('.')) {
      res.status(404).end();
      return;
    }

    // 1. Check Matore-hosted site files (<head> <link rel="icon"> or favicon.* in user's site files)
    const claim = store.domainClaims[domain];
    const hostedOwnerId =
      claim?.ownerId ||
      store.customSites.find((s) => s.normalizedDomain === domain)?.ownerId;
    if (hostedOwnerId && getDomainVisibility(domain) !== 'private') {
      const domainFiles = store.siteFiles.filter(
        (f) => f.ownerId === hostedOwnerId && f.domain === domain
      );
      const htmlEntry =
        domainFiles.find((f) => f.path.toLowerCase() === 'index.html') ||
        domainFiles.find((f) => f.path.toLowerCase().endsWith('.html'));

      if (htmlEntry) {
        const loc = resolveConfinedSiteFile(hostedOwnerId, domain, htmlEntry.path);
        if (loc && fs.existsSync(loc.filePath)) {
          const entryHtml = fs.readFileSync(loc.filePath, 'utf8');
          const fakeBase = `https://${domain}/${htmlEntry.path}`;
          const candidates = extractHeadIconCandidates(entryHtml, fakeBase);
          for (const candidate of candidates) {
            if (candidate.startsWith('data:image/')) {
              const decoded = decodeDataImageUri(candidate);
              if (decoded) {
                res.setHeader('Content-Type', decoded.contentType);
                res.setHeader('Cache-Control', 'public, max-age=300');
                res.send(decoded.bytes);
                return;
              }
            }
            try {
              const cu = new URL(candidate);
              if (cu.hostname.toLowerCase() === domain) {
                const rel = cu.pathname.replace(/^\/+/, '');
                const matchedFile = domainFiles.find(
                  (f) => f.path.toLowerCase() === rel.toLowerCase()
                );
                if (matchedFile) {
                  const assetLoc = resolveConfinedSiteFile(hostedOwnerId, domain, matchedFile.path);
                  if (assetLoc && fs.existsSync(assetLoc.filePath)) {
                    res.setHeader('Content-Type', matchedFile.mimeType);
                    res.setHeader('Cache-Control', 'public, max-age=300');
                    res.sendFile(assetLoc.filePath);
                    return;
                  }
                }
              }
            } catch {
              // Ignore
            }
          }
        }
      }

      const directFavicon = domainFiles.find((f) =>
        ['favicon.svg', 'favicon.png', 'favicon.ico', 'icon.svg', 'icon.png'].includes(
          f.path.toLowerCase()
        )
      );
      if (directFavicon) {
        const assetLoc = resolveConfinedSiteFile(hostedOwnerId, domain, directFavicon.path);
        if (assetLoc && fs.existsSync(assetLoc.filePath)) {
          res.setHeader('Content-Type', directFavicon.mimeType);
          res.setHeader('Cache-Control', 'public, max-age=300');
          res.sendFile(assetLoc.filePath);
          return;
        }
      }
    }

    if (domain.endsWith('.con')) {
      res.status(404).end();
      return;
    }

    const cacheKey = `${domain}${parsedUrl.pathname === '/' ? '' : parsedUrl.pathname}`.toLowerCase();
    const cached = siteIconCache.get(cacheKey) || siteIconCache.get(domain);
    if (cached && cached.expiresAt > Date.now()) {
      if (!cached.ok) {
        res.status(404).end();
        return;
      }
      res.setHeader('Content-Type', cached.contentType);
      res.setHeader('X-Content-Type-Options', 'nosniff');
      res.setHeader('Cache-Control', 'public, max-age=21600');
      res.send(cached.bytes);
      return;
    }

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 5000);

    try {
      // 2. Fetch live website HTML <head> and read <link rel="icon"> / <link rel="apple-touch-icon">
      let htmlFinalUrl = parsedUrl.toString();
      let pageHtml = '';
      try {
        let cur = htmlFinalUrl;
        for (let hop = 0; hop < 4; hop++) {
          const validated = await assertPublicHttpTarget(cur);
          htmlFinalUrl = validated.toString();
          const resp = await fetch(htmlFinalUrl, {
            method: 'GET',
            redirect: 'manual',
            signal: controller.signal,
            headers: {
              'User-Agent':
                'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36',
              Accept: 'text/html,application/xhtml+xml,*/*;q=0.8',
            },
          });
          if (resp.status >= 300 && resp.status < 400) {
            const loc = resp.headers.get('location');
            if (!loc) break;
            cur = new URL(loc, htmlFinalUrl).toString();
            continue;
          }
          const ct = (resp.headers.get('content-type') || '').toLowerCase();
          if (resp.ok && (ct.includes('text/html') || ct.includes('xhtml'))) {
            pageHtml = (await resp.text()).slice(0, 120000);
          }
          break;
        }
      } catch {
        // Proceed to standard /favicon.ico & fallback resolvers
      }

      const iconCandidates: string[] = [];
      if (pageHtml) {
        iconCandidates.push(...extractHeadIconCandidates(pageHtml, htmlFinalUrl));
      }
      iconCandidates.push(`https://${domain}/favicon.ico`);
      iconCandidates.push(`https://icons.duckduckgo.com/ip3/${encodeURIComponent(domain)}.ico`);
      iconCandidates.push(`https://www.google.com/s2/favicons?domain=${encodeURIComponent(domain)}&sz=64`);

      for (const candidate of iconCandidates) {
        try {
          const img = await fetchPublicImageBytes(candidate, controller.signal);
          if (img) {
            const entry: CachedIconEntry = {
              ok: true,
              contentType: img.contentType,
              bytes: img.bytes,
              expiresAt: Date.now() + 6 * 60 * 60 * 1000,
            };
            setCachedIcon(cacheKey, entry);
            setCachedIcon(domain, entry);
            res.setHeader('Content-Type', img.contentType);
            res.setHeader('X-Content-Type-Options', 'nosniff');
            res.setHeader('Cache-Control', 'public, max-age=21600');
            res.send(img.bytes);
            return;
          }
        } catch {
          // Try next candidate
        }
      }

      setCachedIcon(domain, {
        ok: false,
        contentType: '',
        bytes: Buffer.alloc(0),
        expiresAt: Date.now() + 15 * 60 * 1000,
      });
      res.status(404).end();
    } finally {
      clearTimeout(timer);
    }
  });

  // 14. Data-Saving Search AI Endpoint (only answers genuine questions; skips URLs & company names)
  let geminiClient: GoogleGenAI | null = null;
  function getGeminiClient(): GoogleGenAI | null {
    const apiKey = process.env.GEMINI_API_KEY?.trim();
    if (!apiKey || apiKey === 'MY_GEMINI_API_KEY') return null;
    if (!geminiClient) {
      geminiClient = new GoogleGenAI({
        apiKey,
        httpOptions: {
          headers: {
            'User-Agent': 'aistudio-build',
          },
        },
      });
    }
    return geminiClient;
  }

  interface AiSearchSource {
    title: string;
    url: string;
    domain: string;
  }

  interface CachedAiSearchResult {
    skipped: boolean;
    lines: string[];
    sources: AiSearchSource[];
    expiresAt: number;
  }
  const aiSearchCache = new Map<string, CachedAiSearchResult>();

  const SERVER_KNOWN_COMPANIES = new Set([
    'google', 'openai', 'apple', 'microsoft', 'meta', 'facebook', 'instagram',
    'whatsapp', 'youtube', 'amazon', 'netflix', 'tesla', 'spacex', 'nvidia',
    'amd', 'intel', 'samsung', 'sony', 'toyota', 'honda', 'nike', 'adidas',
    'daraz', 'bkash', 'nagad', 'rocket', 'upay', 'pathao', 'foodpanda',
    'chaldal', 'rokomari', 'bikroy', 'grameenphone', 'robi', 'airtel',
    'banglalink', 'teletalk', 'walton', 'beximco', 'aarong', 'startech',
    'ryans', 'matore', 'mtail', 'spotify', 'discord', 'telegram', 'tiktok',
    'twitter', 'x', 'adobe', 'oracle', 'ibm', 'paypal', 'stripe', 'vercel',
    'render', 'firebase', 'cloudflare', 'github', 'gitlab', 'reddit',
    'linkedin', 'wikipedia', 'wikimedia', 'zoom', 'slack', 'notion', 'figma',
    'canva', 'shopify', 'wordpress', 'airbnb', 'uber', 'grab', 'anthropic',
    'perplexity', 'deepseek', 'mistral', 'xiaomi', 'vivo', 'oppo', 'realme',
    'oneplus', 'asus', 'lenovo', 'dell', 'hp', 'acer', 'msi', 'starbucks',
    'walmart', 'alibaba', 'aliexpress', 'shopee', 'fedex', 'dhl', 'visa',
    'mastercard', 'binance',
  ]);

  const SERVER_NAV_SUFFIXES = new Set([
    'inc', 'ltd', 'limited', 'corp', 'corporation', 'llc', 'plc', 'pvt', 'co',
    'group', 'motors', 'bank', 'pay', 'app', 'login', 'signin', 'signup',
    'official', 'website', 'site', 'portal', 'shop', 'store', 'mall', 'bd',
    'bangladesh', 'india', 'usa', 'uk', 'global', 'tech', 'technologies',
    'systems', 'solutions', 'labs', 'studio', 'media', 'cloud', 'ai', 'mail',
    'support', 'care', 'download', 'online', 'careers', 'jobs',
  ]);

  function serverLooksLikeUrlOrDomain(trimmed: string): boolean {
    if (!trimmed) return true;
    if (/^https?:\/\//i.test(trimmed) || /^www\./i.test(trimmed)) return true;
    if (/^localhost(?::\d+)?(?:\/.*)?$/i.test(trimmed)) return true;
    if (/^\d{1,3}(?:\.\d{1,3}){3}(?::\d+)?(?:\/.*)?$/.test(trimmed)) return true;
    const stripped = trimmed.replace(/[?!.,;:]+$/, '');
    if (!/\s/.test(stripped)) {
      if (stripped.includes('@')) return true;
      if (stripped.includes('/') && /\.[a-z]{2,}/i.test(stripped)) return true;
      if (/^[a-z0-9-]+(?:\.[a-z0-9-]+)+$/i.test(stripped)) return true;
    }
    return false;
  }

  function serverIsPureCompanyQuery(trimmed: string): boolean {
    const clean = trimmed.replace(/[?؟!.,]+$/, '').trim();
    if (!clean) return true;
    const words = clean
      .toLowerCase()
      .split(/\s+/)
      .map((w) => w.replace(/[^\p{L}\p{N}]/gu, ''))
      .filter(Boolean);
    if (words.length === 0) return false;
    if (words.length === 1 && SERVER_KNOWN_COMPANIES.has(words[0])) return true;
    if (
      words.length <= 3 &&
      words.some((w) => SERVER_KNOWN_COMPANIES.has(w)) &&
      words.every((w) => SERVER_KNOWN_COMPANIES.has(w) || SERVER_NAV_SUFFIXES.has(w))
    ) {
      return true;
    }
    return false;
  }

  function shouldAnswerAiQueryOnServer(rawQuery: string): boolean {
    const trimmed = rawQuery.trim();
    if (trimmed.length < 3 || trimmed.length > 500) return false;
    if (serverLooksLikeUrlOrDomain(trimmed)) return false;
    if (serverIsPureCompanyQuery(trimmed)) return false;

    const mathExpr =
      /^\s*[-+]?(?:\d+(?:\.\d+)?|\([^)]+\))(?:\s*(?:[+\-*/^%]|\bmod\b)\s*[-+]?(?:\d+(?:\.\d+)?|\([^)]+\)))+\s*\??\s*$/i;
    const convertExpr =
      /^\s*\d+(?:\.\d+)?\s*[a-z°$€£৳]+\s+(?:to|in|into)\s+[a-z°$€£৳]+\s*\??\s*$/i;
    if (mathExpr.test(trimmed) || convertExpr.test(trimmed)) return true;

    const words = trimmed.split(/\s+/).filter(Boolean);
    const endsWithQ = /[?؟]$/.test(trimmed);

    const bnQ =
      /(?:^|[\s,।?!])(কী|কি|কেন|কিভাবে|কীভাবে|কখন|কোথায়|কোথায়|কবে|কে|কারা|কাদের|কোনটি|কোনটা|কত|কয়টি|কয়টা|কাকে|কিসের|ব্যাখ্যা|অর্থ|পার্থক্য|সমাধান|উপায়|উপায়|নিয়ম|নিয়ম|সংজ্ঞা|কারণ|সুবিধা|অসুবিধা|বলুন|বলো|জানাও|লিখুন|লেখো)(?:$|[\s,।?!])/u;
    if (bnQ.test(trimmed)) return words.length >= 2 || endsWithQ;

    const banglishQ =
      /\b(kivabe|kibhabe|ki\s+vabe|ki\s+bhabe|keno|kothay|kothai|kokhon|kobe|koto|koyta|koyti|konta|konti|kon\s+ta|mane\s+ki|artho\s+ki|parthokko|somadhan|shomadhan|upay|niyom|bujhao|bujhiye|bolo|bolun|lekho|ki\s+hoy|ki\s+kore|keno\s+hoy|ke\s+baniyeche|ke\s+banayeche|kar\s+malik|malik\s+ke)\b/i;
    const banglishTrail = /\b(ki|keno|kivabe|kibhabe|kothay|kokhon|koto)\??$/i;
    if (banglishQ.test(trimmed) || (words.length >= 2 && banglishTrail.test(trimmed))) {
      return true;
    }

    const enStart =
      /^(what|whats|what's|why|how|when|where|who|who's|whom|whose|which|can|could|would|should|is|are|am|was|were|do|does|did|will|won't|explain|define|describe|compare|solve|calculate|compute|convert|translate|summarize|tell\s+me|teach\s+me|show\s+me|give\s+me|list|name\s+the|best\s+way\s+to|steps\s+to|how\s+to|why\s+do|why\s+does|why\s+is|why\s+are|what\s+is|what\s+are|difference\s+between|pros\s+and\s+cons|advantages\s+of|disadvantages\s+of|meaning\s+of|fix|debug|write)\b/i;
    const enInline =
      /\b(what\s+is|what\s+are|what\s+does|why\s+is|why\s+are|why\s+do|why\s+does|how\s+to|how\s+do|how\s+does|how\s+can|how\s+much|how\s+many|how\s+long|how\s+old|how\s+far|difference\s+between|compared\s+to|versus|vs\.?|meaning\s+of|definition\s+of|pros\s+and\s+cons|step\s+by\s+step|cause\s+of|causes\s+of|symptoms\s+of|benefits\s+of|formula\s+for|example\s+of|examples\s+of)\b/i;
    if ((enStart.test(trimmed) || enInline.test(trimmed)) && words.length >= 2) {
      return true;
    }

    if (endsWithQ && words.length >= 2) {
      const noQ = trimmed.replace(/[?؟]+$/, '').trim();
      if (!serverLooksLikeUrlOrDomain(noQ) && !serverIsPureCompanyQuery(noQ)) {
        return true;
      }
    }

    return false;
  }

  function extractCompactSearchTopic(rawQuery: string): string {
    const cleaned = rawQuery
      .replace(/[?؟!.,]+/g, ' ')
      .replace(
        /^(what\s+is|what\s+are|why\s+is|why\s+are|why\s+do|why\s+does|how\s+to|how\s+do|how\s+does|how\s+can|who\s+is|who\s+was|who\s+founded|who\s+made|when\s+did|when\s+was|where\s+is|explain|define)\b/i,
        ' '
      )
      .replace(
        /\b(kivabe|kibhabe|keno|kothay|kokhon|kobe|koto|mane|sikbo|banabo|korbo|er|ki|hoy|kore|malik|ke)\b/gi,
        ' '
      )
      .replace(
        /(?:^|\s)(কী|কি|কেন|কিভাবে|কীভাবে|কখন|কোথায়|কোথায়|কবে|কে|কারা|কত|ব্যাখ্যা|অর্থ|বলো|বলুন)(?=$|\s)/gu,
        ' '
      )
      .replace(/\s+/g, ' ')
      .trim();
    return cleaned.length >= 2 ? cleaned : rawQuery.replace(/[?؟]+/g, '').trim();
  }

  function stripCompactHtmlToText(html: string, maxChars = 360): string {
    const titleMatch = /<title[^>]*>([\s\S]*?)<\/title>/i.exec(html);
    const title = titleMatch ? titleMatch[1].replace(/\s+/g, ' ').trim() : '';
    const bodyClean = html
      .replace(/<script[\s\S]*?<\/script>/gi, ' ')
      .replace(/<style[\s\S]*?<\/style>/gi, ' ')
      .replace(/<noscript[\s\S]*?<\/noscript>/gi, ' ')
      .replace(/<svg[\s\S]*?<\/svg>/gi, ' ')
      .replace(/<[^>]+>/g, ' ')
      .replace(/&nbsp;/gi, ' ')
      .replace(/&amp;/gi, '&')
      .replace(/&quot;/gi, '"')
      .replace(/&#039;|&apos;/gi, "'")
      .replace(/\s+/g, ' ')
      .trim();
    const combined = title && !bodyClean.startsWith(title) ? `${title}: ${bodyClean}` : bodyClean;
    return combined.slice(0, maxChars).trim();
  }

  async function readResponseUpToBytes(
    resp: globalThis.Response,
    maxBytes: number
  ): Promise<string> {
    if (!resp.body) {
      return (await resp.text()).slice(0, maxBytes);
    }
    const reader = resp.body.getReader();
    const chunks: Uint8Array[] = [];
    let total = 0;
    try {
      while (total < maxBytes) {
        const { done, value } = await reader.read();
        if (done || !value) break;
        const remaining = maxBytes - total;
        const slice = value.length > remaining ? value.subarray(0, remaining) : value;
        chunks.push(slice);
        total += slice.length;
        if (total >= maxBytes) {
          await reader.cancel().catch(() => undefined);
          break;
        }
      }
    } finally {
      reader.releaseLock();
    }
    return Buffer.concat(chunks).toString('utf8');
  }

  interface WebEvidenceItem {
    title: string;
    url: string;
    domain: string;
    snippet: string;
  }

  async function gatherCompactWebEvidence(
    rawQuery: string
  ): Promise<WebEvidenceItem[]> {
    const cleanFull = rawQuery.replace(/[?؟]+/g, ' ').replace(/\s+/g, ' ').trim();
    const topic = extractCompactSearchTopic(rawQuery);
    const evidence: WebEvidenceItem[] = [];
    const seenHosts = new Set<string>();
    const seenUrls = new Set<string>();

    const addEvidence = (item: WebEvidenceItem) => {
      const cleanSnippet = item.snippet.replace(/\s+/g, ' ').trim();
      const normUrl = item.url.replace(/\/$/, '').toLowerCase();
      if (!cleanSnippet || seenUrls.has(normUrl) || seenHosts.has(item.domain)) return;
      if (evidence.length >= 3) return;
      seenUrls.add(normUrl);
      seenHosts.add(item.domain);
      evidence.push({
        title: item.title.slice(0, 80),
        url: item.url,
        domain: item.domain,
        snippet: cleanSnippet.slice(0, 340),
      });
    };

    const topicTokens = topic
      .toLowerCase()
      .split(/\s+/)
      .map((t) => t.replace(/[^\p{L}\p{N}]/gu, ''))
      .filter((t) => t.length >= 2)
      .slice(0, 6);

    // 1. Check Matore public indexed custom/.con sites (0 external network cost)
    if (topicTokens.length > 0) {
      const matchedSites = store.customSites
        .filter((s) => s.visibility === 'public')
        .map((s) => {
          const haystack = `${s.normalizedDomain} ${s.displayName} ${s.description} ${s.keywords.join(' ')}`.toLowerCase();
          const hits = topicTokens.filter((tok) => haystack.includes(tok)).length;
          return { site: s, hits };
        })
        .filter((x) => x.hits > 0)
        .sort((a, b) => b.hits - a.hits)
        .slice(0, 2);

      for (const { site } of matchedSites) {
        let snippet = site.description;
        const { resolvedDomain, files } = resolveDomainFilesWithFallback(site.normalizedDomain, site.ownerId);
        const htmlEntry = findEntryHtmlFile(files);
        if (htmlEntry) {
          const loc = resolveConfinedSiteFile(htmlEntry.ownerId, resolvedDomain, htmlEntry.path);
          if (loc && fs.existsSync(loc.filePath)) {
            const rawHtml = fs.readFileSync(loc.filePath, 'utf8').slice(0, 12000);
            const extracted = stripCompactHtmlToText(rawHtml, 300);
            if (extracted) snippet = `${site.description} ${extracted}`;
          }
        }
        addEvidence({
          title: site.displayName,
          url: site.isConDomain ? `/hosted/${site.normalizedDomain}/` : site.url,
          domain: site.normalizedDomain,
          snippet,
        });
      }
    }

    // 2. Query compact JSON APIs across distinct websites with strict timeout
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 3200);
    const hasBengali = /[\u0980-\u09FF]/.test(rawQuery);
    const extraCandidateUrls: Array<{ url: string; title: string }> = [];

    try {
      const ddgPromise = fetch(
        `https://api.duckduckgo.com/?q=${encodeURIComponent(topic)}&format=json&no_html=1&skip_disambig=1`,
        { signal: controller.signal }
      )
        .then((r) => (r.ok ? r.json() : null))
        .catch(() => null);

      const enWikiPromise = fetch(
        `https://en.wikipedia.org/w/api.php?action=query&generator=search&gsrsearch=${encodeURIComponent(
          cleanFull
        )}&gsrlimit=1&prop=extracts|info&inprop=url&exintro=1&explaintext=1&exchars=320&format=json&origin=*`,
        { signal: controller.signal }
      )
        .then((r) => (r.ok ? r.json() : null))
        .catch(() => null);

      const simpleWikiPromise = !hasBengali
        ? fetch(
            `https://simple.wikipedia.org/w/api.php?action=query&generator=search&gsrsearch=${encodeURIComponent(
              cleanFull
            )}&gsrlimit=1&prop=extracts|info&inprop=url&exintro=1&explaintext=1&exchars=280&format=json&origin=*`,
            { signal: controller.signal }
          )
            .then((r) => (r.ok ? r.json() : null))
            .catch(() => null)
        : Promise.resolve(null);

      const bnWikiPromise = hasBengali
        ? fetch(
            `https://bn.wikipedia.org/w/api.php?action=query&generator=search&gsrsearch=${encodeURIComponent(
              cleanFull
            )}&gsrlimit=1&prop=extracts|info&inprop=url&exintro=1&explaintext=1&exchars=320&format=json&origin=*`,
            { signal: controller.signal }
          )
            .then((r) => (r.ok ? r.json() : null))
            .catch(() => null)
        : Promise.resolve(null);

      const hnPromise = !hasBengali
        ? fetch(
            `https://hn.algolia.com/api/v1/search?query=${encodeURIComponent(
              cleanFull
            )}&tags=story&hitsPerPage=3`,
            { signal: controller.signal }
          )
            .then((r) => (r.ok ? r.json() : null))
            .catch(() => null)
        : Promise.resolve(null);

      const [ddg, enWiki, simpleWiki, bnWiki, hn] = await Promise.all([
        ddgPromise,
        enWikiPromise,
        simpleWikiPromise,
        bnWikiPromise,
        hnPromise,
      ]);

      if (ddg && typeof ddg === 'object') {
        const d = ddg as {
          Heading?: string;
          AbstractText?: string;
          AbstractURL?: string;
          AbstractSource?: string;
          Results?: Array<{ FirstURL?: string; Text?: string }>;
          RelatedTopics?: Array<{ FirstURL?: string; Text?: string }>;
        };
        if (d.AbstractURL && d.AbstractText) {
          try {
            const u = new URL(d.AbstractURL);
            addEvidence({
              title: d.Heading || d.AbstractSource || u.hostname.replace(/^www\./, ''),
              url: d.AbstractURL,
              domain: u.hostname.replace(/^www\./, ''),
              snippet: d.AbstractText,
            });
          } catch {
            // Skip invalid URL
          }
        }
        for (const r of d.Results || []) {
          if (r.FirstURL && /^https?:\/\//i.test(r.FirstURL)) {
            extraCandidateUrls.push({
              url: r.FirstURL,
              title: (r.Text || '').split(' - ')[0] || r.FirstURL,
            });
          }
        }
        for (const t of (d.RelatedTopics || []).slice(0, 2)) {
          if (t.FirstURL && t.Text && /^https?:\/\//i.test(t.FirstURL)) {
            try {
              const u = new URL(t.FirstURL);
              if (!u.hostname.includes('duckduckgo.com')) {
                addEvidence({
                  title: t.Text.split(' - ')[0] || u.hostname.replace(/^www\./, ''),
                  url: t.FirstURL,
                  domain: u.hostname.replace(/^www\./, ''),
                  snippet: t.Text,
                });
              }
            } catch {
              // Skip invalid URL
            }
          }
        }
      }

      if (hn && typeof hn === 'object') {
        const hits = (hn as { hits?: Array<{ title?: string; url?: string; points?: number }> }).hits || [];
        for (const h of hits) {
          if (!h.url || !/^https?:\/\//i.test(h.url) || (h.points || 0) < 3) continue;
          const titleLower = String(h.title || '').toLowerCase();
          const hasOverlap =
            topicTokens.length === 0 || topicTokens.some((tok) => titleLower.includes(tok));
          if (hasOverlap) {
            extraCandidateUrls.push({
              url: h.url,
              title: String(h.title || '').trim(),
            });
          }
        }
      }

      const ingestWikiPages = (wikiResp: unknown, fallbackHost: string) => {
        const pagesObj = (
          wikiResp as {
            query?: {
              pages?: Record<
                string,
                { title?: string; fullurl?: string; extract?: string }
              >;
            };
          } | null
        )?.query?.pages;
        if (!pagesObj) return;
        for (const p of Object.values(pagesObj)) {
          if (!p.extract || !p.title) continue;
          const url =
            p.fullurl ||
            `https://${fallbackHost}/wiki/${encodeURIComponent(p.title.replace(/\s+/g, '_'))}`;
          addEvidence({
            title: `${p.title} — Wikipedia`,
            url,
            domain: fallbackHost,
            snippet: p.extract,
          });
        }
      };

      if (hasBengali) ingestWikiPages(bnWiki, 'bn.wikipedia.org');
      ingestWikiPages(enWiki, 'en.wikipedia.org');

      // 3. Data-saving peek (<= 24 KB) on up to 2 external non-Wiki websites for multi-site diversity
      if (evidence.length < 3 && extraCandidateUrls.length > 0) {
        const fetchPromises = extraCandidateUrls.slice(0, 3).map(async (cand) => {
          try {
            const validated = await assertPublicHttpTarget(cand.url);
            const domain = validated.hostname.replace(/^www\./, '');
            if (seenHosts.has(domain)) return null;
            const pageResp = await fetch(validated.toString(), {
              method: 'GET',
              redirect: 'follow',
              signal: controller.signal,
              headers: {
                'User-Agent': 'MatoreSearchBot/1.0 (+compact-snippet)',
                Accept: 'text/html,text/plain;q=0.9',
              },
            });
            const ct = (pageResp.headers.get('content-type') || '').toLowerCase();
            if (!pageResp.ok || (!ct.includes('text/html') && !ct.includes('text/plain'))) {
              return null;
            }
            const partialHtml = await readResponseUpToBytes(pageResp, 24 * 1024);
            const snippet = stripCompactHtmlToText(partialHtml, 320);
            if (snippet.length < 45) return null;
            return {
              title: cand.title || domain,
              url: validated.toString(),
              domain,
              snippet,
            } satisfies WebEvidenceItem;
          } catch {
            return null;
          }
        });
        const settled = await Promise.all(fetchPromises);
        for (const item of settled) {
          if (item && evidence.length < 3) {
            addEvidence(item);
          }
        }
      }

      if (evidence.length < 2 && simpleWiki) {
        ingestWikiPages(simpleWiki, 'simple.wikipedia.org');
      }
    } finally {
      clearTimeout(timer);
    }

    return evidence.slice(0, 3);
  }

  app.post('/api/ai-search', async (req: Request, res: Response) => {
    const rawQuery = String(req.body?.query || '').trim();
    if (!rawQuery || rawQuery.length > 500) {
      res.status(400).json({ error: 'Invalid search query.' });
      return;
    }

    // Gate 1: Skip URLs, domains, emails, and company/brand names with 0 API/data usage
    if (!shouldAnswerAiQueryOnServer(rawQuery)) {
      res.json({
        skipped: true,
        reason: 'non_question',
        lines: [],
        sources: [],
        cached: false,
      });
      return;
    }

    const cacheKey = `v2:${rawQuery.toLowerCase().replace(/\s+/g, ' ')}`;
    const cached = aiSearchCache.get(cacheKey);
    if (cached && cached.expiresAt > Date.now()) {
      res.json({
        skipped: cached.skipped,
        lines: cached.lines,
        sources: cached.sources,
        cached: true,
      });
      return;
    }

    const ai = getGeminiClient();
    if (!ai) {
      res.status(503).json({
        error: 'Gemini AI key is not configured on the server. Add GEMINI_API_KEY in Settings > Secrets.',
      });
      return;
    }

    const webSources = await gatherCompactWebEvidence(rawQuery);
    const evidenceBlock =
      webSources.length > 0
        ? webSources
            .map((s, idx) => `[${idx + 1}] (${s.domain}) ${s.title}: ${s.snippet}`)
            .join('\n')
        : 'No external snippets matched; answer concisely from verified general knowledge.';

    const promptContent = `Question: ${rawQuery}\n\nWebsite Snippets:\n${evidenceBlock}`;

    const callModel = async () =>
      ai.models.generateContent({
        model: 'gemini-3.5-flash-lite',
        contents: promptContent,
        config: {
          systemInstruction: [
            'You are Matore Search Data-Saving AI.',
            'First check if the user Question is a URL, domain, email, or standalone company/brand/navigational name with no question.',
            'If it is NOT an actual question, set isAnswerableQuestion=false and lines=[].',
            'Otherwise set isAnswerableQuestion=true, read the Website Snippets carefully, and synthesize an accurate answer in the EXACT language/script of the user Question (Bengali if Bengali, Banglish if Banglish, English if English).',
            'CRITICAL DATA-SAVING FORMAT: Return EXACTLY 3 very short, plain sentences in `lines` (3 strings, about 8-16 words each, <= 50 words total across all 3 lines). No bullet symbols, no numbering, no markdown.',
          ].join(' '),
          responseMimeType: 'application/json',
          responseSchema: {
            type: Type.OBJECT,
            properties: {
              isAnswerableQuestion: {
                type: Type.BOOLEAN,
                description:
                  'True only when the query asks a question, explanation, comparison, calculation, or how-to; false for URLs or company/brand names.',
              },
              lines: {
                type: Type.ARRAY,
                items: { type: Type.STRING },
                description:
                  'Exactly 3 short, direct lines (8-16 words per line) answering the question using the searched website snippets.',
              },
            },
            required: ['isAnswerableQuestion', 'lines'],
          },
        },
      });

    let lastErr: unknown = null;
    for (let attempt = 0; attempt < 3; attempt++) {
      try {
        const response = await callModel();
        const rawText = (response.text || '').trim();
        if (!rawText) {
          throw new Error('Empty AI response.');
        }

        const parsed = JSON.parse(rawText) as {
          isAnswerableQuestion?: boolean;
          lines?: unknown[];
        };

        const isQuestion = Boolean(parsed.isAnswerableQuestion);
        const lines =
          isQuestion && Array.isArray(parsed.lines)
            ? parsed.lines
                .map((l) =>
                  String(l || '')
                    .replace(/^\s*(?:[-*•]+|\d+[.)])\s*/, '')
                    .trim()
                )
                .filter(Boolean)
                .slice(0, 3)
            : [];

        const publicSources: AiSearchSource[] =
          isQuestion && lines.length > 0
            ? webSources.map(({ title, url, domain }) => ({ title, url, domain }))
            : [];

        const result: CachedAiSearchResult = {
          skipped: !isQuestion || lines.length === 0,
          lines,
          sources: publicSources,
          expiresAt: Date.now() + 30 * 60 * 1000,
        };

        if (aiSearchCache.size >= 250) {
          const oldest = aiSearchCache.keys().next().value;
          if (oldest) aiSearchCache.delete(oldest);
        }
        aiSearchCache.set(cacheKey, result);

        res.json({
          skipped: result.skipped,
          lines: result.lines,
          sources: result.sources,
          cached: false,
        });
        return;
      } catch (err) {
        lastErr = err;
        const msg = err instanceof Error ? err.message : String(err);
        const isTransient =
          /429|503|500|timeout|network|UNAVAILABLE|RESOURCE_EXHAUSTED|fetch failed|ECONNRESET|ETIMEDOUT|ENOTFOUND|socket|SyntaxError|Empty AI response/i.test(
            msg
          );
        if (attempt < 2 && isTransient) {
          await new Promise((r) => setTimeout(r, 400 * (attempt + 1)));
          continue;
        }
        break;
      }
    }

    const errMsg = lastErr instanceof Error ? lastErr.message : String(lastErr || 'AI lookup failed.');
    console.error('/api/ai-search failed:', errMsg);
    if (/API_KEY_INVALID|PERMISSION_DENIED|403|401/i.test(errMsg)) {
      res.status(403).json({
        error: 'Gemini API key permission issue. Please verify GEMINI_API_KEY in Settings > Secrets.',
      });
      return;
    }
    if (/429|RESOURCE_EXHAUSTED/i.test(errMsg)) {
      res.status(429).json({
        error: 'AI quota temporarily busy. Try again in a moment.',
      });
      return;
    }
    res.status(500).json({ error: 'Unable to generate AI answer right now.' });
  });

  if (!IS_PROD) {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distDir = path.resolve(process.cwd(), 'dist');
    app.use(express.static(distDir));
    app.get('*', (_req: Request, res: Response) => {
      res.sendFile(path.resolve(distDir, 'index.html'));
    });
  }

  app.listen(PORT, '0.0.0.0', () => {
    console.log(`Matore Search server listening on http://0.0.0.0:${PORT}`);
  });
}

void startServer();
