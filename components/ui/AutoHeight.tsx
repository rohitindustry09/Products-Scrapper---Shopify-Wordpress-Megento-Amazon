'use client';

import { useEffect, useRef, useState, type ReactNode } from 'react';

type Props = {
  children: ReactNode;
};

/**
 * Animates its own height to follow its content, so swapping a short panel for a tall one (or opening a
 * collapsible section) glides instead of jumping. Falls back to natural height until measured.
 */
export function AutoHeight({ children }: Props) {
  const inner = useRef<HTMLDivElement>(null);
  const [height, setHeight] = useState<number | undefined>(undefined);

  useEffect(() => {
    const node = inner.current;
    if (!node) return undefined;
    const observer = new ResizeObserver(([entry]) => setHeight(entry.borderBoxSize?.[0]?.blockSize ?? entry.contentRect.height));
    observer.observe(node);
    return () => observer.disconnect();
  }, []);

  return (
    <div className="auto-height" style={height === undefined ? undefined : { height }}>
      <div ref={inner}>{children}</div>
    </div>
  );
}
