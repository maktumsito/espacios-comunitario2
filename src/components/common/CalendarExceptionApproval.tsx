interface CalendarExceptionApprovalProps {
  id?: string;
  canApprove: boolean;
  approved: boolean;
  onChange: (approved: boolean) => void;
}

export function CalendarExceptionApproval({ id, canApprove, approved, onChange }: CalendarExceptionApprovalProps) {
  if (!canApprove) return <span>Requiere un administrador o coordinador.</span>;

  return (
    <button
      id={id}
      type="button"
      aria-pressed={approved}
      onClick={() => onChange(!approved)}
      className="min-h-11 rounded-lg border border-[var(--border-control)] bg-white px-3 text-xs font-semibold"
    >
      {approved ? 'Retirar autorización' : 'Autorizar excepción'}
    </button>
  );
}
