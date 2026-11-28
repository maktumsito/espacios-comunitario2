import { initializeApp, getApps, getApp } from 'firebase/app';
import firebaseConfig from '../../firebase-applet-config.json';

const localTestMode =
  (import.meta as any).env?.VITE_LOCAL_TEST_MODE === 'true' ||
  (typeof process !== 'undefined' && process.env.VITE_LOCAL_TEST_MODE === 'true');

/** Returns the lazily initialized Firebase App instance for browser services. */
export function getFirebaseApp() {
  if (localTestMode) {
    return (
      getApps().find((app) => app.name === 'local-demo') ||
      initializeApp({ projectId: 'demo-espacios', apiKey: 'local-only', authDomain: 'localhost' }, 'local-demo')
    );
  }
  if (!getApps().length) {
    return initializeApp(firebaseConfig);
  }
  return getApp();
}
