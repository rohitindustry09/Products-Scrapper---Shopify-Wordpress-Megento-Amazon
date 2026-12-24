import { route } from '@/lib/route';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

export const GET = route('getArrangement');
export const PUT = route('saveArrangement', { body: true });
