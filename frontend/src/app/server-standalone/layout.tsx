import type { Metadata } from 'next';
import { Inter } from 'next/font/google';
import '../globals.css';
import { DirectionalToaster } from '@/components/layout/DirectionalToaster';
import { KdsHtmlLang } from '@/components/kds/KdsHtmlLang';

const inter = Inter({ subsets: ['latin'] });

export const metadata: Metadata = {
  title: 'Comida a la Vista Server App',
  description: 'Tableside ordering for Comida a la Vista',
  // The root manifest starts at /dashboard, which the Server App cannot back.
  manifest: '/server-manifest.json',
};

export default function ServerStandaloneLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en" suppressHydrationWarning className="h-full">
      <body className={`${inter.className} h-full bg-slate-50 dark:bg-background`}>
        <KdsHtmlLang />
        <DirectionalToaster />
        {children}
      </body>
    </html>
  );
}
