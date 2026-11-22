'use client';

import { useCallback, useEffect, useState } from 'react';
import { usePathname, useRouter, useSearchParams } from 'next/navigation';
import { FILTER_DEPENDENTS, FILTER_KEYS, type FilterKey, type FilterValues } from '@/lib/filters';

/**
 * Filters that live in the URL, so a filtered view can be bookmarked, survives
 * opening a record and coming back, and is the same on every page that uses
 * the shared names in `lib/filters`.
 *
 * `set` applies a patch, clears the filters that depended on one that changed
 * (a new department drops the employee), keeps every other query parameter the
 * page uses (tab, open record), and answers immediately from local state while
 * the URL catches up. Back and forward are followed. Pass `owned` to claim only
 * some of the shared keys; the rest of the query string is left alone.
 */
export function useUrlFilters(owned: readonly FilterKey[] = FILTER_KEYS) {
  const router = useRouter();
  const pathname = usePathname();
  const params = useSearchParams();

  const read = useCallback(
    () =>
      Object.fromEntries(
        owned.flatMap((key) => {
          const value = params?.get(key);
          return value ? [[key, value]] : [];
        }),
      ) as FilterValues,
    [owned, params],
  );

  const [values, setValues] = useState<FilterValues>(read);
  const urlSignature = owned.map((key) => params?.get(key) ?? '').join('|');
  useEffect(() => {
    setValues(read());
    // The signature is the change signal; `read` is rebuilt every render.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [urlSignature]);

  const write = (next: FilterValues) => {
    const query = new URLSearchParams(params?.toString());
    for (const key of owned) {
      const value = next[key];
      if (value) query.set(key, value);
      else query.delete(key);
    }
    query.delete('page');
    const text = query.toString();
    router.replace(text ? `${pathname}?${text}` : pathname, { scroll: false });
  };

  const set = (patch: Partial<Record<FilterKey, string | undefined>>) => {
    const next: FilterValues = { ...values };
    for (const [key, value] of Object.entries(patch) as [FilterKey, string | undefined][]) {
      const cleaned = value || undefined;
      if (next[key] === cleaned) continue;
      if (cleaned) next[key] = cleaned;
      else delete next[key];
      for (const child of FILTER_DEPENDENTS[key] ?? []) delete next[child];
    }
    setValues(next);
    write(next);
  };

  const clear = () => {
    setValues({});
    write({});
  };

  return { values, set, clear, count: Object.keys(values).length };
}
