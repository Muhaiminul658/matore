import React, { createContext, useCallback, useContext, useEffect, useState } from 'react';

export interface MatoreAccount {
  id: string;
  firstName: string;
  lastName: string;
  fullName: string;
  mtailEmail: string;
  mtailDomain: 'mtail.com' | 'mtail.con';
  recoveryType: 'email' | 'phone';
  recoveryContact: string;
  dob: string;
  gender: string;
  createdAt: number;
}

interface MatoreAccountContextValue {
  matoreAccount: MatoreAccount | null;
  matoreToken: string | null;
  unreadInboxCount: number;
  setMatoreSession: (token: string, account: MatoreAccount) => void;
  signOutMatore: () => void;
  setUnreadInboxCount: (count: number) => void;
  authFetch: (url: string, init?: RequestInit) => Promise<Response>;
}

const MatoreAccountContext = createContext<MatoreAccountContextValue | null>(null);

const MATORE_TOKEN_STORAGE_KEY = 'matore_session_token';

function readStoredToken(): string | null {
  try {
    const val = localStorage.getItem(MATORE_TOKEN_STORAGE_KEY);
    return val && val.includes('.') ? val : null;
  } catch {
    return null;
  }
}

export function MatoreAccountProvider({
  children,
}: {
  children: React.ReactNode;
}) {
  const [matoreToken, setMatoreToken] = useState<string | null>(() => readStoredToken());
  const [matoreAccount, setMatoreAccount] = useState<MatoreAccount | null>(null);
  const [unreadInboxCount, setUnreadInboxCount] = useState(0);

  const setMatoreSession = useCallback(
    (token: string, account: MatoreAccount) => {
      try {
        localStorage.setItem(MATORE_TOKEN_STORAGE_KEY, token);
      } catch {
        // Ignore storage write errors
      }
      setMatoreToken(token);
      setMatoreAccount(account);
    },
    []
  );

  const signOutMatore = useCallback(() => {
    try {
      localStorage.removeItem(MATORE_TOKEN_STORAGE_KEY);
    } catch {
      // Ignore storage remove errors
    }
    setMatoreToken(null);
    setMatoreAccount(null);
    setUnreadInboxCount(0);
  }, []);

  const authFetch = useCallback(
    async (url: string, init?: RequestInit) => {
      const headers = new Headers(init?.headers || {});
      if (matoreToken) {
        headers.set('Authorization', `Bearer ${matoreToken}`);
      }
      if (init?.body && !headers.has('Content-Type')) {
        headers.set('Content-Type', 'application/json');
      }
      return fetch(url, { ...init, headers });
    },
    [matoreToken]
  );

  useEffect(() => {
    if (!matoreToken) return;
    let cancelled = false;

    if (!matoreAccount) {
      fetch('/api/accounts/me', {
        headers: { Authorization: `Bearer ${matoreToken}` },
      })
        .then(async (r) => {
          if (r.status === 401) {
            if (!cancelled) signOutMatore();
            return null;
          }
          return r.ok ? ((await r.json()) as { account?: MatoreAccount }) : null;
        })
        .then((data) => {
          if (!cancelled && data?.account) {
            setMatoreAccount(data.account);
          }
        })
        .catch(() => undefined);
    }

    fetch('/api/mail/messages?box=inbox', {
      headers: { Authorization: `Bearer ${matoreToken}` },
    })
      .then((r) => {
        if (r.status === 401) {
          if (!cancelled) signOutMatore();
          return null;
        }
        return r.ok ? r.json() : null;
      })
      .then((data: { unreadInbox?: number } | null) => {
        if (!cancelled && typeof data?.unreadInbox === 'number') {
          setUnreadInboxCount(data.unreadInbox);
        }
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, [matoreToken, matoreAccount, signOutMatore]);

  return (
    <MatoreAccountContext.Provider
      value={{
        matoreAccount,
        matoreToken,
        unreadInboxCount,
        setMatoreSession,
        signOutMatore,
        setUnreadInboxCount,
        authFetch,
      }}
    >
      {children}
    </MatoreAccountContext.Provider>
  );
}

export function useMatoreAccount(): MatoreAccountContextValue {
  const ctx = useContext(MatoreAccountContext);
  if (!ctx) {
    throw new Error(
      'useMatoreAccount must be used within a MatoreAccountProvider'
    );
  }
  return ctx;
}
