'use client';

import { useEffect, useMemo, useRef, useState } from 'react';
import axios from 'axios';
import toast from 'react-hot-toast';
import { useTranslations } from 'use-intl';
import { SelectAllControl } from '@/components/settings/SelectAllControl';
import { Button } from '@/components/ui/button';
import api from '@/lib/api';
import { ROLE_LABEL_KEYS } from '@/lib/i18n-enums';
import type { Staff } from '@/lib/types';
import type { MenuAccessMode, MenuAccessSetting } from '@shared/menu-access';
import type { Role } from '@shared/role-permissions';

type CategoryRow = { id: string; name: string; parent_id: string | null };
type RoleRow = MenuAccessSetting & { role: Role };
type UserRow = MenuAccessSetting & { user_id: string };
type Payload = { roles: RoleRow[]; users: UserRow[]; categories: CategoryRow[] };
type Node = CategoryRow & { depth: number; ancestors: string[] };

/** Parents before their children; a category with a missing parent is shown at the top level. */
function flattenTree(categories: CategoryRow[]): Node[] {
  const known = new Set(categories.map((category) => category.id));
  const nodes: Node[] = [];
  const visit = (parentId: string | null, ancestors: string[]) => {
    for (const category of categories) {
      const parent =
        category.parent_id && known.has(category.parent_id) ? category.parent_id : null;
      if (parent !== parentId || ancestors.includes(category.id)) continue;
      nodes.push({ ...category, depth: ancestors.length, ancestors });
      visit(category.id, [...ancestors, category.id]);
    }
  };
  visit(null, []);
  return nodes;
}

