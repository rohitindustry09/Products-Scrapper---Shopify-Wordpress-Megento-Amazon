'use client';

import Link from 'next/link';
import { usePathname, useRouter } from 'next/navigation';
import { useCallback, useEffect, useLayoutEffect, useRef, useState, type MouseEvent, type ReactNode } from 'react';
import { storage } from '@/lib/hooks';
import { ExtensionDialog } from './ExtensionDialog';
import { ServerStatus } from './ServerStatus';

const SIDE_KEY = 'ui.side';
const DESKTOP_QUERY = '(min-width: 901px)';

interface NavItem {
  href: string;
  label: string;
  /** One short word for the phone's bottom bar. */
  short: string;
  icon: ReactNode;
}

const NAV: NavItem[] = [
  {
    href: '/',
    label: 'Product Scraper',
    short: 'Scraper',
    icon: <svg viewBox="0 0 24 24"><path d="M3 3h2l.4 2M7 13h10l3-8H5.4M7 13L5.4 5M7 13l-2 4h14" /><circle cx="9" cy="20" r="1" /><circle cx="17" cy="20" r="1" /></svg>,
  },
  {
    href: '/inventory',
    label: 'Exact Inventory',
    short: 'Inventory',
    icon: <svg viewBox="0 0 24 24"><path d="M21 8l-9-5-9 5v8l9 5 9-5V8zM3 8l9 5 9-5M12 13v8" /></svg>,
  },
  {
    href: '/media',
    label: 'Media from CSV',
    short: 'Media',
    icon: <svg viewBox="0 0 24 24"><rect x="3" y="4" width="18" height="16" rx="3" /><circle cx="9" cy="10" r="1.6" /><path d="M21 16l-5-5-8 8" /></svg>,
  },
];

function motionScale(): number {
  return Number.parseFloat(getComputedStyle(document.documentElement).getPropertyValue('--motion')) || 0;
}

/** Folded or not is stored on <html> (theme-init.js sets it before first paint, so there is no flash). */
function useSidebarFold(): [boolean, () => void] {
  const [collapsed, setCollapsed] = useState(false);

  useEffect(() => {
    setCollapsed(document.documentElement.dataset.side === 'collapsed');
  }, []);

  const toggle = useCallback(() => {
    const next = document.documentElement.dataset.side !== 'collapsed';
    if (next) document.documentElement.dataset.side = 'collapsed';
    else delete document.documentElement.dataset.side;
    storage.set(SIDE_KEY, next ? 'collapsed' : 'open');
    setCollapsed(next);
  }, []);

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'b' && window.matchMedia(DESKTOP_QUERY).matches) {
        event.preventDefault();
        toggle();
      }
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [toggle]);

  return [collapsed, toggle];
}

