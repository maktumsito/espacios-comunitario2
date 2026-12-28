// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { LoginScreen } from '../LoginScreen';
import { PasswordPromptModal } from '../PasswordPromptModal';

const mocks = vi.hoisted(() => ({ accounts: vi.fn(), authenticate: vi.fn(), google: vi.fn() }));
vi.mock('../../services/authService', () => ({
  fetchLoginAccounts: mocks.accounts,
  authenticateUser: mocks.authenticate,
  getGoogleEmergencyError: () => '',
  signInWithGoogleClient: mocks.google,
}));
vi.mock('../../firebase/gateway', () => ({ usesDataApi: () => true, usesGoogleEmergencyRedirect: () => false }));

const users = [
  { username: 'ana.login', name: 'Ana Pérez', initials: 'AP', role: 'Coordinador', avatarColor: 'bg-blue-600' },
  { username: 'pedro.login', name: 'Pedro González', initials: 'PG', role: 'Auxiliar', avatarColor: 'bg-green-600' },
];

beforeEach(() => {
  vi.clearAllMocks();
  mocks.accounts.mockResolvedValue(users);
  mocks.authenticate.mockResolvedValue({ success: true, user: users[0] });
  mocks.google.mockResolvedValue(users[0]);
});
afterEach(cleanup);

function renderAccess(kind: string, onSuccess = vi.fn()) {
  render(kind === 'login' ? <LoginScreen onLoginSuccess={onSuccess} /> :
    <PasswordPromptModal isOpen onClose={vi.fn()} onSuccess={onSuccess} />);
  return onSuccess;
}

function submit(kind: string) {
  fireEvent.click(screen.getByRole('button', { name: kind === 'login' ? 'Ingresar' : 'Confirmar identidad' }));
}

it.each(['login', 'prompt'])('%s lists the users and requests the selected account password', async kind => {
  const onSuccess = renderAccess(kind);
  expect(screen.queryByLabelText(/Contraseña/)).toBeNull();
  const account = await screen.findByRole('button', { name: 'Ana Pérez' });
  expect(screen.getByRole('button', { name: 'Pedro González' })).toBeTruthy();
  fireEvent.click(account);
  expect(account.getAttribute('aria-pressed')).toBe('true');
  const password = screen.getByLabelText('Contraseña de Ana Pérez');
  expect(document.activeElement).toBe(password);
  fireEvent.change(password, { target: { value: 'personal-password' } });
  submit(kind);
  await waitFor(() => expect(onSuccess).toHaveBeenCalledWith(users[0]));
  expect(mocks.authenticate).toHaveBeenCalledExactlyOnceWith('ana.login', 'personal-password');
});

it.each(['login', 'prompt'])('%s clears the password when another user is selected', async kind => {
  renderAccess(kind);
  fireEvent.click(await screen.findByRole('button', { name: 'Ana Pérez' }));
  fireEvent.change(screen.getByLabelText('Contraseña de Ana Pérez'), { target: { value: 'anas-password' } });
  fireEvent.click(screen.getByRole('button', { name: 'Pedro González' }));
  expect((screen.getByLabelText('Contraseña de Pedro González') as HTMLInputElement).value).toBe('');
  expect(screen.getByRole('button', { name: 'Pedro González' }).getAttribute('aria-pressed')).toBe('true');
  expect(mocks.authenticate).not.toHaveBeenCalled();
});

it.each(['login', 'prompt'])('%s keeps the selected user after an incorrect password', async kind => {
  mocks.authenticate.mockResolvedValue({ success: false, error: 'Clave incorrecta' });
  const onSuccess = renderAccess(kind);
  fireEvent.click(await screen.findByRole('button', { name: 'Ana Pérez' }));
  fireEvent.change(screen.getByLabelText('Contraseña de Ana Pérez'), { target: { value: 'wrong-password' } });
  submit(kind);
  expect((await screen.findByRole('alert')).textContent).toContain('Clave incorrecta');
  expect(screen.getByRole('button', { name: 'Ana Pérez' }).getAttribute('aria-pressed')).toBe('true');
  expect(onSuccess).not.toHaveBeenCalled();
});

it.each(['login', 'prompt'])('%s retries a directory error and keeps Google under emergency access', async kind => {
  mocks.accounts.mockRejectedValueOnce(new Error('Unavailable'));
  const onSuccess = renderAccess(kind);
  expect((await screen.findByRole('alert')).textContent).toContain('lista de usuarios');
  fireEvent.click(screen.getByRole('button', { name: 'Reintentar' }));
  await screen.findByRole('button', { name: 'Ana Pérez' });
  expect(screen.queryByRole('button', { name: 'Ingresar con Google' })).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: 'Acceso de emergencia' }));
  fireEvent.click(screen.getByRole('button', { name: 'Ingresar con Google' }));
  await waitFor(() => expect(onSuccess).toHaveBeenCalledExactlyOnceWith(users[0]));
  expect(mocks.accounts).toHaveBeenCalledTimes(2);
  expect(mocks.authenticate).not.toHaveBeenCalled();
});
