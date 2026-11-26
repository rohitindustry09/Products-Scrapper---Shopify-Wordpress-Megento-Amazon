import { handlers } from './runtime';

export interface HandlerContext {
  query: Record<string, string>;
  body: Record<string, unknown>;
  params: Record<string, string>;
  headers: Headers;
  signal: AbortSignal;
}

type HandlerName = {
  [K in keyof Awaited<ReturnType<typeof handlers>>]: K extends 'initialise' ? never : K;
}[keyof Awaited<ReturnType<typeof handlers>>];

interface RouteOptions {
  /** Parse the request body as JSON (a missing or invalid body becomes `{}` and is rejected by the handler). */
  body?: boolean;
}

interface RouteContext {
  params?: Promise<Record<string, string>>;
}

/** Wraps one of the shared server handlers as a Next.js route handler. */
export function route(name: HandlerName, options: RouteOptions = {}) {
  return async (request: Request, context: RouteContext): Promise<Response> => {
    const module = await handlers();
    const handler = module[name] as unknown as (ctx: HandlerContext) => Response | Promise<Response>;
    const body = options.body ? await request.json().catch(() => ({})) : {};
    return handler({
      query: Object.fromEntries(new URL(request.url).searchParams),
      body,
      params: (await context.params) ?? {},
      headers: request.headers,
      signal: request.signal,
    });
  };
}
