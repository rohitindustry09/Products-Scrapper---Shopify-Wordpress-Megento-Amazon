import { handlers } from './runtime';

export interface HandlerContext {
  query: Record<string, string>;
  body: Record<string, unknown>;
  params: Record<string, string>;
  headers: Headers;
  signal: AbortSignal;
}

type HandlerName = {
  [K in keyof Awaited<ReturnType<typeof handlers>>]: K extends 'initialise' | 'trackRequest' ? never : K;
}[keyof Awaited<ReturnType<typeof handlers>>];

interface RouteOptions {
  /** Parse the request body as JSON (a missing or invalid body becomes `{}` and is rejected by the handler). */
  body?: boolean;
  /** Read the body as an image file of at most this many bytes, into `body.bytes`. */
  maxImageBytes?: number;
}

/**
 * The raw file, or nothing if it is too big or not sent as an image. Requiring an image content type also means
 * another website cannot post here: the browser would ask permission first, and none is given.
 */
async function readImage(request: Request, limit: number): Promise<Record<string, unknown>> {
  if (!request.body || !(request.headers.get('content-type') ?? '').startsWith('image/')) return {};
  const chunks: Uint8Array[] = [];
  let size = 0;
  for await (const chunk of request.body as unknown as AsyncIterable<Uint8Array>) {
    size += chunk.length;
    if (size > limit) return {};
    chunks.push(chunk);
  }
  return { bytes: Buffer.concat(chunks) };
}

/** JSON, or a form post (fields as strings; an optional `payload` field holds JSON that is merged in). */
async function readBody(request: Request): Promise<Record<string, unknown>> {
  const type = request.headers.get('content-type') ?? '';
  if (!type.includes('application/x-www-form-urlencoded') && !type.includes('multipart/form-data')) {
    return request.json().catch(() => ({}));
  }
  const fields: Record<string, unknown> = {};
  for (const [key, value] of (await request.formData()).entries()) {
    if (typeof value === 'string') fields[key] = value;
  }
  if (typeof fields.payload === 'string') {
    try {
      Object.assign(fields, JSON.parse(fields.payload));
    } catch {
      /* a bad payload is reported by the handler as missing products */
    }
    delete fields.payload;
  }
  return fields;
}

interface RouteContext {
  params?: Promise<Record<string, string>>;
}

/** Wraps one of the shared server handlers as a Next.js route handler. */
export function route(name: HandlerName, options: RouteOptions = {}) {
  return async (request: Request, context: RouteContext): Promise<Response> => {
    const module = await handlers();
    const handler = module[name] as unknown as (ctx: HandlerContext) => Response | Promise<Response>;
    const address = new URL(request.url);
    const done = module.trackRequest(`${request.method} ${address.pathname}`);
    try {
      const body = options.maxImageBytes ? await readImage(request, options.maxImageBytes)
        : options.body ? await readBody(request) : {};
      return await handler({
        query: Object.fromEntries(address.searchParams),
        body,
        params: (await context.params) ?? {},
        headers: request.headers,
        signal: request.signal,
      });
    } finally {
      done();
    }
  };
}
