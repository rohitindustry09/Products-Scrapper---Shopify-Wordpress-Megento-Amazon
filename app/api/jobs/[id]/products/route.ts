import { route } from '@/lib/route';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

/** DELETE removes a product from a finished job; POST puts it back (undo). */
export const DELETE = route('removeProduct', { body: true });
export const POST = route('restoreProduct', { body: true });
