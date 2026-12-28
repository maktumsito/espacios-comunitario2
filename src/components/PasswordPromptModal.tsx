import React, { useRef, useState } from 'react';
import type { AuthUser } from '../services/authService';
import { Lock, X } from 'lucide-react';
import { BaseModal } from './common/BaseModal';
import { AccountSignIn } from './common/AccountSignIn';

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
  const [isLoading, setIsLoading] = useState(false);
  const pendingRef = useRef(false);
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
      {isOpen && <AccountSignIn onSuccess={onSuccess} submitLabel="Confirmar identidad"
        onPendingChange={pending => { pendingRef.current = pending; setIsLoading(pending); }} />}
    </BaseModal>
  );
};
