import { useEffect, useRef, useState, type FormEvent } from 'react';
import { usesDataApi, usesGoogleEmergencyRedirect } from '../../firebase/gateway';
import { useLoginAccounts } from '../../hooks/useLoginAccounts';
import { authenticateUser, getGoogleEmergencyError, signInWithGoogleClient, type AuthUser } from '../../services/authService';
import { LoginAccountSelector } from './LoginAccountSelector';

interface AccountSignInProps {
  onSuccess: (user: AuthUser) => void;
  submitLabel: string;
  onPendingChange?: (pending: boolean) => void;
}

export function AccountSignIn({ onSuccess, submitLabel, onPendingChange }: AccountSignInProps) {
  const passwordEnabled = usesDataApi();
  const accounts = useLoginAccounts(passwordEnabled);
  const [username, setUsername] = useState('');
  const [error, setError] = useState(getGoogleEmergencyError);
  const [emergencyOpen, setEmergencyOpen] = useState(() => !passwordEnabled || Boolean(getGoogleEmergencyError()));
  const [pendingMethod, setPendingMethod] = useState<'password' | 'google' | null>(null);
  const pending = useRef(false);
  const passwordInput = useRef<HTMLInputElement>(null);
  const selected = accounts.users.find(account => account.username === username);

  useEffect(() => {
    if (username) passwordInput.current?.focus();
  }, [username]);

  const signIn = async (method: 'password' | 'google', verify: () => Promise<AuthUser>) => {
    if (pending.current) return;
    pending.current = true;
    setPendingMethod(method);
    onPendingChange?.(true);
    setError('');
    try {
      onSuccess(await verify());
    } catch (error) {
      const code = (error as { code?: string } | null)?.code;
      if (code === 'auth/popup-closed-by-user' || code === 'auth/cancelled-popup-request') {
        setError('Se cerró la ventana de Google antes de completar el acceso.');
      } else if (code === 'auth/popup-blocked') {
        setError('Permite las ventanas emergentes para continuar con Google.');
      } else if (code === 'auth/internal-error' || code === 'auth/network-request-failed') {
        setError('No se pudo conectar con Google. Intenta nuevamente o ingresa con tu contraseña.');
      } else {
        setError(error instanceof Error ? error.message : 'No se pudo iniciar sesión. Intenta nuevamente.');
      }
    } finally {
      pending.current = false;
      setPendingMethod(null);
      onPendingChange?.(false);
    }
  };

  const submitPassword = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!selected) return;
    const password = String(new FormData(event.currentTarget).get('password') ?? '');
    void signIn('password', async () => {
      const result = await authenticateUser(selected.username, password);
      if (!result.success || !result.user) throw new Error(result.error || 'Usuario o contraseña incorrectos.');
      return result.user;
    });
  };

  return <>
    {passwordEnabled && <LoginAccountSelector users={accounts.users} loading={accounts.loading}
      error={accounts.error} selectedUsername={selected?.username} disabled={pendingMethod !== null}
      onRetry={accounts.retry} onSelect={account => {
        setUsername(account.username);
        setError('');
        if (account.username === username) passwordInput.current?.focus();
      }} />}
    {error && <p role="alert" className="mb-4 rounded-xl border border-rose-300 bg-rose-50 p-3 text-sm font-medium text-rose-900">{error}</p>}
    {passwordEnabled && selected && !accounts.loading && (
      <form key={selected.username} onSubmit={submitPassword} className="mb-4 space-y-3">
        <label className="block text-sm font-medium text-slate-800">
          Contraseña de {selected.name}
          <input ref={passwordInput} name="password" type="password" autoComplete="current-password"
            required disabled={pendingMethod !== null} className="mt-1 w-full min-h-11 rounded-xl border border-[var(--border-control)] hover:border-[var(--border-control-hover)] bg-white px-3 py-2.5 text-slate-900 placeholder:text-slate-600 transition motion-reduce:transition-none disabled:bg-slate-100 disabled:opacity-60" />
        </label>
        <button type="submit" disabled={pendingMethod !== null}
          className="fx-sheen min-h-11 w-full rounded-xl bg-blue-700 px-4 py-3 text-sm font-bold text-white hover:bg-blue-800 shadow-sm hover:shadow-md transition motion-reduce:transition-none cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed">
          {pendingMethod === 'password' ? 'Verificando…' : submitLabel}
        </button>
      </form>
    )}
    <div className="border-t border-slate-200 pt-3">
      <button type="button" aria-expanded={emergencyOpen} disabled={pendingMethod !== null}
        onClick={() => { setEmergencyOpen(open => !open); setError(''); }}
        className="min-h-11 text-sm font-medium text-slate-700 hover:text-slate-900 underline underline-offset-4 transition motion-reduce:transition-none cursor-pointer disabled:opacity-50">
        Acceso de emergencia
      </button>
      {emergencyOpen && <button type="button" disabled={pendingMethod !== null}
        onClick={() => {
          if (usesGoogleEmergencyRedirect()) window.location.assign('/api/auth/google/start');
          else void signIn('google', signInWithGoogleClient);
        }}
        className="mt-1 min-h-11 block w-full rounded-xl border border-[var(--border-control)] bg-white px-4 py-3 text-sm font-semibold text-slate-800 hover:bg-slate-50 hover:border-[var(--border-control-hover)] transition motion-reduce:transition-none cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed">
        {pendingMethod === 'google' ? 'Conectando con Google…' : 'Ingresar con Google'}
      </button>}
    </div>
  </>;
}
