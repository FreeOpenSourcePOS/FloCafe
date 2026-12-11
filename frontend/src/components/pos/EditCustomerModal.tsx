'use client';

import { useEffect, useState } from 'react';
import axios from 'axios';
import { X } from 'lucide-react';
import toast from 'react-hot-toast';
import api from '@/lib/api';
import { Button } from '@/components/ui/button';
import { useAuthStore } from '@/store/auth';
import { useTranslations } from 'use-intl';
import { dialCodeFor, normalizeOptionalPhone } from '@/lib/phone';
import { countryName } from '@/lib/countries';
import type { Customer } from '@/lib/types';
import CustomerProfileSection, {
  EMPTY_PROFILE,
  type CustomerProfileDraft,
  type CustomerVehicle,
} from './CustomerProfileSection';

interface Props {
  customer: Customer;
  onClose: () => void;
  onSaved: (customer: Customer) => void;
}

export default function EditCustomerModal({ customer, onClose, onSaved }: Props) {
  const { currentTenant } = useAuthStore();
  const t = useTranslations('pos');
  const tCommon = useTranslations('common');
  const country = currentTenant?.country ?? '';
  const dialCode = dialCodeFor(country);
  const [name, setName] = useState(customer.name);
  const [phone, setPhone] = useState(customer.phone || '');
  const [address, setAddress] = useState(customer.address || '');
  const [saving, setSaving] = useState(false);
  const [profile, setProfile] = useState<CustomerProfileDraft>(EMPTY_PROFILE);
  const [vehicles, setVehicles] = useState<CustomerVehicle[]>([]);
  const [profileLoaded, setProfileLoaded] = useState(false);
  const [initialConsent, setInitialConsent] = useState(false);

  useEffect(() => {
    let alive = true;
    api
      .get(`/customers/${customer.id}/profile`)
      .then(({ data }) => {
        if (!alive) return;
        const p = data.profile ?? {};
        setProfile({
          birthday: p.birthday ?? '',
          nickname: p.nickname ?? '',
          dietary_note: p.dietary_note ?? '',
          marketing_consent: p.marketing_consent === 1,
          marketing_consent_channel: p.marketing_consent_channel ?? 'any',
        });
        setInitialConsent(p.marketing_consent === 1);
        setVehicles(data.vehicles ?? []);
        setProfileLoaded(true);
      })
      .catch(() => undefined);
    return () => {
      alive = false;
    };
  }, [customer.id]);

  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !saving) {
        e.preventDefault();
        onClose();
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [saving, onClose]);

  const handleSave = async () => {
    if (!name.trim()) {
      toast.error(t('nameRequired'));
      return;
    }

    const norm = normalizeOptionalPhone(phone.trim(), country);
    if (!norm.valid) {
      toast.error(t('invalidPhone', { country: countryName(country) }));
      return;
    }

    setSaving(true);
    try {
      const { data } = await api.put(`/customers/${customer.id}`, {
        name: name.trim(),
        phone: norm.e164 ?? '',
        country_code: norm.countryCode ?? '',
        address: address.trim(),
      });
      if (profileLoaded) {
        await api.put(`/customers/${customer.id}/profile`, {
          birthday: profile.birthday.trim() || null,
          nickname: profile.nickname.trim() || null,
          dietary_note: profile.dietary_note.trim() || null,
          ...(profile.marketing_consent !== initialConsent
            ? {
                marketing_consent: profile.marketing_consent,
                ...(profile.marketing_consent
                  ? { marketing_consent_channel: profile.marketing_consent_channel }
                  : {}),
              }
            : {}),
        });
      }
      onSaved(data.customer);
      toast.success(t('customerUpdated'));
      onClose();
    } catch (err: unknown) {
      // The address bound is a tenant setting, so the server owns the refusal and
      // its message is the only one that says which bound was hit.
      const serverMessage = axios.isAxiosError(err)
        ? (err.response?.data as { message?: string; error?: string } | undefined)?.message ||
          (err.response?.data as { message?: string; error?: string } | undefined)?.error
        : undefined;
      toast.error(serverMessage || t('customerUpdateFailed'));
    } finally {
      setSaving(false);
    }
  };

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="edit-customer-modal-title"
      className="fixed inset-0 bg-black/50 flex items-center justify-center z-50 p-4"
    >
      <div className="bg-card rounded-2xl w-full max-w-sm p-5 max-h-[90vh] overflow-y-auto">
        <div className="flex justify-between items-center mb-4">
          <h3 id="edit-customer-modal-title" className="text-lg font-bold text-foreground">
            {t('editCustomer')}
          </h3>
          <button
            onClick={onClose}
            disabled={saving}
            className="touch-target rounded-full text-gray-400 hover:text-muted-foreground active:bg-muted"
            aria-label={t('close')}
          >
            <X size={20} />
          </button>
        </div>
        <div className="space-y-3">
          <div>
            <label className="block text-xs font-medium text-muted-foreground mb-1">
              {t('customerName')}
            </label>
            <input
              type="text"
              value={name}
              onChange={(e) => setName(e.target.value)}
              className="w-full min-h-11 px-3 py-2 text-sm border border-border rounded-lg focus:ring-2 focus:ring-brand focus:border-brand outline-none"
              autoFocus
            />
          </div>
          <div>
            <label className="block text-xs font-medium text-muted-foreground mb-1">
              {t('phone')}
            </label>
            <input
              type="tel"
              inputMode="tel"
              value={phone}
              onChange={(e) => setPhone(e.target.value)}
              placeholder={dialCode}
              className="w-full min-h-11 px-3 py-2 text-sm border border-border rounded-lg focus:ring-2 focus:ring-brand focus:border-brand outline-none"
              dir="ltr"
            />
          </div>
          <div>
            <label
              htmlFor="customer-address"
              className="block text-xs font-medium text-muted-foreground mb-1"
            >
              {t('customerAddress')}
            </label>
            <input
              id="customer-address"
              type="text"
              value={address}
              onChange={(e) => setAddress(e.target.value)}
              className="w-full min-h-11 px-3 py-2 text-sm border border-border rounded-lg focus:ring-2 focus:ring-brand focus:border-brand outline-none"
            />
          </div>
          {profileLoaded && (
            <CustomerProfileSection
              customerId={customer.id}
              profile={profile}
              onChange={setProfile}
              vehicles={vehicles}
              onVehiclesChange={setVehicles}
            />
          )}
        </div>
        <div className="flex gap-2 mt-5">
          <Button variant="outline" onClick={onClose} disabled={saving} className="flex-1">
            {tCommon('cancel')}
          </Button>
          <Button onClick={handleSave} disabled={saving} className="flex-1">
            {saving ? t('loadingEllipsis') : tCommon('save')}
          </Button>
        </div>
      </div>
    </div>
  );
}
