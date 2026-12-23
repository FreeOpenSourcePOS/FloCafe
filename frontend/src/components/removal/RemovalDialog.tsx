'use client';

import { useEffect, useState } from 'react';
import axios from 'axios';
import toast from 'react-hot-toast';
import { useTranslations } from 'use-intl';
import type {
  RemovalAction,
  RemovalEntity,
  RemovalImpact,
  RemovalResolution,
} from '@shared/removal';
import { useAuditLabels } from '@/components/audit/useAuditLabels';
import { MasterPinPrompt } from '@/components/settings/MasterPinPrompt';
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

export type RemovalTarget = { entity: RemovalEntity; id: string | number };

const ACTION_ORDER: RemovalAction[] = ['restore', 'delete', 'archive', 'anonymize'];
const ACTION_LABEL = {
  delete: 'actionDelete',
  archive: 'actionArchive',
  anonymize: 'actionAnonymize',
} as const;
const ACTION_HINT = {
  delete: 'hintDelete',
  archive: 'hintArchive',
  restore: 'hintRestore',
  anonymize: 'hintAnonymize',
} as const;
const DONE_VERB = {
  delete: 'deleted',
  archive: 'archived',
  restore: 'restored',
  anonymize: 'anonymized',
} as const;

function RemovalBody({
  target,
  onClose,
  onDone,
}: {
  target: RemovalTarget;
  onClose: () => void;
  onDone: () => void;
}) {
  const tRemoval = useTranslations('removal');
  const tCommon = useTranslations('common');
  const labels = useAuditLabels();
  const [impact, setImpact] = useState<RemovalImpact | null>(null);
  const [failed, setFailed] = useState(false);
  const [action, setAction] = useState<RemovalAction | null>(null);
  const [chosen, setChosen] = useState<Record<string, RemovalResolution>>({});
  const [targetId, setTargetId] = useState('');
  const [typed, setTyped] = useState('');
  const [reason, setReason] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [pinOpen, setPinOpen] = useState(false);
  const url = `/removal/${target.entity}/${encodeURIComponent(String(target.id))}`;

  const show = (next: RemovalImpact) => {
    setImpact(next);
    // A record that history refers to stays recoverable unless the user chooses otherwise.
    const order: RemovalAction[] =
      next.history.length > 0 ? ['archive', ...ACTION_ORDER] : ACTION_ORDER;
    setAction(
      order.find((candidate) => next.actions.some((entry) => entry.action === candidate)) ?? null,
    );
    setChosen({});
    setTargetId('');
    setTyped('');
  };

  useEffect(() => {
    let active = true;
    api
      .get(url)
      .then(({ data }) => active && show(data))
      .catch(() => active && setFailed(true));
    return () => {
      active = false;
    };
  }, [url]);

  const confirmation = impact?.actions.find((entry) => entry.action === action)?.confirmation;
  const blockers = impact?.blockers.filter((entry) => action && entry.actions.includes(action));
  const resolved = Boolean(
    blockers?.every((entry) => {
      const choice = chosen[entry.key];
      return choice && (choice !== 'reassign' || targetId);
    }),
  );
  const ready =
    Boolean(impact && action) &&
    resolved &&
    (confirmation !== 'typed' || typed.trim() === impact?.name.trim());

  const submit = async (pin?: string) => {
    if (!impact || !action) return { success: false };
    setSubmitting(true);
    try {
      await api.post(
        url,
        {
          action,
          resolve: Object.values(chosen),
          target_id: targetId || undefined,
          confirmation: confirmation === 'typed' ? typed : undefined,
          reason: reason.trim() || undefined,
        },
        pin ? { headers: { 'x-master-pin': pin }, skipAuthRedirect: true } : undefined,
      );
      toast.success(`${impact.name}: ${labels.verb(DONE_VERB[action])}`);
      onDone();
      onClose();
      return { success: true };
    } catch (error) {
      const data = axios.isAxiosError(error) ? error.response?.data : undefined;
      if (data?.impact) {
        setPinOpen(false);
        show(data.impact);
        toast.error(tRemoval('changed'));
        return { success: true };
      }
      if (!pin) toast.error(tRemoval('failed'));
      return { success: false, error: data?.error ?? tRemoval('failed') };
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <>
      <Dialog open={!pinOpen} onOpenChange={(open) => !open && onClose()}>
        <DialogContent className="max-h-[85vh] overflow-y-auto">
          <DialogHeader>
            <DialogTitle>{tRemoval('title', { name: impact?.name ?? '' })}</DialogTitle>
            <DialogDescription>{labels.entity(target.entity)}</DialogDescription>
          </DialogHeader>
          {failed && <p className="text-sm text-destructive">{tRemoval('failed')}</p>}
          {!impact && !failed && (
            <p className="text-sm text-muted-foreground">{tCommon('loading')}</p>
          )}
          {impact && (
            <div className="space-y-4 text-sm">
              {impact.state === 'anonymized' && <p>{tRemoval('anonymized')}</p>}
              {impact.history.length > 0 && (
                <section>
                  <h3 className="font-semibold">{tRemoval('historyTitle')}</h3>
                  <ul className="text-muted-foreground">
                    {impact.history.map((entry) => (
                      <li key={entry.key}>
                        {tRemoval(`dependency.${entry.key}`)}: {entry.count}
                      </li>
                    ))}
                  </ul>
                  {target.entity === 'payment_method' && (
                    <p className="mt-1">{tRemoval('mergeHint')}</p>
                  )}
                </section>
              )}
              {impact.linked.length > 0 && (
                <section>
                  <h3 className="font-semibold">{tRemoval('linkedTitle')}</h3>
                  <ul className="text-muted-foreground">
                    {impact.linked.map((entry) => (
                      <li key={entry.key}>
                        {tRemoval(`dependency.${entry.key}`)}: {entry.count}
                      </li>
                    ))}
                  </ul>
                </section>
              )}
              {impact.actions.length > 0 && (
                <fieldset className="space-y-2">
                  {impact.actions.map((entry) => (
                    <label
                      key={entry.action}
                      className="flex min-h-11 cursor-pointer items-start gap-2 rounded-lg border border-border p-3"
                    >
                      <input
                        type="radio"
                        name="removal-action"
                        className="mt-1"
                        checked={action === entry.action}
                        onChange={() => {
                          setAction(entry.action);
                          setChosen({});
                        }}
                      />
                      <span>
                        <span className="block font-medium">
                          {entry.action === 'restore'
                            ? tCommon('restore')
                            : tRemoval(ACTION_LABEL[entry.action])}
                        </span>
                        <span className="block text-muted-foreground">
                          {tRemoval(ACTION_HINT[entry.action])}
                        </span>
                      </span>
                    </label>
                  ))}
                </fieldset>
              )}
              {target.entity === 'table' && action === 'delete' && (
                <p>{tRemoval('deleteTableHint')}</p>
              )}
              {blockers?.map((blocker) => (
                <div
                  key={blocker.key}
                  className="space-y-2 rounded-lg border border-amber-500 bg-amber-500/10 p-3"
                >
                  <p className="font-medium">
                    {tRemoval(`blocker.${blocker.key}`)} (
                    {blocker.key === 'wallet_balance' ? impact.balance : blocker.count})
                  </p>
                  {blocker.resolutions.length === 0 && <p>{tRemoval('fixElsewhere')}</p>}
                  {blocker.resolutions.map((resolution) => (
                    <label key={resolution} className="flex min-h-8 items-center gap-2">
                      <input
                        type="checkbox"
                        checked={chosen[blocker.key] === resolution}
                        onChange={(event) =>
                          setChosen((current) => {
                            const next = { ...current };
                            if (event.target.checked) next[blocker.key] = resolution;
                            else delete next[blocker.key];
                            return next;
                          })
                        }
                      />
                      {tRemoval(`resolution.${resolution}`)}
                    </label>
                  ))}
                  {chosen[blocker.key] === 'reassign' && (
                    <Select
                      aria-label={tRemoval('chooseCategory')}
                      value={targetId}
                      onChange={(event) => setTargetId(event.target.value)}
                      className="border-border bg-background"
                    >
                      <option value="">{tRemoval('chooseCategory')}</option>
                      {impact.targets?.map((option) => (
                        <option key={option.id} value={option.id}>
                          {option.name}
                        </option>
                      ))}
                    </Select>
                  )}
                </div>
              ))}
              {confirmation === 'typed' && (
                <div className="space-y-1">
                  <Label htmlFor="removal-confirm">
                    {tRemoval('typeToConfirm', { name: impact.name })}
                  </Label>
                  <Input
                    id="removal-confirm"
                    dir="auto"
                    autoComplete="off"
                    value={typed}
                    onChange={(event) => setTyped(event.target.value)}
                  />
                </div>
              )}
              {action && action !== 'restore' && (
                <div className="space-y-1">
                  <Label htmlFor="removal-reason">{tCommon('reasonOptional')}</Label>
                  <Input
                    id="removal-reason"
                    dir="auto"
                    maxLength={200}
                    value={reason}
                    onChange={(event) => setReason(event.target.value)}
                  />
                </div>
              )}
            </div>
          )}
          <DialogFooter>
            <Button variant="outline" onClick={onClose}>
              {tCommon('cancel')}
            </Button>
            {impact && action && (
              <Button
                variant={action === 'delete' || action === 'anonymize' ? 'destructive' : 'default'}
                disabled={!ready || submitting}
                onClick={() => (confirmation === 'master_pin' ? setPinOpen(true) : void submit())}
              >
                {action === 'restore' ? tCommon('restore') : tRemoval(ACTION_LABEL[action])}
              </Button>
            )}
          </DialogFooter>
        </DialogContent>
      </Dialog>
      <MasterPinPrompt
        open={pinOpen}
        mode="verify"
        title={tRemoval('title', { name: impact?.name ?? '' })}
        description={tRemoval('hintDelete')}
        onCancel={() => setPinOpen(false)}
        onSubmit={(pin) => submit(pin)}
      />
    </>
  );
}

/** Shows what depends on a record and offers delete, archive, restore or erase. */
export function RemovalDialog({
  target,
  onClose,
  onDone,
}: {
  target: RemovalTarget | null;
  onClose: () => void;
  onDone: () => void;
}) {
  if (!target) return null;
  return (
    <RemovalBody
      key={`${target.entity}:${target.id}`}
      target={target}
      onClose={onClose}
      onDone={onDone}
    />
  );
}
