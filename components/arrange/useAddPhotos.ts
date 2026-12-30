'use client';

import { useCallback, useEffect, useRef, useState, type Dispatch, type SetStateAction } from 'react';
import { api, getErrorMessage } from '@/lib/api';
import { commit, siteOrder, type History } from '@/lib/arrange';
import type { ArrangeProduct } from './ArrangeRow';

export interface Arrangement {
  site: string;
  savedAt: string | null;
  products: ArrangeProduct[];
}

const MAX_PHOTO_BYTES = 20 * 1024 * 1024; // the server enforces the same limit

type Options = {
  jobId: string;
  data: Arrangement | null;
  setData: Dispatch<SetStateAction<Arrangement | null>>;
  setHistory: Dispatch<SetStateAction<History>>;
  setNotice: (message: string) => void;
};

/** Uploads chosen files one by one and places each at the end of its product's row (undoable). */
export function useAddPhotos({ jobId, data, setData, setHistory, setNotice }: Options) {
  /** Products with an upload under way. */
  const [adding, setAdding] = useState<ReadonlySet<string>>(new Set());
  // Read after each upload, when the values captured at the start are already out of date.
  const latest = useRef(data);
  useEffect(() => {
    latest.current = data;
  }, [data]);

  const addPhotos = useCallback(async (key: string, files: File[]) => {
    setNotice('');
    setAdding((current) => new Set(current).add(key));
    try {
      for (const file of files) {
        if (file.size > MAX_PHOTO_BYTES) throw new Error(`${file.name} is larger than 20 MB.`);
        const { url } = await api<{ url: string }>(`/jobs/${jobId}/uploads`, { method: 'POST', headers: { 'Content-Type': file.type || 'image/unknown' }, body: file });
        const arrangement = latest.current;
        const product = arrangement?.products.find((item) => item.key === key);
        if (!arrangement || !product) return;
        let index = product.images.indexOf(url);
        if (index < 0) {
          index = product.images.length;
          const products = arrangement.products.map((item) => (item.key === key ? { ...item, images: [...item.images, url] } : item));
          latest.current = { ...arrangement, products };
          setData(latest.current);
        }
        const added = index;
        setHistory((current) => {
          const before = current.orders[key] ?? siteOrder(product.siteCount);
          return before.includes(added) ? current : commit(current, [{ key, site: product.siteCount, before, after: [...before, added] }]);
        });
      }
    } catch (failure) {
      setNotice(`Couldn't add the photo: ${getErrorMessage(failure)}`);
    } finally {
      setAdding((current) => {
        const next = new Set(current);
        next.delete(key);
        return next;
      });
    }
  }, [jobId, setData, setHistory, setNotice]);

  return { adding, addPhotos };
}
