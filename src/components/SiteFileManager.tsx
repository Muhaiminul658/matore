import React, { useCallback, useEffect, useState } from 'react';
import {
  ArrowLeft,
  Code2,
  ExternalLink,
  Eye,
  FileCode,
  FileImage,
  FolderOpen,
  HardDrive,
  Plus,
  Save,
  Sparkles,
  Trash2,
  Upload,
} from 'lucide-react';
import type { User } from 'firebase/auth';
import type { IndexedSiteRecord } from '../data/starterSites';
import { edgeEngine } from '../services/edgeEngine';
import {
  deleteHostedBundleFromFirestore,
  fetchHostedBundleFromFirestore,
  syncHostedBundleToFirestore,
} from '../services/hostedSitesSync';

interface SiteFileItem {
  id: string;
  ownerId: string;
  domain: string;
  path: string;
  mimeType: string;
  sizeBytes: number;
  updatedAtMs: number;
  isTextEditable: boolean;
}

interface SiteFileManagerProps {
  site: IndexedSiteRecord;
  googleUser: User | null;
  matoreToken: string | null;
  onBack: () => void;
}

const MAX_BYTES = 6 * 1024 * 1024; // 6 MB per user

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

async function safeJson<T>(res: Response): Promise<T> {
  try {
    return (await res.json()) as T;
  } catch {
    return {} as T;
  }
}

function arrayBufferToBase64(buffer: ArrayBuffer): string {
  const bytes = new Uint8Array(buffer);
  let binary = '';
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunk));
  }
  return btoa(binary);
}

function sanitizeUploadFileName(rawName: string): string {
  const trimmed = rawName.trim();
  const dotIdx = trimmed.lastIndexOf('.');
  const rawStem = dotIdx > 0 ? trimmed.slice(0, dotIdx) : trimmed;
  const rawExt = dotIdx > 0 ? trimmed.slice(dotIdx) : '.html';
  const cleanStem =
    rawStem
      .replace(/\s+/g, '-')
      .replace(/[^a-zA-Z0-9_-]/g, '-')
      .replace(/-+/g, '-')
      .replace(/^-+|-+$/g, '') || 'index';
  const cleanExt =
    rawExt
      .toLowerCase()
      .replace(/[^a-z0-9.]/g, '') || '.html';
  return `${cleanStem}${cleanExt.startsWith('.') ? cleanExt : `.${cleanExt}`}`;
}

