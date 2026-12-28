import React, { useState, useEffect, useRef } from 'react';
import {
  AuthUser,
  LoginAccount,
  authenticateUser,
  authenticateGoogleSession,
  authenticateWithGoogleFirebase,
  getLockoutStatus
} from '../services/authService';
import { usesDataApi } from '../firebase/gateway';
import { useLoginAccounts } from '../hooks/useLoginAccounts';
import { LoginAccountSelector } from './common/LoginAccountSelector';
import {
  Lock,
  Eye,
  EyeOff,
  Building2,
  ArrowRight,
  AlertCircle,
  KeyRound,
  ShieldAlert,
  Clock,
  ShieldCheck,
  Loader2
} from 'lucide-react';

interface LoginScreenProps {
  onLoginSuccess: (user: AuthUser) => void;
  sessionExpired?: boolean;
  sessionChanged?: boolean;
}

export const LoginScreen: React.FC<LoginScreenProps> = ({ onLoginSuccess, sessionExpired = false, sessionChanged = false }) => {
  const legacyServerAuth = usesDataApi();
  const [password, setPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [errorMessage, setErrorMessage] = useState('');
  const [isLoading, setIsLoading] = useState(false);
  const [selectedAccount, setSelectedAccount] = useState<LoginAccount | null>(null);
  const accounts = useLoginAccounts(legacyServerAuth);
  const [lockoutSeconds, setLockoutSeconds] = useState<number>(0);
  const passwordInputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (!legacyServerAuth) return;
    if (!accounts.loading && selectedAccount && !accounts.users.some(user => user.username === selectedAccount.username)) {
      setSelectedAccount(null);
      setPassword('');
    }
  }, [legacyServerAuth, accounts.loading, accounts.users, selectedAccount]);

  useEffect(() => {
    if (legacyServerAuth && selectedAccount && !lockoutSeconds) passwordInputRef.current?.focus();
  }, [legacyServerAuth, selectedAccount, lockoutSeconds]);

  useEffect(() => {
    if (!legacyServerAuth) return;
    const status = getLockoutStatus(selectedAccount?.username);
    setLockoutSeconds(status.isLocked ? status.remainingSeconds : 0);
  }, [legacyServerAuth, selectedAccount]);

  useEffect(() => {
    if (lockoutSeconds <= 0) return;
    const timer = setInterval(() => {
      setLockoutSeconds((prev) => {
        if (prev <= 1) {
          clearInterval(timer);
          setErrorMessage('');
          return 0;
        }
        return prev - 1;
      });
    }, 1000);
    return () => clearInterval(timer);
  }, [lockoutSeconds]);

  const handleSelectUser = (usr: LoginAccount) => {
    if (isLoading) return;
    setSelectedAccount(usr);
    setPassword('');
    setShowPassword(false);
    setErrorMessage('');
    passwordInputRef.current?.focus();
    const status = getLockoutStatus(usr.username);
    setLockoutSeconds(status.isLocked ? status.remainingSeconds : 0);
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (isLoading || !legacyServerAuth) return;
    setErrorMessage('');

    if (!selectedAccount || accounts.loading) {
      setErrorMessage('Por favor seleccione su usuario de la lista a continuación para iniciar sesión.');
      return;
    }

    const cleanPass = password.trim();
    if (!cleanPass) {
      setErrorMessage('Debe ingresar su contraseña personal para acceder al sistema.');
      return;
    }

    if (lockoutSeconds > 0) {
      setErrorMessage(`Acceso bloqueado. Espere ${lockoutSeconds} segundos antes de reintentar.`);
      return;
    }

    setIsLoading(true);
    try {
      const res = await authenticateUser(selectedAccount.username, cleanPass);
      if (res.success && res.user) {
        onLoginSuccess(res.user);
      } else {
        if (res.remainingSeconds && res.remainingSeconds > 0) {
          setLockoutSeconds(res.remainingSeconds);
        }
        setErrorMessage(res.error || 'Clave de acceso incorrecta. Verifique su clave e intente nuevamente.');
        setIsLoading(false);
      }
    } catch {
      setErrorMessage('Error de conexión al verificar credenciales. Intente nuevamente.');
      setIsLoading(false);
    }
  };

  const handleDirectGoogleSignIn = async () => {
    if (isLoading) return;
    setErrorMessage('');
    setIsLoading(true);
    try {
      const profile = await authenticateWithGoogleFirebase();
      onLoginSuccess(profile);
    } catch (err: any) {
      const code = String(err?.code || '');
      if (code === 'auth/popup-closed-by-user' || code === 'auth/cancelled-popup-request') {
        setErrorMessage('Se cerró la ventana de Google antes de completar el ingreso. Intente nuevamente.');
      } else if (code === 'auth/popup-blocked') {
        setErrorMessage('El navegador bloqueó la ventana emergente de Google. Habilite ventanas emergentes para este sitio e intente nuevamente.');
      } else {
        setErrorMessage(err?.message || 'No se pudo completar el inicio de sesión con Google.');
      }
    } finally {
      setIsLoading(false);
    }
  };

  const handleLegacyGoogleSignIn = async () => {
    if (!selectedAccount || isLoading || accounts.loading) return;
    setErrorMessage('');
    setIsLoading(true);
    try {
      const [{ GoogleAuthProvider, signInWithPopup, signOut }, { getFirebaseAuth }] = await Promise.all([
        import('firebase/auth'),
        import('../firebase/authClient')
      ]);
      const firebaseAuth = getFirebaseAuth();
      const provider = new GoogleAuthProvider();
      provider.setCustomParameters({ prompt: 'select_account' });
      const result = await signInWithPopup(firebaseAuth, provider);
      const matchedUser = result.user.emailVerified ? selectedAccount : null;
      if (!matchedUser) {
        await signOut(firebaseAuth).catch(() => {});
        setErrorMessage('Esta cuenta de Google no tiene acceso asignado. Seleccione su usuario e ingrese su clave.');
        return;
      }
      try {
        onLoginSuccess(await authenticateGoogleSession(matchedUser.username, await result.user.getIdToken()));
      } catch (sessionErr) {
        await signOut(firebaseAuth).catch(() => {});
        throw sessionErr;
      }
    } catch (err: any) {
      console.warn('Google sign-in status:', err?.message || err);
      setErrorMessage('No se completó el inicio con Google. Seleccione su usuario e ingrese su clave asignada.');
    } finally {
      setIsLoading(false);
    }
  };

  return (
    <div className="min-h-screen bg-gradient-to-br from-slate-900 via-slate-800 to-indigo-950 flex flex-col justify-center items-center p-4 sm:p-6 text-slate-100 selection:bg-blue-600 selection:text-white">
      <div className="w-full max-w-md">
        <div className="text-center mb-8">
          <div className="inline-flex items-center justify-center w-16 h-16 rounded-2xl bg-blue-600 shadow-xl shadow-blue-500/25 mb-4 ring-4 ring-blue-500/20">
            <Building2 className="w-8 h-8 text-white" />
          </div>
          <h1 className="text-2xl font-bold tracking-tight text-white sm:text-3xl">
            Gestión de Espacios
          </h1>
          <p className="text-sm text-slate-300 mt-1">
            Sistema de Reserva de Salas, Talleres y Cronogramas
          </p>
        </div>

        <div className="bg-white rounded-3xl shadow-2xl border border-slate-200/80 p-6 sm:p-8 text-slate-800">
          {(sessionExpired || sessionChanged) && <p role="status" className="mb-4 rounded-xl border border-amber-200 bg-amber-50 p-3 text-sm text-amber-900">
            {sessionChanged
              ? 'La sesión cambió o se cerró en otra pestaña. Inicia sesión nuevamente para continuar.'
              : 'Tu sesión venció. Inicia sesión nuevamente para continuar.'}
          </p>}
          <div className="flex items-center justify-between pb-4 mb-6 border-b border-slate-100">
            <div>
              <h2 className="text-lg font-bold text-slate-900 flex items-center gap-2">
                <Lock className="w-4.5 h-4.5 text-blue-600" />
                Acceso Autenticado
              </h2>
              <p className="text-xs text-slate-500 mt-0.5">
                {legacyServerAuth ? (
                  selectedAccount ? (
                    <span>Iniciando sesión como <strong className="text-blue-700">{selectedAccount.name}</strong></span>
                  ) : (
                    <span className="text-amber-700 font-medium">Seleccione su usuario a continuación</span>
                  )
                ) : (
                  <span>Ingresa con tu cuenta de Google autorizada</span>
                )}
              </p>
            </div>
            <span className="text-[11px] font-bold px-2.5 py-1 rounded-full bg-blue-50 text-blue-700 border border-blue-200">
              Seguro
            </span>
          </div>

          {errorMessage && (
            <div role="alert" className="mb-5 p-3.5 rounded-xl bg-rose-50 border border-rose-200 flex items-start gap-2.5 text-rose-700 text-xs font-semibold animate-fadeIn">
              <AlertCircle className="w-4.5 h-4.5 shrink-0 mt-0.5" />
              <div className="leading-snug">{errorMessage}</div>
            </div>
          )}

          {!legacyServerAuth ? (
            <div className="space-y-4">
              <button
                id="btn-google-login"
                type="button"
                onClick={handleDirectGoogleSignIn}
                disabled={isLoading}
                className="w-full py-3.5 px-4 bg-blue-600 hover:bg-blue-700 active:scale-[0.99] text-white font-bold text-sm rounded-xl shadow-md shadow-blue-500/20 transition flex items-center justify-center gap-2.5 cursor-pointer disabled:opacity-60 disabled:cursor-not-allowed"
              >
                {isLoading ? (
                  <>
                    <Loader2 className="w-4 h-4 animate-spin" />
                    <span>Verificando cuenta con Google...</span>
                  </>
                ) : (
                  <>
                    <ShieldCheck className="w-4.5 h-4.5" />
                    <span>Iniciar sesión con Google</span>
                    <ArrowRight className="w-4 h-4" />
                  </>
                )}
              </button>
              <p className="text-xs text-slate-500 leading-relaxed text-center">
                El acceso está protegido por Firebase Authentication y reglas de seguridad por rol. Solo cuentas de Google registradas en el sistema pueden ingresar.
              </p>
            </div>
          ) : (
            <>
              <LoginAccountSelector users={accounts.users} loading={accounts.loading} error={accounts.error}
                onRetry={accounts.retry} selectedUsername={selectedAccount?.username} onSelect={handleSelectUser} disabled={isLoading} />

              {lockoutSeconds > 0 && (
                <div className="mb-5 p-3.5 rounded-xl bg-amber-50 border border-amber-300 flex items-center gap-2.5 text-amber-800 text-xs font-bold animate-fadeIn">
                  <Clock className="w-4.5 h-4.5 text-amber-600 shrink-0 animate-pulse" />
                  <div className="leading-snug">
                    Protección contra fuerza bruta activa: intente de nuevo en <span className="text-amber-950 underline">{lockoutSeconds} segundos</span>.
                  </div>
                </div>
              )}

              <form onSubmit={handleSubmit} className="space-y-4">
                <div className="space-y-1.5">
                  <label htmlFor="login-password" className="block text-xs font-bold uppercase tracking-wider text-slate-700">
                    2. Contraseña de Acceso {selectedAccount ? `(${selectedAccount.name.split(' ')[0]})` : ''} *
                  </label>

                  <div className="relative rounded-xl shadow-xs">
                    <div className="absolute inset-y-0 left-0 pl-3.5 flex items-center pointer-events-none text-slate-500" aria-hidden="true">
                      <KeyRound className="w-4.5 h-4.5" />
                    </div>
                    <input
                      ref={passwordInputRef}
                      id="login-password"
                      type={showPassword ? 'text' : 'password'}
                      value={password}
                      disabled={!selectedAccount || accounts.loading || lockoutSeconds > 0 || isLoading}
                      required
                      onChange={(e) => {
                        setPassword(e.target.value);
                        setErrorMessage('');
                      }}
                      placeholder={
                        lockoutSeconds > 0
                          ? `Bloqueado temporalmente (${lockoutSeconds}s)`
                          : selectedAccount
                          ? `Ingrese clave de ${selectedAccount.name.split(' ')[0]}...`
                          : 'Seleccione un usuario arriba primero...'
                      }
                      className="w-full pl-10 pr-11 py-3 bg-slate-50 border border-slate-300 rounded-xl text-sm font-semibold text-slate-900 focus:outline-none focus:ring-2 focus:ring-blue-500 focus:bg-white transition disabled:opacity-60 disabled:cursor-not-allowed"
                      autoComplete="current-password"
                    />
                    <button
                      type="button"
                      onClick={() => setShowPassword(!showPassword)}
                      aria-label={showPassword ? 'Ocultar contraseña' : 'Mostrar contraseña'}
                      aria-pressed={showPassword}
                      className="absolute inset-y-0 right-0 px-3 min-w-[44px] flex items-center justify-center text-slate-600 hover:text-slate-900 transition cursor-pointer"
                      title={showPassword ? 'Ocultar contraseña' : 'Ver contraseña'}
                    >
                      {showPassword ? <EyeOff className="w-4 h-4" aria-hidden="true" /> : <Eye className="w-4 h-4" aria-hidden="true" />}
                    </button>
                  </div>
                  <p className="text-[11px] text-slate-500 flex items-center gap-1 pt-1">
                    <ShieldAlert className="w-3.5 h-3.5 text-slate-400 shrink-0" />
                    Máximo 5 intentos antes del bloqueo preventivo de 60 segundos.
                  </p>
                </div>

                <button
                  id="btn-login-submit"
                  type="submit"
                  disabled={isLoading || accounts.loading || !password.trim() || !selectedAccount || lockoutSeconds > 0}
                  className="w-full mt-2 py-3 px-4 bg-blue-600 hover:bg-blue-700 active:scale-[0.98] text-white font-bold text-sm rounded-xl shadow-md shadow-blue-500/20 transition flex items-center justify-center gap-2 cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed"
                >
                  {isLoading ? (
                    <span>Validando credenciales...</span>
                  ) : (
                    <>
                      <span>Ingresar al Sistema</span>
                      <ArrowRight className="w-4 h-4" />
                    </>
                  )}
                </button>
              </form>

              <div className="mt-5 pt-4 border-t border-slate-100">
                <button
                  type="button"
                  onClick={handleLegacyGoogleSignIn}
                  disabled={isLoading || accounts.loading || !selectedAccount}
                  className="w-full py-2.5 px-4 bg-white hover:bg-slate-50 border border-slate-300 text-slate-700 font-semibold text-xs rounded-xl shadow-xs transition flex items-center justify-center gap-2 cursor-pointer hover:border-slate-400"
                >
                  <ShieldCheck className="w-4 h-4 text-emerald-600" />
                  <span>Acceso Administrador con Google Workspace</span>
                </button>
              </div>
            </>
          )}
        </div>

        <div className="mt-6 text-center text-xs text-slate-400">
          <p>© {new Date().getFullYear()} Sistema Comunitario de Gestión de Espacios</p>
          <a href="/privacidad.html" className="underline underline-offset-2">Política de privacidad</a>
        </div>
      </div>
    </div>
  );
};
