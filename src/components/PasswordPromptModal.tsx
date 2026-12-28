import React, { useState, useRef } from 'react';
import { AuthUser, authenticateUser, signInWithGoogleClient } from '../services/authService';
import { usesDataApi } from '../firebase/gateway';
import { BaseModal } from './common/BaseModal';
import { Lock, ArrowRight, AlertCircle, X, ShieldCheck } from 'lucide-react';

interface PasswordPromptModalProps {
  isOpen: boolean;
  onClose: () => void;
  onSuccess: (user: AuthUser) => void;
  actionDescription?: string;
}

export const PasswordPromptModal: React.FC<PasswordPromptModalProps> = ({
  isOpen,
  onClose,
  onSuccess,
  actionDescription = 'editar o crear reservas',
}) => {
  const [errorMessage, setErrorMessage] = useState('');
  const [isLoading, setIsLoading] = useState(false);
  const pendingRef = useRef(false);

  if (!isOpen) return null;
  const passwordEnabled = usesDataApi();

  const confirm = async (verify: () => Promise<AuthUser>) => {
    if (pendingRef.current) return;
    setErrorMessage('');
    pendingRef.current = true;
    setIsLoading(true);
    try {
      const user = await verify();
      onSuccess(user);
    } catch (err: any) {
      setErrorMessage(
        err instanceof Error && err.message
          ? err.message
          : 'No se pudo validar tu cuenta. Intenta nuevamente.',
      );
    } finally {
      pendingRef.current = false;
      setIsLoading(false);
    }
  };

  const handlePasswordConfirmation = (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const fields = new FormData(event.currentTarget);
    void confirm(async () => {
      const result = await authenticateUser(String(fields.get('username') ?? ''), String(fields.get('password') ?? ''));
      if (!result.success || !result.user) throw new Error(result.error || 'No se pudo confirmar tu cuenta.');
      return result.user;
    });
  };

  const close = () => {
    if (!pendingRef.current) onClose();
  };

  const headerElement = (
    <div className="bg-gradient-to-r from-slate-900 to-indigo-950 p-5 text-white flex items-center justify-between shrink-0">
      <div className="flex items-center space-x-3">
        <div className="w-10 h-10 rounded-xl bg-blue-600/90 flex items-center justify-center text-white shadow-xs">
          <Lock className="w-5 h-5" />
        </div>
        <div>
          <h3 className="font-bold text-base text-white">Confirmar Identidad</h3>
          <p className="text-xs text-slate-300">Para {actionDescription}</p>
        </div>
      </div>
      <button
        onClick={close}
        disabled={isLoading}
        className="min-h-[44px] min-w-[44px] p-2 rounded-lg text-slate-400 hover:text-white hover:bg-white/10 transition cursor-pointer flex items-center justify-center"
        aria-label="Cerrar modal de autenticación"
      >
        <X className="w-5 h-5" />
      </button>
    </div>
  );

  return (
    <BaseModal
      isOpen={isOpen}
      onClose={close}
      maxWidth="md"
      layer="nested"
      customHeader={headerElement}
      containerClassName="rounded-2xl border border-slate-200 overflow-hidden text-slate-800"
      bodyClassName="p-6"
    >
      <div className="mb-4 p-3 rounded-xl bg-blue-50/80 border border-blue-200/80 text-blue-900 text-xs leading-relaxed flex items-start gap-2.5">
        <ShieldCheck className="w-4 h-4 text-blue-600 shrink-0 mt-0.5" />
        <span>
          {passwordEnabled ? 'Confirma tu identidad con una cuenta autorizada para habilitar la edición.'
            : 'Confirma tu sesión con una cuenta de Google autorizada para habilitar la edición.'}
        </span>
      </div>

      {errorMessage && (
        <div
          role="alert"
          className="mb-4 p-3 rounded-xl bg-rose-50 border border-rose-200 flex items-start gap-2 text-rose-700 text-xs font-medium"
        >
          <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
          <span>{errorMessage}</span>
        </div>
      )}

      {passwordEnabled && (
        <form onSubmit={handlePasswordConfirmation} className="mb-4 space-y-3">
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
            Confirmar con contraseña
          </button>
        </form>
      )}
      <div className="flex items-center justify-end space-x-2 pt-2">
        <button
          type="button"
          onClick={close}
          disabled={isLoading}
          className="min-h-[44px] px-4 py-2.5 rounded-xl border border-slate-200 text-slate-700 hover:bg-slate-100 font-semibold text-xs sm:text-sm transition cursor-pointer"
        >
          Cancelar
        </button>
        <button
          id="btn-confirm-password"
          type="button"
          onClick={() => void confirm(signInWithGoogleClient)}
          disabled={isLoading}
          className="min-h-[44px] px-5 py-2.5 bg-blue-600 hover:bg-blue-700 text-white font-semibold text-xs sm:text-sm rounded-xl shadow-xs transition flex items-center gap-1.5 cursor-pointer active:scale-95 disabled:opacity-50 disabled:cursor-not-allowed"
        >
          <span>Confirmar con Google</span>
          <ArrowRight className="w-3.5 h-3.5" />
        </button>
      </div>
    </BaseModal>
  );
};
