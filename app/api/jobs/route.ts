import { route } from '@/lib/route';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

export const GET = route('listAllJobs');
export const DELETE = route('removeAllJobs');
