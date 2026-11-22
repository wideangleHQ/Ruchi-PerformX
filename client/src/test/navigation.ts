import { vi } from 'vitest';

/**
 * A stand-in for `next/navigation` with a URL the test can read and set. Use it
 * as `vi.mock('next/navigation', () => navigationMock)`.
 */
export const nav = { params: new URLSearchParams(), replace: vi.fn(), pathname: '/page' };

export const navigationMock = {
  useRouter: () => ({ replace: nav.replace, push: nav.replace }),
  usePathname: () => nav.pathname,
  useSearchParams: () => nav.params,
};
