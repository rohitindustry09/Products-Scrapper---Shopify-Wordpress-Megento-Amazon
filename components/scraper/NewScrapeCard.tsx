'use client';

import { useEffect, useRef, useState, type KeyboardEvent } from 'react';
import { storage } from '@/lib/hooks';
import { PLATFORM_TABS, type PlatformTab, type StorePlatform } from '@/lib/platforms';
import { AutoHeight } from '../ui/AutoHeight';
import { AmazonForm } from './AmazonForm';
import { PlatformForm } from './PlatformForm';

const TAB_KEY = 'scraper.platformTab';
const STORE_TABS: StorePlatform[] = ['shopify', 'wordpress', 'magento'];

type Props = {
  onStart: (jobId: string) => void;
};

/** One card with a tab per platform, replacing four separate forms. The last chosen tab is remembered. */
export function NewScrapeCard({ onStart }: Props) {
  const [active, setActive] = useState<PlatformTab>('shopify');
  const buttons = useRef<Array<HTMLButtonElement | null>>([]);

  useEffect(() => {
    const saved = storage.get(TAB_KEY);
    const match = PLATFORM_TABS.find((item) => item.tab === saved);
    if (match) setActive(match.tab);
  }, []);

  const select = (tab: PlatformTab) => {
    setActive(tab);
    storage.set(TAB_KEY, tab);
  };

  const onKeyDown = (event: KeyboardEvent, index: number) => {
    const step = event.key === 'ArrowRight' ? 1 : event.key === 'ArrowLeft' ? -1 : 0;
    if (step === 0) return;
    event.preventDefault();
    const next = (index + step + PLATFORM_TABS.length) % PLATFORM_TABS.length;
    select(PLATFORM_TABS[next].tab);
    buttons.current[next]?.focus();
  };

  return (
    <section className="tile span-8 new-scrape" aria-labelledby="new-scrape-title">
      <div className="card-head">
        <div>
          <h2 className="card-title" id="new-scrape-title">New scrape</h2>
          <p className="card-sub">Choose the platform, paste a link, and start.</p>
        </div>
        <div className="ptabs" role="tablist" aria-label="Platform">
          {PLATFORM_TABS.map((item, index) => (
            <button
              key={item.tab}
              ref={(node) => { buttons.current[index] = node; }}
              type="button"
              className={`ptabs__opt${active === item.tab ? ' is-active' : ''}`}
              role="tab"
              aria-selected={active === item.tab}
              aria-controls={`panel-${item.tab}`}
              tabIndex={active === item.tab ? 0 : -1}
              onClick={() => select(item.tab)}
              onKeyDown={(event) => onKeyDown(event, index)}
            >
              <i className={`pdot pdot--${item.tab}`} />{item.tabLabel}
            </button>
          ))}
        </div>
      </div>

      <AutoHeight>
        {STORE_TABS.map((platform) => (
          <PlatformForm key={platform} platform={platform} hidden={active !== platform} onStart={onStart} />
        ))}
        <AmazonForm hidden={active !== 'amazon'} onStart={onStart} />
      </AutoHeight>
    </section>
  );
}
