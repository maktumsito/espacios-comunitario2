import React from 'react';
import { Building2, Lock } from 'lucide-react';
import type { AuthUser } from '../services/authService';
import { AccountSignIn } from './common/AccountSignIn';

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
                <Lock className="w-4.5 h-4.5 text-blue-700" aria-hidden="true" />
                Acceso Autenticado
              </h2>
              <p className="text-xs text-slate-600 mt-0.5">
                Selecciona tu nombre para iniciar sesión
              </p>
            </div>
          </div>

          <AccountSignIn onSuccess={onLoginSuccess} submitLabel="Ingresar" />
        </div>

        <div className="mt-6 text-center text-xs text-slate-300 space-y-1">
          <p>© {new Date().getFullYear()} Sistema Comunitario de Gestión de Espacios</p>
          <a
            href="/privacidad.html"
            className="inline-flex min-h-11 items-center px-2 underline underline-offset-2 text-slate-200 hover:text-white rounded-md transition motion-reduce:transition-none focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-blue-400"
          >
            Política de privacidad
          </a>
        </div>
      </div>
    </div>
  );
};
