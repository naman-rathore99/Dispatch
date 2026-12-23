import { initializeApp } from 'firebase/app';
import {
  getAuth,
  getRedirectResult,
  GoogleAuthProvider,
  signInWithPopup,
  signInWithRedirect,
  signOut,
  type Auth,
} from 'firebase/auth';
import { doc, getDocFromServer, getFirestore } from 'firebase/firestore';
import firebaseConfig from '../../firebase-applet-config.json';

const app = initializeApp(firebaseConfig);
export const db = getFirestore(app, firebaseConfig.firestoreDatabaseId);
export const auth = getAuth(app);
export const googleProvider = new GoogleAuthProvider();
googleProvider.setCustomParameters({ prompt: 'select_account' });

export enum OperationType {
  CREATE = 'create',
  UPDATE = 'update',
  DELETE = 'delete',
  LIST = 'list',
  GET = 'get',
  WRITE = 'write',
}

export interface FirestoreErrorInfo {
  error: string;
  operationType: OperationType;
  path: string | null;
  authInfo: {
    userId?: string | null;
    email?: string | null;
    emailVerified?: boolean | null;
    isAnonymous?: boolean | null;
    tenantId?: string | null;
    providerInfo?: {
      providerId?: string | null;
      email?: string | null;
    }[];
  };
}

export function handleFirestoreError(
  error: unknown,
  operationType: OperationType,
  path: string | null,
): never {
  const errInfo: FirestoreErrorInfo = {
    error: error instanceof Error ? error.message : String(error),
    authInfo: {
      userId: auth.currentUser?.uid,
      email: auth.currentUser?.email,
      emailVerified: auth.currentUser?.emailVerified,
      isAnonymous: auth.currentUser?.isAnonymous,
      tenantId: auth.currentUser?.tenantId,
      providerInfo:
        auth.currentUser?.providerData?.map((provider) => ({
          providerId: provider.providerId,
          email: provider.email,
        })) || [],
    },
    operationType,
    path,
  };
  console.error('Firestore Error: ', JSON.stringify(errInfo));
  throw new Error(JSON.stringify(errInfo));
}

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

const GOOGLE_REDIRECT_INTENT_KEY = 'flowledger:googleRedirectPending';

function markGoogleRedirectIntent() {
  try {
    sessionStorage.setItem(GOOGLE_REDIRECT_INTENT_KEY, '1');
  } catch {
    // Storage may be unavailable in restricted contexts; the redirect still runs.
  }
}

export function hasPendingGoogleRedirect(): boolean {
  try {
    return sessionStorage.getItem(GOOGLE_REDIRECT_INTENT_KEY) === '1';
  } catch {
    return false;
  }
}

function consumeGoogleRedirectIntent(): boolean {
  try {
    const pending = sessionStorage.getItem(GOOGLE_REDIRECT_INTENT_KEY) === '1';
    sessionStorage.removeItem(GOOGLE_REDIRECT_INTENT_KEY);
    return pending;
  } catch {
    return false;
  }
}

// Firebase loads Google's iframe/gapi helpers lazily before calling window.open.
// On a cold page that delay can exceed the browser's user-activation window and
// make signInWithPopup throw auth/popup-blocked. Warm the resolver on mount so
// the popup opens immediately when the user clicks.
let prewarmPromise: Promise<unknown> | null = null;

export function prewarmGoogleSignIn(): Promise<unknown> {
  if (!prewarmPromise) {
    try {
      // getAuth() stores the singleton BrowserPopupRedirectResolver instance here;
      // the exported browserPopupRedirectResolver is the class itself, not the instance.
      const resolver = (
        auth as unknown as {
          _popupRedirectResolver?: { _initialize(auth: Auth): Promise<unknown> };
        }
      )._popupRedirectResolver;
      prewarmPromise = resolver
        ? resolver._initialize(auth).catch((err) => {
            prewarmPromise = null;
            console.warn('Could not prewarm Google sign-in:', err);
          })
        : Promise.resolve();
    } catch (err) {
      prewarmPromise = null;
      console.warn('Could not prewarm Google sign-in:', err);
      return Promise.resolve();
    }
  }
  return prewarmPromise;
}

export async function signInWithGoogle() {
  try {
    return await signInWithPopup(auth, googleProvider);
  } catch (err: unknown) {
    const code = (err as { code?: string }).code;
    if (code === 'auth/popup-blocked') {
      // If the popup was blocked because Firebase helpers were still warming up,
      // wait for the prewarm and retry the popup while the click is still fresh.
      try {
        await prewarmGoogleSignIn();
        return await signInWithPopup(auth, googleProvider);
      } catch (retryErr: unknown) {
        if ((retryErr as { code?: string }).code !== 'auth/popup-blocked') {
          throw retryErr;
        }
      }
      markGoogleRedirectIntent();
      return signInWithRedirect(auth, googleProvider);
    }
    throw err;
  }
}

export async function resolveGoogleRedirect() {
  const expectedRedirect = consumeGoogleRedirectIntent();
  const result = await getRedirectResult(auth);
  if (!result && expectedRedirect) {
    throw new Error(
      'Google sign-in returned without creating a session. A browser extension or privacy setting is likely blocking Firebase auth storage. Disable popup/cookie blockers for this site or try a clean Chrome window.',
    );
  }
  return result;
}

export async function signOutUser() {
  return signOut(auth);
}
