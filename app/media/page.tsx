import type { Metadata } from 'next';
import { MediaCsvPage } from '@/components/media/MediaCsvPage';

export const metadata: Metadata = { title: 'Media from CSV — Store Scraper' };

export default function MediaRoute() {
  return <MediaCsvPage />;
}
