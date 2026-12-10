import React, {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useState,
} from 'react';
import { onAuthStateChanged, type User } from 'firebase/auth';
import {
  auth,
  ensureUserProfile,
  logOut,
  signInWithGoogle,
  verifyWithGooglePopup,
} from '../services/firebase';
import { edgeEngine } from '../services/edgeEngine';

interface FirebaseContextValue {
  user: User | null;
  authReady: boolean;
  syncingIndex: boolean;
  indexedCount: number;
  lastSyncedAt: number | null;
  signIn: () => Promise<User | null>;
  verifyGoogleAccount: () => Promise<User>;
  signOutUser: () => Promise<void>;
  refreshEdgeIndex: () => Promise<void>;
}

const FirebaseContext = createContext<FirebaseContextValue | null>(null);

export function FirebaseProvider({ children }: { children: React.ReactNode }) {
  const [user, setUser] = useState<User | null>(null);
  const [authReady, setAuthReady] = useState(false);
  const [syncingIndex, setSyncingIndex] = useState(false);
  const [indexedCount, setIndexedCount] = useState(
    () => edgeEngine.getAllIndexedSites().length
  );
  const [lastSyncedAt, setLastSyncedAt] = useState<number | null>(() =>
    edgeEngine.getLastSyncTimestamp()
  );

  const refreshEdgeIndex = useCallback(async () => {
    setSyncingIndex(true);
    try {
      await edgeEngine.syncFromFirestore();
      setIndexedCount(edgeEngine.getAllIndexedSites().length);
      setLastSyncedAt(edgeEngine.getLastSyncTimestamp() || Date.now());
    } catch (error) {
      // Non-fatal fallback: IndexedDB + starter sites remain usable offline
      console.warn('Edge index sync warning:', error);
      await edgeEngine.init();
      setIndexedCount(edgeEngine.getAllIndexedSites().length);
    } finally {
      setSyncingIndex(false);
    }
  }, []);

  useEffect(() => {
    let active = true;

    void edgeEngine.init().then(() => {
      if (active) {
        setIndexedCount(edgeEngine.getAllIndexedSites().length);
      }
      return refreshEdgeIndex();
    });

    const unsubscribe = onAuthStateChanged(auth, (firebaseUser) => {
      if (!active) return;
      setUser(firebaseUser);
      setAuthReady(true);
      if (firebaseUser) {
        void ensureUserProfile(firebaseUser).catch((err) => {
          console.warn('Profile sync warning:', err);
        });
      }
    });

    return () => {
      active = false;
      unsubscribe();
    };
  }, [refreshEdgeIndex]);

  const signIn = useCallback(async () => {
    return signInWithGoogle();
  }, []);

  const verifyGoogleAccount = useCallback(async () => {
    return verifyWithGooglePopup();
  }, []);

  const signOutUser = useCallback(async () => {
    await logOut();
  }, []);

  return (
    <FirebaseContext.Provider
      value={{
        user,
        authReady,
        syncingIndex,
        indexedCount,
        lastSyncedAt,
        signIn,
        verifyGoogleAccount,
        signOutUser,
        refreshEdgeIndex,
      }}
    >
      {children}
    </FirebaseContext.Provider>
  );
}

export function useFirebase(): FirebaseContextValue {
  const ctx = useContext(FirebaseContext);
  if (!ctx) {
    throw new Error('useFirebase must be used within a FirebaseProvider');
  }
  return ctx;
}
