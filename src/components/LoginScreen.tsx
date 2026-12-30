import React, { useCallback, useRef, useState } from 'react';
import { Building2, Lock } from 'lucide-react';
import type { AuthUser } from '../services/authService';
import { AccountSignIn } from './common/AccountSignIn';
import { LOGIN_ATRIUM_IMAGE } from '../data/spaceVisuals';
import { AppMotionProvider, Card, MotionSurface } from './ui';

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
  const backdropRef = useRef<HTMLImageElement>(null);
  const [backdropFailed, setBackdropFailed] = useState(false);

  const handleMouseMove = useCallback((event: React.MouseEvent<HTMLDivElement>) => {
    const img = backdropRef.current;
    if (!img || backdropFailed || typeof window === 'undefined') return;
    if (
      window.matchMedia('(prefers-reduced-motion: reduce)').matches ||
      !window.matchMedia('(pointer: fine)').matches
    ) {
      return;
    }

    const { width, height, left, top } = event.currentTarget.getBoundingClientRect();
    if (!width || !height) return;
    const normX = ((event.clientX - left) / width - 0.5) * 2;
    const normY = ((event.clientY - top) / height - 0.5) * 2;
    const offsetX = Math.max(-12, Math.min(12, -normX * 10));
    const offsetY = Math.max(-10, Math.min(10, -normY * 8));
    img.style.transform = `translate3d(${offsetX.toFixed(1)}px, ${offsetY.toFixed(1)}px, 0) scale(1.05)`;
  }, [backdropFailed]);

  const handleMouseLeave = useCallback(() => {
    const img = backdropRef.current;
    if (!img) return;
    img.style.transform = 'translate3d(0px, 0px, 0) scale(1.04)';
  }, []);

  return (
    <div
      onMouseMove={handleMouseMove}
      onMouseLeave={handleMouseLeave}
      className="relative min-h-screen overflow-hidden bg-gradient-to-br from-slate-900 via-slate-800 to-indigo-950 flex flex-col justify-center items-center p-4 sm:p-6 text-slate-100 selection:bg-blue-600 selection:text-white"
    >
      {/* Full-bleed architectural backdrop with subtle cursor depth */}
      <div aria-hidden="true" className="pointer-events-none absolute inset-0 overflow-hidden">
        {!backdropFailed && (
          <img
            ref={backdropRef}
            src={LOGIN_ATRIUM_IMAGE}
            alt=""
            loading="eager"
            decoding="async"
            referrerPolicy="no-referrer"
            onError={() => setBackdropFailed(true)}
            className="h-full w-full object-cover object-[55%_60%] scale-[1.04] transition-transform duration-300 ease-out will-change-transform motion-reduce:transform-none motion-reduce:transition-none"
          />
        )}
        <div className="absolute inset-0 bg-gradient-to-b from-slate-950/75 via-slate-900/52 to-slate-950/80" />
        <div className="absolute inset-0 bg-[radial-gradient(circle_at_50%_20%,rgba(15,23,42,0.38),transparent_65%)]" />
      </div>

      <AppMotionProvider>
        <MotionSurface className="relative z-10 w-full max-w-md" offsetY={10}>
          <div className="text-center mb-7">
            <div className="inline-flex items-center justify-center w-16 h-16 rounded-2xl bg-blue-600/95 backdrop-blur-sm shadow-xl shadow-blue-950/40 mb-4 ring-1 ring-white/30">
              <Building2 className="w-8 h-8 text-white" />
            </div>
            <h1 className="text-2xl font-bold tracking-tight text-white sm:text-3xl drop-shadow-sm">
              Gestión de Espacios
            </h1>
            <p className="text-sm text-slate-200 mt-1 drop-shadow-sm">
              Sistema de Reserva de Salas, Talleres y Cronogramas
            </p>
          </div>

          <Card
            variant="glass"
            className="p-6 sm:p-9 text-slate-800 transition-shadow duration-200 ease-out motion-reduce:transition-none"
          >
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
          </Card>

          <div className="mt-6 text-center text-xs text-slate-200/90 space-y-1 drop-shadow-sm">
            <p>© {new Date().getFullYear()} Sistema Comunitario de Gestión de Espacios</p>
            <a
              href="/privacidad.html"
              className="inline-flex min-h-11 items-center px-2 underline underline-offset-2 text-slate-100 hover:text-white rounded-md transition motion-reduce:transition-none focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-blue-400"
            >
              Política de privacidad
            </a>
          </div>
        </MotionSurface>
      </AppMotionProvider>
    </div>
  );
};
