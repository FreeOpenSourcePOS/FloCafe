'use client';

import { Car } from 'lucide-react';
import { useTranslations } from 'use-intl';
import WaitingCarList from '@/components/drive-through/WaitingCarList';
import { useWaitingCars } from '@/components/drive-through/useWaitingCars';
import api from '@/lib/api';

export default function DriveThroughPage() {
  const t = useTranslations('pos');
  const tCommon = useTranslations('common');
  const { cars, alertMinutes, failed, refresh } = useWaitingCars(api);

  return (
    <div className="p-4 sm:p-6 h-full overflow-y-auto" data-testid="drive-through-lanes">
      <h1 className="mb-4 flex items-center gap-2 text-xl font-bold text-foreground">
        <Car size={20} />
        {t('dtWaitingCars')}
      </h1>
      {failed && (
        <p className="mb-3 text-sm text-destructive" role="alert">
          {t('dtLoadFailed')}
        </p>
      )}
      {cars === null ? (
        !failed && <p className="text-sm text-muted-foreground">{tCommon('loading')}</p>
      ) : (
        <WaitingCarList client={api} cars={cars} alertMinutes={alertMinutes} onChanged={refresh} />
      )}
    </div>
  );
}
