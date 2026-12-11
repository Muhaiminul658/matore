import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  collection,
  deleteDoc,
  doc,
  getDocs,
  limit,
  query,
  serverTimestamp,
  setDoc,
  updateDoc,
  where,
  type Timestamp,
} from 'firebase/firestore';
import {
  ArrowLeft,
  Check,
  Edit3,
  ExternalLink,
  FolderOpen,
  Globe,
  LogOut,
  Plus,
  Search,
  Trash2,
} from 'lucide-react';
import { BLUEPRINT_LIMITS, firebaseConfig } from '../config/searchConfig';
import { useFirebase } from '../context/FirebaseContext';
import { useMatoreAccount } from '../context/MatoreAccountContext';
import type { IndexedSiteRecord } from '../data/starterSites';
import { edgeEngine } from '../services/edgeEngine';
import {
  db,
  isLikelyExternalHost,
  isUnauthorizedDomainError,
} from '../services/firebase';
import { handleFirestoreError, OperationType } from '../services/firestoreErrors';
import {
  deleteHostedBundleFromFirestore,
  updateHostedBundleVisibilityInFirestore,
} from '../services/hostedSitesSync';
import type { UnifiedSearchResult } from '../services/searchService';
import {
  domainToDocId,
  formatBreadcrumbUrl,
  parseAndValidateSiteUrl,
  parseKeywordsInput,
} from '../utils/domainUtils';
import { SearchResultItem } from './SearchResultItem';
import { SiteFileManager } from './SiteFileManager';

interface WebmasterConsoleProps {
  onBackToSearch: () => void;
  onTestSearch: (queryText: string) => void;
  onOpenAuthModal: (mode: 'signin' | 'signup') => void;
}

