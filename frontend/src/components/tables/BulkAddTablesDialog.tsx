'use client';

import { useEffect, useRef, useState, type FormEvent } from 'react';
import axios from 'axios';
import toast from 'react-hot-toast';
import { useTranslations } from 'use-intl';
import {
  BULK_TABLES_MAX,
  type BulkTableOutcome,
  type BulkTablesPlan,
  type BulkTablesRequest,
  type TableSeparator,
} from '@shared/bulk-tables';
import type { TableShape } from '@shared/table-layout';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Select } from '@/components/ui/select';
import api from '@/lib/api';
import { ShapeSelect } from './ShapeSelect';

const NEW_FLOOR = '__new__';

type Form = {
  floor: string;
  newFloor: string;
  prefix: string;
  separator: TableSeparator;
  start: string;
  end: string;
  capacity: string;
  shape: TableShape | '';
  exclude: string;
};

/** Null while the form cannot describe a batch yet. */
function toRequest(form: Form): BulkTablesRequest | null {
  const whole = (value: string) => (/^\d+$/.test(value.trim()) ? Number(value) : null);
  const [start, end, capacity] = [form.start, form.end, form.capacity].map(whole);
  const exclude = form.exclude
    .split(/[^\d]+/)
    .filter(Boolean)
    .map(Number);
  const floor = (form.floor === NEW_FLOOR ? form.newFloor : form.floor).trim();
  if (start === null || end === null || !capacity || end < start) return null;
  if (end - start + 1 > BULK_TABLES_MAX || (form.floor === NEW_FLOOR && !floor)) return null;
  return {
    floor: floor || null,
    prefix: form.prefix.trim(),
    separator: form.separator,
    start,
    end,
    capacity,
    shape: form.shape || null,
    exclude,
  };
}

const namesWith = (plan: BulkTablesPlan, outcome: BulkTableOutcome) =>
  plan.tables.filter((row) => row.outcome === outcome).map((row) => row.number);

