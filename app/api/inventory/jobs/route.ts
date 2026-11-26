import { route } from '@/lib/route';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

export const GET = route('inventoryList');
export const DELETE = route('inventoryRemoveAll');
