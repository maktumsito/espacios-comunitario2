import React from 'react';

export interface EmptyStateAction {
  label: string;
  onClick: () => void;
  id?: string;
  icon?: React.ReactNode;
  variant?: 'primary' | 'secondary';
}

export interface EmptyStateProps {
  id?: string;
  icon?: React.ReactNode;
  title: string;
  description?: React.ReactNode;
  variant?: 'neutral' | 'filtered' | 'error' | 'success';
  action?: EmptyStateAction;
  secondaryAction?: EmptyStateAction;
  className?: string;
  compact?: boolean;
  role?: 'status' | 'alert';
}

const VARIANT_STYLES: Record<NonNullable<EmptyStateProps['variant']>, {
  container: string;
  iconWrap: string;
  title: string;
  description: string;
}> = {
  neutral: {
    container: 'bg-white border border-slate-200 text-slate-900',
    iconWrap: 'bg-slate-100 text-slate-600 border border-slate-200',
    title: 'text-slate-900',
    description: 'text-slate-600',
  },
  filtered: {
    container: 'bg-amber-50 border-2 border-amber-300 text-amber-950',
    iconWrap: 'bg-amber-100 text-amber-800 border border-amber-300',
    title: 'text-amber-950',
    description: 'text-amber-900',
  },
  error: {
    container: 'bg-rose-50 border border-rose-300 text-rose-950',
    iconWrap: 'bg-rose-100 text-rose-700 border border-rose-200',
    title: 'text-rose-950',
    description: 'text-rose-900',
  },
  success: {
    container: 'bg-emerald-50/70 border border-emerald-200 text-emerald-950',
    iconWrap: 'bg-emerald-100 text-emerald-800 border border-emerald-200',
    title: 'text-emerald-950',
    description: 'text-emerald-900',
  },
};

function renderActionButton(
  actionItem: EmptyStateAction,
  defaultVariant: 'primary' | 'secondary',
) {
  const buttonVariant = actionItem.variant ?? defaultVariant;
  const variantClasses = buttonVariant === 'primary'
    ? 'bg-blue-700 hover:bg-blue-800 text-white border border-blue-700 shadow-xs'
    : 'bg-white hover:bg-slate-50 text-slate-800 border border-[var(--border-control)] hover:border-[var(--border-control-hover)] shadow-2xs';

  return (
    <button
      id={actionItem.id}
      type="button"
      onClick={actionItem.onClick}
      className={`min-h-11 px-4 py-2 rounded-xl text-xs sm:text-sm font-semibold inline-flex items-center justify-center gap-2 transition motion-reduce:transition-none cursor-pointer focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-blue-700 ${variantClasses}`}
    >
      {actionItem.icon && <span aria-hidden="true" className="shrink-0">{actionItem.icon}</span>}
      <span>{actionItem.label}</span>
    </button>
  );
}

export const EmptyState: React.FC<EmptyStateProps> = ({
  id,
  icon,
  title,
  description,
  variant = 'neutral',
  action,
  secondaryAction,
  className = '',
  compact = false,
  role,
}) => {
  const styles = VARIANT_STYLES[variant];
  const resolvedRole = role ?? (variant === 'error' ? 'alert' : 'status');

  return (
    <div
      id={id}
      role={resolvedRole}
      aria-live={resolvedRole === 'alert' ? 'assertive' : 'polite'}
      className={`rounded-2xl text-center flex flex-col items-center justify-center ${
        compact ? 'px-4 py-5 gap-2.5' : 'px-6 py-8 gap-3'
      } ${styles.container} ${className}`}
    >
      {icon && (
        <div
          aria-hidden="true"
          className={`flex items-center justify-center rounded-2xl shrink-0 ${
            compact ? 'w-10 h-10' : 'w-12 h-12'
          } ${styles.iconWrap}`}
        >
          {icon}
        </div>
      )}

      <div className="space-y-1 max-w-md">
        <p className={`font-bold ${compact ? 'text-sm' : 'text-base'} ${styles.title}`}>
          {title}
        </p>
        {description && (
          <div className={`text-xs sm:text-sm leading-relaxed ${styles.description}`}>
            {description}
          </div>
        )}
      </div>

      {(action || secondaryAction) && (
        <div className="flex flex-wrap items-center justify-center gap-2.5 pt-1">
          {action && renderActionButton(action, 'primary')}
          {secondaryAction && renderActionButton(secondaryAction, 'secondary')}
        </div>
      )}
    </div>
  );
};