export const WebmasterConsole: React.FC<WebmasterConsoleProps> = ({
  onBackToSearch,
  onTestSearch,
  onOpenAuthModal,
}) => {
  const { user, authReady, signIn, signOutUser, refreshEdgeIndex } =
    useFirebase();
  const { matoreAccount, matoreToken, signOutMatore, authFetch } =
    useMatoreAccount();

  const isAuthenticated = Boolean(user || matoreAccount);

  const [sites, setSites] = useState<IndexedSiteRecord[]>([]);
  const [loadingSites, setLoadingSites] = useState(false);
  const [authLoading, setAuthLoading] = useState(false);
  const [authError, setAuthError] = useState<string | null>(null);
  const [authDomainBlocked, setAuthDomainBlocked] = useState(false);

  // Form state
  const [editingSite, setEditingSite] = useState<IndexedSiteRecord | null>(null);
  const [urlInput, setUrlInput] = useState('');
  const [displayName, setDisplayName] = useState('');
  const [description, setDescription] = useState('');
  const [keywordsInput, setKeywordsInput] = useState('');
  const [targetUrlInput, setTargetUrlInput] = useState('');
  const [visibility, setVisibility] = useState<'public' | 'private'>('public');

  const [formError, setFormError] = useState<string | null>(null);
  const [formSuccess, setFormSuccess] = useState<string | null>(null);
  const [lastSavedSite, setLastSavedSite] = useState<IndexedSiteRecord | null>(null);
  const [fileManagerSite, setFileManagerSite] = useState<IndexedSiteRecord | null>(null);
  const [saving, setSaving] = useState(false);
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);
  const [deletingId, setDeletingId] = useState<string | null>(null);

  useEffect(() => {
    setEditingSite(null);
    setFileManagerSite(null);
    setConfirmDeleteId(null);
    setLastSavedSite(null);
    setAuthError(null);
    setAuthDomainBlocked(false);
  }, [user?.uid, matoreAccount?.id]);

  const syncGoogleDomainClaim = useCallback(
    async (
      targetDomain: string,
      siteDocId: string,
      vis: 'public' | 'private',
      previousDomain?: string
    ) => {
      if (!user) return;
      try {
        const fbIdToken = await user.getIdToken();
        const bridgeRes = await fetch('/api/accounts/firebase-webmaster-session', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ firebaseIdToken: fbIdToken }),
        });
        if (!bridgeRes.ok) return;
        const bridgeData = (await bridgeRes.json()) as { token?: string };
        if (!bridgeData.token) return;

        if (previousDomain && previousDomain !== targetDomain) {
          await fetch(
            `/api/site-files/${encodeURIComponent(previousDomain)}/rename`,
            {
              method: 'POST',
              headers: {
                Authorization: `Bearer ${bridgeData.token}`,
                'Content-Type': 'application/json',
              },
              body: JSON.stringify({
                newDomain: targetDomain,
                visibility: vis,
              }),
            }
          );
          return;
        }

        await fetch(
          `/api/site-files/${encodeURIComponent(targetDomain)}/claim`,
          {
            method: 'POST',
            headers: {
              Authorization: `Bearer ${bridgeData.token}`,
              'Content-Type': 'application/json',
            },
            body: JSON.stringify({
              siteDocId,
              firebaseIdToken: fbIdToken,
              visibility: vis,
            }),
          }
        );
      } catch {
        // Non-fatal sync when offline
      }
    },
    [user]
  );

  const loadOwnerSites = useCallback(async () => {
    if (!authReady) return;
    if (!user && !matoreToken) {
      setSites([]);
      return;
    }

    setLoadingSites(true);
    try {
      const combined: IndexedSiteRecord[] = [];
      const seenIds = new Set<string>();

      if (user) {
        const path = 'sites';
        try {
          const q = query(
            collection(db, path),
            where('ownerId', '==', user.uid),
            limit(50)
          );
          const snap = await getDocs(q);
          snap.forEach((docSnap) => {
            const d = docSnap.data();
            const updatedAt = d.updatedAt as Timestamp | undefined;
            if (!seenIds.has(docSnap.id)) {
              seenIds.add(docSnap.id);
              combined.push({
                id: docSnap.id,
                ownerId: String(d.ownerId || ''),
                url: String(d.url || ''),
                normalizedDomain: String(d.normalizedDomain || ''),
                isConDomain: Boolean(d.isConDomain),
                isSubdomain: Boolean(d.isSubdomain),
                displayName: String(d.displayName || ''),
                description: String(d.description || ''),
                keywords: Array.isArray(d.keywords)
                  ? d.keywords.map((k) => String(k))
                  : [],
                targetUrl: String(d.targetUrl || ''),
                visibility: d.visibility === 'private' ? 'private' : 'public',
                updatedAtMs: updatedAt?.toMillis ? updatedAt.toMillis() : Date.now(),
              });
            }
          });
        } catch (error) {
          console.warn('Firestore owner sites fetch warning:', error);
        }
      }

      if (matoreToken) {
        const res = await authFetch('/api/custom-sites/mine');
        if (res.ok) {
          const data = (await res.json()) as { sites?: IndexedSiteRecord[] };
          if (Array.isArray(data.sites)) {
            for (const s of data.sites) {
              if (!seenIds.has(s.id)) {
                seenIds.add(s.id);
                combined.push(s);
              }
            }
          }
        }
      }

      combined.sort((a, b) => b.updatedAtMs - a.updatedAtMs);
      setSites(combined);
    } finally {
      setLoadingSites(false);
    }
  }, [authReady, user, matoreToken, authFetch]);

  useEffect(() => {
    void loadOwnerSites();
  }, [loadOwnerSites]);

  const parsedUrl = useMemo(() => parseAndValidateSiteUrl(urlInput), [urlInput]);

  const previewResult: UnifiedSearchResult = useMemo(() => {
    const fallbackUrl = parsedUrl.valid
      ? parsedUrl.canonicalUrl
      : 'https://mybrand.con';
    return {
      id: 'preview_card',
      title:
        displayName.trim() ||
        'Your Custom Display Name — Brand or Site Title',
      url: fallbackUrl,
      displayDomain: formatBreadcrumbUrl(fallbackUrl),
      snippet:
        description.trim() ||
        'Write a concise description so visitors immediately understand what your .con domain, root site, or subdomain offers.',
      source: 'edge',
      isConDomain: parsedUrl.valid ? parsedUrl.isConDomain : true,
      targetUrl: targetUrlInput.trim() || undefined,
      keywords: parseKeywordsInput(keywordsInput),
      score: 1000,
    };
  }, [parsedUrl, displayName, description, targetUrlInput, keywordsInput]);

  const resetForm = () => {
    setEditingSite(null);
    setUrlInput('');
    setDisplayName('');
    setDescription('');
    setKeywordsInput('');
    setTargetUrlInput('');
    setVisibility('public');
    setFormError(null);
  };

  const handleEditSite = (site: IndexedSiteRecord) => {
    setEditingSite(site);
    setUrlInput(site.url);
    setDisplayName(site.displayName);
    setDescription(site.description);
    setKeywordsInput(site.keywords.join(', '));
    setTargetUrlInput(site.targetUrl || '');
    setVisibility(site.visibility);
    setFormError(null);
    setFormSuccess(null);
    window.scrollTo({ top: 0, behavior: 'smooth' });
  };

  const handleSignIn = async () => {
    setAuthError(null);
    setAuthDomainBlocked(false);
    setAuthLoading(true);
    try {
      await signIn();
    } catch (error) {
      if (isUnauthorizedDomainError(error)) {
        const host =
          typeof window !== 'undefined' ? window.location.hostname : 'this domain';
        setAuthDomainBlocked(true);
        setAuthError(
          `Google Sign-In requires "${host}" in Firebase Console → Authentication → Settings → Authorized domains. Use your Matore Account (@mtail.com / @mtail.con) to continue right away without Google.`
        );
        return;
      }
      const msg =
        error instanceof Error ? error.message : 'Unable to sign in right now.';
      if (!msg.includes('popup-closed-by-user')) {
        setAuthError(msg);
      }
    } finally {
      setAuthLoading(false);
    }
  };

  const handleSubmitSite = async (e: React.FormEvent) => {
    e.preventDefault();
    setFormError(null);
    setFormSuccess(null);

    if (!user && !matoreToken) {
      setFormError('Please sign in first to register or edit a domain.');
      return;
    }

    if (user && !user.emailVerified) {
      setFormError('A verified Google account email is required to publish sites.');
      return;
    }

    if (!parsedUrl.valid) {
      setFormError(parsedUrl.error || 'Enter a valid website URL or domain.');
      return;
    }

    const cleanTitle = displayName
      .trim()
      .slice(0, BLUEPRINT_LIMITS.DISPLAY_NAME_MAX);
    if (!cleanTitle) {
      setFormError('Custom Display Name is required.');
      return;
    }

    const cleanDescription = description
      .trim()
      .slice(0, BLUEPRINT_LIMITS.DESCRIPTION_MAX);
    if (!cleanDescription) {
      setFormError('Please enter a clean snippet or description.');
      return;
    }

    let cleanTargetUrl = '';
    if (targetUrlInput.trim()) {
      const parsedTarget = parseAndValidateSiteUrl(targetUrlInput.trim());
      if (!parsedTarget.valid) {
        setFormError(`Target URL: ${parsedTarget.error}`);
        return;
      }
      cleanTargetUrl = parsedTarget.canonicalUrl;
    }

    const cleanKeywords = parseKeywordsInput(keywordsInput);

    const useMatoreBackendForEdit =
      Boolean(editingSite && matoreToken && editingSite.ownerId === matoreAccount?.id && editingSite.id.startsWith('srv_'));
    const useGoogleFirestore = Boolean(user && !useMatoreBackendForEdit);

    setSaving(true);
    try {
      if (useGoogleFirestore && user) {
        if (editingSite) {
          const docPath = `sites/${editingSite.id}`;
          try {
            await updateDoc(doc(db, 'sites', editingSite.id), {
              url: parsedUrl.canonicalUrl,
              normalizedDomain: parsedUrl.normalizedDomain,
              isConDomain: parsedUrl.isConDomain,
              isSubdomain: parsedUrl.isSubdomain,
              displayName: cleanTitle,
              description: cleanDescription,
              keywords: cleanKeywords,
              targetUrl: cleanTargetUrl,
              visibility,
              updatedAt: serverTimestamp(),
            });
          } catch (err) {
            handleFirestoreError(err, OperationType.UPDATE, docPath);
          }

          const updatedRecord: IndexedSiteRecord = {
            ...editingSite,
            url: parsedUrl.canonicalUrl,
            normalizedDomain: parsedUrl.normalizedDomain,
            isConDomain: parsedUrl.isConDomain,
            isSubdomain: parsedUrl.isSubdomain,
            displayName: cleanTitle,
            description: cleanDescription,
            keywords: cleanKeywords,
            targetUrl: cleanTargetUrl,
            visibility,
            updatedAtMs: Date.now(),
          };

          if (editingSite.normalizedDomain !== updatedRecord.normalizedDomain) {
            await edgeEngine.removeLocalSite(editingSite.normalizedDomain);
            await deleteHostedBundleFromFirestore(user, editingSite.normalizedDomain);
          } else {
            await updateHostedBundleVisibilityInFirestore(
              user,
              updatedRecord.normalizedDomain,
              visibility
            );
          }
          await syncGoogleDomainClaim(
            updatedRecord.normalizedDomain,
            editingSite.id,
            visibility,
            editingSite.normalizedDomain
          );
          await edgeEngine.upsertLocalSite(updatedRecord);
          setLastSavedSite(updatedRecord);
          setFormSuccess(`Updated ${parsedUrl.normalizedDomain} in Matore Search.`);
        } else {
          const newDocId = `${domainToDocId(
            parsedUrl.normalizedDomain
          )}_${user.uid.slice(0, 8)}`;
          const docPath = `sites/${newDocId}`;

          const existingOwned = sites.find(
            (s) =>
              s.ownerId === user.uid &&
              s.normalizedDomain === parsedUrl.normalizedDomain
          );

          const payload = {
            ownerId: user.uid,
            url: parsedUrl.canonicalUrl,
            normalizedDomain: parsedUrl.normalizedDomain,
            isConDomain: parsedUrl.isConDomain,
            isSubdomain: parsedUrl.isSubdomain,
            displayName: cleanTitle,
            description: cleanDescription,
            keywords: cleanKeywords,
            targetUrl: cleanTargetUrl,
            visibility,
            updatedAt: serverTimestamp(),
          };

          try {
            if (existingOwned) {
              await updateDoc(doc(db, 'sites', existingOwned.id), payload);
            } else {
              await setDoc(doc(db, 'sites', newDocId), {
                ...payload,
                createdAt: serverTimestamp(),
              });
            }
          } catch (err) {
            handleFirestoreError(
              err,
              existingOwned ? OperationType.UPDATE : OperationType.CREATE,
              existingOwned ? `sites/${existingOwned.id}` : docPath
            );
          }

          const resolvedDocId = existingOwned ? existingOwned.id : newDocId;
          const localRecord: IndexedSiteRecord = {
            id: resolvedDocId,
            ownerId: user.uid,
            url: parsedUrl.canonicalUrl,
            normalizedDomain: parsedUrl.normalizedDomain,
            isConDomain: parsedUrl.isConDomain,
            isSubdomain: parsedUrl.isSubdomain,
            displayName: cleanTitle,
            description: cleanDescription,
            keywords: cleanKeywords,
            targetUrl: cleanTargetUrl,
            visibility,
            updatedAtMs: Date.now(),
          };
          await syncGoogleDomainClaim(
            parsedUrl.normalizedDomain,
            resolvedDocId,
            visibility
          );
          await edgeEngine.upsertLocalSite(localRecord);
          setLastSavedSite(localRecord);
          setFormSuccess(
            `Indexed ${parsedUrl.normalizedDomain} and synced to Local Edge Engine.`
          );
        }
      } else if (matoreToken) {
        const endpoint = editingSite
          ? `/api/custom-sites/${encodeURIComponent(editingSite.id)}`
          : '/api/custom-sites';
        const res = await authFetch(endpoint, {
          method: editingSite ? 'PUT' : 'POST',
          body: JSON.stringify({
            url: parsedUrl.canonicalUrl,
            displayName: cleanTitle,
            description: cleanDescription,
            keywords: cleanKeywords,
            targetUrl: cleanTargetUrl,
            visibility,
          }),
        });
        const data = (await res.json()) as {
          site?: IndexedSiteRecord;
          error?: string;
        };
        if (!res.ok || !data.site) {
          throw new Error(data.error || 'Could not save site record.');
        }
        if (
          editingSite &&
          editingSite.normalizedDomain !== data.site.normalizedDomain
        ) {
          await edgeEngine.removeLocalSite(editingSite.normalizedDomain);
        }
        await edgeEngine.upsertLocalSite(data.site);
        setLastSavedSite(data.site);
        setFormSuccess(
          `${editingSite ? 'Updated' : 'Indexed'} ${
            data.site.normalizedDomain
          } in Matore Search.`
        );
      }

      resetForm();
      await loadOwnerSites();
      await refreshEdgeIndex();
    } catch (error) {
      setFormError(
        error instanceof Error ? error.message : 'Could not save site record.'
      );
    } finally {
      setSaving(false);
    }
  };

  const handleDeleteSite = async (site: IndexedSiteRecord) => {
    setDeletingId(site.id);
    try {
      const isMatoreOwned =
        Boolean(matoreToken && site.id.startsWith('srv_') && site.ownerId === matoreAccount?.id);

      if (user && !isMatoreOwned) {
        const docPath = `sites/${site.id}`;
        try {
          await deleteDoc(doc(db, 'sites', site.id));
        } catch (error) {
          handleFirestoreError(error, OperationType.DELETE, docPath);
        }

        await deleteHostedBundleFromFirestore(user, site.normalizedDomain);
        // Clean up any hosted site files & release the 6 MB quota on the server
        try {
          const fbIdToken = await user.getIdToken();
          const bridgeRes = await fetch('/api/accounts/firebase-webmaster-session', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ firebaseIdToken: fbIdToken }),
          });
          if (bridgeRes.ok) {
            const bridgeData = (await bridgeRes.json()) as { token?: string };
            if (bridgeData.token) {
              await fetch(
                `/api/site-files/${encodeURIComponent(site.normalizedDomain)}/all`,
                {
                  method: 'DELETE',
                  headers: { Authorization: `Bearer ${bridgeData.token}` },
                }
              );
            }
          }
        } catch {
          // Non-fatal if no hosted files existed
        }
      } else if (matoreToken) {
        await authFetch(`/api/custom-sites/${encodeURIComponent(site.id)}`, {
          method: 'DELETE',
        });
      }

      await edgeEngine.removeLocalSite(site.normalizedDomain);
      setConfirmDeleteId(null);
      if (editingSite?.id === site.id) {
        resetForm();
      }
      if (lastSavedSite?.id === site.id) {
        setLastSavedSite(null);
      }
      await loadOwnerSites();
      await refreshEdgeIndex();
    } finally {
      setDeletingId(null);
    }
  };

  const domainClassification = useMemo(() => {
    if (!urlInput.trim()) return null;
    if (!parsedUrl.valid) return null;
    const parts: string[] = [];
    if (parsedUrl.isConDomain) parts.push('.con Domain');
    else parts.push('Standard Domain');
    if (parsedUrl.isSubdomain) parts.push('Subdomain');
    else parts.push('Root Host');
    return parts.join(' · ');
  }, [urlInput, parsedUrl]);

  return (
    <div className="min-h-screen bg-white dark:bg-[#0B0D11] text-zinc-900 dark:text-zinc-100">
      <div className="max-w-5xl mx-auto px-4 sm:px-6 py-8 space-y-8">
        {/* Console Header */}
        <div className="flex flex-wrap items-center justify-between gap-4 pb-6 border-b border-zinc-200 dark:border-zinc-800">
          <div className="space-y-1">
            <button
              type="button"
              onClick={onBackToSearch}
              className="inline-flex items-center gap-1.5 text-sm font-medium text-zinc-500 hover:text-zinc-900 dark:text-zinc-400 dark:hover:text-zinc-100 transition-colors mb-1"
            >
              <ArrowLeft className="w-4 h-4" />
              <span>Back to Matore Search</span>
            </button>
            <h1 className="font-display text-2xl sm:text-3xl font-bold tracking-tight">
              Matore Webmaster Console
            </h1>
            <p className="text-sm text-zinc-600 dark:text-zinc-400">
              Register and manage .con domains, root domains, and subdomains with exact display title control.
            </p>
          </div>

          {isAuthenticated && (
            <div className="flex items-center gap-3">
              <div className="text-right hidden sm:block">
                <div className="text-sm font-medium text-zinc-900 dark:text-zinc-100">
                  {user?.displayName || matoreAccount?.fullName || 'Webmaster'}
                </div>
                <div className="text-xs text-zinc-500 dark:text-zinc-400">
                  {user?.email || matoreAccount?.mtailEmail}
                </div>
              </div>
              <button
                type="button"
                onClick={() => {
                  if (user) void signOutUser();
                  if (matoreAccount) signOutMatore();
                }}
                className="inline-flex items-center gap-2 px-3.5 py-2 text-sm font-medium rounded-lg border border-zinc-200 dark:border-zinc-800 hover:bg-zinc-100 dark:hover:bg-zinc-800 transition-colors whitespace-nowrap shrink-0"
              >
                <LogOut className="w-4 h-4" />
                <span>Sign out</span>
              </button>
            </div>
          )}
        </div>

        {/* Auth Gate */}
        {!authReady ? (
          <div className="py-16 text-center text-sm text-zinc-500 dark:text-zinc-400">
            Checking webmaster session...
          </div>
        ) : !isAuthenticated ? (
          <div className="max-w-lg mx-auto border border-zinc-200 dark:border-zinc-800 rounded-2xl p-6 sm:p-8 space-y-5 bg-zinc-50/50 dark:bg-[#13161C]">
            <div className="w-11 h-11 rounded-xl bg-blue-600/10 dark:bg-blue-500/15 text-blue-600 dark:text-blue-400 flex items-center justify-center">
              <Globe className="w-5 h-5" />
            </div>
            <div className="space-y-2">
              <h2 className="font-display text-xl font-semibold">
                Sign in to manage your domains
              </h2>
              <p className="text-sm text-zinc-600 dark:text-zinc-400 leading-relaxed">
                Claim custom .con domains, standard root domains, and subdomains like{' '}
                <span className="font-mono text-zinc-800 dark:text-zinc-200">
                  blog.mybrand.con
                </span>{' '}
                or{' '}
                <span className="font-mono text-zinc-800 dark:text-zinc-200">
                  app.kesug.com
                </span>{' '}
                using Google or your Matore Account.
              </p>
            </div>

            {authError && (
              <div
                role="alert"
                className="text-xs sm:text-sm text-red-700 dark:text-red-300 bg-red-50 dark:bg-red-950/30 border border-red-200 dark:border-red-900/50 rounded-xl px-3.5 py-2.5 space-y-2 leading-relaxed"
              >
                <p>{authError}</p>
                {authDomainBlocked && (
                  <div className="flex flex-wrap items-center gap-x-4 gap-y-1.5 pt-0.5">
                    <button
                      type="button"
                      onClick={() => onOpenAuthModal('signup')}
                      className="text-xs font-semibold text-blue-600 dark:text-blue-400 hover:underline"
                    >
                      Create Matore Account (@mtail.com / @mtail.con) →
                    </button>
                    <a
                      href={`https://console.firebase.google.com/project/${firebaseConfig.projectId}/authentication/settings`}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="inline-flex items-center gap-1 text-xs font-medium text-zinc-600 dark:text-zinc-300 hover:text-blue-600 dark:hover:text-blue-400 hover:underline"
                    >
                      <span>Open Firebase Authorized Domains</span>
                      <ExternalLink className="w-3 h-3" />
                    </a>
                  </div>
                )}
              </div>
            )}

            <div className="flex flex-wrap items-center gap-2.5">
              {isLikelyExternalHost() ? (
                <>
                  <button
                    type="button"
                    onClick={() => onOpenAuthModal('signin')}
                    className="inline-flex items-center justify-center px-5 py-2.5 rounded-xl bg-blue-600 hover:bg-blue-700 text-white text-sm font-semibold transition-colors"
                  >
                    Sign in with Matore Account
                  </button>
                  <button
                    type="button"
                    onClick={() => onOpenAuthModal('signup')}
                    className="inline-flex items-center justify-center px-4 py-2.5 rounded-xl border border-zinc-200 dark:border-zinc-700 text-sm font-medium hover:bg-zinc-100 dark:hover:bg-zinc-800 transition-colors"
                  >
                    Create Account
                  </button>
                  <button
                    type="button"
                    disabled={authLoading}
                    onClick={() => void handleSignIn()}
                    className="inline-flex items-center justify-center px-4 py-2.5 rounded-xl border border-zinc-200 dark:border-zinc-700 text-xs font-medium text-zinc-600 dark:text-zinc-300 hover:bg-zinc-100 dark:hover:bg-zinc-800 transition-colors disabled:opacity-60"
                  >
                    {authLoading ? 'Signing in...' : 'Google Sign-In'}
                  </button>
                </>
              ) : (
                <>
                  <button
                    type="button"
                    disabled={authLoading}
                    onClick={() => void handleSignIn()}
                    className="inline-flex items-center justify-center gap-2.5 px-5 py-2.5 rounded-xl bg-blue-600 hover:bg-blue-700 text-white text-sm font-semibold transition-colors disabled:opacity-60"
                  >
                    <span>{authLoading ? 'Signing in...' : 'Sign in with Google'}</span>
                  </button>

                  <button
                    type="button"
                    onClick={() => onOpenAuthModal('signin')}
                    className="inline-flex items-center justify-center px-4 py-2.5 rounded-xl border border-zinc-200 dark:border-zinc-700 text-sm font-medium hover:bg-zinc-100 dark:hover:bg-zinc-800 transition-colors"
                  >
                    Matore Account
                  </button>

                  <button
                    type="button"
                    onClick={() => onOpenAuthModal('signup')}
                    className="inline-flex items-center justify-center px-4 py-2.5 rounded-xl border border-zinc-200 dark:border-zinc-700 text-sm font-medium hover:bg-zinc-100 dark:hover:bg-zinc-800 transition-colors"
                  >
                    Create Account
                  </button>
                </>
              )}
            </div>
          </div>
        ) : fileManagerSite ? (
          <SiteFileManager
            site={fileManagerSite}
            googleUser={user}
            matoreToken={matoreToken}
            onBack={() => setFileManagerSite(null)}
          />
        ) : (
          <>
            {/* Two-Column Builder + Live Result Preview */}
            <div className="grid grid-cols-1 lg:grid-cols-12 gap-8 items-start">
              {/* Form Column */}
              <form
                onSubmit={(e) => void handleSubmitSite(e)}
                className="lg:col-span-7 border border-zinc-200 dark:border-zinc-800 rounded-2xl p-5 sm:p-6 space-y-5 bg-white dark:bg-[#13161C]"
              >
                <div className="flex items-center justify-between gap-2">
                  <h2 className="font-display text-lg font-semibold">
                    {editingSite ? 'Edit Registered Site' : 'Register a Domain or Subdomain'}
                  </h2>
                  {editingSite && (
                    <button
                      type="button"
                      onClick={resetForm}
                      className="text-xs font-medium text-zinc-500 hover:text-zinc-900 dark:hover:text-zinc-100 underline underline-offset-2"
                    >
                      Cancel Edit
                    </button>
                  )}
                </div>

                <div className="space-y-1.5">
                  <div className="flex items-center justify-between">
                    <label
                      htmlFor="site-url"
                      className="text-sm font-medium text-zinc-800 dark:text-zinc-200"
                    >
                      Website URL or Domain
                    </label>
                    {domainClassification && (
                      <span className="text-xs text-blue-600 dark:text-blue-400 font-medium">
                        {domainClassification}
                      </span>
                    )}
                  </div>
                  <input
                    id="site-url"
                    type="text"
                    required
                    value={urlInput}
                    onChange={(e) => setUrlInput(e.target.value)}
                    placeholder="e.g. mybrand.con, blog.mybrand.con, app.kesug.com"
                    className="w-full h-11 px-3.5 rounded-xl border border-zinc-200 dark:border-zinc-700 bg-white dark:bg-[#0B0D11] text-sm font-mono text-zinc-900 dark:text-zinc-100 placeholder:text-zinc-400 focus:outline-none focus:ring-2 focus:ring-blue-500/40 focus:border-blue-500"
                  />
                </div>

                <div className="space-y-1.5">
                  <div className="flex items-center justify-between">
                    <label
                      htmlFor="site-display-name"
                      className="text-sm font-medium text-zinc-800 dark:text-zinc-200"
                    >
                      Custom Display Name
                    </label>
                    <span className="text-xs text-zinc-400 tabular-nums">
                      {displayName.length}/{BLUEPRINT_LIMITS.DISPLAY_NAME_MAX}
                    </span>
                  </div>
                  <input
                    id="site-display-name"
                    type="text"
                    required
                    maxLength={BLUEPRINT_LIMITS.DISPLAY_NAME_MAX}
                    value={displayName}
                    onChange={(e) => setDisplayName(e.target.value)}
                    placeholder="Exact clickable heading shown in Matore Search"
                    className="w-full h-11 px-3.5 rounded-xl border border-zinc-200 dark:border-zinc-700 bg-white dark:bg-[#0B0D11] text-sm text-zinc-900 dark:text-zinc-100 placeholder:text-zinc-400 focus:outline-none focus:ring-2 focus:ring-blue-500/40 focus:border-blue-500"
                  />
                </div>

                <div className="space-y-1.5">
                  <div className="flex items-center justify-between">
                    <label
                      htmlFor="site-description"
                      className="text-sm font-medium text-zinc-800 dark:text-zinc-200"
                    >
                      Clean Snippet / Description
                    </label>
                    <span className="text-xs text-zinc-400 tabular-nums">
                      {description.length}/{BLUEPRINT_LIMITS.DESCRIPTION_MAX}
                    </span>
                  </div>
                  <textarea
                    id="site-description"
                    required
                    rows={3}
                    maxLength={BLUEPRINT_LIMITS.DESCRIPTION_MAX}
                    value={description}
                    onChange={(e) => setDescription(e.target.value)}
                    placeholder="Brief, factual description of what visitors will find on this website."
                    className="w-full p-3.5 rounded-xl border border-zinc-200 dark:border-zinc-700 bg-white dark:bg-[#0B0D11] text-sm text-zinc-900 dark:text-zinc-100 placeholder:text-zinc-400 focus:outline-none focus:ring-2 focus:ring-blue-500/40 focus:border-blue-500 resize-none"
                  />
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                  <div className="space-y-1.5">
                    <label
                      htmlFor="site-keywords"
                      className="text-sm font-medium text-zinc-800 dark:text-zinc-200 block"
                    >
                      Keywords / Tags (comma-separated)
                    </label>
                    <input
                      id="site-keywords"
                      type="text"
                      value={keywordsInput}
                      onChange={(e) => setKeywordsInput(e.target.value)}
                      placeholder="design, portfolio, cloud, docs"
                      className="w-full h-11 px-3.5 rounded-xl border border-zinc-200 dark:border-zinc-700 bg-white dark:bg-[#0B0D11] text-sm text-zinc-900 dark:text-zinc-100 placeholder:text-zinc-400 focus:outline-none focus:ring-2 focus:ring-blue-500/40 focus:border-blue-500"
                    />
                  </div>

                  <div className="space-y-1.5">
                    <label
                      htmlFor="site-visibility"
                      className="text-sm font-medium text-zinc-800 dark:text-zinc-200 block"
                    >
                      Search Visibility
                    </label>
                    <select
                      id="site-visibility"
                      value={visibility}
                      onChange={(e) =>
                        setVisibility(
                          e.target.value === 'private' ? 'private' : 'public'
                        )
                      }
                      className="w-full h-11 px-3.5 rounded-xl border border-zinc-200 dark:border-zinc-700 bg-white dark:bg-[#0B0D11] text-sm text-zinc-900 dark:text-zinc-100 focus:outline-none focus:ring-2 focus:ring-blue-500/40 focus:border-blue-500"
                    >
                      <option value="public">Public (Indexed in Search)</option>
                      <option value="private">Private Draft</option>
                    </select>
                  </div>
                </div>

                <div className="space-y-1.5">
                  <label
                    htmlFor="site-target-url"
                    className="text-sm font-medium text-zinc-800 dark:text-zinc-200 block"
                  >
                    Live Destination / Mirror URL (Optional for .con sites)
                  </label>
                  <input
                    id="site-target-url"
                    type="text"
                    value={targetUrlInput}
                    onChange={(e) => setTargetUrlInput(e.target.value)}
                    placeholder="https://mybrand.42web.io (leave blank to use Matore .con viewer)"
                    className="w-full h-11 px-3.5 rounded-xl border border-zinc-200 dark:border-zinc-700 bg-white dark:bg-[#0B0D11] text-sm font-mono text-zinc-900 dark:text-zinc-100 placeholder:text-zinc-400 focus:outline-none focus:ring-2 focus:ring-blue-500/40 focus:border-blue-500"
                  />
                </div>

                {formError && (
                  <div
                    role="alert"
                    className="text-sm text-red-600 dark:text-red-400 bg-red-50 dark:bg-red-950/30 border border-red-200 dark:border-red-900/50 rounded-xl px-3.5 py-2.5"
                  >
                    {formError}
                  </div>
                )}

                {formSuccess && (
                  <div
                    role="status"
                    className="flex flex-wrap items-center justify-between gap-2 text-sm text-emerald-700 dark:text-emerald-400 bg-emerald-50 dark:bg-emerald-950/30 border border-emerald-200 dark:border-emerald-900/50 rounded-xl px-3.5 py-2.5"
                  >
                    <span className="flex items-center gap-2">
                      <Check className="w-4 h-4 shrink-0" />
                      <span>{formSuccess}</span>
                    </span>
                    {lastSavedSite && (
                      <button
                        type="button"
                        onClick={() => setFileManagerSite(lastSavedSite)}
                        className="inline-flex items-center gap-1.5 px-3 py-1 rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-semibold shrink-0"
                      >
                        <FolderOpen className="w-3.5 h-3.5" />
                        <span>Open File Manager (6 MB)</span>
                      </button>
                    )}
                  </div>
                )}

                <div className="pt-1 flex items-center gap-3">
                  <button
                    type="submit"
                    disabled={saving}
                    className="inline-flex items-center gap-2 px-5 py-2.5 rounded-xl bg-blue-600 hover:bg-blue-700 text-white text-sm font-semibold transition-colors disabled:opacity-60 whitespace-nowrap shrink-0"
                  >
                    <Plus className="w-4 h-4" />
                    <span>
                      {saving
                        ? 'Saving...'
                        : editingSite
                        ? 'Update Site'
                        : 'Publish to Matore Index'}
                    </span>
                  </button>
                </div>
              </form>

              {/* Live Search Preview Column */}
              <div className="lg:col-span-5 space-y-4">
                <div className="border border-zinc-200 dark:border-zinc-800 rounded-2xl p-5 sm:p-6 bg-zinc-50/40 dark:bg-[#13161C]">
                  <div className="pb-3 mb-2 border-b border-zinc-200/80 dark:border-zinc-800 flex items-center justify-between">
                    <h3 className="font-display text-sm font-semibold text-zinc-900 dark:text-zinc-100">
                      Live Search Result Preview
                    </h3>
                    <span className="text-xs text-zinc-500 dark:text-zinc-400">
                      Unified style
                    </span>
                  </div>

                  <SearchResultItem result={previewResult} />

                  <p className="text-xs text-zinc-500 dark:text-zinc-400 pt-3 mt-2 border-t border-zinc-200/80 dark:border-zinc-800 leading-relaxed">
                    Your .con domain, root domain, or subdomain blends directly alongside web results with identical typography and spacing.
                  </p>
                </div>
              </div>
            </div>

            {/* Registered Sites List */}
            <div className="space-y-4">
              <div className="flex items-center justify-between">
                <h2 className="font-display text-lg font-semibold">
                  Your Registered Sites ({sites.length})
                </h2>
              </div>

              {loadingSites ? (
                <div className="border border-zinc-200 dark:border-zinc-800 rounded-2xl p-6 text-sm text-zinc-500 dark:text-zinc-400">
                  Loading your domains from Firestore...
                </div>
              ) : sites.length === 0 ? (
                <div className="border border-zinc-200 dark:border-zinc-800 rounded-2xl p-8 text-center space-y-2">
                  <p className="text-sm font-medium text-zinc-800 dark:text-zinc-200">
                    No custom sites registered yet
                  </p>
                  <p className="text-sm text-zinc-500 dark:text-zinc-400">
                    Use the form above to add a .con domain, root domain, or subdomain to Matore Search.
                  </p>
                </div>
              ) : (
                <div className="border border-zinc-200 dark:border-zinc-800 rounded-2xl divide-y divide-zinc-200 dark:divide-zinc-800 overflow-hidden bg-white dark:bg-[#13161C]">
                  {sites.map((site) => (
                    <div
                      key={site.id}
                      className="p-4 sm:p-5 flex flex-col sm:flex-row sm:items-center justify-between gap-4 hover:bg-zinc-50/60 dark:hover:bg-zinc-800/30 transition-colors"
                    >
                      <div className="min-w-0 space-y-1">
                        <div className="flex items-center gap-2 text-xs text-zinc-500 dark:text-zinc-400">
                          <span className="font-mono text-zinc-700 dark:text-zinc-300 truncate">
                            {site.normalizedDomain}
                          </span>
                          <span aria-hidden="true">·</span>
                          <span>
                            {site.isConDomain ? '.con Domain' : 'Standard Web'}
                          </span>
                          {site.isSubdomain && (
                            <>
                              <span aria-hidden="true">·</span>
                              <span>Subdomain</span>
                            </>
                          )}
                          <span aria-hidden="true">·</span>
                          <span>
                            {site.visibility === 'public' ? 'Public' : 'Private'}
                          </span>
                        </div>
                        <div className="font-medium text-[15px] text-zinc-900 dark:text-zinc-100 truncate">
                          {site.displayName}
                        </div>
                        <div className="text-sm text-zinc-600 dark:text-zinc-400 line-clamp-1">
                          {site.description}
                        </div>
                      </div>

                      <div className="flex flex-wrap items-center gap-2 shrink-0">
                        <button
                          type="button"
                          onClick={() => setFileManagerSite(site)}
                          className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold rounded-lg bg-blue-50 dark:bg-blue-950/40 text-blue-700 dark:text-blue-300 border border-blue-200 dark:border-blue-900/60 hover:bg-blue-100 dark:hover:bg-blue-950/60 transition-colors whitespace-nowrap"
                        >
                          <FolderOpen className="w-3.5 h-3.5" />
                          <span>Files (6 MB)</span>
                        </button>

                        <button
                          type="button"
                          onClick={() => onTestSearch(site.normalizedDomain)}
                          className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded-lg border border-zinc-200 dark:border-zinc-700 hover:bg-zinc-100 dark:hover:bg-zinc-800 transition-colors whitespace-nowrap"
                        >
                          <Search className="w-3.5 h-3.5" />
                          <span>Test</span>
                        </button>

                        <button
                          type="button"
                          onClick={() => handleEditSite(site)}
                          className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded-lg border border-zinc-200 dark:border-zinc-700 hover:bg-zinc-100 dark:hover:bg-zinc-800 transition-colors whitespace-nowrap"
                        >
                          <Edit3 className="w-3.5 h-3.5" />
                          <span>Edit</span>
                        </button>

                        {confirmDeleteId === site.id ? (
                          <div className="flex items-center gap-1.5">
                            <button
                              type="button"
                              disabled={deletingId === site.id}
                              onClick={() => void handleDeleteSite(site)}
                              className="px-3 py-1.5 text-xs font-medium rounded-lg bg-red-600 hover:bg-red-700 text-white transition-colors whitespace-nowrap"
                            >
                              {deletingId === site.id ? 'Deleting...' : 'Confirm'}
                            </button>
                            <button
                              type="button"
                              onClick={() => setConfirmDeleteId(null)}
                              className="px-2.5 py-1.5 text-xs font-medium rounded-lg text-zinc-500 hover:text-zinc-900 dark:hover:text-zinc-100"
                            >
                              Cancel
                            </button>
                          </div>
                        ) : (
                          <button
                            type="button"
                            onClick={() => setConfirmDeleteId(site.id)}
                            aria-label={`Delete ${site.normalizedDomain}`}
                            className="inline-flex items-center justify-center w-8 h-8 rounded-lg text-zinc-400 hover:text-red-600 dark:hover:text-red-400 hover:bg-red-50 dark:hover:bg-red-950/30 transition-colors"
                          >
                            <Trash2 className="w-4 h-4" />
                          </button>
                        )}
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </div>
          </>
        )}
      </div>
    </div>
  );
};
