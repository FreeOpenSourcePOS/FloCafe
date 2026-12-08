'use client';

import { Fragment, type RefObject } from 'react';
import {
  Bot,
  Boxes,
  ChefHat,
  ClipboardList,
  Clock,
  CornerDownLeft,
  Grid3X3,
  HelpCircle,
  LayoutDashboard,
  LifeBuoy,
  Lock,
  LockOpen,
  MessageCircle,
  Monitor,
  Moon,
  Package,
  Printer,
  Receipt,
  ScrollText,
  Search,
  Settings,
  ShoppingCart,
  Sparkles,
  Sun,
  UserCog,
  Users,
} from 'lucide-react';
import { cn } from '@/lib/utils';
import type {
  CommandPaletteCategory,
  CommandPaletteIconName,
  CommandPaletteItem,
  CommandPaletteItemKind,
} from './types';

function ItemIcon({
  name,
  isDarkTheme,
  className,
}: {
  name: CommandPaletteIconName;
  isDarkTheme: boolean;
  className?: string;
}) {
  const iconProps = { className: cn('size-4 shrink-0', className), 'aria-hidden': true as const };
  switch (name) {
    case 'pos':
      return <ShoppingCart {...iconProps} />;
    case 'dashboard':
      return <LayoutDashboard {...iconProps} />;
    case 'channel-orders':
      return <ScrollText {...iconProps} />;
    case 'orders':
      return <ClipboardList {...iconProps} />;
    case 'whatsapp':
      return <MessageCircle {...iconProps} />;
    case 'products':
      return <Package {...iconProps} />;
    case 'inventory':
      return <Boxes {...iconProps} />;
    case 'expenses':
      return <Receipt {...iconProps} />;
    case 'tables':
      return <Grid3X3 {...iconProps} />;
    case 'kds':
      return <ChefHat {...iconProps} />;
    case 'customers':
      return <Users {...iconProps} />;
    case 'staff':
      return <UserCog {...iconProps} />;
    case 'audit':
      return <ScrollText {...iconProps} />;
    case 'support':
      return <LifeBuoy {...iconProps} />;
    case 'settings':
      return <Settings {...iconProps} />;
    case 'printer':
      return <Printer {...iconProps} />;
    case 'cash-drawer':
      return <LockOpen {...iconProps} />;
    case 'theme':
      return isDarkTheme ? <Sun {...iconProps} /> : <Moon {...iconProps} />;
    case 'lock':
      return <Lock {...iconProps} />;
    case 'ai':
      return <Bot {...iconProps} />;
    case 'tour':
      return <HelpCircle {...iconProps} />;
    case 'shift':
      return <Clock {...iconProps} />;
    case 'kds-window':
      return <Monitor {...iconProps} />;
    case 'whats-new':
      return <Sparkles {...iconProps} />;
  }
}

export interface CommandPaletteResultsProps {
  items: readonly CommandPaletteItem[];
  activeIndex: number;
  selectedIndex: number;
  category: CommandPaletteCategory;
  showSectionHeaders: boolean;
  isDarkTheme: boolean;
  listboxId: string;
  listboxRef: RefObject<HTMLDivElement | null>;
  resultsLabel: string;
  emptyTitle: string;
  emptyHint: string;
  badgeLabels: Record<CommandPaletteItemKind, string>;
  sectionLabels: Record<CommandPaletteItemKind, string>;
  onSelectIndex: (index: number) => void;
  onExecuteItem: (item: CommandPaletteItem) => void;
}

