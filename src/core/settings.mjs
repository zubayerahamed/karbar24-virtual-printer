/** The app's settings: defaults and the check every change from the screen goes through. */
export const PAPER = {
  58: { printableDots: 384, totalDots: 464, mm: 58 },
  80: { printableDots: 576, totalDots: 640, mm: 80 },
};

export const AUTO_CLOSE_CHOICES = [0, 5, 10, 30];

const FLAGS = ['sound', 'saveRaw', 'power', 'notify', 'keepRunning', 'startAtLogin', 'saveToDownloads'];

export function defaultSettings(folder) {
  return {
    folder,
    paper: 80,
    scope: 'local',
    port: 9100,
    autoCloseSeconds: 0,
    sound: true,
    saveRaw: false,
    power: true,
    nextNumber: 1,
    /** Show a system notification for prints and drawer kicks while the app is in the background. */
    notify: true,
    /** Desktop: closing the window keeps the printer running in the notification area. */
    keepRunning: true,
    /** Desktop (not the Store build): start with Windows, quietly in the notification area. */
    startAtLogin: false,
    /** Android: also put a copy of each PDF in Downloads/K24 Virtual Printer. */
    saveToDownloads: true,
  };
}

/** Merges `patch` into `current`, keeping the old value for anything invalid. */
export function mergeSettings(current, patch) {
  const next = { ...current };
  if (typeof patch.folder === 'string' && patch.folder.trim()) next.folder = patch.folder;
  if (Number(patch.paper) === 58 || Number(patch.paper) === 80) next.paper = Number(patch.paper);
  if (patch.scope === 'local' || patch.scope === 'network') next.scope = patch.scope;
  const port = Number(patch.port);
  if (patch.port !== undefined && Number.isInteger(port) && port >= 1 && port <= 65535) next.port = port;
  if (patch.autoCloseSeconds !== undefined && AUTO_CLOSE_CHOICES.includes(Number(patch.autoCloseSeconds))) {
    next.autoCloseSeconds = Number(patch.autoCloseSeconds);
  }
  for (const flag of FLAGS) {
    if (typeof patch[flag] === 'boolean') next[flag] = patch[flag];
  }
  if (Number.isInteger(patch.nextNumber) && patch.nextNumber >= 1) next.nextNumber = patch.nextNumber;
  return next;
}

/** `2026-11-10_14-32-05_receipt-0007`, local time, safe for a Windows file name. */
export function receiptFileBase(date, number) {
  const two = (n) => String(n).padStart(2, '0');
  const day = `${date.getFullYear()}-${two(date.getMonth() + 1)}-${two(date.getDate())}`;
  const time = `${two(date.getHours())}-${two(date.getMinutes())}-${two(date.getSeconds())}`;
  return `${day}_${time}_receipt-${String(number).padStart(4, '0')}`;
}