/** Sidebar + top bar shared by every page. */
export function AppShell({ children }: { children: ReactNode }) {
  const pathname = usePathname();
  const router = useRouter();
  const [collapsed, toggleSidebar] = useSidebarFold();
  const [extensionOpen, setExtensionOpen] = useState(false);
  const [leaving, setLeaving] = useState(false);
  const closeExtension = useCallback(() => setExtensionOpen(false), []);
  const navRef = useRef<HTMLElement>(null);
  const thumbRef = useRef<HTMLSpanElement>(null);
  const current = NAV.find((item) => item.href === pathname) ?? NAV[0];

  // The active pill glides to the current link instead of jumping.
  useLayoutEffect(() => {
    const nav = navRef.current;
    const thumb = thumbRef.current;
    if (!nav || !thumb) return undefined;
    const place = () => {
      const link = nav.querySelector<HTMLElement>('.side__link.is-current');
      if (!link) return;
      thumb.style.height = `${link.offsetHeight}px`;
      thumb.style.transform = `translateY(${link.offsetTop}px)`;
      nav.dataset.ready = '1';
    };
    place();
    const observer = new ResizeObserver(place);
    observer.observe(nav);
    return () => observer.disconnect();
  }, [pathname]);

  // The new page has arrived: let it bloom in.
  useEffect(() => setLeaving(false), [pathname]);

  // Blur the old page away first, then navigate.
  const goTo = (event: MouseEvent<HTMLAnchorElement>, href: string) => {
    if (event.defaultPrevented || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
    event.preventDefault();
    if (href === pathname) return;
    const exitMs = motionScale() > 0 ? 160 : 0;
    if (exitMs === 0) {
      router.push(href);
      return;
    }
    setLeaving(true);
    window.setTimeout(() => router.push(href), exitMs);
    window.setTimeout(() => setLeaving(false), 2000); // never leave the page blurred if navigation stalls
  };

  // The photo arranger is a full-screen workspace opened in its own tab: no sidebar or header.
  if (pathname.startsWith('/arrange/')) return <>{children}</>;

  return (
    <div className="app">
      <aside className="side" aria-label="Main">
        <Link className="side__brand" href="/" onClick={(event) => goTo(event, '/')}>
          <span className="side__logo" aria-hidden="true"><svg viewBox="0 0 24 24"><path d="M12 2l8.5 5v10L12 22l-8.5-5V7L12 2z" /><path d="M12 22V12M3.5 7L12 12l8.5-5" /></svg></span>
          <span className="side__name">Store Scraper<small>Product data toolkit</small></span>
        </Link>
        <nav className="side__nav" ref={navRef}>
          <span className="side__thumb" ref={thumbRef} aria-hidden="true" />
          <p className="side__label">Workspace</p>
          {NAV.map((item) => (
            <Link
              key={item.href}
              className={`side__link${item === current ? ' is-current' : ''}`}
              href={item.href}
              title={item.label}
              aria-label={item.label}
              aria-current={item === current ? 'page' : undefined}
              onClick={(event) => goTo(event, item.href)}
            >
              <span className="nav__icon" aria-hidden="true">{item.icon}</span><span className="nav__label">{item.label}</span><span className="nav__short" aria-hidden="true">{item.short}</span>
            </Link>
          ))}
          <p className="side__label">Tools</p>
          <button type="button" className="side__link" id="extension-btn" title="Browser extension" aria-label="Browser extension" aria-haspopup="dialog" aria-expanded={extensionOpen} onClick={() => setExtensionOpen(true)}>
            <span className="nav__icon" aria-hidden="true"><svg viewBox="0 0 24 24"><path d="M10 4a2 2 0 114 0v1h3a1 1 0 011 1v3h1a2 2 0 110 4h-1v3a1 1 0 01-1 1h-3v-1a2 2 0 10-4 0v1H7a1 1 0 01-1-1v-3H5a2 2 0 110-4h1V6a1 1 0 011-1h3V4z" /></svg></span>
            <span className="nav__label">Browser extension</span><span className="nav__short" aria-hidden="true">Extension</span>
          </button>
        </nav>
        <ServerStatus />
      </aside>

      <div className="app__main">
        <header className="topbar">
          <button
            type="button"
            className="side-toggle"
            aria-label={collapsed ? 'Expand sidebar' : 'Collapse sidebar'}
            aria-expanded={!collapsed}
            aria-controls="main"
            title={`${collapsed ? 'Expand' : 'Collapse'} sidebar (Ctrl+B)`}
            onClick={toggleSidebar}
          >
            <svg viewBox="0 0 24 24" aria-hidden="true">
              <rect x="3" y="4" width="18" height="16" rx="4" />
              <path d="M9 4v16" />
              <path className="side-toggle__chevron" d="M15.5 9.5L13 12l2.5 2.5" />
            </svg>
          </button>
          <nav className="crumbs" aria-label="Breadcrumb"><span>Workspace</span><span className="crumbs__sep" aria-hidden="true">/</span><strong key={current.href} className="swap">{current.label}</strong></nav>
          <div className="topbar-actions">
            {/* ui.js turns this button into the Appearance popover (theme, motion, density...). */}
            <button type="button" className="topbar-icon" id="appearance-btn" title="Appearance" aria-label="Appearance">
              <span className="nav__icon" aria-hidden="true"><svg viewBox="0 0 24 24"><circle cx="12" cy="12" r="4" /><path d="M12 2v2M12 20v2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M2 12h2M20 12h2M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4" /></svg></span>
            </button>
          </div>
        </header>
        <main id="main" className={`page${leaving ? ' is-leaving' : ''}`}>{children}</main>
      </div>
      <ExtensionDialog open={extensionOpen} onClose={closeExtension} />
    </div>
  );
}
