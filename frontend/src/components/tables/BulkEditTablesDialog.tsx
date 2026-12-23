'use client';

import { useState, type FormEvent } from 'react';
import toast from 'react-hot-toast';
import { useTranslations } from 'use-intl';
import type { BulkTableUpdateResult } from '@shared/bulk-tables';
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

const KEEP = 'keep';
const NONE = 'none';
const NEW = 'new';
const FLOOR = 'floor:';

export function BulkEditTablesDialog({
  ids,
  floors,
  onClose,
  onDone,
}: {
  ids: string[];
  floors: string[];
  onClose: () => void;
  onDone: () => void;
}) {
  const t = useTranslations('tables');
  const tCommon = useTranslations('common');
  const [floor, setFloor] = useState<string>(KEEP);
  const [newFloor, setNewFloor] = useState('');
  const [capacity, setCapacity] = useState('');
  const [shape, setShape] = useState<TableShape | '' | 'keep'>(KEEP);
  const [saving, setSaving] = useState(false);
  const [result, setResult] = useState<BulkTableUpdateResult | null>(null);
  const changed = floor !== KEEP || capacity.trim() !== '' || shape !== KEEP;

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    setSaving(true);
    try {
      const { data } = await api.post<BulkTableUpdateResult>('/tables/bulk-update', {
        ids,
        ...(floor === KEEP
          ? {}
          : {
              floor:
                floor === NONE ? null : floor === NEW ? newFloor.trim() : floor.slice(FLOOR.length),
            }),
        ...(capacity.trim() ? { capacity: Number(capacity) } : {}),
        ...(shape === KEEP ? {} : { shape: shape || null }),
      });
      onDone();
      if (data.skipped.length > 0) {
        setResult(data);
        return;
      }
      toast.success(t('bulkUpdated', { count: data.updated }));
      onClose();
    } catch {
      toast.error(t('tableUpdateFailed'));
    } finally {
      setSaving(false);
    }
  };

  return (
    <Dialog open onOpenChange={(open) => !open && !saving && onClose()}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{t('bulkEdit')}</DialogTitle>
          <DialogDescription>{t('bulkSelected', { count: ids.length })}</DialogDescription>
        </DialogHeader>
        {result ? (
          <div role="status" className="space-y-2 text-sm">
            <p className="font-medium">{t('bulkUpdated', { count: result.updated })}</p>
            <p>{t('bulkSkippedOpen')}</p>
            <p dir="auto" className="break-words text-muted-foreground">
              {result.skipped.map((entry) => entry.name ?? '—').join(', ')}
            </p>
            <DialogFooter>
              <Button onClick={onClose}>{tCommon('close')}</Button>
            </DialogFooter>
          </div>
        ) : (
          <form onSubmit={submit} className="space-y-4 text-sm">
            <div className="space-y-1">
              <Label htmlFor="bulk-edit-floor">{t('floor')}</Label>
              <Select
                id="bulk-edit-floor"
                value={floor}
                onChange={(event) => setFloor(event.target.value)}
                className="border-border bg-background"
              >
                <option value={KEEP}>{t('bulkKeep')}</option>
                <option value={NONE}>{t('floorplanUnassigned')}</option>
                {floors.map((name) => (
                  <option key={name} value={`${FLOOR}${name}`}>
                    {name}
                  </option>
                ))}
                <option value={NEW}>+ {t('newFloor')}</option>
              </Select>
            </div>
            {floor === NEW && (
              <div className="space-y-1">
                <Label htmlFor="bulk-edit-new-floor">{t('floorName')}</Label>
                <Input
                  id="bulk-edit-new-floor"
                  required
                  pattern=".*\S.*"
                  maxLength={100}
                  value={newFloor}
                  onChange={(event) => setNewFloor(event.target.value)}
                />
              </div>
            )}
            <div className="space-y-1">
              <Label htmlFor="bulk-edit-capacity">{t('capacity')}</Label>
              <Input
                id="bulk-edit-capacity"
                type="number"
                min={1}
                placeholder={t('bulkKeep')}
                value={capacity}
                onChange={(event) => setCapacity(event.target.value)}
              />
            </div>
            <div className="space-y-1">
              <Label htmlFor="bulk-edit-shape">{t('shape')}</Label>
              <ShapeSelect
                id="bulk-edit-shape"
                value={shape}
                onChange={setShape}
                keepLabel={t('bulkKeep')}
              />
            </div>
            <DialogFooter>
              <Button type="button" variant="outline" onClick={onClose} disabled={saving}>
                {tCommon('cancel')}
              </Button>
              <Button type="submit" disabled={saving || !changed}>
                {saving ? tCommon('saving') : t('saveChanges')}
              </Button>
            </DialogFooter>
          </form>
        )}
      </DialogContent>
    </Dialog>
  );
}
