import { route } from '@/lib/route';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

export const POST = route('importShopifyStore', { body: true });
