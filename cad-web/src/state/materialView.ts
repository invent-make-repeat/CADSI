/** The open document's materials as its source says them (GET /v1/documents/{id}/material), for the Inspector header: a part's, a design's own components', and linked instances' origin material (read only). */
import { useEffect, useState } from 'react';
import { Api, type MaterialView } from '@/lib/api';
import { useApp } from './store';

const cache = new Map<string, MaterialView>();

export function useMaterialView(): MaterialView | null {
  const id = useApp((state) => state.doc.saved?.id);
  const revision = useApp((state) => state.doc.saved?.revision);
  const key = id && revision !== undefined ? `${id}@${revision}` : null;
  const [view, setView] = useState<MaterialView | null>(key ? cache.get(key) ?? null : null);
  useEffect(() => {
    if (!id || !key) { setView(null); return undefined; }
    const known = cache.get(key);
    if (known) { setView(known); return undefined; }
    setView(null);
    let live = true;
    Api.materialView(id).then((got) => { cache.set(key, got); if (cache.size > 50) cache.delete(cache.keys().next().value as string); if (live) setView(got); }, () => undefined);
    return () => { live = false; };
  }, [id, key]);
  return view;
}

/** Drops what is known about a document after its code changed (a material set in the dialog). */
export const forgetMaterialView = (id: string) => { for (const key of [...cache.keys()]) if (key.startsWith(`${id}@`)) cache.delete(key); };
