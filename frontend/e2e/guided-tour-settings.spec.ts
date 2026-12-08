import { test } from '@playwright/test';
import { PAGE_TOURS } from '../src/lib/tour/tours';
import { runExplainTour } from './helpers/guided-tour';

const SETTINGS_TOURS = PAGE_TOURS.filter((tour) => tour.id === 'settings');

test.describe('Guided tour - Settings (Explain mode)', () => {
  for (const tour of SETTINGS_TOURS) {
    test(`tour "${tour.id}" reaches every ungated step and writes nothing`, async ({
      page,
      request,
    }) => {
      // The Settings tour walks across lazy-loaded tabs and needs more than the default 30 s on CI.
      test.setTimeout(120_000);
      await runExplainTour(page, request, tour);
    });
  }
});
