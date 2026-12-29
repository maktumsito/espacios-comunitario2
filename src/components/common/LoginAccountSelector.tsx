import { Check } from 'lucide-react';
import type { LoginAccount } from '../../services/authService';

interface LoginAccountSelectorProps {
  users: readonly LoginAccount[];
  selectedUsername?: string;
  onSelect: (user: LoginAccount) => void;
  disabled?: boolean;
  loading: boolean;
  error: string;
  onRetry: () => void;
}

export function LoginAccountSelector({ users, selectedUsername, onSelect, disabled, loading, error, onRetry }: LoginAccountSelectorProps) {
  return <div className="mb-5">
    <p className="mb-2.5 text-xs font-bold text-slate-700">1. Haz clic en tu usuario</p>
    {loading ? (
      <div role="status" aria-label="Cargando usuarios" className="grid grid-cols-2 gap-2 sm:grid-cols-3 min-h-[232px]">
        {Array.from({ length: 6 }).map((_, idx) => (
          <div key={idx} className="min-h-[72px] p-2.5 rounded-xl border border-slate-200 bg-slate-50 animate-pulse motion-reduce:animate-none flex flex-col items-center justify-center gap-1.5">
            <span className="w-7 h-7 rounded-full bg-slate-200" />
            <span className="h-3 w-16 rounded bg-slate-200" />
          </div>
        ))}
        <span className="sr-only">Cargando usuarios...</span>
      </div>
    ) : error ? <div>
      <p role="alert" className="text-sm font-medium text-rose-800">{error}</p>
      <button type="button" onClick={onRetry} disabled={disabled} className="min-h-[44px] px-2 text-sm font-semibold text-blue-700 hover:text-blue-800 underline underline-offset-4 cursor-pointer disabled:opacity-50">Reintentar</button>
    </div> : !users.length ? <div>
      <p role="status" className="text-sm text-slate-600">No hay usuarios disponibles.</p>
      <button type="button" onClick={onRetry} disabled={disabled} className="min-h-[44px] px-2 text-sm font-semibold text-blue-700 hover:text-blue-800 underline underline-offset-4 cursor-pointer disabled:opacity-50">Actualizar usuarios</button>
    </div> : <div className="grid grid-cols-2 gap-2 sm:grid-cols-3" role="group" aria-label="Seleccionar usuario">
      {users.map(user => {
        const selected = selectedUsername === user.username;
        return <button key={user.username} type="button" onClick={() => onSelect(user)} disabled={disabled}
          aria-label={user.name} aria-pressed={selected}
          className={`min-h-[72px] p-2.5 rounded-xl border text-center transition motion-reduce:transition-none cursor-pointer relative disabled:opacity-50 disabled:cursor-not-allowed ${selected
            ? 'border-blue-700 bg-blue-50 ring-2 ring-blue-600/30'
            : 'border-[var(--border-control)] bg-slate-50 hover:bg-white hover:border-[var(--border-control-hover)]'}`}>
          {selected && <Check className="absolute top-1 right-1 w-4 h-4 text-blue-700" />}
          <span aria-hidden="true" className={`w-7 h-7 mx-auto rounded-full ${user.avatarColor || 'bg-blue-700'} text-white text-xs font-bold flex items-center justify-center mb-1.5`}>{user.initials}</span>
          <span className="block text-xs font-bold text-slate-900 break-words">{user.name}</span>
        </button>;
      })}
    </div>}
  </div>;
}