/** Which menu categories each role, or one staff member, may sell. */
export function MenuAccessCard({ staff }: { staff: Staff[] }) {
  const t = useTranslations('menuAccess');
  const tStaff = useTranslations('staff');
  const tCommon = useTranslations('common');
  const tMatrix = useTranslations('permissionMatrix');
  const [data, setData] = useState<Payload | null>(null);
  const [target, setTarget] = useState('role:cashier');
  const [mode, setMode] = useState<MenuAccessMode>('all');
  const [selected, setSelected] = useState<string[]>([]);
  const [saving, setSaving] = useState(false);

  const targetRef = useRef<string | null>(null);

  const nodes = useMemo(() => flattenTree(data?.categories ?? []), [data]);
  const isUser = target.startsWith('user:');
  const id = target.slice(5);

  const show = (payload: Payload, nextTarget: string) => {
    const nextId = nextTarget.slice(5);
    const setting = nextTarget.startsWith('user:')
      ? payload.users.find((user) => user.user_id === nextId)
      : payload.roles.find((role) => role.role === nextId);
    const known = new Set(payload.categories.map((category) => category.id));
    targetRef.current = nextTarget;
    setTarget(nextTarget);
    setMode(setting?.mode ?? 'all');
    setSelected((setting?.category_ids ?? []).filter((category) => known.has(category)));
  };

  // `staff` is reloaded after a role change, a new account or a removal.
  useEffect(() => {
    let cancelled = false;
    api
      .get<Payload>('/authorization/menu-access')
      .then(({ data: payload }) => {
        if (cancelled) return;
        setData(payload);
        // Keep an edit in progress unless the person being edited is gone.
        const current = targetRef.current;
        const exists =
          current?.startsWith('role:') ||
          payload.users.some((user) => `user:${user.user_id}` === current);
        if (!exists) show(payload, 'role:cashier');
      })
      .catch(() => {
        if (!cancelled) toast.error(tCommon('somethingWrong'));
      });
    return () => {
      cancelled = true;
    };
  }, [staff, tCommon]);

  if (!data) return null;

  const saved = isUser
    ? data.users.find((user) => user.user_id === id)
    : data.roles.find((role) => role.role === id);
  const limitable = new Set(data.users.map((user) => user.user_id));

  const store = (setting: RoleRow | UserRow) => {
    const next =
      'role' in setting
        ? { ...data, roles: data.roles.map((r) => (r.role === setting.role ? setting : r)) }
        : { ...data, users: data.users.map((u) => (u.user_id === setting.user_id ? setting : u)) };
    setData(next);
    show(next, target);
  };

  const save = async () => {
    setSaving(true);
    try {
      const { data: setting } = await api.put(
        `/authorization/menu-access/${isUser ? 'users' : 'roles'}/${id}`,
        {
          mode,
          revision: saved?.revision,
          // A ticked parent already covers its subcategories.
          category_ids: nodes
            .filter(
              (n) => selected.includes(n.id) && !n.ancestors.some((a) => selected.includes(a)),
            )
            .map((n) => n.id),
        },
      );
      store(setting);
      toast.success(tCommon('done'));
    } catch (error) {
      const body = axios.isAxiosError(error) ? error.response?.data : null;
      if (body?.code === 'revision_conflict') {
        store({ ...saved, ...body.current });
        toast.error(t('conflict'));
      } else {
        toast.error(tCommon('failedToSave'));
      }
    } finally {
      setSaving(false);
    }
  };

  const modes: [MenuAccessMode, string][] = [
    ...(isUser ? [['inherit', t('useRole')] as [MenuAccessMode, string]] : []),
    ['all', t('all')],
    ['selected', t('selected')],
  ];

  return (
    <section
      className="mt-8 rounded-xl border border-border bg-card p-6"
      aria-labelledby="menu-access-title"
    >
      <div className="mb-5 flex flex-wrap items-start justify-between gap-3">
        <div>
          <h2 id="menu-access-title" className="font-semibold text-foreground">
            {t('title')}
          </h2>
          <p className="mt-1 text-sm text-muted-foreground">{t('description')}</p>
        </div>
        <Button
          size="sm"
          onClick={() => void save()}
          disabled={saving || (mode === 'selected' && selected.length === 0)}
        >
          {saving ? tCommon('saving') : tCommon('save')}
        </Button>
      </div>

      <label className="mb-4 block text-sm">
        <span className="mb-1 block font-medium text-foreground">{t('target')}</span>
        <select
          value={target}
          onChange={(event) => show(data, event.target.value)}
          disabled={saving}
          className="min-w-64 max-w-full rounded-lg border border-border bg-background px-3 py-2 text-sm"
        >
          <optgroup label={tMatrix('roleDefaultsTab')}>
            {data.roles.map(({ role }) => (
              <option key={role} value={`role:${role}`}>
                {tStaff(ROLE_LABEL_KEYS[role] as never)}
              </option>
            ))}
          </optgroup>
          <optgroup label={tMatrix('staffExceptionTab')}>
            {staff
              .filter((member) => limitable.has(String(member.id)))
              .map((member) => (
                <option key={member.id} value={`user:${member.id}`}>
                  {member.name} · {tStaff(ROLE_LABEL_KEYS[member.role] as never)}
                </option>
              ))}
          </optgroup>
        </select>
      </label>

      <fieldset disabled={saving} className="space-y-2 text-sm text-foreground">
        <legend className="sr-only">{t('title')}</legend>
        {modes.map(([value, label]) => (
          <label key={value} className="flex items-center gap-2">
            <input
              type="radio"
              name="menu-access-mode"
              checked={mode === value}
              onChange={() => setMode(value)}
            />
            {label}
          </label>
        ))}
        {mode === 'selected' && (
          <div className="ps-6">
            <p className="text-xs text-muted-foreground">{t('selectedHint')}</p>
            <SelectAllControl
              options={nodes.filter((node) => node.depth === 0).map((node) => node.id)}
              selected={selected}
              onChange={setSelected}
            />
            <div className="max-h-80 overflow-y-auto rounded-lg border border-border p-3">
              {nodes.map((node) => {
                const covered = node.ancestors.some((ancestor) => selected.includes(ancestor));
                return (
                  <label
                    key={node.id}
                    className="flex items-center gap-2 py-1"
                    style={{ paddingInlineStart: `${node.depth * 1.5}rem` }}
                  >
                    <input
                      type="checkbox"
                      checked={covered || selected.includes(node.id)}
                      disabled={covered}
                      onChange={(event) =>
                        setSelected((current) =>
                          event.target.checked
                            ? [...current, node.id]
                            : current.filter((category) => category !== node.id),
                        )
                      }
                    />
                    {node.name}
                  </label>
                );
              })}
            </div>
            {selected.length === 0 && (
              <p className="mt-2 text-xs text-muted-foreground">{t('selectOne')}</p>
            )}
          </div>
        )}
      </fieldset>
    </section>
  );
}
