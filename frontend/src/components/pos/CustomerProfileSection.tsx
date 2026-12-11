'use client';

import { useState } from 'react';
import { X } from 'lucide-react';
import toast from 'react-hot-toast';
import { useTranslations } from 'use-intl';
import api from '@/lib/api';

export interface CustomerProfileDraft {
  birthday: string;
  nickname: string;
  dietary_note: string;
  marketing_consent: boolean;
  marketing_consent_channel: string;
}

export interface CustomerVehicle {
  id: string;
  plate: string | null;
  make: string | null;
  model: string | null;
  colour: string | null;
}

export const EMPTY_PROFILE: CustomerProfileDraft = {
  birthday: '',
  nickname: '',
  dietary_note: '',
  marketing_consent: false,
  marketing_consent_channel: 'any',
};

const inputClass =
  'w-full min-h-11 px-3 py-2 text-sm border border-border rounded-lg focus:ring-2 focus:ring-brand focus:border-brand outline-none';

interface Props {
  /** Absent while creating: vehicles need a saved customer. */
  customerId?: string | number;
  profile: CustomerProfileDraft;
  onChange: (profile: CustomerProfileDraft) => void;
  vehicles?: CustomerVehicle[];
  onVehiclesChange?: (vehicles: CustomerVehicle[]) => void;
}

/** Optional customer details. Consent is a deliberate opt-in; the server timestamps it. */
export default function CustomerProfileSection({
  customerId,
  profile,
  onChange,
  vehicles = [],
  onVehiclesChange = () => undefined,
}: Props) {
  const t = useTranslations('pos');
  const tCommon = useTranslations('common');
  const [plate, setPlate] = useState('');
  const [makeModel, setMakeModel] = useState('');
  const [colour, setColour] = useState('');

  const addVehicle = async () => {
    if (customerId === undefined) return;
    const [make = '', ...model] = makeModel.trim().split(' ');
    try {
      const { data } = await api.post(`/customers/${customerId}/vehicles`, {
        plate,
        make,
        model: model.join(' '),
        colour,
        is_default: vehicles.length === 0,
      });
      onVehiclesChange([...vehicles, data.vehicle]);
      setPlate('');
      setMakeModel('');
      setColour('');
    } catch {
      toast.error(tCommon('saveFailed'));
    }
  };

  const removeVehicle = async (id: string) => {
    if (customerId === undefined) return;
    try {
      await api.delete(`/customers/${customerId}/vehicles/${id}`);
      onVehiclesChange(vehicles.filter((v) => v.id !== id));
    } catch {
      toast.error(tCommon('saveFailed'));
    }
  };

  const set = (patch: Partial<CustomerProfileDraft>) => onChange({ ...profile, ...patch });

  return (
    <div className="space-y-3" data-testid="customer-profile-section">
      <div className="grid grid-cols-2 gap-2">
        <div>
          <label
            htmlFor="cp-birthday"
            className="block text-xs font-medium text-muted-foreground mb-1"
          >
            {t('profileBirthday')}
          </label>
          <input
            id="cp-birthday"
            value={profile.birthday}
            placeholder="YYYY-MM-DD"
            dir="ltr"
            onChange={(e) => set({ birthday: e.target.value })}
            className={inputClass}
          />
        </div>
        <div>
          <label
            htmlFor="cp-nickname"
            className="block text-xs font-medium text-muted-foreground mb-1"
          >
            {t('profileNickname')}
          </label>
          <input
            id="cp-nickname"
            value={profile.nickname}
            maxLength={60}
            onChange={(e) => set({ nickname: e.target.value })}
            className={inputClass}
          />
        </div>
      </div>
      <div>
        <label htmlFor="cp-diet" className="block text-xs font-medium text-muted-foreground mb-1">
          {t('profileDietary')}
        </label>
        <input
          id="cp-diet"
          value={profile.dietary_note}
          maxLength={500}
          onChange={(e) => set({ dietary_note: e.target.value })}
          className={inputClass}
        />
      </div>
      <label className="flex items-center gap-2 text-sm min-h-11">
        <input
          type="checkbox"
          checked={profile.marketing_consent}
          onChange={(e) => set({ marketing_consent: e.target.checked })}
          className="rounded border-border text-brand focus:ring-brand"
        />
        {t('profileConsent')}
      </label>
      {customerId !== undefined && (
        <fieldset>
          <legend className="block text-xs font-medium text-muted-foreground mb-1">
            {t('profileVehicles')}
          </legend>
          <ul className="space-y-1 mb-2">
            {vehicles.map((v) => (
              <li key={v.id} className="flex items-center justify-between text-sm">
                <span dir="auto">
                  {[v.colour, v.make, v.model, v.plate].filter(Boolean).join(' ')}
                </span>
                <button
                  type="button"
                  onClick={() => void removeVehicle(v.id)}
                  className="touch-target rounded-full text-muted-foreground"
                  aria-label={tCommon('remove')}
                >
                  <X size={16} />
                </button>
              </li>
            ))}
          </ul>
          <div className="grid grid-cols-3 gap-2">
            <input
              aria-label={t('dtPlate')}
              placeholder={t('dtPlate')}
              value={plate}
              dir="ltr"
              onChange={(e) => setPlate(e.target.value)}
              className={inputClass}
            />
            <input
              aria-label={t('dtMake')}
              placeholder={t('dtMake')}
              value={makeModel}
              onChange={(e) => setMakeModel(e.target.value)}
              className={inputClass}
            />
            <input
              aria-label={t('dtColour')}
              placeholder={t('dtColour')}
              value={colour}
              onChange={(e) => setColour(e.target.value)}
              className={inputClass}
            />
          </div>
          <button
            type="button"
            onClick={() => void addVehicle()}
            disabled={!plate.trim() && !makeModel.trim() && !colour.trim()}
            className="mt-2 min-h-11 px-4 text-sm rounded-lg border border-border disabled:opacity-50"
          >
            {tCommon('add')}
          </button>
        </fieldset>
      )}
    </div>
  );
}
