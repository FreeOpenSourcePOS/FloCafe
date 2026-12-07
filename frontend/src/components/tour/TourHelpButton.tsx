'use client';

import { HelpCircle } from 'lucide-react';
import { useTranslations } from 'use-intl';
import { startTour } from '@/lib/tour/engine';
import { tourForRoute } from '@/lib/tour/tours';

interface TourHelpButtonProps {
  route: string;
  className?: string;
  dataTour?: string;
}

/** Starts the tour of the page it sits on; renders nothing when the route has no tour. */
export function TourHelpButton({
  route,
  className = '',
  dataTour = 'tour-help-button',
}: TourHelpButtonProps) {
  const t = useTranslations('tour');
  const tour = tourForRoute(route);
  if (!tour) return null;
  return (
    <button
      type="button"
      data-tour={dataTour}
      data-testid="tour-help-button"
      aria-label={t('pageTour')}
      title={t('pageTour')}
      onClick={() => startTour(tour.id)}
      className={className}
    >
      <HelpCircle size={16} aria-hidden="true" />
    </button>
  );
}
