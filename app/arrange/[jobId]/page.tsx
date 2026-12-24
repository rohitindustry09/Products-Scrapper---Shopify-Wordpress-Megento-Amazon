import type { Metadata } from 'next';
import { ArrangePage } from '@/components/arrange/ArrangePage';

export const metadata: Metadata = { title: 'Arrange photos — Store Scraper' };

export default async function ArrangeRoute({ params }: { params: Promise<{ jobId: string }> }) {
  const { jobId } = await params;
  return <ArrangePage jobId={jobId} />;
}
