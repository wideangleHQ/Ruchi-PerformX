'use client';

import { useEffect, useRef, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Input } from '@/components/ui/input';
import { User } from '@/api/types';
import { usersApi } from '@/api/users';

interface Props {
  /** The chosen employee's users.id. Empty when nobody is chosen. */
  value: string;
  onChange: (id: string, user?: User) => void;
  /** Ids that cannot be chosen, for example people already on the list. */
  excludeIds?: string[];
  placeholder?: string;
  /** Shown above the results when nothing has been typed, e.g. "Myself". */
  pinned?: { id: string; label: string };
  /** Name to show for `value` when the caller already has it, which skips the lookup. */
  label?: string;
  ariaLabel?: string;
  /**
   * A list the caller already holds, for screens whose candidates come from a
   * scoped endpoint. Searched locally with the same debounce; nothing is fetched.
   */
  options?: User[];
  /** Only people in this department; the server also holds the caller to their own scope. */
  departmentId?: string;
}

const DEBOUNCE_MS = 250;

/**
 * Searchable employee selector. Searches the server by name, username, email
 * and personnel number after a short pause, shows name, code, department and
 * reporting manager, and hands back the user's UUID, never the label.
 *
 * Results are whatever `GET /users` allows the caller to list.
 */
export function EmployeePicker({ value, onChange, excludeIds = [], placeholder = 'Search by name or employee code', pinned, label: knownLabel, ariaLabel, options, departmentId }: Props) {
  const [term, setTerm] = useState('');
  const [debounced, setDebounced] = useState('');
  const [open, setOpen] = useState(false);
  const box = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const timer = setTimeout(() => setDebounced(term.trim()), DEBOUNCE_MS);
    return () => clearTimeout(timer);
  }, [term]);

  useEffect(() => {
    const close = (event: MouseEvent) => {
      if (box.current && !box.current.contains(event.target as Node)) setOpen(false);
    };
    document.addEventListener('mousedown', close);
    return () => document.removeEventListener('mousedown', close);
  }, []);

  const remote = useQuery({
    queryKey: ['users', 'search', debounced, departmentId ?? null],
    queryFn: () => usersApi.getUsers({ active: true, q: debounced, limit: departmentId ? 50 : 20, ...(departmentId ? { department_id: departmentId } : {}) }),
    enabled: !options && open && (debounced.length > 0 || Boolean(departmentId)),
    staleTime: 60_000,
  });
  const needle = debounced.toLowerCase();
  const results = options
    ? {
        isLoading: false,
        data: options
          .filter((user) =>
            [user.fullName, user.username, user.email, user.personnelNumber].some((field) =>
              field?.toLowerCase().includes(needle),
            ),
          )
          .slice(0, 20),
      }
    : remote;

  const isPinned = pinned && value === pinned.id;
  const selected = useQuery({
    queryKey: ['users', 'one', value],
    queryFn: () => usersApi.getUserById(value),
    enabled: Boolean(value) && !isPinned && !knownLabel && !options?.some((user) => user.id === value),
    staleTime: 5 * 60_000,
  });
  const label = isPinned ? pinned.label : (knownLabel ?? options?.find((user) => user.id === value)?.fullName ?? selected.data?.fullName);

  const choices = (results.data ?? []).filter((user) => !excludeIds.includes(user.id));

  return (
    <div ref={box} className="relative">
      <Input
        aria-label={ariaLabel}
        value={open ? term : (label ?? '')}
        placeholder={label ?? placeholder}
        onFocus={() => setOpen(true)}
        onChange={(event) => {
          setTerm(event.target.value);
          setOpen(true);
        }}
      />
      {open ? (
        <ul className="absolute z-20 mt-1 max-h-64 w-full overflow-auto rounded-lg border border-slate-200 bg-white text-sm shadow-lg">
          {pinned && term.trim() === '' ? (
            <li>
              <button
                type="button"
                className="w-full px-3 py-2 text-left hover:bg-slate-50"
                onClick={() => {
                  onChange(pinned.id);
                  setOpen(false);
                }}
              >
                {pinned.label}
              </button>
            </li>
          ) : null}
          {debounced.length === 0 && !departmentId && !options ? (
            <li className="px-3 py-2 text-slate-500">Type a name or employee code</li>
          ) : results.isLoading ? (
            <li className="px-3 py-2 text-slate-500">Searching...</li>
          ) : choices.length === 0 ? (
            <li className="px-3 py-2 text-slate-500">No employee found</li>
          ) : (
            choices.map((user) => (
              <li key={user.id}>
                <button
                  type="button"
                  className="w-full px-3 py-2 text-left hover:bg-slate-50"
                  onClick={() => {
                    onChange(user.id, user);
                    setTerm('');
                    setOpen(false);
                  }}
                >
                  <span className="block text-slate-800">
                    {user.fullName}
                    {user.personnelNumber ? ` (${user.personnelNumber})` : ''}
                  </span>
                  <span className="block text-xs text-slate-500">
                    {[user.department ?? user.departmentName, user.reportingToName && `Reports to ${user.reportingToName}`]
                      .filter(Boolean)
                      .join(' - ')}
                  </span>
                </button>
              </li>
            ))
          )}
        </ul>
      ) : null}
    </div>
  );
}
