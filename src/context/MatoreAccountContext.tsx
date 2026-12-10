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

export function MatoreAccountProvider({
  children,
}: {
  children: React.ReactNode;
}) {
  // Held strictly in React state / JS memory (never localStorage/sessionStorage)
  const [matoreToken, setMatoreToken] = useState<string | null>(null);
  const [matoreAccount, setMatoreAccount] = useState<MatoreAccount | null>(null);
  const [unreadInboxCount, setUnreadInboxCount] = useState(0);

  const setMatoreSession = useCallback(
    (token: string, account: MatoreAccount) => {
      setMatoreToken(token);
      setMatoreAccount(account);
    },
    []
  );

  const signOutMatore = useCallback(() => {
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
    fetch('/api/mail/messages?box=inbox', {
      headers: { Authorization: `Bearer ${matoreToken}` },
    })
      .then((r) => (r.ok ? r.json() : null))
      .then((data: { unreadInbox?: number } | null) => {
        if (!cancelled && typeof data?.unreadInbox === 'number') {
          setUnreadInboxCount(data.unreadInbox);
        }
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, [matoreToken]);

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
