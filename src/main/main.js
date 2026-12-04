/**
 * K24 Virtual Printer, desktop (Electron) main process. The printer logic lives in ../core/printer-host.mjs, shared
 * with the Android app; this file supplies what is special about Windows: sockets, files, PDFs made by Chromium, the
 * notification-area icon, start-with-Windows and system notifications.
 *
 * The screen only asks for things over IPC, and never receives a free-form file path to open: receipts are opened by id.
 */
import { BrowserWindow, Menu, Notification, Tray, app, clipboard, dialog, ipcMain, nativeImage, shell } from 'electron';
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { writeFile } from 'node:fs/promises';
import net from 'node:net';
import os from 'node:os';
import { basename, dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { PrinterHost } from '../core/printer-host.mjs';
import { PrinterServer, isPortFree } from '../core/printer-server.mjs';
import { PAPER } from '../core/settings.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const uiDir = join(here, '..', 'ui');
const iconPath = join(here, '..', '..', 'assets', 'icon.png');
const APP_ID = 'com.zayaanit.karbar24.virtualprinter';
/** Set by Electron when the app runs from an MSIX package (the Microsoft Store build). */
const isStore = process.windowsStore === true;
const startHidden = process.argv.includes('--hidden');

if (!isStore) app.setAppUserModelId(APP_ID);
if (!app.requestSingleInstanceLock()) app.quit();

let win = null;
let pdfWin = null;
let tray = null;
let quitting = false;
let toldAboutTray = false;
let firstWindow = true;
let settingsFile;
let jobsDir;
let host;

function send(channel, payload) {
  if (win && !win.isDestroyed()) win.webContents.send(channel, payload);
  if (channel === 'vp:state') updateTray(payload);
}

function networkAddresses() {
  const found = [];
  for (const entries of Object.values(os.networkInterfaces())) {
    for (const entry of entries ?? []) {
      if (entry.family === 'IPv4' && !entry.internal) found.push(entry.address);
    }
  }
  return found.sort((a, b) => Number(b.startsWith('192.168.')) - Number(a.startsWith('192.168.')));
}

// ----- PDFs ------------------------------------------------------------------------------------------------------

async function ensurePdfWindow() {
  if (pdfWin && !pdfWin.isDestroyed()) return pdfWin;
  pdfWin = new BrowserWindow({
    show: false,
    width: 700,
    height: 900,
    webPreferences: { contextIsolation: true, sandbox: true },
  });
  await pdfWin.loadFile(join(uiDir, 'pdf.html'));
  return pdfWin;
}

/** Draws the receipt with the same code as the screen, one continuous page as wide as the paper. */
async function makePdf(job) {
  const page = await ensurePdfWindow();
  const heightPx = await page.webContents.executeJavaScript(`window.layoutReceipt(${JSON.stringify(job)})`);
  return page.webContents.printToPDF({
    printBackground: true,
    pageSize: { width: PAPER[job.paper].mm / 25.4, height: Math.ceil(heightPx + 4) / 96 },
    margins: { top: 0, bottom: 0, left: 0, right: 0 },
  });
}

async function savePdf(job, raw, settings) {
  const pdf = await makePdf(job);
  mkdirSync(settings.folder, { recursive: true });
  const target = join(settings.folder, `${job.fileBase}.pdf`);
  await writeFile(target, pdf);
  if (raw && settings.saveRaw) await writeFile(join(settings.folder, `${job.fileBase}.bin`), raw);
  return { path: target, fileName: basename(target) };
}

// ----- the platform the shared host runs on ----------------------------------------------------------------------

function desktopPlatform() {
  return {
    info: {
      kind: 'desktop',
      store: isStore,
      canPickFolder: true,
      canOpenFolder: true,
      canShowInFolder: true,
      canShare: false,
      canTray: true,
      canAutoStart: !isStore,
      canSaveToDownloads: false,
      shortcuts: true,
    },
    defaultFolder: join(app.getPath('documents'), 'K24 Virtual Printer'),
    version: app.getVersion(),
    loadSettings: async () => JSON.parse(readFileSync(settingsFile, 'utf8')),
    saveSettings: (settings) => writeFileSync(settingsFile, JSON.stringify(settings, null, 2)),
    loadJobs: async () => {
      mkdirSync(jobsDir, { recursive: true });
      const loaded = [];
      for (const name of readdirSync(jobsDir)) {
        try {
          loaded.push(JSON.parse(readFileSync(join(jobsDir, name), 'utf8')));
        } catch {
          rmSync(join(jobsDir, name), { force: true });
        }
      }
      return loaded;
    },
    saveJob: (job) => writeFileSync(join(jobsDir, `${job.id}.json`), JSON.stringify(job)),
    removeJob: (id) => rmSync(join(jobsDir, `${id}.json`), { force: true }),
    createListener: ({ getPaperDots, isDrawerOpen, onEvent }) => {
      const server = new PrinterServer({ getPaperDots, isDrawerOpen });
      for (const name of ['receiving', 'idle', 'documents', 'drawer', 'rejected']) {
        server.on(name, (payload) => onEvent(name, payload));
      }
      return { start: (options) => server.start(options), stop: () => server.stop() };
    },
    savePdf,
    networkAddresses,
    findFreePort: async (from) => {
      for (let port = from; port < from + 50 && port <= 65535; port++) {
        if (await isPortFree(port, '0.0.0.0')) return port;
      }
      return null;
    },
    sendToSelf: (port, bytes) =>
      new Promise((resolve) => {
        const socket = net.connect(port, '127.0.0.1', () => {
          socket.end(bytes, () => resolve({ ok: true }));
        });
        socket.setTimeout(5000, () => {
          socket.destroy();
          resolve({ ok: false, error: 'The printer did not answer in time.' });
        });
        socket.once('error', (error) => resolve({ ok: false, error: `The test could not reach the printer. ${error.message}` }));
      }),
    emit: send,
    isForeground: () => Boolean(win && !win.isDestroyed() && win.isVisible() && !win.isMinimized() && win.isFocused()),
    notify: ({ title, body }) => {
      if (!Notification.isSupported()) return;
      const note = new Notification({ title, body, icon: iconPath, silent: false });
      note.on('click', showWindow);
      note.show();
    },
    confirm: async ({ title, detail, ok, cancel }) => {
      const answer = await dialog.showMessageBox(win, {
        type: 'question',
        buttons: [ok, cancel],
        defaultId: 1,
        cancelId: 1,
        title,
        message: title,
        detail,
      });
      return answer.response === 0;
    },
    describeListenError: (error, port) => {
      if (error.code === 'EADDRINUSE') {
        return `Another app is already using port ${port}. Close that app, or use the free port suggested below.`;
      }
      if (error.code === 'EACCES') return `Windows did not allow this app to use port ${port}. Choose another port in Settings.`;
      return `The printer could not start: ${error.message}`;
    },
    onSettingsChanged: (settings, before) => {
      if (settings.startAtLogin !== before.startAtLogin) applyLoginItem(settings.startAtLogin);
    },
  };
}

/** Start with Windows, quietly in the notification area. The Store build cannot do this from code. */
function applyLoginItem(open) {
  if (isStore) return;
  const args = app.isPackaged ? ['--hidden'] : [app.getAppPath(), '--hidden'];
  app.setLoginItemSettings({ openAtLogin: open, path: process.execPath, args });
}

// ----- window and notification-area icon -------------------------------------------------------------------------

function showWindow() {
  if (!win || win.isDestroyed()) createWindow();
  if (win.isMinimized()) win.restore();
  win.show();
  win.focus();
}

function trayImage() {
  const image = nativeImage.createFromPath(iconPath);
  return image.isEmpty() ? image : image.resize({ width: 32, height: 32, quality: 'best' });
}

function updateTray(state) {
  if (!tray || tray.isDestroyed()) return;
  const { printer, settings, drawer } = state;
  const words =
    printer.status === 'on'
      ? `Ready at ${printer.address}`
      : printer.status === 'receiving'
        ? 'Receiving a print'
        : printer.status === 'error'
          ? 'Printer has a problem'
          : 'Printer off';
  tray.setToolTip(`K24 Virtual Printer - ${words}`);
  tray.setContextMenu(
    Menu.buildFromTemplate([
      { label: 'Show K24 Virtual Printer', click: showWindow },
      { type: 'separator' },
      { label: words, enabled: false },
      {
        label: 'Printer on',
        type: 'checkbox',
        checked: settings.power,
        click: (item) => host.updateSettings({ power: item.checked }),
      },
      {
        label: 'Send test receipt',
        enabled: printer.status === 'on',
        click: async () => {
          const result = await host.sendTest();
          if (!result.ok) host.notice(result.error, 'error');
        },
      },
      { label: drawer.open ? 'Close cash drawer' : 'Open cash drawer', click: () => host.setDrawer(!drawer.open, 'you') },
      { label: 'Copy printer address', click: () => clipboard.writeText(printer.address) },
      { label: 'Open PDF folder', click: () => openFolder() },
      { type: 'separator' },
      {
        label: 'Quit',
        click: () => {
          quitting = true;
          app.quit();
        },
      },
    ]),
  );
}

function createTray() {
  tray = new Tray(trayImage());
  tray.on('click', showWindow);
  tray.on('double-click', showWindow);
  updateTray(host.publicState());
}

function createWindow() {
  win = new BrowserWindow({
    width: 1280,
    height: 840,
    minWidth: 400,
    minHeight: 560,
    title: 'K24 Virtual Printer',
    icon: iconPath,
    backgroundColor: '#e3e5ef',
    show: false,
    webPreferences: {
      preload: join(here, 'preload.cjs'),
      contextIsolation: true,
      sandbox: true,
      nodeIntegration: false,
    },
  });
  // Started with Windows: stay in the notification area until the person opens the window.
  const quiet = firstWindow && startHidden && host.settings.keepRunning;
  firstWindow = false;
  win.once('ready-to-show', () => {
    if (!quiet) win.show();
  });
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  win.webContents.on('will-navigate', (event) => event.preventDefault());
  win.loadFile(join(uiDir, 'index.html'));
  win.on('close', (event) => {
    if (quitting || !host.settings.keepRunning) return;
    // Keep the printer running: the POS can still print while the window is closed.
    event.preventDefault();
    win.hide();
    if (!toldAboutTray) {
      toldAboutTray = true;
      if (Notification.isSupported()) {
        const note = new Notification({
          title: 'K24 Virtual Printer is still running',
          body: 'Your POS can keep printing. Open it again from the printer icon in the notification area.',
          icon: iconPath,
        });
        note.on('click', showWindow);
        note.show();
      }
    }
  });
  win.on('closed', () => {
    win = null;
    if (quitting || !host.settings.keepRunning) {
      if (pdfWin && !pdfWin.isDestroyed()) pdfWin.destroy();
      quitting = true;
      app.quit();
    }
  });
}

// ----- actions only the desktop has ------------------------------------------------------------------------------

async function openFolder() {
  mkdirSync(host.settings.folder, { recursive: true });
  const error = await shell.openPath(host.settings.folder);
  return error ? { ok: false, error } : { ok: true };
}

function findSaved(id) {
  const job = host.getJob(id);
  if (!job?.pdfPath) return { error: 'This receipt has no saved PDF yet.' };
  if (!existsSync(job.pdfPath)) return { error: 'The PDF is no longer in the folder. It may have been moved or deleted.' };
  return { job };
}

function registerIpc() {
  ipcMain.handle('vp:get-state', () => host.publicState());
  ipcMain.handle('vp:get-job', (_e, id) => host.getJob(id));
  ipcMain.handle('vp:update-settings', (_e, patch) => host.updateSettings(patch ?? {}));
  ipcMain.handle('vp:send-test', () => host.sendTest());
  ipcMain.handle('vp:set-drawer', (_e, open) => host.setDrawer(open === true, 'you'));
  ipcMain.handle('vp:open-folder', () => openFolder());
  ipcMain.handle('vp:clear-jobs', () => host.clearJobs());
  ipcMain.handle('vp:delete-job', (_e, id) => host.deleteJob(String(id)));
  ipcMain.handle('vp:dismiss-address', () => host.dismissAddressChange());
  ipcMain.handle('vp:copy', (_e, text) => clipboard.writeText(String(text)));
  ipcMain.handle('vp:open-pdf', async (_e, id) => {
    const { job, error } = findSaved(id);
    if (error) return { ok: false, error };
    const failure = await shell.openPath(job.pdfPath);
    return failure ? { ok: false, error: failure } : { ok: true };
  });
  ipcMain.handle('vp:show-pdf', (_e, id) => {
    const { job, error } = findSaved(id);
    if (error) return { ok: false, error };
    shell.showItemInFolder(job.pdfPath);
    return { ok: true };
  });
  ipcMain.handle('vp:share-pdf', () => ({ ok: false, error: 'Sharing is not available on this computer.' }));
  ipcMain.handle('vp:retry-pdf', (_e, id) => host.retryPdf(id));
  ipcMain.handle('vp:pick-folder', async () => {
    const picked = await dialog.showOpenDialog(win, {
      title: 'Choose where to save receipts',
      defaultPath: host.settings.folder,
      properties: ['openDirectory', 'createDirectory'],
    });
    return picked.canceled ? host.publicState() : host.updateSettings({ folder: picked.filePaths[0] });
  });
}

app.on('second-instance', showWindow);

app.whenReady().then(async () => {
  settingsFile = join(app.getPath('userData'), 'settings.json');
  jobsDir = join(app.getPath('userData'), 'jobs');
  mkdirSync(jobsDir, { recursive: true });
  host = new PrinterHost(desktopPlatform());
  Menu.setApplicationMenu(null);
  registerIpc();
  await host.init();
  if (host.settings.startAtLogin) applyLoginItem(true);
  createTray();
  createWindow();
});

app.on('before-quit', () => {
  quitting = true;
  host?.shutdown();
});

// With the window closed the app lives on in the notification area; only Quit ends it.
app.on('window-all-closed', () => {
  if (quitting || !host?.settings.keepRunning) app.quit();
});
