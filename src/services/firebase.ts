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

export async function signInWithGoogle(): Promise<User> {
  const result = await signInWithPopup(auth, googleProvider);
  void ensureUserProfile(result.user).catch((err) => {
    console.warn('Profile sync warning on signInWithGoogle:', err);
  });
  return result.user;
}

export async function verifyWithGooglePopup(): Promise<User> {
  const verifyProvider = new GoogleAuthProvider();
  verifyProvider.setCustomParameters({ prompt: 'select_account' });
  const result = await signInWithPopup(auth, verifyProvider);
  void ensureUserProfile(result.user).catch((err) => {
    console.warn('Profile sync warning on verifyWithGooglePopup:', err);
  });
  return result.user;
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
