'use client';

import { QrCode, Smartphone } from 'lucide-react';
import { useTranslations } from 'use-intl';
import {
  SettingsSectionCard,
  SettingsSectionHeader,
} from '@/components/settings/SettingsSectionCard';
import { SettingsTabShell } from '@/components/settings/SettingsTabShell';

export interface MoreApp {
  id: string;
  name: string;
  tagline: string;
  available: boolean;
  ios_url: string | null;
  android_url: string | null;
  qr_data_url: string | null;
}

export interface AboutSettingsTabProps {
  moreApps: MoreApp[];
  moreAppsLoading: boolean;
}

export function AboutSettingsTab({ moreApps, moreAppsLoading }: AboutSettingsTabProps) {
  const t = useTranslations('settings');

  return (
    <SettingsTabShell>
      <SettingsSectionCard data-setting-section="about-flocafe">
        <SettingsSectionHeader title={t('aboutFloCafe')} className="mb-4" />
        <p className="text-sm text-muted-foreground mb-3">{t('aboutDescription')}</p>
        <p className="text-sm text-muted-foreground mb-6">
          {t('aboutFunding')}{' '}
          <a
            href="https://flopos.com/why-free"
            target="_blank"
            rel="noopener noreferrer"
            className="text-brand underline"
          >
            {t('aboutWhyFree')}
          </a>
        </p>
        <div className="space-y-3">
          <a
            href="https://github.com/FreeOpenSourcePOS/FloCafe"
            target="_blank"
            rel="noopener noreferrer"
            className="flex items-center gap-2 text-brand hover:underline"
          >
            <svg
              xmlns="http://www.w3.org/2000/svg"
              width="20"
              height="20"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="2"
              strokeLinecap="round"
              strokeLinejoin="round"
            >
              <path d="M15 22v-4a4.8 4.8 0 0 0-1-3.5c3 0 6-2 6-5.5.08-1.25-.27-2.48-1-3.5.28-1.15.28-2.35 0-3.5 0 0-1 0-3 1.5-2.64-.5-5.36-.5-8 0C6 2 5 2 5 2c-.3 1.15-.3 2.35 0 3.5A5.403 5.403 0 0 0 4 9c0 3.5 3 5.5 6 5.5-.39.49-.68 1.05-.85 1.65-.17.6-.22 1.23-.15 1.85v4" />
              <path d="M9 18c-4.51 2-5-2-7-2" />
            </svg>
            {t('aboutGithub')}
          </a>
          <a
            href="https://flopos.com/"
            target="_blank"
            rel="noopener noreferrer"
            className="flex items-center gap-2 text-brand hover:underline"
          >
            <svg
              xmlns="http://www.w3.org/2000/svg"
              width="20"
              height="20"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="2"
              strokeLinecap="round"
              strokeLinejoin="round"
            >
              <circle cx="12" cy="12" r="10" />
              <path d="M12 2a14.5 14.5 0 0 0 0 20 14.5 14.5 0 0 0 0-20" />
              <path d="M2 12h20" />
            </svg>
            {t('aboutWebsite')}
          </a>
          <a
            href="https://github.com/receipt-print-hq/escpos-printer-db"
            target="_blank"
            rel="noopener noreferrer"
            className="flex items-center gap-2 text-sm text-muted-foreground hover:underline"
          >
            {t('printerProfileCredit')}
          </a>
        </div>
      </SettingsSectionCard>

      <SettingsSectionCard data-setting-section="more-apps">
        <SettingsSectionHeader
          icon={<Smartphone size={20} />}
          title={t('moreApps')}
          description={t('moreAppsHint')}
          className="mb-5"
        />

        {moreAppsLoading && (
          <div className="flex items-center justify-center py-10">
            <div className="w-6 h-6 border-2 border-brand border-t-transparent rounded-full animate-spin" />
          </div>
        )}

        {!moreAppsLoading && (
          <div className="space-y-4">
            {moreApps.map((app) => (
              <div
                key={app.id}
                className="flex flex-col sm:flex-row gap-5 items-start border border-border rounded-xl p-5"
              >
                <div className="shrink-0">
                  {app.qr_data_url ? (
                    <img
                      src={app.qr_data_url}
                      alt={t('appQrAlt', { name: app.name })}
                      className="w-32 h-32 rounded-lg border border-border"
                    />
                  ) : (
                    <div className="w-32 h-32 rounded-lg border border-border flex items-center justify-center text-muted-foreground">
                      <QrCode size={36} />
                    </div>
                  )}
                </div>
                <div className="flex-1">
                  <div className="flex items-center gap-2 mb-1">
                    <h3 className="font-semibold text-foreground">{app.name}</h3>
                    {!app.available && (
                      <span className="text-xs font-medium text-muted-foreground bg-muted px-2 py-0.5 rounded-full">
                        {t('comingSoon')}
                      </span>
                    )}
                  </div>
                  <p className="text-sm text-muted-foreground mb-3">{app.tagline}</p>
                  <div className="flex gap-3 text-sm">
                    {app.ios_url && (
                      <a
                        href={app.ios_url}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="text-brand hover:underline"
                      >
                        {t('downloadForIos')}
                      </a>
                    )}
                    {app.android_url && (
                      <a
                        href={app.android_url}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="text-brand hover:underline"
                      >
                        {t('downloadForAndroid')}
                      </a>
                    )}
                  </div>
                </div>
              </div>
            ))}
            {moreApps.length === 0 && (
              <p className="text-sm text-muted-foreground text-center py-10">{t('noAppsToShow')}</p>
            )}
          </div>
        )}
      </SettingsSectionCard>
    </SettingsTabShell>
  );
}

export default AboutSettingsTab;
