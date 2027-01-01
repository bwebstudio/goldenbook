// How long the app has been installed, worked out on the device.
//
// People without an account have no id, so nothing on the server can tell
// whether two visits are the same person. Instead of inventing a device
// identifier, the app reports "day N since install" and "first open today";
// counting those gives installs and next-day return without tracking anyone.

import { storage, STORAGE_NAMESPACE } from '@/lib/storage';

const KEY = `${STORAGE_NAMESPACE}install-day`;

interface Stored {
  /** Local date of the first open, or null if the app was updated from a
   *  version that did not record it. */
  installedOn: string | null;
  lastOpen: string;
}

export interface OpenInfo {
  installDay?: number;
  firstOpenToday: boolean;
}

/** Local calendar date, YYYY-MM-DD. */
export function localDate(d: Date): string {
  const two = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())}`;
}

export function nextOpen(
  stored: Stored | null,
  today: string,
  isUpdate: boolean,
): { stored: Stored; info: OpenInfo } {
  const installedOn = stored ? stored.installedOn : isUpdate ? null : today;
  return {
    stored: { installedOn, lastOpen: today },
    info: {
      ...(installedOn
        ? { installDay: Math.round((Date.parse(today) - Date.parse(installedOn)) / 86_400_000) }
        : {}),
      firstOpenToday: stored?.lastOpen !== today,
    },
  };
}

// One at a time, or two events at launch would both read "first today".
let chain: Promise<unknown> = Promise.resolve();

export function recordOpen(isUpdate: boolean): Promise<OpenInfo> {
  const run = chain.then(async () => {
    const raw = await storage.getItem(KEY);
    const { stored, info } = nextOpen(raw ? JSON.parse(raw) : null, localDate(new Date()), isUpdate);
    await storage.setItem(KEY, JSON.stringify(stored));
    return info;
  });
  chain = run.catch(() => {});
  return run;
}
