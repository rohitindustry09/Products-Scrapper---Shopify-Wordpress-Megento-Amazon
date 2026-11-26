import type { ReactNode } from 'react';

/** Re-mounts on every navigation, which replays the page's blur-in entrance (see .route-enter in motion.css). */
export default function Template({ children }: { children: ReactNode }) {
  return <div className="route-enter">{children}</div>;
}
