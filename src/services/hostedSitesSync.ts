import type { User } from 'firebase/auth';
import {
  deleteDoc,
  doc,
  getDoc,
  serverTimestamp,
  setDoc,
  updateDoc,
  type Timestamp,
} from 'firebase/firestore';
import { db } from './firebase';
import { domainToDocId } from '../utils/domainUtils';

const MAX_FIRESTORE_HTML_CHARS = 740000;

export interface FirestoreHostedBundleRecord {
  resolvedDomain: string;
  entryPath: string;
  entryHtml: string;
  filesCount: number;
  visibility: 'public' | 'private';
  updatedAtMs: number;
}

export async function syncHostedBundleToFirestore(
  user: User,
  params: {
    normalizedDomain: string;
    entryPath: string;
    entryHtml: string;
    filesCount: number;
    visibility: 'public' | 'private';
  }
): Promise<{ synced: boolean; reason?: string }> {
  if (!user.emailVerified) {
    return { synced: false, reason: 'unverified_email' };
  }

  const domain = params.normalizedDomain.trim().toLowerCase();
  if (!domain || domain.length < 3 || domain.length > 253) {
    return { synced: false, reason: 'invalid_domain' };
  }

  const cleanEntryPath = (params.entryPath.trim() || 'index.html').slice(0, 120);
  const cleanHtml = params.entryHtml;
  const htmlBytes = new Blob([cleanHtml]).size;
  if (!cleanHtml || cleanHtml.length > MAX_FIRESTORE_HTML_CHARS || htmlBytes > MAX_FIRESTORE_HTML_CHARS) {
    return { synced: false, reason: 'bundle_too_large' };
  }

  const cleanFilesCount = Math.max(1, Math.min(100, Math.round(params.filesCount || 1)));
  const docId = domainToDocId(domain);
  const ref = doc(db, 'hostedSites', docId);

  try {
    const snap = await getDoc(ref);
    if (!snap.exists()) {
      await setDoc(ref, {
        ownerId: user.uid,
        normalizedDomain: domain,
        entryPath: cleanEntryPath,
        entryHtml: cleanHtml,
        filesCount: cleanFilesCount,
        visibility: params.visibility === 'private' ? 'private' : 'public',
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
    } else if (snap.data().ownerId === user.uid) {
      await updateDoc(ref, {
        entryPath: cleanEntryPath,
        entryHtml: cleanHtml,
        filesCount: cleanFilesCount,
        visibility: params.visibility === 'private' ? 'private' : 'public',
        updatedAt: serverTimestamp(),
      });
    } else {
      return { synced: false, reason: 'ownership_mismatch' };
    }
    return { synced: true };
  } catch (error) {
    console.warn('Firestore hostedSites sync warning:', error);
    return { synced: false, reason: 'firestore_error' };
  }
}

export async function updateHostedBundleVisibilityInFirestore(
  user: User,
  normalizedDomain: string,
  visibility: 'public' | 'private'
): Promise<void> {
  if (!user.emailVerified) return;
  const domain = normalizedDomain.trim().toLowerCase();
  if (!domain) return;
  const ref = doc(db, 'hostedSites', domainToDocId(domain));
  try {
    const snap = await getDoc(ref);
    if (snap.exists() && snap.data().ownerId === user.uid) {
      await updateDoc(ref, {
        visibility: visibility === 'private' ? 'private' : 'public',
        updatedAt: serverTimestamp(),
      });
    }
  } catch (error) {
    console.warn('Firestore hostedSites visibility sync warning:', error);
  }
}

export async function deleteHostedBundleFromFirestore(
  user: User,
  normalizedDomain: string
): Promise<void> {
  if (!user.emailVerified) return;
  const domain = normalizedDomain.trim().toLowerCase();
  if (!domain) return;
  const ref = doc(db, 'hostedSites', domainToDocId(domain));
  try {
    const snap = await getDoc(ref);
    if (snap.exists() && snap.data().ownerId === user.uid) {
      await deleteDoc(ref);
    }
  } catch (error) {
    console.warn('Firestore hostedSites delete warning:', error);
  }
}

export async function fetchHostedBundleFromFirestore(
  rawDomain: string
): Promise<FirestoreHostedBundleRecord | null> {
  const clean = rawDomain.trim().toLowerCase();
  if (!clean || !clean.includes('.')) return null;

  const candidates = clean.startsWith('www.')
    ? [clean, clean.slice(4)]
    : [clean, `www.${clean}`];

  for (const cand of candidates) {
    try {
      const ref = doc(db, 'hostedSites', domainToDocId(cand));
      const snap = await getDoc(ref);
      if (!snap.exists()) continue;
      const d = snap.data();
      const entryHtml = typeof d.entryHtml === 'string' ? d.entryHtml : '';
      if (!entryHtml) continue;
      const updatedAt = d.updatedAt as Timestamp | undefined;
      return {
        resolvedDomain: String(d.normalizedDomain || cand),
        entryPath: String(d.entryPath || 'index.html'),
        entryHtml,
        filesCount: typeof d.filesCount === 'number' ? d.filesCount : 1,
        visibility: d.visibility === 'private' ? 'private' : 'public',
        updatedAtMs: updatedAt?.toMillis ? updatedAt.toMillis() : Date.now(),
      };
    } catch {
      // Non-fatal read fallback (e.g. private bundle when not owner)
    }
  }
  return null;
}
