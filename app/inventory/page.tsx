import type { Metadata } from 'next';
import { InventoryPage } from '@/components/inventory/InventoryPage';

export const metadata: Metadata = { title: 'Exact Inventory — Store Scraper' };

export default function InventoryRoute() {
  return <InventoryPage />;
}