export function CommandPaletteResults({
  items,
  activeIndex,
  selectedIndex,
  category,
  showSectionHeaders,
  isDarkTheme,
  listboxId,
  listboxRef,
  resultsLabel,
  emptyTitle,
  emptyHint,
  badgeLabels,
  sectionLabels,
  onSelectIndex,
  onExecuteItem,
}: CommandPaletteResultsProps) {
  if (items.length === 0) {
    return (
      <div className="max-h-[min(56vh,400px)] overflow-y-auto overscroll-contain p-2">
        <div
          data-testid="command-palette-empty"
          className="flex flex-col items-center justify-center gap-1.5 px-4 py-10 text-center"
        >
          <Search className="size-6 text-muted-foreground/60" aria-hidden="true" />
          <p className="text-sm font-medium text-foreground">{emptyTitle}</p>
          <p className="text-xs text-muted-foreground">{emptyHint}</p>
        </div>
      </div>
    );
  }

  const renderOption = (item: CommandPaletteItem, index: number) => {
    const isSelected = index === activeIndex;
    const optionId = `${listboxId}-option-${item.id}`;
    return (
      <div
        key={item.id}
        id={optionId}
        role="option"
        aria-selected={isSelected}
        data-testid={`command-palette-item-${item.id}`}
        data-active={isSelected ? 'true' : 'false'}
        onPointerMove={() => {
          if (selectedIndex !== index) {
            onSelectIndex(index);
          }
        }}
        onClick={() => onExecuteItem(item)}
        className={cn(
          'flex cursor-pointer items-center gap-3 rounded-lg px-3 py-2.5 text-start transition-colors',
          isSelected
            ? 'bg-selected-row text-foreground ring-1 ring-inset ring-brand/25 dark:ring-indigo-400/30'
            : 'text-foreground hover:bg-accent/60',
        )}
      >
        <span
          className={cn(
            'flex size-8 shrink-0 items-center justify-center rounded-lg border transition-colors',
            isSelected
              ? 'border-border bg-background text-foreground shadow-2xs'
              : 'border-border/60 bg-muted/60 text-muted-foreground',
          )}
        >
          <ItemIcon name={item.icon} isDarkTheme={isDarkTheme} />
        </span>

        <div className="min-w-0 flex-1 text-start">
          <div className="truncate text-sm font-medium text-foreground">{item.title}</div>
          <div className="truncate text-xs text-muted-foreground">
            {item.kind === 'pages' ? (
              <span className="ltr-island inline-block">{item.subtitle}</span>
            ) : (
              item.subtitle
            )}
          </div>
        </div>

        <div className="ms-auto flex shrink-0 items-center gap-2">
          {category === 'all' && (
            <span className="rounded-md border border-border/70 bg-background/80 px-2 py-0.5 text-[10px] font-medium text-muted-foreground">
              {badgeLabels[item.kind]}
            </span>
          )}
          {isSelected && (
            <CornerDownLeft
              className="rtl-flip size-3.5 shrink-0 text-muted-foreground"
              aria-hidden="true"
            />
          )}
        </div>
      </div>
    );
  };

  if (!showSectionHeaders) {
    return (
      <div
        ref={listboxRef}
        id={listboxId}
        role="listbox"
        aria-label={resultsLabel}
        data-testid="command-palette-listbox"
        className="max-h-[min(56vh,400px)] overflow-y-auto overscroll-contain p-2"
      >
        {items.map((item, index) => (
          <Fragment key={item.id}>{renderOption(item, index)}</Fragment>
        ))}
      </div>
    );
  }

  const groups: Array<{
    kind: CommandPaletteItemKind;
    entries: Array<{ item: CommandPaletteItem; index: number }>;
  }> = [];
  for (let index = 0; index < items.length; index += 1) {
    const item = items[index];
    const last = groups[groups.length - 1];
    if (!last || last.kind !== item.kind) {
      groups.push({ kind: item.kind, entries: [{ item, index }] });
    } else {
      last.entries.push({ item, index });
    }
  }

  return (
    <div
      ref={listboxRef}
      id={listboxId}
      role="listbox"
      aria-label={resultsLabel}
      data-testid="command-palette-listbox"
      className="max-h-[min(56vh,400px)] overflow-y-auto overscroll-contain p-2"
    >
      {groups.map((group, groupIndex) => {
        const headingId = `${listboxId}-group-${group.kind}`;
        return (
          <div key={group.kind} role="group" aria-labelledby={headingId}>
            <div
              id={headingId}
              role="presentation"
              aria-hidden="true"
              className={cn(
                'px-3 pb-1 text-[11px] font-semibold uppercase tracking-wider text-muted-foreground text-start',
                groupIndex > 0 ? 'pt-3' : 'pt-1',
              )}
            >
              {sectionLabels[group.kind]}
            </div>
            {group.entries.map(({ item, index }) => renderOption(item, index))}
          </div>
        );
      })}
    </div>
  );
}