export function BulkAddTablesDialog({
  floors,
  initialFloor,
  onClose,
  onCreated,
}: {
  floors: string[];
  initialFloor: string;
  onClose: () => void;
  onCreated: () => void;
}) {
  const t = useTranslations('tables');
  const tCommon = useTranslations('common');
  const [form, setForm] = useState<Form>({
    floor: initialFloor,
    newFloor: '',
    prefix: '',
    separator: 'none',
    start: '1',
    end: '',
    capacity: '4',
    shape: '',
    exclude: '',
  });
  const [preview, setPreview] = useState<{ key: string; plan: BulkTablesPlan } | null>(null);
  const [created, setCreated] = useState<number | null>(null);
  const [saving, setSaving] = useState(false);
  const [round, setRound] = useState(0);
  const seq = useRef(0);

  const request = toRequest(form);
  const key = request ? JSON.stringify(request) : '';
  // Only a preview of exactly these values can be confirmed.
  const plan = preview?.key === key ? preview.plan : null;
  const names = plan ? namesWith(plan, 'create') : [];
  const touched = form.end.trim() !== '';

  useEffect(() => {
    if (!key) return;
    const current = ++seq.current;
    const timer = setTimeout(() => {
      api
        .post<BulkTablesPlan>('/tables/bulk', { ...JSON.parse(key), dry_run: true })
        .then(({ data }) => {
          if (seq.current === current) setPreview({ key, plan: data });
        })
        .catch(() => {
          if (seq.current === current) toast.error(t('tableCreateFailed'));
        });
    }, 250);
    return () => clearTimeout(timer);
  }, [key, round, t]);

  const set = <K extends keyof Form>(field: K, value: Form[K]) => {
    setCreated(null);
    setForm((current) => ({ ...current, [field]: value }));
  };

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (!request || names.length === 0) return;
    setSaving(true);
    try {
      await api.post('/tables/bulk', { ...request, expected: names });
      setCreated(names.length);
      setPreview(null);
      // The new area now exists, and the next batch starts from an empty range.
      setForm((current) => ({
        ...current,
        floor: request.floor ?? '',
        newFloor: '',
        end: '',
        exclude: '',
      }));
      onCreated();
    } catch (error) {
      const code = axios.isAxiosError(error) ? error.response?.data?.code : undefined;
      if (code === 'BULK_TABLES_CHANGED') {
        toast.error(t('bulkChanged'));
        setPreview(null);
        setRound((value) => value + 1);
      } else {
        toast.error(t('tableCreateFailed'));
      }
    } finally {
      setSaving(false);
    }
  };

  const floorOptions =
    form.floor && !floors.includes(form.floor) && form.floor !== NEW_FLOOR
      ? [...floors, form.floor]
      : floors;
  const number = (field: 'start' | 'end' | 'capacity', label: string) => (
    <div className="space-y-1">
      <Label htmlFor={`bulk-${field}`}>{label}</Label>
      <Input
        id={`bulk-${field}`}
        type="number"
        min={field === 'capacity' ? 1 : 0}
        required
        value={form[field]}
        onChange={(event) => set(field, event.target.value)}
      />
    </div>
  );
  const skipped = (outcome: BulkTableOutcome, label: string) => {
    const list = plan ? namesWith(plan, outcome) : [];
    return list.length === 0 ? null : (
      <div>
        <p className="font-medium">{label}</p>
        <p dir="auto" className="break-words text-muted-foreground">
          {list.join(', ')}
        </p>
      </div>
    );
  };

  return (
    <Dialog open onOpenChange={(open) => !open && !saving && onClose()}>
      <DialogContent className="max-h-[90vh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle>{t('bulkAdd')}</DialogTitle>
          <DialogDescription>{t('bulkAddHint', { max: BULK_TABLES_MAX })}</DialogDescription>
        </DialogHeader>
        <form onSubmit={submit} className="space-y-4 text-sm">
          <div className="grid gap-3 sm:grid-cols-2">
            <div className="space-y-1">
              <Label htmlFor="bulk-floor">{t('floor')}</Label>
              <Select
                id="bulk-floor"
                value={form.floor}
                onChange={(event) => set('floor', event.target.value)}
                className="border-border bg-background"
              >
                <option value="">{t('floorplanUnassigned')}</option>
                {floorOptions.map((floor) => (
                  <option key={floor} value={floor}>
                    {floor}
                  </option>
                ))}
                <option value={NEW_FLOOR}>+ {t('newFloor')}</option>
              </Select>
            </div>
            {form.floor === NEW_FLOOR && (
              <div className="space-y-1">
                <Label htmlFor="bulk-new-floor">{t('floorName')}</Label>
                <Input
                  id="bulk-new-floor"
                  required
                  maxLength={100}
                  value={form.newFloor}
                  onChange={(event) => set('newFloor', event.target.value)}
                />
              </div>
            )}
          </div>
          <div className="grid grid-cols-2 gap-3">
            <div className="space-y-1">
              <Label htmlFor="bulk-prefix">{t('bulkPrefix')}</Label>
              <Input
                id="bulk-prefix"
                maxLength={20}
                value={form.prefix}
                onChange={(event) => set('prefix', event.target.value)}
              />
            </div>
            <div className="space-y-1">
              <Label htmlFor="bulk-separator">{t('bulkSeparator')}</Label>
              <Select
                id="bulk-separator"
                value={form.separator}
                onChange={(event) => set('separator', event.target.value as TableSeparator)}
                className="border-border bg-background"
              >
                <option value="none">{t('separatorNone')}</option>
                <option value="hyphen">{t('separatorHyphen')}</option>
                <option value="space">{t('separatorSpace')}</option>
              </Select>
            </div>
            {number('start', t('bulkStart'))}
            {number('end', t('bulkEnd'))}
            {number('capacity', t('capacity'))}
            <div className="space-y-1">
              <Label htmlFor="bulk-shape">{t('shape')}</Label>
              <ShapeSelect
                id="bulk-shape"
                value={form.shape}
                onChange={(shape) => set('shape', shape as Form['shape'])}
              />
            </div>
          </div>
          <div className="space-y-1">
            <Label htmlFor="bulk-exclude">{t('bulkExclude')}</Label>
            <Input
              id="bulk-exclude"
              dir="ltr"
              placeholder="4, 13"
              value={form.exclude}
              onChange={(event) => set('exclude', event.target.value)}
            />
          </div>
          {touched && !request && (
            <p role="alert" className="text-destructive">
              {t('bulkInvalid', { max: BULK_TABLES_MAX })}
            </p>
          )}
          {created !== null && (
            <p role="status" className="font-medium text-brand">
              {t('bulkCreated', { count: created })}
            </p>
          )}
          {plan && (
            <div
              data-testid="bulk-tables-preview"
              className="max-h-56 space-y-2 overflow-y-auto rounded-lg border border-border bg-muted/40 p-3"
            >
              <div>
                <p className="font-medium">{t('bulkWillCreate', { count: names.length })}</p>
                <p dir="auto" className="break-words text-muted-foreground">
                  {names.join(', ')}
                </p>
              </div>
              {skipped('excluded', t('bulkSkipExcluded'))}
              {skipped('exists', t('bulkSkipExisting'))}
              {skipped('exists_inactive', t('bulkSkipInactive'))}
              {plan.unplaced > 0 && <p>{t('bulkUnplaced', { count: plan.unplaced })}</p>}
            </div>
          )}
          <DialogFooter>
            <Button type="button" variant="outline" onClick={onClose} disabled={saving}>
              {tCommon('close')}
            </Button>
            <Button type="submit" disabled={saving || names.length === 0}>
              {saving ? t('creating') : t('create')}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
