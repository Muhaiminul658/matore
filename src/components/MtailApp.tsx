import React, { useCallback, useEffect, useState } from 'react';
import {
  ArrowLeft,
  Edit3,
  FileText,
  Inbox,
  LogOut,
  Mail,
  PenSquare,
  RefreshCw,
  Reply,
  Search,
  Send,
  Star,
  Trash2,
  X,
} from 'lucide-react';
import { useFirebase } from '../context/FirebaseContext';
import {
  useMatoreAccount,
  type MatoreAccount,
} from '../context/MatoreAccountContext';

type MailBoxFolder = 'inbox' | 'starred' | 'sent' | 'drafts' | 'trash';

interface MailMessage {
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

interface DirectoryContact {
  mtailEmail: string;
  fullName: string;
}

interface MtailAppProps {
  onBackToSearch: () => void;
  onOpenAuthModal: (mode: 'signin' | 'signup') => void;
}

function formatMailTimestamp(ms: number): string {
  const date = new Date(ms);
  const now = new Date();
  if (date.toDateString() === now.toDateString()) {
    return date.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
  }
  return date.toLocaleDateString([], { month: 'short', day: 'numeric' });
}

export const MtailApp: React.FC<MtailAppProps> = ({
  onBackToSearch,
  onOpenAuthModal,
}) => {
  const { user: googleUser } = useFirebase();
  const {
    matoreAccount,
    matoreToken,
    unreadInboxCount,
    setMatoreSession,
    signOutMatore,
    setUnreadInboxCount,
    authFetch,
  } = useMatoreAccount();

  const [folder, setFolder] = useState<MailBoxFolder>('inbox');
  const [searchQuery, setSearchQuery] = useState('');
  const [messages, setMessages] = useState<MailMessage[]>([]);
  const [selectedMsg, setSelectedMsg] = useState<MailMessage | null>(null);
  const [loadingMail, setLoadingMail] = useState(false);

  // Compose modal state
  const [composeOpen, setComposeOpen] = useState(false);
  const [draftId, setDraftId] = useState<string | undefined>(undefined);
  const [replyToId, setReplyToId] = useState<string | undefined>(undefined);
  const [toEmail, setToEmail] = useState('');
  const [subject, setSubject] = useState('');
  const [body, setBody] = useState('');
  const [contacts, setContacts] = useState<DirectoryContact[]>([]);
  const [sending, setSending] = useState(false);
  const [mailStatus, setMailStatus] = useState<string | null>(null);
  const [mailError, setMailError] = useState<string | null>(null);

  // Google user mailbox claim state
  const [claimHandle, setClaimHandle] = useState('');
  const [claimDomain, setClaimDomain] = useState<'mtail.com' | 'mtail.con'>(
    'mtail.com'
  );
  const [claimAvailable, setClaimAvailable] = useState<boolean | null>(null);
  const [claimCheckMsg, setClaimCheckMsg] = useState<string | null>(null);
  const [claimSuggestions, setClaimSuggestions] = useState<string[]>([]);
  const [claimError, setClaimError] = useState<string | null>(null);
  const [claiming, setClaiming] = useState(false);
  const [checkingLinkedGoogle, setCheckingLinkedGoogle] = useState(false);
  const [lastSentBox, setLastSentBox] = useState(false);

  useEffect(() => {
    if (matoreAccount || !googleUser) return;
    let cancelled = false;
    setCheckingLinkedGoogle(true);
    googleUser
      .getIdToken()
      .then((idToken) =>
        fetch('/api/accounts/google-session', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ firebaseIdToken: idToken }),
        })
      )
      .then((r) => (r.ok ? r.json() : null))
      .then(
        (
          data: {
            linked?: boolean;
            token?: string;
            account?: MatoreAccount;
          } | null
        ) => {
          if (!cancelled && data?.linked && data.token && data.account) {
            setMatoreSession(data.token, data.account);
          }
        }
      )
      .catch(() => undefined)
      .finally(() => {
        if (!cancelled) setCheckingLinkedGoogle(false);
      });
    return () => {
      cancelled = true;
    };
  }, [googleUser, matoreAccount, setMatoreSession]);

  const loadMessages = useCallback(async () => {
    if (!matoreToken) return;
    setLoadingMail(true);
    try {
      const res = await authFetch(
        `/api/mail/messages?box=${encodeURIComponent(
          folder
        )}&q=${encodeURIComponent(searchQuery)}`
      );
      if (!res.ok) return;
      const data = (await res.json()) as {
        messages?: MailMessage[];
        unreadInbox?: number;
      };
      setMessages(Array.isArray(data.messages) ? data.messages : []);
      if (typeof data.unreadInbox === 'number') {
        setUnreadInboxCount(data.unreadInbox);
      }
    } finally {
      setLoadingMail(false);
    }
  }, [matoreToken, folder, searchQuery, authFetch, setUnreadInboxCount]);

  useEffect(() => {
    void loadMessages();
  }, [loadMessages]);

  useEffect(() => {
    if (!matoreToken || !composeOpen) return;
    authFetch(`/api/accounts/directory?q=${encodeURIComponent(toEmail.trim())}`)
      .then((r) => (r.ok ? r.json() : null))
      .then((data: { contacts?: DirectoryContact[] } | null) => {
        if (data?.contacts) setContacts(data.contacts);
      })
      .catch(() => undefined);
  }, [matoreToken, composeOpen, toEmail, authFetch]);

  useEffect(() => {
    if (matoreAccount || !googleUser) return;
    const cleaned = claimHandle.trim().toLowerCase().split('@')[0];
    setClaimAvailable(null);
    setClaimCheckMsg(null);
    setClaimSuggestions([]);
    if (!cleaned) return;

    const controller = new AbortController();
    const timer = window.setTimeout(() => {
      fetch(
        `/api/accounts/check-handle?handle=${encodeURIComponent(
          cleaned
        )}&domain=${encodeURIComponent(claimDomain)}`,
        { signal: controller.signal }
      )
        .then((r) => (r.ok ? r.json() : null))
        .then(
          (
            data: {
              available?: boolean;
              reason?: string;
              suggestions?: string[];
            } | null
          ) => {
            if (!data || controller.signal.aborted) return;
            setClaimAvailable(Boolean(data.available));
            setClaimCheckMsg(data.reason || null);
            setClaimSuggestions(
              Array.isArray(data.suggestions) ? data.suggestions : []
            );
          }
        )
        .catch(() => undefined);
    }, 220);

    return () => {
      window.clearTimeout(timer);
      controller.abort();
    };
  }, [claimHandle, claimDomain, matoreAccount, googleUser]);

  const handleClaimGoogleMailbox = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!googleUser) return;
    setClaimError(null);
    setClaiming(true);
    try {
      const idToken = await googleUser.getIdToken();
      const res = await fetch('/api/accounts/claim-google', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          firebaseIdToken: idToken,
          handle: claimHandle.trim().toLowerCase(),
          domain: claimDomain,
        }),
      });
      const data = (await res.json()) as {
        token?: string;
        account?: MatoreAccount;
        error?: string;
      };
      if (!res.ok || !data.token || !data.account) {
        setClaimError(data.error || 'Could not claim Mtail address.');
        return;
      }
      setMatoreSession(data.token, data.account);
    } catch {
      setClaimError('Network error claiming Mtail address.');
    } finally {
      setClaiming(false);
    }
  };

  const handleOpenMessage = async (msg: MailMessage) => {
    if (msg.box === 'drafts') {
      setDraftId(msg.id);
      setReplyToId(undefined);
      setToEmail(msg.toEmail);
      setSubject(msg.subject === '(no subject)' ? '' : msg.subject);
      setBody(msg.body);
      setMailError(null);
      setComposeOpen(true);
      return;
    }

    setSelectedMsg(msg);
    if (!msg.isRead) {
      setMessages((prev) =>
        prev.map((m) => (m.id === msg.id ? { ...m, isRead: true } : m))
      );
      if (msg.box === 'inbox') {
        setUnreadInboxCount(Math.max(0, unreadInboxCount - 1));
      }
      await authFetch(`/api/mail/messages/${encodeURIComponent(msg.id)}`, {
        method: 'PATCH',
        body: JSON.stringify({ isRead: true }),
      });
    }
  };

  const handleToggleStar = async (
    e: React.MouseEvent,
    msg: MailMessage
  ) => {
    e.stopPropagation();
    const nextStar = !msg.isStarred;
    setMessages((prev) =>
      prev.map((m) => (m.id === msg.id ? { ...m, isStarred: nextStar } : m))
    );
    if (selectedMsg?.id === msg.id) {
      setSelectedMsg({ ...selectedMsg, isStarred: nextStar });
    }
    await authFetch(`/api/mail/messages/${encodeURIComponent(msg.id)}`, {
      method: 'PATCH',
      body: JSON.stringify({ isStarred: nextStar }),
    });
  };

  const handleDeleteOrTrash = async (msg: MailMessage) => {
    try {
      const res =
        msg.box === 'trash'
          ? await authFetch(`/api/mail/messages/${encodeURIComponent(msg.id)}`, {
              method: 'DELETE',
            })
          : await authFetch(`/api/mail/messages/${encodeURIComponent(msg.id)}`, {
              method: 'PATCH',
              body: JSON.stringify({ box: 'trash' }),
            });
      if (!res.ok) {
        setMailStatus('Unable to update message. Please refresh.');
        setTimeout(() => setMailStatus(null), 3000);
        return;
      }
      if (selectedMsg?.id === msg.id) setSelectedMsg(null);
      await loadMessages();
    } catch {
      setMailStatus('Network error updating message.');
      setTimeout(() => setMailStatus(null), 3000);
    }
  };

  const handleSendMail = async (e: React.FormEvent) => {
    e.preventDefault();
    setMailError(null);
    setLastSentBox(false);

    const normalizedTo = toEmail
      .trim()
      .toLowerCase()
      .replace(/^<|>$/g, '')
      .trim();
    const trimmedBody = body.trim();

    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(normalizedTo)) {
      setMailError(
        'Enter a valid recipient email address (e.g. team@mtail.con or user@mtail.com).'
      );
      return;
    }

    if (!trimmedBody) {
      setMailError('Please write a message before sending.');
      return;
    }

    setSending(true);
    try {
      const res = await authFetch('/api/mail/send', {
        method: 'POST',
        body: JSON.stringify({
          toEmail: normalizedTo,
          subject: subject.trim(),
          body: trimmedBody,
          replyToId,
          draftId,
        }),
      });
      const data = (await res.json().catch(() => ({}))) as {
        note?: string;
        error?: string;
      };
      if (res.status === 401) {
        setMailError('Your Mtail session expired. Please sign in again.');
        signOutMatore();
        onOpenAuthModal('signin');
        return;
      }
      if (!res.ok) {
        setMailError(data.error || 'Could not send message.');
        return;
      }
      setComposeOpen(false);
      setDraftId(undefined);
      setReplyToId(undefined);
      setToEmail('');
      setSubject('');
      setBody('');
      setLastSentBox(true);
      setMailStatus(data.note || 'Message sent.');
      setTimeout(() => {
        setMailStatus(null);
        setLastSentBox(false);
      }, 6000);
      await loadMessages();
    } catch {
      setMailError('Network error sending email.');
    } finally {
      setSending(false);
    }
  };

  const handleSaveDraft = async () => {
    setMailError(null);
    try {
      const res = await authFetch('/api/mail/draft', {
        method: 'POST',
        body: JSON.stringify({
          draftId,
          toEmail: toEmail.trim().toLowerCase(),
          subject: subject.trim(),
          body: body.trim(),
        }),
      });
      if (!res.ok) {
        const data = (await res.json().catch(() => ({}))) as { error?: string };
        setMailError(data.error || 'Could not save draft.');
        return;
      }
      setComposeOpen(false);
      setDraftId(undefined);
      setReplyToId(undefined);
      setToEmail('');
      setSubject('');
      setBody('');
      setMailStatus('Saved to Drafts.');
      setTimeout(() => setMailStatus(null), 3000);
      await loadMessages();
    } catch {
      setMailError('Network error saving draft.');
    }
  };

  const startReply = (msg: MailMessage) => {
    const replyRecipient =
      msg.fromEmail === matoreAccount?.mtailEmail ? msg.toEmail : msg.fromEmail;
    setDraftId(undefined);
    setReplyToId(msg.id);
    setToEmail(replyRecipient);
    setSubject(
      msg.subject.toLowerCase().startsWith('re:')
        ? msg.subject
        : `Re: ${msg.subject}`
    );
    setBody('');
    setMailError(null);
    setComposeOpen(true);
  };

  if (!matoreAccount) {
    return (
      <div className="min-h-screen bg-white dark:bg-[#0B0D11] text-zinc-900 dark:text-zinc-100">
        <div className="max-w-3xl mx-auto px-4 sm:px-6 py-10 space-y-8">
          <div className="flex items-center justify-between pb-5 border-b border-zinc-200 dark:border-zinc-800">
            <button
              type="button"
              onClick={onBackToSearch}
              className="inline-flex items-center gap-1.5 text-sm font-medium text-zinc-500 hover:text-zinc-900 dark:text-zinc-400 dark:hover:text-zinc-100"
            >
              <ArrowLeft className="w-4 h-4" />
              <span>Back to Matore Search</span>
            </button>
            <span className="font-display font-bold text-lg">
              Mtail<span className="text-blue-600 dark:text-blue-400">.</span>
            </span>
          </div>

          {checkingLinkedGoogle ? (
            <div className="max-w-lg mx-auto border border-zinc-200 dark:border-zinc-800 rounded-2xl p-8 text-center text-sm text-zinc-500 dark:text-zinc-400">
              Checking your linked Mtail inbox...
            </div>
          ) : googleUser ? (
            <form
              onSubmit={(e) => void handleClaimGoogleMailbox(e)}
              className="max-w-lg mx-auto border border-zinc-200 dark:border-zinc-800 rounded-2xl p-6 sm:p-8 space-y-5 bg-zinc-50/40 dark:bg-[#13161C]"
            >
              <div className="w-11 h-11 rounded-xl bg-blue-600/10 text-blue-600 dark:text-blue-400 flex items-center justify-center">
                <Mail className="w-5 h-5" />
              </div>
              <div className="space-y-1.5">
                <h1 className="font-display text-xl font-semibold">
                  Claim your Mtail address
                </h1>
                <p className="text-sm text-zinc-600 dark:text-zinc-400 leading-relaxed">
                  Signed in with Google as{' '}
                  <span className="font-medium text-zinc-900 dark:text-zinc-100">
                    {googleUser.email}
                  </span>
                  . Choose a unique <span className="font-mono">@mtail.com</span> or{' '}
                  <span className="font-mono">@mtail.con</span> handle to send and receive messages inside Matore.
                </p>
              </div>

              <div className="flex items-center gap-1 p-1 rounded-xl bg-zinc-100 dark:bg-zinc-900 border border-zinc-200 dark:border-zinc-800">
                {(['mtail.com', 'mtail.con'] as const).map((dom) => (
                  <button
                    key={dom}
                    type="button"
                    onClick={() => setClaimDomain(dom)}
                    className={`flex-1 py-1.5 text-xs font-mono font-medium rounded-lg transition-colors ${
                      claimDomain === dom
                        ? 'bg-white dark:bg-zinc-800 text-zinc-900 dark:text-zinc-100 shadow-xs'
                        : 'text-zinc-500'
                    }`}
                  >
                    @{dom}
                  </button>
                ))}
              </div>

              <div className="flex items-center rounded-xl border border-zinc-200 dark:border-zinc-700 bg-white dark:bg-[#0B0D11] overflow-hidden">
                <input
                  type="text"
                  required
                  value={claimHandle}
                  onChange={(e) => {
                    const cleaned = e.target.value
                      .replace(/\s+/g, '')
                      .toLowerCase()
                      .split('@')[0];
                    setClaimHandle(cleaned);
                    setClaimError(null);
                  }}
                  placeholder="yourname"
                  className="flex-1 h-11 px-3.5 bg-transparent text-sm font-mono focus:outline-none"
                />
                <span className="px-3 text-sm font-mono text-zinc-500 border-l border-zinc-200 dark:border-zinc-800 bg-zinc-50 dark:bg-zinc-900 h-11 flex items-center">
                  @{claimDomain}
                </span>
              </div>

              {claimAvailable === true ? (
                <p className="text-xs text-emerald-600 dark:text-emerald-400">
                  {claimHandle}@{claimDomain} is available
                </p>
              ) : claimAvailable === false ? (
                <div className="space-y-1">
                  <p className="text-xs text-red-600 dark:text-red-400">
                    {claimCheckMsg}
                  </p>
                  {claimSuggestions.length > 0 && (
                    <div className="flex flex-wrap items-center gap-2 text-xs">
                      <span className="text-zinc-500">Try:</span>
                      {claimSuggestions.map((sug) => (
                        <button
                          key={sug}
                          type="button"
                          onClick={() => setClaimHandle(sug)}
                          className="font-mono text-blue-600 dark:text-blue-400 hover:underline"
                        >
                          {sug}@{claimDomain}
                        </button>
                      ))}
                    </div>
                  )}
                </div>
              ) : null}

              {claimError && (
                <p className="text-xs text-red-600 dark:text-red-400">{claimError}</p>
              )}

              <div className="flex flex-wrap items-center justify-between gap-3">
                <button
                  type="button"
                  onClick={() => onOpenAuthModal('signin')}
                  className="text-sm font-medium text-zinc-600 dark:text-zinc-400 hover:underline"
                >
                  Use another Matore account
                </button>
                <button
                  type="submit"
                  disabled={claiming || claimAvailable === false}
                  className="px-5 py-2.5 rounded-xl bg-blue-600 hover:bg-blue-700 text-white text-sm font-semibold disabled:opacity-60"
                >
                  {claiming ? 'Activating...' : 'Activate Mtail Inbox'}
                </button>
              </div>
            </form>
          ) : (
            <div className="max-w-lg mx-auto border border-zinc-200 dark:border-zinc-800 rounded-2xl p-6 sm:p-8 space-y-5 bg-zinc-50/40 dark:bg-[#13161C]">
              <div className="w-11 h-11 rounded-xl bg-blue-600/10 text-blue-600 dark:text-blue-400 flex items-center justify-center">
                <Mail className="w-5 h-5" />
              </div>
              <div className="space-y-2">
                <h1 className="font-display text-2xl font-semibold">
                  Mtail — Matore Email & Messaging
                </h1>
                <p className="text-sm text-zinc-600 dark:text-zinc-400 leading-relaxed">
                  Create your free <span className="font-mono">@mtail.com</span> or{' '}
                  <span className="font-mono">@mtail.con</span> account with Email, Phone, or Google verification, or sign in to open your inbox.
                </p>
              </div>
              <div className="flex flex-wrap items-center gap-3">
                <button
                  type="button"
                  onClick={() => onOpenAuthModal('signup')}
                  className="px-5 py-2.5 rounded-xl bg-blue-600 hover:bg-blue-700 text-white text-sm font-semibold"
                >
                  Create Matore Account
                </button>
                <button
                  type="button"
                  onClick={() => onOpenAuthModal('signin')}
                  className="px-5 py-2.5 rounded-xl border border-zinc-200 dark:border-zinc-700 text-sm font-medium hover:bg-zinc-100 dark:hover:bg-zinc-800"
                >
                  Sign in
                </button>
              </div>
            </div>
          )}
        </div>
      </div>
    );
  }

  return (
    <div className="min-h-screen flex flex-col bg-white dark:bg-[#0B0D11] text-zinc-900 dark:text-zinc-100">
      {/* Mtail Top Header */}
      <header className="border-b border-zinc-200 dark:border-zinc-800 px-4 sm:px-6 py-3 flex flex-wrap items-center justify-between gap-4">
        <div className="flex items-center gap-4">
          <button
            type="button"
            onClick={onBackToSearch}
            className="inline-flex items-center gap-1.5 text-sm text-zinc-500 hover:text-zinc-900 dark:text-zinc-400 dark:hover:text-zinc-100 whitespace-nowrap"
          >
            <ArrowLeft className="w-4 h-4" />
            <span>Search</span>
          </button>
          <span className="font-display text-xl font-bold tracking-tight whitespace-nowrap">
            Mtail<span className="text-blue-600 dark:text-blue-400">.</span>
          </span>
        </div>

        <div className="flex-1 max-w-md min-w-[200px]">
          <div className="flex items-center h-10 px-3.5 rounded-full bg-zinc-100 dark:bg-[#13161C] border border-zinc-200/80 dark:border-zinc-800">
            <Search className="w-4 h-4 text-zinc-400 mr-2.5 shrink-0" />
            <input
              type="text"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder="Search mail by sender, subject, or text..."
              className="w-full bg-transparent text-sm focus:outline-none"
            />
          </div>
        </div>

        <div className="flex items-center gap-3">
          <div className="text-right hidden sm:block">
            <div className="text-xs font-semibold">{matoreAccount.fullName}</div>
            <div className="text-xs font-mono text-zinc-500 dark:text-zinc-400">
              {matoreAccount.mtailEmail}
            </div>
          </div>
          <button
            type="button"
            onClick={() => void loadMessages()}
            aria-label="Refresh mailbox"
            className="w-9 h-9 rounded-full flex items-center justify-center text-zinc-500 hover:bg-zinc-100 dark:hover:bg-zinc-800"
          >
            <RefreshCw
              className={`w-4 h-4 ${loadingMail ? 'animate-spin' : ''}`}
            />
          </button>
          <button
            type="button"
            onClick={() => {
              signOutMatore();
              setSelectedMsg(null);
            }}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-zinc-200 dark:border-zinc-800 text-xs font-medium hover:bg-zinc-100 dark:hover:bg-zinc-800"
          >
            <LogOut className="w-3.5 h-3.5" />
            <span>Sign out</span>
          </button>
        </div>
      </header>

      {mailStatus && (
        <div className="bg-blue-50 dark:bg-blue-950/40 border-b border-blue-200 dark:border-blue-900/60 px-6 py-2 text-xs text-blue-800 dark:text-blue-300 flex items-center justify-between gap-3">
          <span>{mailStatus}</span>
          {lastSentBox && folder !== 'sent' && (
            <button
              type="button"
              onClick={() => {
                setFolder('sent');
                setSelectedMsg(null);
              }}
              className="font-semibold underline hover:no-underline shrink-0"
            >
              View Sent →
            </button>
          )}
        </div>
      )}

      {/* Workspace */}
      <div className="flex-1 max-w-6xl w-full mx-auto px-4 sm:px-6 py-5 grid grid-cols-1 md:grid-cols-12 gap-6">
        {/* Sidebar */}
        <aside className="md:col-span-3 space-y-3">
          <button
            type="button"
            onClick={() => {
              setDraftId(undefined);
              setReplyToId(undefined);
              setToEmail('');
              setSubject('');
              setBody('');
              setMailError(null);
              setComposeOpen(true);
            }}
            className="w-full flex items-center justify-center gap-2 py-2.5 px-4 rounded-xl bg-blue-600 hover:bg-blue-700 text-white text-sm font-semibold transition-colors"
          >
            <PenSquare className="w-4 h-4" />
            <span>Compose</span>
          </button>

          <nav className="flex md:flex-col gap-1 overflow-x-auto pb-1">
            {(
              [
                { id: 'inbox', label: 'Inbox', icon: Inbox, count: unreadInboxCount },
                { id: 'starred', label: 'Starred', icon: Star },
                { id: 'sent', label: 'Sent', icon: Send },
                { id: 'drafts', label: 'Drafts', icon: FileText },
                { id: 'trash', label: 'Trash', icon: Trash2 },
              ] as const
            ).map((item) => {
              const Icon = item.icon;
              const active = folder === item.id;
              return (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => {
                    setFolder(item.id);
                    setSelectedMsg(null);
                  }}
                  className={`flex items-center justify-between gap-3 px-3.5 py-2 rounded-xl text-sm font-medium transition-colors whitespace-nowrap shrink-0 ${
                    active
                      ? 'bg-blue-50 dark:bg-blue-950/40 text-blue-700 dark:text-blue-300'
                      : 'text-zinc-600 dark:text-zinc-400 hover:bg-zinc-100 dark:hover:bg-zinc-800/60'
                  }`}
                >
                  <span className="flex items-center gap-2.5">
                    <Icon className="w-4 h-4" />
                    <span>{item.label}</span>
                  </span>
                  {'count' in item && typeof item.count === 'number' && item.count > 0 && (
                    <span className="text-xs font-semibold tabular-nums">
                      {item.count}
                    </span>
                  )}
                </button>
              );
            })}
          </nav>
        </aside>

        {/* Message List / Reader */}
        <section className="md:col-span-9 border border-zinc-200 dark:border-zinc-800 rounded-2xl overflow-hidden bg-white dark:bg-[#13161C] min-h-[480px] flex flex-col">
          {selectedMsg ? (
            <div className="flex flex-col h-full">
              <div className="flex items-center justify-between gap-3 px-5 py-3.5 border-b border-zinc-200 dark:border-zinc-800">
                <button
                  type="button"
                  onClick={() => setSelectedMsg(null)}
                  className="inline-flex items-center gap-1.5 text-sm font-medium text-zinc-600 dark:text-zinc-300 hover:text-zinc-900 dark:hover:text-zinc-100"
                >
                  <ArrowLeft className="w-4 h-4" />
                  <span>Back to {folder}</span>
                </button>

                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={() => startReply(selectedMsg)}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-zinc-200 dark:border-zinc-700 text-xs font-medium hover:bg-zinc-100 dark:hover:bg-zinc-800"
                  >
                    <Reply className="w-3.5 h-3.5" />
                    <span>Reply</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => void handleDeleteOrTrash(selectedMsg)}
                    aria-label="Delete message"
                    className="inline-flex items-center justify-center w-8 h-8 rounded-lg text-zinc-400 hover:text-red-600 hover:bg-red-50 dark:hover:bg-red-950/30"
                  >
                    <Trash2 className="w-4 h-4" />
                  </button>
                </div>
              </div>

              <div className="p-6 space-y-5 flex-1">
                <h2 className="font-display text-xl font-semibold text-zinc-900 dark:text-zinc-100">
                  {selectedMsg.subject}
                </h2>

                <div className="flex flex-wrap items-center justify-between gap-2 pb-4 border-b border-zinc-100 dark:border-zinc-800 text-xs text-zinc-500 dark:text-zinc-400">
                  <div>
                    <span className="font-semibold text-zinc-900 dark:text-zinc-100 text-sm">
                      {selectedMsg.fromName}
                    </span>{' '}
                    <span className="font-mono">&lt;{selectedMsg.fromEmail}&gt;</span>
                    <div className="mt-0.5">
                      To: <span className="font-mono">{selectedMsg.toEmail}</span>
                    </div>
                  </div>
                  <span className="tabular-nums">
                    {new Date(selectedMsg.createdAt).toLocaleString()}
                  </span>
                </div>

                <div className="text-[15px] leading-relaxed text-zinc-700 dark:text-zinc-200 whitespace-pre-wrap">
                  {selectedMsg.body}
                </div>
              </div>
            </div>
          ) : messages.length === 0 ? (
            <div className="flex-1 flex flex-col items-center justify-center p-10 text-center space-y-2">
              <Mail className="w-8 h-8 text-zinc-300 dark:text-zinc-700" />
              <p className="text-sm font-medium text-zinc-700 dark:text-zinc-300">
                No messages in {folder}
              </p>
              <p className="text-xs text-zinc-500 dark:text-zinc-400 max-w-sm">
                Use Compose to send an email to any @mtail.com or @mtail.con user, such as team@mtail.con.
              </p>
            </div>
          ) : (
            <div className="divide-y divide-zinc-100 dark:divide-zinc-800/80">
              {messages.map((msg) => (
                <div
                  key={msg.id}
                  onClick={() => void handleOpenMessage(msg)}
                  className={`flex items-center gap-3 px-4 py-3 cursor-pointer hover:bg-zinc-50 dark:hover:bg-zinc-800/40 transition-colors ${
                    !msg.isRead
                      ? 'bg-blue-50/30 dark:bg-blue-950/15 font-semibold'
                      : ''
                  }`}
                >
                  <button
                    type="button"
                    onClick={(e) => void handleToggleStar(e, msg)}
                    aria-label={msg.isStarred ? 'Unstar' : 'Star'}
                    className={`p-1 rounded hover:bg-zinc-200/50 dark:hover:bg-zinc-700/50 ${
                      msg.isStarred
                        ? 'text-amber-500'
                        : 'text-zinc-300 dark:text-zinc-600'
                    }`}
                  >
                    <Star
                      className="w-4 h-4"
                      fill={msg.isStarred ? 'currentColor' : 'none'}
                    />
                  </button>

                  <div className="w-36 sm:w-48 truncate text-sm text-zinc-900 dark:text-zinc-100 shrink-0">
                    {msg.box === 'sent' || msg.box === 'drafts'
                      ? `To: ${msg.toEmail || '(draft)'}`
                      : msg.fromName}
                  </div>

                  <div className="flex-1 min-w-0 truncate text-sm text-zinc-600 dark:text-zinc-300">
                    <span className="text-zinc-900 dark:text-zinc-100">
                      {msg.subject}
                    </span>{' '}
                    <span className="font-normal text-zinc-500 dark:text-zinc-400">
                      — {msg.body}
                    </span>
                  </div>

                  {msg.box === 'drafts' && (
                    <Edit3 className="w-3.5 h-3.5 text-zinc-400 shrink-0" />
                  )}

                  <span className="text-xs text-zinc-400 tabular-nums shrink-0">
                    {formatMailTimestamp(msg.createdAt)}
                  </span>
                </div>
              ))}
            </div>
          )}
        </section>
      </div>

      {/* Compose Modal */}
      {composeOpen && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 backdrop-blur-[2px] p-4"
          onClick={() => setComposeOpen(false)}
          role="dialog"
          aria-modal="true"
        >
          <form
            noValidate
            onSubmit={(e) => void handleSendMail(e)}
            onClick={(e) => e.stopPropagation()}
            className="w-full max-w-xl bg-white dark:bg-[#13161C] border border-zinc-200 dark:border-zinc-800 rounded-2xl shadow-2xl overflow-hidden flex flex-col"
          >
            <div className="flex items-center justify-between px-5 py-3.5 border-b border-zinc-200 dark:border-zinc-800 bg-zinc-50 dark:bg-zinc-900/50">
              <span className="font-display text-sm font-semibold">
                New Message
              </span>
              <button
                type="button"
                onClick={() => setComposeOpen(false)}
                aria-label="Close compose"
                className="w-8 h-8 rounded-lg flex items-center justify-center text-zinc-500 hover:bg-zinc-200/60 dark:hover:bg-zinc-800"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="p-5 space-y-3">
              <div className="space-y-1">
                <input
                  type="text"
                  inputMode="email"
                  autoComplete="email"
                  value={toEmail}
                  onChange={(e) => {
                    setToEmail(e.target.value);
                    if (mailError) setMailError(null);
                  }}
                  placeholder="To (e.g. team@mtail.con or friend@mtail.com)"
                  className="w-full h-10 px-3 rounded-xl border border-zinc-200 dark:border-zinc-700 bg-white dark:bg-[#0B0D11] text-sm font-mono focus:outline-none focus:ring-2 focus:ring-blue-500/40"
                />
                {contacts.length > 0 && (
                  <div className="flex flex-wrap items-center gap-1.5 text-[11px] text-zinc-500 pt-1">
                    <span>Contacts:</span>
                    {contacts.slice(0, 6).map((c) => (
                      <button
                        key={c.mtailEmail}
                        type="button"
                        onClick={() => {
                          setToEmail(c.mtailEmail);
                          if (mailError) setMailError(null);
                        }}
                        className="font-mono text-blue-600 dark:text-blue-400 hover:underline"
                      >
                        {c.mtailEmail}
                      </button>
                    ))}
                  </div>
                )}
              </div>

              <input
                type="text"
                value={subject}
                onChange={(e) => setSubject(e.target.value)}
                placeholder="Subject"
                className="w-full h-10 px-3 rounded-xl border border-zinc-200 dark:border-zinc-700 bg-white dark:bg-[#0B0D11] text-sm focus:outline-none focus:ring-2 focus:ring-blue-500/40"
              />

              <textarea
                rows={8}
                value={body}
                onChange={(e) => {
                  setBody(e.target.value);
                  if (mailError) setMailError(null);
                }}
                placeholder="Write your message..."
                className="w-full p-3 rounded-xl border border-zinc-200 dark:border-zinc-700 bg-white dark:bg-[#0B0D11] text-sm resize-none focus:outline-none focus:ring-2 focus:ring-blue-500/40"
              />

              {mailError && (
                <div
                  role="alert"
                  className="rounded-xl bg-red-50 dark:bg-red-950/30 border border-red-200 dark:border-red-900/50 px-3 py-2 text-xs text-red-700 dark:text-red-300 leading-relaxed"
                >
                  {mailError}
                </div>
              )}
            </div>

            <div className="flex items-center justify-between px-5 py-3.5 border-t border-zinc-200 dark:border-zinc-800">
              <button
                type="button"
                onClick={() => void handleSaveDraft()}
                className="px-3.5 py-2 rounded-lg border border-zinc-200 dark:border-zinc-700 text-xs font-medium hover:bg-zinc-100 dark:hover:bg-zinc-800"
              >
                Save Draft
              </button>

              <button
                type="submit"
                disabled={sending}
                className="inline-flex items-center gap-2 px-5 py-2 rounded-xl bg-blue-600 hover:bg-blue-700 text-white text-sm font-semibold disabled:opacity-60"
              >
                <Send className="w-3.5 h-3.5" />
                <span>{sending ? 'Sending...' : 'Send'}</span>
              </button>
            </div>
          </form>
        </div>
      )}
    </div>
  );
};