export const SiteFileManager: React.FC<SiteFileManagerProps> = ({
  site,
  googleUser,
  matoreToken,
  onBack,
}) => {
  const [bearerToken, setBearerToken] = useState<string | null>(matoreToken);
  const [files, setFiles] = useState<SiteFileItem[]>([]);
  const [usedBytes, setUsedBytes] = useState(0);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [status, setStatus] = useState<string | null>(null);

  const [newFilePath, setNewFilePath] = useState('');
  const [creatingStarter, setCreatingStarter] = useState(false);
  const [uploading, setUploading] = useState(false);

  const [selectedFile, setSelectedFile] = useState<SiteFileItem | null>(null);
  const [editorContent, setEditorContent] = useState('');
  const [loadingEditor, setLoadingEditor] = useState(false);
  const [savingFile, setSavingFile] = useState(false);

  const [previewOpen, setPreviewOpen] = useState(false);
  const [previewNonce, setPreviewNonce] = useState(Date.now());
  const [privatePreviewHtml, setPrivatePreviewHtml] = useState<string | null>(null);

  const syncDeviceBundle = useCallback(
    async (
      tokenOverride?: string | null,
      filesOverride?: SiteFileItem[]
    ) => {
      const activeAuthToken = tokenOverride ?? bearerToken;
      const activeFiles = filesOverride ?? files;
      const hasHtml = activeFiles.some((f) => /\.html?$/i.test(f.path));

      if (!hasHtml) {
        if (googleUser && site.ownerId === googleUser.uid) {
          await deleteHostedBundleFromFirestore(googleUser, site.normalizedDomain);
        }
        return;
      }

      try {
        if (activeAuthToken) {
          const res = await fetch(
            `/api/site-files/${encodeURIComponent(
              site.normalizedDomain
            )}/preview-bundle`,
            { headers: { Authorization: `Bearer ${activeAuthToken}` } }
          );
          if (res.ok) {
            const data = await safeJson<{
              entryHtml?: string;
              updatedAtMs?: number;
            }>(res);
            if (data.entryHtml) {
              if (site.visibility === 'private') {
                setPrivatePreviewHtml(data.entryHtml);
              } else {
                await edgeEngine.cacheHostedSiteBundle(site.normalizedDomain, {
                  entryHtml: data.entryHtml,
                  updatedAtMs: data.updatedAtMs || Date.now(),
                });
              }

              if (googleUser && site.ownerId === googleUser.uid) {
                const entryFile =
                  activeFiles.find(
                    (f) => f.path.toLowerCase() === 'index.html'
                  ) ||
                  activeFiles.find(
                    (f) => f.path.toLowerCase() === 'index.htm'
                  ) ||
                  activeFiles.find((f) => /\.html?$/i.test(f.path));
                await syncHostedBundleToFirestore(googleUser, {
                  normalizedDomain: site.normalizedDomain,
                  entryPath: entryFile?.path || 'index.html',
                  entryHtml: data.entryHtml,
                  filesCount: activeFiles.length || 1,
                  visibility: site.visibility,
                });
              }
              return;
            }
          }
        }

        const res = await fetch(
          `/api/hosted-bundle/${encodeURIComponent(site.normalizedDomain)}`
        );
        if (res.ok) {
          const data = await safeJson<{
            entryHtml?: string;
            hasCustomFiles?: boolean;
            updatedAtMs?: number;
          }>(res);
          if (data.entryHtml && data.hasCustomFiles !== false) {
            await edgeEngine.cacheHostedSiteBundle(site.normalizedDomain, {
              entryHtml: data.entryHtml,
              updatedAtMs: data.updatedAtMs || Date.now(),
            });
          }
        }
      } catch {
        // Non-fatal
      }
    },
    [site.normalizedDomain, site.visibility, site.ownerId, bearerToken, files, googleUser]
  );

  // Resolve server Bearer token (matching site owner: Google webmaster vs Matore account) & claim domain ownership
  useEffect(() => {
    let cancelled = false;
    setSelectedFile(null);
    setEditorContent('');
    setPreviewOpen(false);
    setPrivatePreviewHtml(null);

    const initSessionAndLoad = async () => {
      setLoading(true);
      setError(null);
      try {
        const useGoogleOwner = Boolean(googleUser && site.ownerId === googleUser.uid);
        let activeToken: string | null = useGoogleOwner ? null : matoreToken;

        if (useGoogleOwner && googleUser) {
          const fbIdToken = await googleUser.getIdToken();
          const bridgeRes = await fetch('/api/accounts/firebase-webmaster-session', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ firebaseIdToken: fbIdToken }),
          });
          const bridgeData = await safeJson<{
            token?: string;
            error?: string;
          }>(bridgeRes);
          if (!bridgeRes.ok || !bridgeData.token) {
            throw new Error(
              bridgeData.error || 'Unable to verify Google webmaster session.'
            );
          }
          activeToken = bridgeData.token;

          const claimRes = await fetch(
            `/api/site-files/${encodeURIComponent(site.normalizedDomain)}/claim`,
            {
              method: 'POST',
              headers: {
                Authorization: `Bearer ${activeToken}`,
                'Content-Type': 'application/json',
              },
              body: JSON.stringify({
                siteDocId: site.id,
                firebaseIdToken: fbIdToken,
                visibility: site.visibility,
              }),
            }
          );
          if (!claimRes.ok) {
            const claimErr = await safeJson<{ error?: string }>(claimRes);
            throw new Error(
              claimErr.error || 'Could not verify domain ownership for File Manager.'
            );
          }
        } else if (activeToken) {
          const claimRes = await fetch(
            `/api/site-files/${encodeURIComponent(site.normalizedDomain)}/claim`,
            {
              method: 'POST',
              headers: {
                Authorization: `Bearer ${activeToken}`,
                'Content-Type': 'application/json',
              },
              body: JSON.stringify({ visibility: site.visibility }),
            }
          );
          if (!claimRes.ok) {
            const claimErr = await safeJson<{ error?: string }>(claimRes);
            throw new Error(
              claimErr.error || 'Could not claim domain ownership for File Manager.'
            );
          }
        }

        if (!activeToken) {
          throw new Error('Sign in required to access File Manager.');
        }

        if (cancelled) return;
        setBearerToken(activeToken);

        const listRes = await fetch(
          `/api/site-files/${encodeURIComponent(site.normalizedDomain)}`,
          {
            headers: { Authorization: `Bearer ${activeToken}` },
          }
        );
        const listData = await safeJson<{
          files?: SiteFileItem[];
          usedBytes?: number;
          error?: string;
        }>(listRes);
        if (!listRes.ok) {
          throw new Error(listData.error || 'Could not load website files.');
        }
        if (cancelled) return;

        let loadedFiles = Array.isArray(listData.files) ? listData.files : [];
        let loadedUsed = typeof listData.usedBytes === 'number' ? listData.usedBytes : 0;

        // If server filesystem was reset (e.g. Render spin-down/deploy), restore saved HTML from Firestore or local device cache
        if (loadedFiles.length === 0) {
          const cloudBundle = useGoogleOwner
            ? await fetchHostedBundleFromFirestore(site.normalizedDomain)
            : null;
          const localBundle = !cloudBundle
            ? await edgeEngine.getCachedHostedSiteBundle(site.normalizedDomain)
            : null;
          const restoreHtml = cloudBundle?.entryHtml || localBundle?.entryHtml || '';
          const restorePath = cloudBundle?.entryPath || 'index.html';

          if (restoreHtml && !cancelled) {
            const restoreRes = await fetch(
              `/api/site-files/${encodeURIComponent(site.normalizedDomain)}`,
              {
                method: 'POST',
                headers: {
                  Authorization: `Bearer ${activeToken}`,
                  'Content-Type': 'application/json',
                },
                body: JSON.stringify({
                  path: restorePath,
                  textContent: restoreHtml,
                }),
              }
            );
            if (restoreRes.ok) {
              const afterListRes = await fetch(
                `/api/site-files/${encodeURIComponent(site.normalizedDomain)}`,
                { headers: { Authorization: `Bearer ${activeToken}` } }
              );
              if (afterListRes.ok) {
                const afterData = await safeJson<{
                  files?: SiteFileItem[];
                  usedBytes?: number;
                }>(afterListRes);
                if (Array.isArray(afterData.files)) {
                  loadedFiles = afterData.files;
                  loadedUsed =
                    typeof afterData.usedBytes === 'number'
                      ? afterData.usedBytes
                      : loadedUsed;
                  setStatus(
                    cloudBundle
                      ? `Restored ${restorePath} from cloud backup.`
                      : `Restored ${restorePath} from device backup.`
                  );
                  setTimeout(() => setStatus(null), 4000);
                }
              }
            }
          }
        } else {
          // Ensure pre-existing server-hosted files are synced to Firestore & device cache
          void syncDeviceBundle(activeToken, loadedFiles);
        }

        if (cancelled) return;
        setFiles(loadedFiles);
        setUsedBytes(loadedUsed);
      } catch (err) {
        if (!cancelled) {
          setError(
            err instanceof Error ? err.message : 'Unable to initialize File Manager.'
          );
        }
      } finally {
        if (!cancelled) setLoading(false);
      }
    };

    void initSessionAndLoad();
    return () => {
      cancelled = true;
    };
  }, [googleUser, matoreToken, site.id, site.ownerId, site.normalizedDomain, site.visibility]);

  const refreshFiles = useCallback(async () => {
    if (!bearerToken) return;
    const res = await fetch(
      `/api/site-files/${encodeURIComponent(site.normalizedDomain)}`,
      {
        headers: { Authorization: `Bearer ${bearerToken}` },
      }
    );
    const data = await safeJson<{
      files?: SiteFileItem[];
      usedBytes?: number;
      error?: string;
    }>(res);
    if (res.ok) {
      const nextFiles = Array.isArray(data.files) ? data.files : [];
      setFiles(nextFiles);
      setUsedBytes(typeof data.usedBytes === 'number' ? data.usedBytes : 0);
      await syncDeviceBundle(bearerToken, nextFiles);
    }
  }, [bearerToken, site.normalizedDomain, syncDeviceBundle]);

  const openFileInEditor = async (file: SiteFileItem) => {
    if (!bearerToken) return;
    setSelectedFile(file);
    setError(null);

    if (!file.isTextEditable) {
      setEditorContent('');
      return;
    }

    setLoadingEditor(true);
    try {
      const res = await fetch(
        `/api/site-files/${encodeURIComponent(
          site.normalizedDomain
        )}/content?path=${encodeURIComponent(file.path)}`,
        { headers: { Authorization: `Bearer ${bearerToken}` } }
      );
      const data = await safeJson<{ textContent?: string; error?: string }>(res);
      if (!res.ok) {
        setError(data.error || 'Unable to open file.');
        return;
      }
      setEditorContent(data.textContent || '');
    } finally {
      setLoadingEditor(false);
    }
  };

  const handleSaveEditor = async () => {
    if (!bearerToken || !selectedFile || !selectedFile.isTextEditable) return;
    setError(null);
    setSavingFile(true);
    try {
      const res = await fetch(
        `/api/site-files/${encodeURIComponent(site.normalizedDomain)}`,
        {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${bearerToken}`,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({
            path: selectedFile.path,
            textContent: editorContent,
          }),
        }
      );
      const data = await safeJson<{ error?: string; usedBytes?: number }>(res);
      if (!res.ok) {
        setError(data.error || 'Could not save file.');
        return;
      }
      setStatus(`Saved ${selectedFile.path}`);
      setTimeout(() => setStatus(null), 3000);
      setPreviewNonce(Date.now());
      await refreshFiles();
    } catch {
      setError('Network error saving file.');
    } finally {
      setSavingFile(false);
    }
  };

  const handleCreateStarter = async () => {
    if (!bearerToken) return;
    setError(null);
    setCreatingStarter(true);
    try {
      const res = await fetch(
        `/api/site-files/${encodeURIComponent(site.normalizedDomain)}/starter`,
        {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${bearerToken}`,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({
            siteTitle: site.displayName,
            siteSubtitle: site.description,
          }),
        }
      );
      const data = await safeJson<{
        files?: SiteFileItem[];
        usedBytes?: number;
        error?: string;
      }>(res);
      if (!res.ok) {
        setError(data.error || 'Could not generate starter files.');
        return;
      }
      const nextFiles = Array.isArray(data.files) ? data.files : [];
      setFiles(nextFiles);
      setUsedBytes(typeof data.usedBytes === 'number' ? data.usedBytes : 0);
      setPreviewNonce(Date.now());
      setStatus('Created starter index.html, styles.css, and logo.svg.');
      setTimeout(() => setStatus(null), 3500);
      await syncDeviceBundle(bearerToken, nextFiles);
      const idx = nextFiles.find((f) => f.path === 'index.html');
      if (idx) void openFileInEditor(idx);
    } finally {
      setCreatingStarter(false);
    }
  };

  const handleCreateNewFile = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!bearerToken) return;
    const clean = newFilePath.trim().replace(/^\/+/, '');
    if (!clean) return;
    setError(null);

    const ext = clean.split('.').pop()?.toLowerCase() || '';
    const defaultText =
      ext === 'html' || ext === 'htm'
        ? `<!doctype html>\n<html lang="en">\n<head>\n  <meta charset="UTF-8" />\n  <title>${site.displayName}</title>\n  <link rel="stylesheet" href="styles.css" />\n</head>\n<body>\n  <h1>${site.displayName}</h1>\n  <p>Edit ${clean} in Matore File Manager.</p>\n</body>\n</html>\n`
        : ext === 'svg'
        ? `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64" fill="none">\n  <circle cx="32" cy="32" r="28" fill="#2563EB"/>\n</svg>\n`
        : ext === 'css'
        ? `body {\n  font-family: system-ui, sans-serif;\n  margin: 0;\n  padding: 2rem;\n}\n`
        : '';

    try {
      const res = await fetch(
        `/api/site-files/${encodeURIComponent(site.normalizedDomain)}`,
        {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${bearerToken}`,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({
            path: clean,
            textContent: defaultText,
          }),
        }
      );
      const data = await safeJson<{ file?: SiteFileItem; error?: string }>(res);
      if (!res.ok || !data.file) {
        setError(data.error || 'Could not create file.');
        return;
      }
      setNewFilePath('');
      await refreshFiles();
      void openFileInEditor({ ...data.file, isTextEditable: true });
    } catch {
      setError('Network error creating file.');
    }
  };

  const handleUploadFiles = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const fileList = e.target.files;
    if (!fileList || fileList.length === 0 || !bearerToken) return;
    setError(null);
    setUploading(true);

    try {
      let runningUsed = usedBytes;
      for (const file of Array.from(fileList)) {
        if (runningUsed + file.size > MAX_BYTES) {
          setError(
            `Cannot upload ${file.name}: exceeds the 6 MB per-user storage limit.`
          );
          break;
        }
        const safeUploadName = sanitizeUploadFileName(file.name);
        const buf = await file.arrayBuffer();
        const b64 = arrayBufferToBase64(buf);
        const res = await fetch(
          `/api/site-files/${encodeURIComponent(site.normalizedDomain)}`,
          {
            method: 'POST',
            headers: {
              Authorization: `Bearer ${bearerToken}`,
              'Content-Type': 'application/json',
            },
            body: JSON.stringify({
              path: safeUploadName,
              contentBase64: b64,
            }),
          }
        );
        const data = await safeJson<{ usedBytes?: number; error?: string }>(res);
        if (!res.ok) {
          setError(data.error || `Failed uploading ${file.name}.`);
          break;
        }
        if (typeof data.usedBytes === 'number') {
          runningUsed = data.usedBytes;
        }
      }
      setPreviewNonce(Date.now());
      await refreshFiles();
    } catch {
      setError('Upload failed due to a network or file error.');
    } finally {
      setUploading(false);
      e.target.value = '';
    }
  };

  const handleDeleteFile = async (file: SiteFileItem) => {
    if (!bearerToken) return;
    setError(null);
    try {
      const res = await fetch(
        `/api/site-files/${encodeURIComponent(
          site.normalizedDomain
        )}?path=${encodeURIComponent(file.path)}`,
        {
          method: 'DELETE',
          headers: { Authorization: `Bearer ${bearerToken}` },
        }
      );
      if (!res.ok) {
        setError(`Could not delete ${file.path}`);
        return;
      }
      if (selectedFile?.path === file.path) {
        setSelectedFile(null);
        setEditorContent('');
      }
      setPreviewNonce(Date.now());
      await refreshFiles();
    } catch {
      setError(`Network error deleting ${file.path}`);
    }
  };

  const usedPercent = Math.min(100, Math.round((usedBytes / MAX_BYTES) * 100));
  const hasIndexHtml = files.some((f) => /\.html?$/i.test(f.path));

  return (
    <div className="space-y-6">
      {/* Header + 6MB Quota Bar */}
      <div className="border border-zinc-200 dark:border-zinc-800 rounded-2xl p-5 bg-white dark:bg-[#13161C] space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-4">
          <div className="space-y-1">
            <button
              type="button"
              onClick={onBack}
              className="inline-flex items-center gap-1.5 text-xs font-medium text-zinc-500 hover:text-zinc-900 dark:text-zinc-400 dark:hover:text-zinc-100"
            >
              <ArrowLeft className="w-3.5 h-3.5" />
              <span>Back to Registered Sites</span>
            </button>
            <div className="flex items-center gap-2.5">
              <FolderOpen className="w-5 h-5 text-blue-600 dark:text-blue-400" />
              <h2 className="font-display text-xl font-bold">
                File Manager ·{' '}
                <span className="font-mono text-blue-600 dark:text-blue-400">
                  {site.normalizedDomain}
                </span>
              </h2>
            </div>
            <p className="text-xs text-zinc-500 dark:text-zinc-400">
              Build your website using HTML, CSS, SVG, JS, and lightweight images (up to 6 MB per user across your domains).
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2.5">
            {site.visibility === 'public' && (site.isConDomain || hasIndexHtml) && (
              <a
                href={`/hosted/${encodeURIComponent(site.normalizedDomain)}/`}
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl border border-zinc-200 dark:border-zinc-700 text-xs font-semibold hover:bg-zinc-100 dark:hover:bg-zinc-800"
              >
                <ExternalLink className="w-3.5 h-3.5" />
                <span>Open Live Site</span>
              </a>
            )}

            {hasIndexHtml && (
              <button
                type="button"
                onClick={() => {
                  const nextOpen = !previewOpen;
                  setPreviewNonce(Date.now());
                  setPreviewOpen(nextOpen);
                  if (nextOpen) {
                    void syncDeviceBundle();
                  }
                }}
                className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl border border-zinc-200 dark:border-zinc-700 text-xs font-semibold hover:bg-zinc-100 dark:hover:bg-zinc-800"
              >
                <Eye className="w-3.5 h-3.5" />
                <span>{previewOpen ? 'Hide Preview' : 'Preview Live Site'}</span>
              </button>
            )}

            <button
              type="button"
              disabled={creatingStarter}
              onClick={() => void handleCreateStarter()}
              className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-blue-600 hover:bg-blue-700 text-white text-xs font-semibold disabled:opacity-60"
            >
              <Sparkles className="w-3.5 h-3.5" />
              <span>
                {creatingStarter ? 'Generating...' : 'Starter HTML + CSS + SVG'}
              </span>
            </button>
          </div>
        </div>

        {/* Storage Quota Bar */}
        <div className="pt-2 border-t border-zinc-100 dark:border-zinc-800 space-y-1.5">
          <div className="flex items-center justify-between text-xs">
            <span className="inline-flex items-center gap-1.5 font-medium text-zinc-700 dark:text-zinc-300">
              <HardDrive className="w-3.5 h-3.5 text-zinc-400" />
              <span>User Storage Quota</span>
            </span>
            <span className="font-mono tabular-nums text-zinc-600 dark:text-zinc-400">
              {formatBytes(usedBytes)} / 6.00 MB ({usedPercent}%)
            </span>
          </div>
          <div className="h-2 w-full rounded-full bg-zinc-100 dark:bg-zinc-800 overflow-hidden">
            <div
              className={`h-full rounded-full transition-all duration-300 ${
                usedPercent > 90
                  ? 'bg-red-500'
                  : usedPercent > 70
                  ? 'bg-amber-500'
                  : 'bg-blue-600'
              }`}
              style={{ width: `${Math.max(usedBytes > 0 ? 2 : 0, usedPercent)}%` }}
            />
          </div>
        </div>
      </div>

      {error && (
        <div
          role="alert"
          className="text-sm text-red-600 dark:text-red-400 bg-red-50 dark:bg-red-950/30 border border-red-200 dark:border-red-900/50 rounded-xl px-4 py-3"
        >
          {error}
        </div>
      )}

      {status && (
        <div
          role="status"
          className="text-sm text-emerald-700 dark:text-emerald-400 bg-emerald-50 dark:bg-emerald-950/30 border border-emerald-200 dark:border-emerald-900/50 rounded-xl px-4 py-3"
        >
          {status}
        </div>
      )}

      {/* Sandboxed Live Preview */}
      {previewOpen && hasIndexHtml && (
        <div className="border border-zinc-200 dark:border-zinc-800 rounded-2xl overflow-hidden bg-white dark:bg-[#13161C]">
          <div className="px-4 py-2.5 bg-zinc-50 dark:bg-zinc-900/60 border-b border-zinc-200 dark:border-zinc-800 flex items-center justify-between text-xs">
            <span className="font-mono text-zinc-600 dark:text-zinc-300">
              Live Preview · {site.normalizedDomain}
            </span>
            <span className="text-zinc-400">
              {site.visibility === 'private'
                ? 'Private draft sandbox'
                : 'Sandboxed same-tab view'}
            </span>
          </div>
          {site.visibility === 'private' ? (
            privatePreviewHtml ? (
              <iframe
                key={previewNonce}
                title={`Preview of ${site.normalizedDomain}`}
                srcDoc={privatePreviewHtml}
                sandbox="allow-scripts allow-forms allow-popups allow-popups-to-escape-sandbox"
                className="w-full h-[420px] bg-white border-0"
              />
            ) : (
              <div className="w-full h-[420px] flex items-center justify-center text-xs text-zinc-500">
                Loading private sandbox preview...
              </div>
            )
          ) : (
            <iframe
              key={previewNonce}
              title={`Preview of ${site.normalizedDomain}`}
              src={`/hosted/${encodeURIComponent(site.normalizedDomain)}/?v=${previewNonce}`}
              sandbox="allow-scripts allow-forms allow-popups allow-popups-to-escape-sandbox"
              className="w-full h-[420px] bg-white border-0"
            />
          )}
        </div>
      )}

      {/* Split File List + Code/SVG Editor */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
        {/* Left: Files & Upload */}
        <div className="lg:col-span-5 border border-zinc-200 dark:border-zinc-800 rounded-2xl bg-white dark:bg-[#13161C] overflow-hidden">
          <div className="p-4 border-b border-zinc-100 dark:border-zinc-800 space-y-3">
            <form onSubmit={(e) => void handleCreateNewFile(e)} className="flex gap-2">
              <input
                type="text"
                value={newFilePath}
                onChange={(e) => setNewFilePath(e.target.value)}
                placeholder="e.g. index.html, styles.css, logo.svg"
                className="flex-1 h-9 px-3 rounded-lg border border-zinc-200 dark:border-zinc-700 bg-white dark:bg-[#0B0D11] text-xs font-mono focus:outline-none focus:ring-2 focus:ring-blue-500/40"
              />
              <button
                type="submit"
                className="inline-flex items-center gap-1 px-3 h-9 rounded-lg bg-zinc-900 dark:bg-zinc-100 text-white dark:text-zinc-900 text-xs font-semibold shrink-0"
              >
                <Plus className="w-3.5 h-3.5" />
                <span>Add</span>
              </button>
            </form>

            <label className="flex items-center justify-center gap-2 w-full py-2 px-3 rounded-lg border border-dashed border-zinc-300 dark:border-zinc-700 text-xs font-medium text-zinc-600 dark:text-zinc-300 hover:bg-zinc-50 dark:hover:bg-zinc-800/40 cursor-pointer transition-colors">
              <Upload className="w-3.5 h-3.5" />
              <span>
                {uploading
                  ? 'Uploading...'
                  : 'Upload HTML, CSS, SVG, JS or Images'}
              </span>
              <input
                type="file"
                multiple
                disabled={uploading}
                accept=".html,.htm,.css,.js,.svg,.json,.txt,.md,.png,.jpg,.jpeg,.webp,.gif,.ico"
                onChange={(e) => void handleUploadFiles(e)}
                className="hidden"
              />
            </label>
          </div>

          {loading ? (
            <div className="p-6 text-xs text-zinc-500">Loading files...</div>
          ) : files.length === 0 ? (
            <div className="p-6 text-center space-y-2">
              <p className="text-xs font-medium text-zinc-700 dark:text-zinc-300">
                No files hosted yet for {site.normalizedDomain}
              </p>
              <p className="text-xs text-zinc-500 dark:text-zinc-400">
                Click &ldquo;Starter HTML + CSS + SVG&rdquo; above or add your own files.
              </p>
            </div>
          ) : (
            <div className="divide-y divide-zinc-100 dark:divide-zinc-800/80 max-h-[420px] overflow-y-auto">
              {files.map((file) => {
                const active = selectedFile?.path === file.path;
                return (
                  <div
                    key={file.id}
                    onClick={() => void openFileInEditor(file)}
                    className={`flex items-center justify-between gap-3 px-4 py-2.5 cursor-pointer transition-colors ${
                      active
                        ? 'bg-blue-50 dark:bg-blue-950/35'
                        : 'hover:bg-zinc-50 dark:hover:bg-zinc-800/40'
                    }`}
                  >
                    <div className="flex items-center gap-2.5 min-w-0">
                      {file.isTextEditable ? (
                        <FileCode className="w-4 h-4 text-blue-600 dark:text-blue-400 shrink-0" />
                      ) : (
                        <FileImage className="w-4 h-4 text-emerald-600 dark:text-emerald-400 shrink-0" />
                      )}
                      <div className="min-w-0">
                        <div className="text-xs font-mono font-medium text-zinc-900 dark:text-zinc-100 truncate">
                          {file.path}
                        </div>
                        <div className="text-[11px] text-zinc-500 tabular-nums">
                          {formatBytes(file.sizeBytes)}
                        </div>
                      </div>
                    </div>

                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation();
                        void handleDeleteFile(file);
                      }}
                      aria-label={`Delete ${file.path}`}
                      className="w-7 h-7 rounded-md flex items-center justify-center text-zinc-400 hover:text-red-600 hover:bg-red-50 dark:hover:bg-red-950/30 shrink-0"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                    </button>
                  </div>
                );
              })}
            </div>
          )}
        </div>

        {/* Right: Code / SVG Editor */}
        <div className="lg:col-span-7 border border-zinc-200 dark:border-zinc-800 rounded-2xl bg-white dark:bg-[#13161C] overflow-hidden flex flex-col min-h-[420px]">
          {selectedFile ? (
            <>
              <div className="px-4 py-3 border-b border-zinc-100 dark:border-zinc-800 flex items-center justify-between gap-3">
                <div className="flex items-center gap-2 min-w-0">
                  <Code2 className="w-4 h-4 text-zinc-500 shrink-0" />
                  <span className="text-xs font-mono font-semibold truncate">
                    {selectedFile.path}
                  </span>
                </div>

                {selectedFile.isTextEditable && (
                  <button
                    type="button"
                    disabled={savingFile}
                    onClick={() => void handleSaveEditor()}
                    className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-lg bg-blue-600 hover:bg-blue-700 text-white text-xs font-semibold disabled:opacity-60"
                  >
                    <Save className="w-3.5 h-3.5" />
                    <span>{savingFile ? 'Saving...' : 'Save File'}</span>
                  </button>
                )}
              </div>

              {loadingEditor ? (
                <div className="p-6 text-xs text-zinc-500">Loading editor...</div>
              ) : selectedFile.isTextEditable ? (
                <div className="flex-1 flex flex-col">
                  {selectedFile.path.toLowerCase().endsWith('.svg') && (
                    <div className="px-4 py-3 border-b border-zinc-100 dark:border-zinc-800 bg-zinc-50/70 dark:bg-zinc-900/40 flex items-center gap-3">
                      <img
                        src={`data:image/svg+xml;utf8,${encodeURIComponent(
                          editorContent
                        )}`}
                        alt={selectedFile.path}
                        className="w-12 h-12 rounded-lg border border-zinc-200 dark:border-zinc-700 bg-white object-contain p-1"
                      />
                      <span className="text-xs text-zinc-500 dark:text-zinc-400">
                        Live SVG preview
                      </span>
                    </div>
                  )}
                  <textarea
                    value={editorContent}
                    onChange={(e) => setEditorContent(e.target.value)}
                    spellCheck={false}
                    className="flex-1 w-full min-h-[360px] p-4 bg-white dark:bg-[#0B0D11] text-xs font-mono leading-relaxed text-zinc-800 dark:text-zinc-200 focus:outline-none resize-y"
                  />
                </div>
              ) : (
                <div className="flex-1 flex flex-col items-center justify-center p-6 gap-3 bg-zinc-50/50 dark:bg-zinc-900/30">
                  <img
                    src={`/hosted/${encodeURIComponent(
                      site.normalizedDomain
                    )}/${selectedFile.path
                      .split('/')
                      .map(encodeURIComponent)
                      .join('/')}?v=${previewNonce}`}
                    alt={selectedFile.path}
                    className="max-h-64 rounded-xl border border-zinc-200 dark:border-zinc-800 object-contain"
                  />
                  <span className="text-xs font-mono text-zinc-500">
                    {selectedFile.path} · {formatBytes(selectedFile.sizeBytes)}
                  </span>
                </div>
              )}
            </>
          ) : (
            <div className="flex-1 flex flex-col items-center justify-center p-8 text-center space-y-2 text-zinc-500">
              <FileCode className="w-8 h-8 text-zinc-300 dark:text-zinc-700" />
              <p className="text-sm font-medium text-zinc-700 dark:text-zinc-300">
                Select a file to view or edit
              </p>
              <p className="text-xs max-w-sm">
                Edit HTML, CSS, SVG, or JS directly in the browser, or upload images within your 6 MB quota.
              </p>
            </div>
          )}
        </div>
      </div>
    </div>
  );
};
