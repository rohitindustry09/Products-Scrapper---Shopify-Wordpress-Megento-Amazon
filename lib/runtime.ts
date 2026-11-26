import type * as Handlers from '../server/handlers.js';

/**
 * The scraper keeps its jobs, caches and locks in module-level state. Next.js may bundle that state once per
 * route, which would give every endpoint its own empty copy. Loading the handlers through a promise stored on
 * `globalThis` guarantees a single instance (and a single disk load) for the whole server process.
 */
type HandlerModule = typeof Handlers;

const globalStore = globalThis as typeof globalThis & { __scraperHandlers?: Promise<HandlerModule> };

export function handlers(): Promise<HandlerModule> {
  globalStore.__scraperHandlers ??= (async () => {
    const mod = await import('../server/handlers.js');
    await mod.initialise();
    return mod;
  })();
  return globalStore.__scraperHandlers;
}
