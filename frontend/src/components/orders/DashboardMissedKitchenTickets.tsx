'use client';

import { useMissedKitchenTickets } from '@/hooks/useMissedKitchenTickets';
import api from '@/lib/api';
import { tenantCan } from '@/lib/permissions';
import { useAuthStore } from '@/store/auth';
import { MissedKitchenTickets } from './MissedKitchenTickets';

export default function DashboardMissedKitchenTickets() {
  const canPrint = useAuthStore((s) => tenantCan(s.currentTenant, 'printing.execute'));
  return <MissedKitchenTickets state={useMissedKitchenTickets(api, '', canPrint)} />;
}
