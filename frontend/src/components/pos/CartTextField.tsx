import { X, type LucideIcon } from 'lucide-react';
import { useTranslations } from 'use-intl';

interface CartTextFieldProps {
  icon: LucideIcon;
  testId: string;
  value: string;
  placeholder: string;
  maxLength: number;
  onChange: (value: string) => void;
  /** Called when the field is cleared or left empty. */
  onCollapse: () => void;
}

/** One-line order text in the cart footer, shown when filled in or opened from its toggle. */
export function CartTextField({
  icon: Icon,
  testId,
  value,
  placeholder,
  maxLength,
  onChange,
  onCollapse,
}: CartTextFieldProps) {
  const tCommon = useTranslations('common');
  return (
    <div className="relative flex items-center">
      <Icon size={13} className="pointer-events-none absolute start-2 text-muted-foreground" />
      <input
        data-testid={testId}
        type="text"
        value={value}
        onChange={(e) => onChange(e.target.value.slice(0, maxLength))}
        onBlur={() => {
          if (!value.trim()) onCollapse();
        }}
        aria-label={placeholder}
        placeholder={placeholder}
        maxLength={maxLength}
        className="w-full h-7 ps-7 pe-7 text-xs border border-border bg-muted/40 rounded-md focus:outline-none focus:ring-1 focus:ring-brand/30 focus:border-brand"
      />
      <button
        type="button"
        onClick={() => {
          onChange('');
          onCollapse();
        }}
        aria-label={tCommon('clear')}
        className="absolute end-1.5 inline-flex h-5 w-5 items-center justify-center rounded text-muted-foreground hover:bg-muted hover:text-foreground"
      >
        <X size={12} />
      </button>
    </div>
  );
}

export function CartTextToggle({
  testId,
  label,
  icon: Icon,
  onClick,
}: {
  testId: string;
  label: string;
  /** Shows only this icon, for a second toggle on the narrow totals row. */
  icon?: LucideIcon;
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      data-testid={testId}
      onClick={onClick}
      aria-label={Icon ? label : undefined}
      title={label}
      className="inline-flex h-5 min-w-0 items-center gap-1 rounded border border-transparent px-1.5 text-[11px] text-muted-foreground transition-colors hover:border-border hover:bg-muted hover:text-foreground"
    >
      {Icon ? <Icon size={13} className="shrink-0" /> : <span className="truncate">+ {label}</span>}
    </button>
  );
}
