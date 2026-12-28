const dataApiDbStub = { __dataApi: true } as any;

/** Lazily loads the Firebase App client chunk only when a feature such as FCM needs it. */
export async function loadFirebaseApp() {
  const { getFirebaseApp } = await import('./appClient');
  return getFirebaseApp();
}

/**
 * In the browser, all Firestore reads/writes flow through the authenticated Express API
 * (firestore.rules denies 100% of direct client SDK traffic). Returning a lightweight
 * descriptor stub avoids bundling and initializing @firebase/firestore (~425 KB) and
 * IndexedDB multi-tab locks on cold page load.
 */
export function getDb(): any {
  return dataApiDbStub;
}

export async function testConnection(): Promise<void> {
  return;
}
