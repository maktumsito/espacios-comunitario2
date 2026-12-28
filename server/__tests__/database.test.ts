import { afterEach, beforeEach, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  initializeApp: vi.fn((_options: unknown, name: string) => ({ name })),
  settings: vi.fn(),
  getFirestore: vi.fn(),
  getAuth: vi.fn(() => ({ verifyIdToken: vi.fn() })),
}));
vi.mock('firebase-admin/app', () => ({ ...mocks, getApps: () => [] }));
vi.mock('firebase-admin/firestore', () => ({ getFirestore: mocks.getFirestore }));
vi.mock('firebase-admin/auth', () => ({ getAuth: mocks.getAuth }));
vi.mock('../../src/firebase/config', () => { throw new Error('Client database used on server'); });

beforeEach(() => {
  vi.resetModules();
  vi.clearAllMocks();
  vi.stubEnv('VITE_LOCAL_TEST_MODE', 'false');
  vi.stubEnv('FIRESTORE_EMULATOR_HOST', '');
  mocks.getFirestore.mockReturnValue({ settings: mocks.settings });
});
afterEach(() => vi.unstubAllEnvs());

it('disables server Admin Firestore on Starter Tier while allowing IAM-free ID token verification', async () => {
  const config = (await import('../../firebase-applet-config.json')).default;
  const { getServerDatabase, isServerFirestoreEnabled, serverAuth } = await import('../database');
  expect(isServerFirestoreEnabled()).toBe(false);
  expect(() => getServerDatabase()).toThrow(/Starter Tier/i);
  serverAuth();
  expect(mocks.initializeApp).toHaveBeenCalledWith(
    { projectId: config.projectId },
    'firebase-token-verifier',
  );
  expect(mocks.getFirestore).not.toHaveBeenCalled();
});

it.each(['test-mode', 'explicit-host'])('keeps %s isolated in the demo emulator database', async mode => {
  if (mode === 'test-mode') vi.stubEnv('VITE_LOCAL_TEST_MODE', 'true');
  else vi.stubEnv('FIRESTORE_EMULATOR_HOST', '127.0.0.1:8087');
  const { getServerDatabase, isServerFirestoreEnabled } = await import('../database');
  expect(isServerFirestoreEnabled()).toBe(true);
  getServerDatabase();
  expect(mocks.initializeApp).toHaveBeenCalledWith({ projectId: 'demo-espacios' }, 'trusted-demo-server');
  expect(mocks.getFirestore).toHaveBeenCalledWith({ name: 'trusted-demo-server' }, '(default)');
});
