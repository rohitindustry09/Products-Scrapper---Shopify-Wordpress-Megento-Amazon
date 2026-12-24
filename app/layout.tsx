import type { Metadata } from 'next';
import Script from 'next/script';
import type { ReactNode } from 'react';
import { AppShell } from '@/components/AppShell';
import './styles/styles.css';
import './styles/v3.css';
import './styles/shell.css';
import './styles/saas.css';
import './styles/motion.css';
import './styles/media.css';
import './styles/arrange.css';

export const metadata: Metadata = {
  title: 'Product Scraper — Store Scraper',
  description: 'Pull every product — name, price, images, SKU and custom spec fields — from Shopify, WordPress, Magento or Amazon.',
  icons: { icon: '/favicon.png' },
};

const FONT_URL = 'https://fonts.googleapis.com/css2?family=Inter:wght@400;500;600;700;800&display=swap';

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    // theme-init.js sets data-theme / data-motion on <html> before first paint, so those attributes differ from the server HTML.
    <html lang="en" suppressHydrationWarning>
      <head>
        <link rel="preconnect" href="https://fonts.googleapis.com" />
        <link rel="preconnect" href="https://fonts.gstatic.com" crossOrigin="" />
        <link rel="stylesheet" href={FONT_URL} />
      </head>
      <body>
        <Script src="/js/theme-init.js" strategy="beforeInteractive" />
        <a className="skip" href="#main">Skip to content</a>
        <AppShell>{children}</AppShell>
        {/* Progressive enhancement (Appearance popover, text/scroll reveal, ripples). Loaded after hydration so it never races React. */}
        <Script src="/js/ui.js" strategy="lazyOnload" />
        <Script src="/js/thumb.js" strategy="lazyOnload" />
      </body>
    </html>
  );
}
