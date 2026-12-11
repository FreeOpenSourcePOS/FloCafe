'use client';

import { useEffect, useState } from 'react';
import axios from 'axios';
import { X, ArrowUpDown } from 'lucide-react';
import toast from 'react-hot-toast';
import api from '@/lib/api';
import { Button } from '@/components/ui/button';
import { useAuthStore } from '@/store/auth';
import CustomerProfileSection, {
  EMPTY_PROFILE,
  type CustomerProfileDraft,
} from './CustomerProfileSection';
import { useTranslations } from 'use-intl';
import { dialCodeFor, normalizeOptionalPhone } from '@/lib/phone';
import { countryName } from '@/lib/countries';
import type { Customer } from '@/lib/types';
import { disambiguateCustomerInput } from '@/lib/customer-disambiguation';

interface Props {
  initialSearch?: string;
  initialField?: 'phone' | 'name';
  onClose: () => void;
  onCreated: (customer: Customer) => void;
}

export default function CreateCustomerModal({
  initialSearch = '',
  initialField,
  onClose,
  onCreated,
}: Props) {
  const { currentTenant } = useAuthStore();
  const t = useTranslations('pos');
  const tCommon = useTranslations('common');
  const country = currentTenant?.country ?? '';
  const dialCode = dialCodeFor(country);

  const initialClassification = disambiguateCustomerInput(initialSearch);
  const targetField =
    initialField ?? (initialClassification.category === 'name' ? 'name' : 'phone');
  const isPhoneInitial = targetField === 'phone';

  const [name, setName] = useState(isPhoneInitial ? '' : initialSearch.trim());
  const [phone, setPhone] = useState(isPhoneInitial ? initialSearch.trim() : '');
  // The standing address, bounded by the tenant's max_customer_address_length. The
  // server owns that bound, so nothing is trimmed or capped here — a refusal has to
  // reach the user as a message rather than a silently shortened address.
  const [address, setAddress] = useState('');
  const [saving, setSaving] = useState(false);
  const [profile, setProfile] = useState<CustomerProfileDraft>(EMPTY_PROFILE);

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

  const handleSwapFields = () => {
    setName(phone);
    setPhone(name);
  };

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
      const { data } = await api.post('/customers', {
        name: name.trim(),
        phone: norm.e164 ?? '',
        country_code: norm.countryCode ?? '',
        address: address.trim(),
      });
      const p = profile;
      if (p.birthday.trim() || p.nickname.trim() || p.dietary_note.trim() || p.marketing_consent) {
        try {
          await api.put(`/customers/${data.customer.id}/profile`, {
            birthday: p.birthday.trim() || null,
            nickname: p.nickname.trim() || null,
            dietary_note: p.dietary_note.trim() || null,
            ...(p.marketing_consent
              ? { marketing_consent: true, marketing_consent_channel: p.marketing_consent_channel }
              : {}),
          });
        } catch {
          toast.error(t('customerUpdateFailed'));
        }
      }
      onCreated(data.customer);
      toast.success(t('customerCreated'));
      onClose();
    } catch (err: unknown) {
      if (axios.isAxiosError(err)) {
        const errorMsg =
          (err.response?.data as { message?: string; error?: string } | undefined)?.message ||
          (err.response?.data as { message?: string; error?: string } | undefined)?.error ||
          t('createCustomerFailed');
        toast.error(errorMsg);
      } else {
        toast.error(t('createCustomerFailed'));
      }
    } finally {
      setSaving(false);
    }
  };

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="create-customer-modal-title"
      className="fixed inset-0 bg-black/50 flex items-center justify-center z-50 p-4"
    >
      <div className="bg-card rounded-2xl w-full max-w-sm p-5 shadow-xl max-h-[90vh] overflow-y-auto">
        <div className="flex justify-between items-center mb-4">
          <h3 id="create-customer-modal-title" className="text-lg font-bold text-foreground">
            {t('addCustomer')}
          </h3>
          <button
            onClick={onClose}
            disabled={saving}
            className="touch-target rounded-full text-gray-400 hover:text-muted-foreground active:bg-muted disabled:opacity-50"
            aria-label={t('close')}
          >
            <X size={20} />
          </button>
        </div>
        <div className="space-y-3">
          <div>
            <div className="flex justify-between items-center mb-1">
              <label className="block text-xs font-medium text-muted-foreground">
                {t('customerName')}
              </label>
              <button
                type="button"
                onClick={handleSwapFields}
                className="text-xs text-brand hover:text-brand-hover flex items-center gap-1 font-medium transition-colors cursor-pointer"
              >
                <ArrowUpDown size={12} />
                <span>{t('swapNameAndPhone')}</span>
              </button>
            </div>
            <input
              type="text"
              value={name}
              onChange={(e) => setName(e.target.value)}
              className="w-full px-3 py-2 text-sm border border-border rounded-lg focus:ring-2 focus:ring-brand focus:border-brand outline-none"
              autoFocus={!isPhoneInitial}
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
              className="w-full px-3 py-2 text-sm border border-border rounded-lg focus:ring-2 focus:ring-brand focus:border-brand outline-none"
              dir="ltr"
              autoFocus={isPhoneInitial}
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
          <CustomerProfileSection profile={profile} onChange={setProfile} />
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
