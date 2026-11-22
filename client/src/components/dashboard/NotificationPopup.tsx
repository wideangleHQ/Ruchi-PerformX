'use client';

import { useState } from 'react';
import Link from 'next/link';
import { X } from 'lucide-react';
import { useMarkNotificationRead, useNotifications } from '@/hooks/useQueries';
import { notificationHref } from '@/lib/notification-links';

const SHOWN = 5;

/**
 * Greets everyone who lands on the dashboard with what they have not read yet.
 * It shows nothing when there is nothing unread, and closing it only hides it
 * for this visit: notifications stay unread until they are opened or marked.
 */
export function NotificationPopup() {
  const [closed, setClosed] = useState(false);
  const { data } = useNotifications({ limit: 50 });
  const markRead = useMarkNotificationRead();

  const unread = (data?.data ?? []).filter((n) => !n.isRead);
  if (closed || unread.length === 0) return null;

  return (
    <div
      role="dialog"
      aria-label="Unread notifications"
      className="fixed inset-0 z-50 flex items-start justify-center bg-slate-900/40 p-4 pt-24"
      onClick={() => setClosed(true)}
    >
      <div
        className="w-full max-w-md rounded-2xl border border-slate-200 bg-white shadow-xl"
        onClick={(event) => event.stopPropagation()}
      >
        <div className="flex items-center justify-between border-b border-slate-100 px-5 py-4">
          <div>
            <h2 className="text-base font-semibold text-slate-900">
              {unread.length} unread notification{unread.length === 1 ? '' : 's'}
            </h2>
            <p className="text-xs text-slate-500">Since you last looked</p>
          </div>
          <button
            type="button"
            aria-label="Close"
            onClick={() => setClosed(true)}
            className="rounded-lg p-2 text-slate-400 hover:bg-slate-100"
          >
            <X size={16} />
          </button>
        </div>

        <ul className="max-h-80 divide-y divide-slate-100 overflow-y-auto">
          {unread.slice(0, SHOWN).map((n) => {
            const href = notificationHref(n);
            const body = (
              <>
                <p className="text-sm font-medium text-slate-900">{n.title}</p>
                <p className="mt-0.5 line-clamp-2 text-xs text-slate-500">{n.message}</p>
              </>
            );
            return (
              <li key={n.id}>
                {href ? (
                  <Link
                    href={href}
                    onClick={() => markRead.mutate(n.id)}
                    className="block px-5 py-3 transition-colors hover:bg-slate-50"
                  >
                    {body}
                  </Link>
                ) : (
                  <div className="px-5 py-3">{body}</div>
                )}
              </li>
            );
          })}
        </ul>

        <div className="flex items-center justify-between border-t border-slate-100 px-5 py-3 text-sm">
          <span className="text-slate-500">
            {unread.length > SHOWN ? `and ${unread.length - SHOWN} more` : ''}
          </span>
          <Link href="/notifications" className="font-medium text-green-700 hover:underline">
            View all
          </Link>
        </div>
      </div>
    </div>
  );
}
