import React, { useState } from 'react';
import { AuthUser, authenticateUser, signInWithGoogleClient } from '../services/authService';
import { usesDataApi } from '../firebase/gateway';
import { Lock, Building2, AlertCircle, ShieldCheck, ArrowRight } from 'lucide-react';

interface LoginScreenProps {
  onLoginSuccess: (user: AuthUser) => void;
  sessionExpired?: boolean;
  sessionChanged?: boolean;
}

export const LoginScreen: React.FC<LoginScreenProps> = ({
  onLoginSuccess,
  sessionExpired = false,
  sessionChanged = false,
}) => {
  const [errorMessage, setErrorMessage] = useState('');
  const [pendingMethod, setPendingMethod] = useState<'password' | 'google' | null>(null);
  const isLoading = pendingMethod !== null;
  const passwordEnabled = usesDataApi();

  const handlePasswordSignIn = async (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (isLoading) return;
    const fields = new FormData(event.currentTarget);
    setErrorMessage('');
    setPendingMethod('password');
    try {
      const result = await authenticateUser(String(fields.get('username') ?? ''), String(fields.get('password') ?? ''));
      if (result.success && result.user) onLoginSuccess(result.user);
      else setErrorMessage(result.error || 'No se pudo iniciar sesión. Intenta nuevamente.');
    } finally {
      setPendingMethod(null);
    }
  };

  const handleGoogleSignIn = async () => {
    if (isLoading) return;
    setErrorMessage('');
    setPendingMethod('google');
    try {
      const user = await signInWithGoogleClient();
      onLoginSuccess(user);
    } catch (err: any) {
      const code = String(err?.code || '');
      if (code === 'auth/popup-closed-by-user' || code === 'auth/cancelled-popup-request') {
        setErrorMessage('Se cerró la ventana de inicio de sesión antes de completar el acceso.');
      } else if (code === 'auth/popup-blocked') {
        setErrorMessage('El navegador bloqueó la ventana emergente de Google. Habilita ventanas emergentes e intenta nuevamente.');
      } else {
        setErrorMessage(
          err instanceof Error && err.message
            ? err.message
            : 'No se pudo completar el inicio de sesión con Google. Intenta nuevamente.',
        );
      }
    } finally {
      setPendingMethod(null);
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
          {(sessionExpired || sessionChanged) && (
            <p
              role="status"
              className="mb-4 rounded-xl border border-amber-200 bg-amber-50 p-3 text-sm text-amber-900"
            >
              {sessionChanged
                ? 'La sesión cambió o se cerró en otra pestaña. Inicia sesión nuevamente para continuar.'
                : 'Tu sesión venció. Inicia sesión nuevamente para continuar.'}
            </p>
          )}

          <div className="flex items-center justify-between pb-4 mb-6 border-b border-slate-100">
            <div>
              <h2 className="text-lg font-bold text-slate-900 flex items-center gap-2">
                <Lock className="w-4.5 h-4.5 text-blue-600" />
                Acceso Autenticado
              </h2>
              <p className="text-xs text-slate-500 mt-0.5">
                {passwordEnabled ? 'Ingresa con tu usuario habitual o con Google' : 'Ingresa con tu cuenta autorizada de Google'}
              </p>
            </div>
          </div>

          {errorMessage && (
            <div
              role="alert"
              className="mb-5 p-3.5 rounded-xl bg-rose-50 border border-rose-200 flex items-start gap-2.5 text-rose-700 text-xs font-semibold"
            >
              <AlertCircle className="w-4.5 h-4.5 shrink-0 mt-0.5" />
              <div className="leading-snug">{errorMessage}</div>
            </div>
          )}

          {passwordEnabled && (
            <form onSubmit={handlePasswordSignIn} className="mb-4 space-y-3">
              <label className="block text-sm font-medium">
                Usuario
                <input name="username" autoComplete="username" maxLength={150} required disabled={isLoading}
                  className="mt-1 w-full rounded-xl border border-slate-300 px-3 py-2.5" />
              </label>
              <label className="block text-sm font-medium">
                Contraseña
                <input name="password" type="password" autoComplete="current-password" required disabled={isLoading}
                  className="mt-1 w-full rounded-xl border border-slate-300 px-3 py-2.5" />
              </label>
              <button type="submit" disabled={isLoading}
                className="w-full rounded-xl bg-slate-900 px-4 py-3 text-sm font-bold text-white hover:bg-slate-800 disabled:opacity-50">
                {pendingMethod === 'password' ? 'Verificando credenciales…' : 'Ingresar'}
              </button>
            </form>
          )}

          <button
            id="btn-login-google"
            type="button"
            onClick={handleGoogleSignIn}
            disabled={isLoading}
            className="w-full py-3.5 px-4 bg-blue-600 hover:bg-blue-700 active:scale-[0.98] text-white font-bold text-sm rounded-xl shadow-md shadow-blue-500/20 transition flex items-center justify-center gap-2.5 cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed"
          >
            <ShieldCheck className="w-5 h-5 shrink-0" />
            <span>{pendingMethod === 'google' ? 'Verificando cuenta de Google…' : 'Ingresar con Google'}</span>
            {!isLoading && <ArrowRight className="w-4 h-4 shrink-0" />}
          </button>

          <p className="mt-4 text-xs text-slate-500 leading-relaxed text-center">
            Solo las cuentas autorizadas en el directorio de usuarios pueden consultar o administrar reservas.
          </p>
        </div>

        <div className="mt-6 text-center text-xs text-slate-400">
          <p>© {new Date().getFullYear()} Sistema Comunitario de Gestión de Espacios</p>
          <a href="/privacidad.html" className="underline underline-offset-2">
            Política de privacidad
          </a>
        </div>
      </div>
    </div>
  );
};
