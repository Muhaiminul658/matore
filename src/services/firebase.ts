import { initializeApp, getApps, getApp } from 'firebase/app';
import {
  getAuth,
  GoogleAuthProvider,
  signInWithPopup,
  signOut,
  type User,
} from 'firebase/auth';
import {
  getFirestore,
  doc,
  getDoc,
  getDocFromServer,
  setDoc,
  serverTimestamp,
} from 'firebase/firestore';
import { firebaseConfig } from '../config/searchConfig';

const app = getApps().length ? getApp() : initializeApp(firebaseConfig);

// CRITICAL: Pass firestoreDatabaseId explicitly to connect to the provisioned Enterprise database
export const db = getFirestore(app, firebaseConfig.firestoreDatabaseId);
export const auth = getAuth(app);
export const googleProvider = new GoogleAuthProvider();

export async function testConnection(): Promise<boolean> {
  try {
    await getDocFromServer(doc(db, 'test', 'connection'));
    return true;
  } catch (error) {
    if (error instanceof Error && error.message.includes('the client is offline')) {
      console.error('Please check your Firebase configuration.');
      return false;
    }
    return true;
  }
}

if (typeof window !== 'undefined') {
  void testConnection();
}

export function isUnauthorizedDomainError(error: unknown): boolean {
  if (!error) return false;
  const code =
    typeof error === 'object' && error !== null && 'code' in error
      ? String((error as { code?: unknown }).code || '')
      : '';
  const msg = error instanceof Error ? error.message : String(error);
  return (
    code === 'auth/unauthorized-domain' ||
    msg.includes('auth/unauthorized-domain')
  );
}

export function isLikelyExternalHost(): boolean {
  if (typeof window === 'undefined') return false;
  const host = window.location.hostname.toLowerCase();
  return (
    host.endsWith('.onrender.com') ||
    (!host.includes('localhost') &&
      !host.includes('127.0.0.1') &&
      !host.endsWith('.run.app') &&
      !host.endsWith('.firebaseapp.com') &&
      !host.endsWith('.web.app'))
  );
}

export async function signInWithGoogle(): Promise<User> {
  try {
    const result = await signInWithPopup(auth, googleProvider);
    void ensureUserProfile(result.user).catch((err) => {
      console.warn('Profile sync warning on signInWithGoogle:', err);
    });
    return result.user;
  } catch (error) {
    if (isUnauthorizedDomainError(error)) {
      const host =
        typeof window !== 'undefined' ? window.location.hostname : 'this domain';
      const wrapped = new Error(
        `Google Sign-In requires "${host}" to be added in Firebase Console → Authentication → Settings → Authorized domains. Use your Matore Account (@mtail.com / @mtail.con) to continue right away without Google.`
      ) as Error & { code?: string };
      wrapped.code = 'auth/unauthorized-domain';
      throw wrapped;
    }
    throw error;
  }
}

export async function verifyWithGooglePopup(): Promise<User> {
  const verifyProvider = new GoogleAuthProvider();
  verifyProvider.setCustomParameters({ prompt: 'select_account' });
  try {
    const result = await signInWithPopup(auth, verifyProvider);
    void ensureUserProfile(result.user).catch((err) => {
      console.warn('Profile sync warning on verifyWithGooglePopup:', err);
    });
    return result.user;
  } catch (error) {
    if (isUnauthorizedDomainError(error)) {
      const host =
        typeof window !== 'undefined' ? window.location.hostname : 'this domain';
      const wrapped = new Error(
        `Google popup is blocked on "${host}" (auth/unauthorized-domain). Switched to Email or Phone verification below.`
      ) as Error & { code?: string };
      wrapped.code = 'auth/unauthorized-domain';
      throw wrapped;
    }
    throw error;
  }
}

export async function logOut(): Promise<void> {
  await signOut(auth);
}

/**
 * Ensures the signed-in webmaster has a compliant private profile document in /users/{uid}.
 * Non-blocking: failures log a warning and never crash the authentication or signup flow.
 */
export async function ensureUserProfile(user: User): Promise<void> {
  if (!user.emailVerified) return;

  const userPath = `users/${user.uid}`;
  const ref = doc(db, 'users', user.uid);

  try {
    const snap = await getDoc(ref);
    if (!snap.exists()) {
      await setDoc(ref, {
        uid: user.uid,
        displayName: (user.displayName || 'Webmaster').slice(0, 120),
        email: (user.email || '').slice(0, 254),
        photoURL: (user.photoURL || '').slice(0, 512),
        role: 'webmaster',
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
    } else {
      await setDoc(
        ref,
        {
          displayName: (user.displayName || 'Webmaster').slice(0, 120),
          email: (user.email || '').slice(0, 254),
          photoURL: (user.photoURL || '').slice(0, 512),
          updatedAt: serverTimestamp(),
        },
        { merge: true }
      );
    }
  } catch (error) {
    // Non-fatal profile cache failure: log warning without crashing caller
    console.warn('Profile write warning for user:', userPath, error);
  }
}
