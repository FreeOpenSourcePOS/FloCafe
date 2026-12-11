import { useState } from 'react';
import api from '@/lib/api';
import {
  EMPTY_PROFILE,
  type CustomerProfileDraft,
  type CustomerVehicle,
} from '@/components/pos/CustomerProfileSection';

/** Draft, load and save of the optional customer profile; consent is sent only when it changed. */
export function useCustomerProfileForm() {
  const [profile, setProfile] = useState<CustomerProfileDraft>(EMPTY_PROFILE);
  const [vehicles, setVehicles] = useState<CustomerVehicle[]>([]);
  const [initialConsent, setInitialConsent] = useState(false);
  const [baseline, setBaseline] = useState<CustomerProfileDraft>(EMPTY_PROFILE);

  const reset = () => {
    setProfile(EMPTY_PROFILE);
    setBaseline(EMPTY_PROFILE);
    setVehicles([]);
    setInitialConsent(false);
  };

  const load = async (customerId: string | number) => {
    try {
      const { data } = await api.get(`/customers/${customerId}/profile`);
      const p = data.profile ?? {};
      const loaded: CustomerProfileDraft = {
        birthday: p.birthday ?? '',
        nickname: p.nickname ?? '',
        dietary_note: p.dietary_note ?? '',
        marketing_consent: p.marketing_consent === 1,
        marketing_consent_channel: p.marketing_consent_channel ?? 'any',
      };
      setProfile(loaded);
      setBaseline(loaded);
      setInitialConsent(p.marketing_consent === 1);
      setVehicles(data.vehicles ?? []);
    } catch {
      // The profile is optional; the form still works without it.
    }
  };

  const save = async (customerId: string | number) => {
    // Nothing to send when the profile is as it was loaded (or still empty for a new customer).
    if (JSON.stringify(profile) === JSON.stringify(baseline)) return;
    const changedConsent = profile.marketing_consent !== initialConsent;
    await api.put(`/customers/${customerId}/profile`, {
      birthday: profile.birthday.trim() || null,
      nickname: profile.nickname.trim() || null,
      dietary_note: profile.dietary_note.trim() || null,
      ...(changedConsent
        ? {
            marketing_consent: profile.marketing_consent,
            ...(profile.marketing_consent
              ? { marketing_consent_channel: profile.marketing_consent_channel }
              : {}),
          }
        : {}),
    });
  };

  return { profile, setProfile, vehicles, setVehicles, reset, load, save };
}
