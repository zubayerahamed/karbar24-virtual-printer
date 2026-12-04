/**
 * Android app only: runs the shared printer host (src/core/printer-host.mjs) inside the WebView and gives the screens
 * the same `window.vp` API the desktop preload gives. The native K24Printer plugin (android/app/src/main/java/...)
 * owns the network socket and the foreground service that keeps it alive; every byte it receives is decoded here by
 * the same code the desktop app uses.
 */
import { fromBase64, toBase64 } from '../core/bytes.mjs';
import { EscPosDecoder } from '../core/escpos-decoder.mjs';
import { PrinterHost } from '../core/printer-host.mjs';
import { PrinterSession } from '../core/printer-session.mjs';
import { PAPER } from '../core/settings.mjs';
import { receiptPdf } from './receipt-image.mjs';

const { Capacitor } = window;
const K24 = Capacitor.registerPlugin('K24Printer');

// ----- storage: IndexedDB in the WebView (settings and the receipt list; PDFs go to files) ---------------------

function openDb() {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open('k24-virtual-printer', 1);
    request.onupgradeneeded = () => {
      request.result.createObjectStore('kv');
      request.result.createObjectStore('jobs', { keyPath: 'id' });
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

const dbReady = openDb();

async function tx(store, mode, run) {
  const db = await dbReady;
  return new Promise((resolve, reject) => {
    const transaction = db.transaction(store, mode);
    const request = run(transaction.objectStore(store));
    transaction.oncomplete = () => resolve(request?.result);
    transaction.onerror = () => reject(transaction.error);
  });
}

// ----- events to the screen -----------------------------------------------------------------------------------

const listeners = new Map();

function emit(channel, payload) {
  for (const listener of listeners.get(channel) ?? []) {
    try {
      listener(structuredClone(payload));
    } catch (error) {
      console.error(error);
    }
  }
}

// ----- the socket listener, through the native plugin -----------------------------------------------------------

function createListener({ getPaperDots, isDrawerOpen, onEvent }) {
  const sessions = new Map();
  const ready = Promise.all([
    K24.addListener('connection', ({ id, remote }) => {
      sessions.set(
        id,
        new PrinterSession({
          remote,
          paperDots: getPaperDots(),
          isDrawerOpen,
          write: (bytes) => K24.write({ id, data: toBase64(bytes) }).catch(() => {}),
          onEvent,
        }),
      );
    }),
    K24.addListener('data', ({ id, data }) => {
      const session = sessions.get(id);
      if (session && !session.feed(fromBase64(data))) K24.close({ id }).catch(() => {});
    }),
    K24.addListener('closed', ({ id }) => {
      sessions.get(id)?.close();
      sessions.delete(id);
    }),
    K24.addListener('stopped', () => onEvent('stopped')),
  ]);
  return {
    async start({ host, port }) {
      await ready;
      try {
        await K24.start({ host, port });
      } catch (failure) {
        const error = new Error(failure?.message ?? String(failure));
        error.code = failure?.code;
        throw error;
      }
    },
    stop: () => K24.stop().catch(() => {}),
  };
}

// ----- the platform -----------------------------------------------------------------------------------------------

const native = await K24.info().catch(() => ({ folder: 'App storage', batteryRestricted: false }));

const info = {
  kind: 'android',
  store: false,
  canPickFolder: false,
  canOpenFolder: false,
  canShowInFolder: false,
  canShare: true,
  canTray: false,
  canAutoStart: false,
  canSaveToDownloads: native.canSaveToDownloads !== false,
  shortcuts: false,
  batteryRestricted: Boolean(native.batteryRestricted),
};

const platform = {
  info,
  defaultFolder: native.folder,
  version: window.K24_VERSION ?? '',
  loadSettings: async () => {
    const saved = await tx('kv', 'readonly', (store) => store.get('settings'));
    if (saved) delete saved.folder; // Always the app's own folder on Android.
    return saved ?? null;
  },
  saveSettings: (settings) => tx('kv', 'readwrite', (store) => store.put(settings, 'settings')),
  loadJobs: () => tx('jobs', 'readonly', (store) => store.getAll()),
  saveJob: (job) => tx('jobs', 'readwrite', (store) => store.put(structuredClone(job))),
  removeJob: (id) => tx('jobs', 'readwrite', (store) => store.delete(id)),
  createListener,
  savePdf: async (job, raw, settings) => {
    const pdf = receiptPdf(job);
    const saved = await K24.saveFile({
      name: `${job.fileBase}.pdf`,
      mime: 'application/pdf',
      data: toBase64(pdf),
      toDownloads: Boolean(settings.saveToDownloads),
    });
    if (raw && settings.saveRaw) {
      await K24.saveFile({
        name: `${job.fileBase}.bin`,
        mime: 'application/octet-stream',
        data: toBase64(raw),
        toDownloads: Boolean(settings.saveToDownloads),
      }).catch(() => {});
    }
    return { path: saved.path, fileName: `${job.fileBase}.pdf` };
  },
  networkAddresses: async () => (await K24.networkAddresses()).addresses ?? [],
  findFreePort: async (from) => (await K24.findFreePort({ from })).port ?? null,
  sendToSelf: async (port, bytes) => {
    try {
      await K24.sendToSelf({ port, data: toBase64(bytes) });
      return { ok: true };
    } catch (error) {
      return { ok: false, error: `The test could not reach the printer. ${error?.message ?? ''}`.trim() };
    }
  },
  emit,
  isForeground: () => document.visibilityState === 'visible',
  notify: ({ title, body }) => K24.notify({ title, body }).catch(() => {}),
  confirm: async ({ title, detail }) => window.confirm(`${title}\n\n${detail}`),
  describeListenError: (error, port) => {
    if (error.code === 'EADDRINUSE') {
      return `Another app on this device is already using port ${port}. Close that app, or use the free port suggested below.`;
    }
    if (error.code === 'EACCES') return `Android did not allow this app to use port ${port}. Choose a port above 1024 in Settings.`;
    return `The printer could not start: ${error.message}`;
  },
};

const host = new PrinterHost(platform);

/** Prints that came in while the app's screen was closed: the native side kept the bytes for us. */
async function takePending() {
  const { jobs = [] } = await K24.takePending().catch(() => ({}));
  for (const pending of jobs) {
    const decoder = new EscPosDecoder({ paperDots: PAPER[host.settings.paper].printableDots });
    const raw = fromBase64(pending.data);
    decoder.feed(raw);
    const docs = decoder.takeDocuments();
    if (docs.length) host.addDocuments({ docs, raw, remote: pending.remote, receivedAt: pending.receivedAt }, { late: true });
  }
}

async function refreshBattery() {
  const status = await K24.info().catch(() => null);
  if (status && Boolean(status.batteryRestricted) !== info.batteryRestricted) {
    info.batteryRestricted = Boolean(status.batteryRestricted);
    host.pushState();
  }
}

function findSaved(id) {
  const job = host.getJob(id);
  if (!job?.pdfPath) return { error: 'This receipt has no saved PDF yet.' };
  return { job };
}

async function nativeCall(run) {
  try {
    await run();
    return { ok: true };
  } catch (error) {
    return { ok: false, error: error?.message ?? String(error) };
  }
}

await host.init();
if (host.settings.notify) K24.requestPermissions().catch(() => {});
await takePending();

document.addEventListener('visibilitychange', () => {
  if (document.visibilityState !== 'visible') return;
  takePending();
  refreshBattery();
  host.checkNetwork();
});

window.vp = {
  getState: async () => structuredClone(host.publicState()),
  getJob: async (id) => structuredClone(host.getJob(id)),
  updateSettings: async (patch) => {
    const state = await host.updateSettings(patch);
    if (patch?.notify === true) K24.requestPermissions().catch(() => {});
    return structuredClone(state);
  },
  sendTest: () => host.sendTest(),
  setDrawer: async (open) => host.setDrawer(open === true, 'you'),
  openFolder: async () => ({ ok: false, error: 'Use Share or Open PDF on a receipt.' }),
  pickFolder: async () => structuredClone(host.publicState()),
  clearJobs: () => host.clearJobs(),
  deleteJob: (id) => host.deleteJob(String(id)),
  dismissAddressChange: async () => host.dismissAddressChange(),
  copy: (text) => K24.copy({ text: String(text) }).catch(() => navigator.clipboard?.writeText(String(text))),
  openPdf: async (id) => {
    const { job, error } = findSaved(id);
    return error ? { ok: false, error } : nativeCall(() => K24.openFile({ path: job.pdfPath, mime: 'application/pdf' }));
  },
  showPdf: async () => ({ ok: false, error: 'Use Share or Open PDF.' }),
  sharePdf: async (id) => {
    const { job, error } = findSaved(id);
    return error ? { ok: false, error } : nativeCall(() => K24.shareFile({ path: job.pdfPath, mime: 'application/pdf', title: job.fileName }));
  },
  retryPdf: (id) => host.retryPdf(id),
  openBatterySettings: () => nativeCall(() => K24.openBatterySettings()),
  on: (channel, listener) => {
    if (!listeners.has(channel)) listeners.set(channel, []);
    listeners.get(channel).push(listener);
  },
};

window.dispatchEvent(new Event('vp-ready'));
