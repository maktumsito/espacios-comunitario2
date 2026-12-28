import { afterEach, beforeEach, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  initializeApp: vi.fn((_options: unknown, name: string) => ({ name })),
  settings: vi.fn(),
  getFirestore: vi.fn(),
  getAuth: vi.fn(() => ({ verifyIdToken: vi.fn() })),
  applicationDefault: vi.fn(() => ({ getAccessToken: vi.fn() })),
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
  vi.stubEnv('ENABLE_SERVER_AUTH', 'false');
  mocks.getFirestore.mockReturnValue({ settings: mocks.settings });
});
afterEach(() => vi.unstubAllEnvs());

it('initializes projectId-only Auth verification and disables Admin Firestore outside emulator mode', async () => {
  const config = (await import('../../firebase-applet-config.json')).default;
  const { serverAuth, getServerDatabase } = await import('../database');
  serverAuth();
  expect(mocks.initializeApp).toHaveBeenCalledWith(
    { projectId: config.projectId }, 'firebase-token-verifier');
  expect(() => getServerDatabase()).toThrow(/desactivado/i);
  expect(mocks.getFirestore).not.toHaveBeenCalled();
});

it('connects to the existing named production database with ADC when enabled', async () => {
  vi.stubEnv('ENABLE_SERVER_AUTH', 'true');
  const config = (await import('../../firebase-applet-config.json')).default;
  const { getServerDatabase } = await import('../database');
  getServerDatabase();
  expect(mocks.applicationDefault).toHaveBeenCalledOnce();
  expect(mocks.getFirestore).toHaveBeenCalledWith({ name: 'trusted-server' }, config.firestoreDatabaseId);
});

it.each(['test-mode', 'explicit-host'])('keeps %s isolated in the demo emulator database', async mode => {
  if (mode === 'test-mode') vi.stubEnv('VITE_LOCAL_TEST_MODE', 'true');
  else vi.stubEnv('FIRESTORE_EMULATOR_HOST', '127.0.0.1:8087');
  const { getServerDatabase } = await import('../database');
  getServerDatabase();
  expect(mocks.initializeApp).toHaveBeenCalledWith({ projectId: 'demo-espacios' }, 'trusted-demo-server');
  expect(mocks.getFirestore).toHaveBeenCalledWith({ name: 'trusted-demo-server' }, '(default)');
});
