/**
 * The app's brain, shared by the desktop app (Electron main process) and the Android app (WebView): settings, the
 * receipt list, the cash drawer, the printer's status and the proactive checks. Everything that differs between the
 * two (sockets, files, PDFs, notifications) comes in through a `platform` object, described below.
 *
 * No Node or browser APIs in here, only timers.
 *
 * @typedef {object} Platform
 * @property {object} info  What this platform can do; passed to the screen as `state.platform`.
 * @property {string} defaultFolder  Where PDFs go before the user picks a folder.
 * @property {string} version
 * @property {() => Promise<object|null>} loadSettings
 * @property {(settings: object) => Promise<void>|void} saveSettings
 * @property {() => Promise<object[]>} loadJobs
 * @property {(job: object) => Promise<void>|void} saveJob
 * @property {(id: string) => Promise<void>|void} removeJob
 * @property {(hooks: {getPaperDots: () => number, isDrawerOpen: () => boolean,
 *   onEvent: (name: string, payload?: object) => void}) => {start: (o: {host: string, port: number}) => Promise<void>,
 *   stop: () => Promise<void>}} createListener
 * @property {(job: object, raw: Uint8Array|null, settings: object) => Promise<{path: string, fileName: string}>} savePdf
 * @property {() => Promise<string[]>|string[]} networkAddresses  This device's IPv4 addresses, best first.
 * @property {(from: number) => Promise<number|null>} findFreePort
 * @property {(port: number, bytes: Uint8Array) => Promise<{ok: boolean, error?: string}>} sendToSelf
 * @property {(channel: string, payload: object) => void} emit  Sends an event to the screen.
 * @property {() => boolean} isForeground  True while the person is looking at the app.
 * @property {(message: {title: string, body: string}) => void} notify  A system notification.
 * @property {(question: {title: string, detail: string, ok: string, cancel: string}) => Promise<boolean>} confirm
 * @property {(error: Error & {code?: string}, port: number) => string} [describeListenError]
 * @property {(settings: object, before: object) => void} [onSettingsChanged]
 */
import { PAPER, defaultSettings, mergeSettings, receiptFileBase } from './settings.mjs';
import { buildTestReceipt } from './test-receipt.mjs';

const MAX_JOBS = 100;
const MAX_DRAWER_LOG = 30;
const RECEIVING_RESET_MS = 4000;
const NETWORK_CHECK_MS = 15_000;
const MAX_TEXT = 20_000;

const sameDay = (a, b) => new Date(a).toDateString() === new Date(b).toDateString();
const pad = (n) => String(n).padStart(4, '0');

/** The receipt as plain text: for search, "Copy text" and the notification preview. */
export function receiptText(blocks) {
  const lines = [];
  for (const block of blocks) {
    if (block.t === 'line') {
      const text = block.runs.map((run) => run.text).join('');
      const width = block.runs.reduce((sum, run) => sum + run.text.length * run.w, 0);
      const room = Math.max(0, 48 - width);
      const lead = block.align === 'center' ? Math.floor(room / 2) : block.align === 'right' ? room : 0;
      lines.push(' '.repeat(lead) + text.trimEnd());
    } else if (block.t === 'image') lines.push('[picture]');
    else if (block.t === 'placeholder') lines.push(`[${block.text}]`);
    else if (block.t === 'space' && lines.length && lines[lines.length - 1] !== '') lines.push('');
  }
  return lines.join('\n').trim().slice(0, MAX_TEXT);
}

/** The first line with real words, for a notification or a list subtitle. */
function headline(text) {
  return (
    text
      .split('\n')
      .map((line) => line.trim())
      .find((line) => line && line !== '[picture]') ?? ''
  );
}

export function describeListenError(error, port) {
  if (error.code === 'EADDRINUSE') {
    return `Another app is already using port ${port}. Close that app, or use the free port suggested below.`;
  }
  if (error.code === 'EACCES') return `This device did not allow the app to use port ${port}. Choose another port in Settings.`;
  return `The printer could not start: ${error.message}`;
}

export class PrinterHost {
  /** @param {Platform} platform */
  constructor(platform) {
    this.platform = platform;
    this.settings = null;
    /** Newest first. */
    this.jobs = [];
    this.printer = {
      status: 'off',
      message: '',
      listeningPort: null,
      suggestedPort: null,
      addressChange: null,
      networkAddresses: [],
    };
    this.drawer = { open: false, since: null, log: [] };
    this.drawerDay = { at: Date.now(), count: 0 };
    this.drawerTimer = null;
    this.receivingTimer = null;
    this.networkTimer = null;
    this.listenerQueue = Promise.resolve();
    this.pdfQueue = Promise.resolve();
    this.listener = null;
  }

  async init() {
    const { platform } = this;
    const defaults = defaultSettings(platform.defaultFolder);
    let saved = null;
    try {
      saved = await platform.loadSettings();
    } catch {
      saved = null;
    }
    this.settings = saved ? mergeSettings(defaults, saved) : defaults;
    const loaded = (await platform.loadJobs().catch(() => [])) ?? [];
    for (const job of loaded) {
      // A save cut off by closing the app is reported, not left spinning forever.
      if (job.status === 'saving') job.status = 'failed';
      job.text ??= receiptText(job.blocks ?? []);
    }
    this.jobs = loaded.sort((a, b) => b.number - a.number).slice(0, MAX_JOBS);
    this.listener = platform.createListener({
      getPaperDots: () => PAPER[this.settings.paper].printableDots,
      isDrawerOpen: () => this.drawer.open,
      onEvent: (name, payload) => this.onListenerEvent(name, payload),
    });
    this.printer.networkAddresses = await this.addresses();
    this.networkTimer = setInterval(() => this.checkNetwork(), NETWORK_CHECK_MS);
    await this.applyListener();
  }

  async addresses() {
    try {
      return (await this.platform.networkAddresses()) ?? [];
    } catch {
      return [];
    }
  }

  // ----- what the screen sees ------------------------------------------------------------------------------------

  summary(job) {
    const { blocks: _blocks, ...rest } = job;
    return rest;
  }

  address() {
    const host = this.settings.scope === 'network' && this.printer.networkAddresses.length ? this.printer.networkAddresses[0] : '127.0.0.1';
    return `${host}:${this.settings.port}`;
  }

  stats() {
    const now = Date.now();
    if (!sameDay(this.drawerDay.at, now)) this.drawerDay = { at: now, count: 0 };
    return {
      receiptsToday: this.jobs.filter((job) => sameDay(job.receivedAt, now)).length,
      drawerOpensToday: this.drawerDay.count,
      lastReceiptAt: this.jobs[0]?.receivedAt ?? null,
    };
  }

  publicState() {
    const { listeningPort: _port, ...printer } = this.printer;
    return {
      settings: this.settings,
      printer: { ...printer, address: this.address() },
      drawer: this.drawer,
      jobs: this.jobs.map((job) => this.summary(job)),
      stats: this.stats(),
      platform: this.platform.info,
      version: this.platform.version,
    };
  }

  pushState() {
    this.platform.emit('vp:state', this.publicState());
  }

  notice(text, kind = 'info') {
    this.platform.emit('vp:notice', { text, kind });
  }

  /** A system notification, only when the person is not looking at the app and has not turned them off. */
  notify(title, body) {
    if (!this.settings.notify) return;
    let foreground = false;
    try {
      foreground = this.platform.isForeground();
    } catch {
      foreground = false;
    }
    if (!foreground) this.platform.notify({ title, body });
  }

  // ----- the listener --------------------------------------------------------------------------------------------

  setPrinter(status, message = '') {
    this.printer.status = status;
    this.printer.message = message;
    clearTimeout(this.receivingTimer);
    if (status === 'receiving') this.receivingTimer = setTimeout(() => this.setPrinter('on'), RECEIVING_RESET_MS);
    this.pushState();
  }

  onListenerEvent(name, payload) {
    if (name === 'receiving') this.setPrinter('receiving');
    else if (name === 'idle') this.setPrinter('on');
    else if (name === 'documents') this.addDocuments(payload);
    else if (name === 'drawer') this.setDrawer(true, 'pos');
    else if (name === 'rejected') {
      this.notice(payload.reason, 'error');
      this.setPrinter(this.printer.listeningPort === null ? 'off' : 'on');
    } else if (name === 'stopped') {
      // Turned off from outside the app, for example from the Android notification.
      this.settings = mergeSettings(this.settings, { power: false });
      this.saveSettings();
      this.printer.listeningPort = null;
      this.setPrinter('off');
    }
  }

  /** Stops and restarts the listener to match the settings. Calls run one after another. */
  applyListener() {
    this.listenerQueue = this.listenerQueue.then(async () => {
      const { settings } = this;
      await this.listener.stop().catch(() => {});
      this.printer.listeningPort = null;
      this.printer.suggestedPort = null;
      if (!settings.power) {
        this.setPrinter('off');
        return;
      }
      try {
        await this.listener.start({ host: settings.scope === 'network' ? '0.0.0.0' : '127.0.0.1', port: settings.port });
        this.printer.listeningPort = settings.port;
        this.setPrinter('on');
      } catch (error) {
        const describe = this.platform.describeListenError ?? describeListenError;
        if (error.code === 'EADDRINUSE') {
          this.printer.suggestedPort = await this.platform.findFreePort(settings.port + 1).catch(() => null);
        }
        this.setPrinter('error', describe(error, settings.port));
        this.notify('The printer could not start', describe(error, settings.port));
      }
    });
    return this.listenerQueue;
  }

  /** Watches for this device's network address changing (new Wi-Fi, DHCP), which silently breaks the POS's setup. */
  async checkNetwork() {
    const next = await this.addresses();
    const before = this.printer.networkAddresses;
    if (next.join() === before.join()) return;
    this.printer.networkAddresses = next;
    const watching = this.settings.scope === 'network' && this.printer.listeningPort !== null;
    if (watching && before[0] && next[0] && before[0] !== next[0]) {
      const address = `${next[0]}:${this.settings.port}`;
      this.printer.addressChange = { from: `${before[0]}:${this.settings.port}`, to: address, at: Date.now() };
      this.notify('The printer address changed', `This device now has the address ${address}. Update the printer address in your POS.`);
    }
    if (watching && !next.length) this.notice('This device lost its network connection. A POS on another device cannot print until it is back.', 'error');
    this.pushState();
  }

  dismissAddressChange() {
    this.printer.addressChange = null;
    this.pushState();
  }

  // ----- the drawer ----------------------------------------------------------------------------------------------

  setDrawer(open, by) {
    const { drawer } = this;
    if (drawer.open === open) return;
    const now = Date.now();
    const openFor = !open && drawer.since ? now - drawer.since : null;
    drawer.open = open;
    drawer.since = open ? now : null;
    drawer.log.unshift({ at: now, action: open ? 'open' : 'close', by, openFor });
    drawer.log.length = Math.min(drawer.log.length, MAX_DRAWER_LOG);
    if (open) {
      this.stats();
      this.drawerDay.count += 1;
    }
    clearTimeout(this.drawerTimer);
    if (open && this.settings.autoCloseSeconds > 0) {
      this.drawerTimer = setTimeout(() => this.setDrawer(false, 'timer'), this.settings.autoCloseSeconds * 1000);
    }
    this.platform.emit('vp:drawer', { open, by });
    if (open && by === 'pos') this.notify('Cash drawer opened', 'Your POS opened the drawer.');
    this.pushState();
  }

  // ----- receipts ------------------------------------------------------------------------------------------------

  warningsFor(doc, paper) {
    const warnings = [];
    if (doc.widestDots > PAPER[paper].printableDots) {
      warnings.push(`This receipt was made for wider paper than ${paper} mm. Set the same paper width here and in your POS.`);
    }
    const skipped = [...new Set(doc.skipped)];
    if (skipped.length) warnings.push(`Shown as text because this app does not draw it: ${skipped.join(', ')}.`);
    if (doc.unknownCommands) warnings.push(`${doc.unknownCommands} printer command(s) were not recognised and were ignored.`);
    return warnings;
  }

  saveSettings() {
    try {
      return this.platform.saveSettings(this.settings);
    } catch {
      return undefined;
    }
  }

  /** Saves one receipt as a PDF. One at a time, because the platforms share one drawing surface. */
  savePdf(job, raw = null) {
    this.pdfQueue = this.pdfQueue.then(async () => {
      job.status = 'saving';
      job.error = null;
      this.platform.emit('vp:job-updated', this.summary(job));
      try {
        const saved = await this.platform.savePdf(job, raw, this.settings);
        job.status = 'saved';
        job.pdfPath = saved.path;
        job.fileName = saved.fileName;
      } catch (error) {
        job.status = 'failed';
        job.error = `The PDF could not be saved to ${this.settings.folder}. ${error?.message ?? error}`;
        this.notify('A PDF could not be saved', job.error);
      }
      await Promise.resolve(this.platform.saveJob(job)).catch(() => {});
      this.platform.emit('vp:job-updated', this.summary(job));
    });
    return this.pdfQueue;
  }

  /**
   * Adds decoded receipts. `late` is for prints that arrived while the Android app was closed: they are listed and
   * saved, but do not open the drawer now.
   */
  addDocuments({ docs, raw, remote, receivedAt }, { late = false } = {}) {
    const added = [];
    docs.forEach((doc, index) => {
      const at = receivedAt ?? Date.now();
      const number = this.settings.nextNumber;
      this.settings = mergeSettings(this.settings, { nextNumber: number + 1 });
      const paper = this.settings.paper;
      const text = receiptText(doc.blocks);
      const job = {
        id: randomId(),
        number,
        receivedAt: at,
        paper,
        remote,
        late,
        blocks: doc.blocks,
        drawerKick: doc.drawerKick,
        warnings: this.warningsFor(doc, paper),
        // A receipt wider than the paper almost always means the POS is set to 80 mm: offer the one-click fix.
        suggestPaper: paper === 58 && doc.widestDots > PAPER[58].printableDots ? 80 : null,
        text,
        title: headline(text),
        fileBase: receiptFileBase(new Date(at), number),
        fileName: `${receiptFileBase(new Date(at), number)}.pdf`,
        pdfPath: null,
        status: 'saving',
        error: null,
      };
      this.jobs.unshift(job);
      added.push(job);
      Promise.resolve(this.platform.saveJob(job)).catch(() => {});
      this.platform.emit('vp:job-added', this.summary(job));
      this.savePdf(job, index === 0 ? raw : null);
    });
    this.saveSettings();
    for (const old of this.jobs.splice(MAX_JOBS)) Promise.resolve(this.platform.removeJob(old.id)).catch(() => {});
    if (added.length) {
      const last = added[added.length - 1];
      const body = [last.title, last.drawerKick ? 'It also opened the cash drawer.' : ''].filter(Boolean).join(' ');
      this.notify(added.length === 1 ? `Receipt ${pad(last.number)} printed` : `${added.length} receipts printed`, body || 'Saved as PDF.');
    }
    if (this.printer.listeningPort !== null) this.setPrinter('on');
    else this.pushState();
  }

  getJob(id) {
    return this.jobs.find((job) => job.id === id) ?? null;
  }

  async retryPdf(id) {
    const job = this.getJob(id);
    if (job) await this.savePdf(job);
  }

  /** Takes one receipt off the list. Its PDF stays in the folder. */
  async deleteJob(id) {
    const index = this.jobs.findIndex((job) => job.id === id);
    if (index === -1) return false;
    this.jobs.splice(index, 1);
    await Promise.resolve(this.platform.removeJob(id)).catch(() => {});
    this.pushState();
    return true;
  }

  async clearJobs() {
    const yes = await this.platform.confirm({
      title: 'Clear the receipt list?',
      detail: 'The list in this app is emptied. Your PDF files stay where they are.',
      ok: 'Clear the list',
      cancel: 'Keep the list',
    });
    if (!yes) return false;
    for (const job of this.jobs) await Promise.resolve(this.platform.removeJob(job.id)).catch(() => {});
    this.jobs = [];
    this.pushState();
    return true;
  }

  // ----- actions from the screen ---------------------------------------------------------------------------------

  async sendTest() {
    if (this.printer.listeningPort === null) return { ok: false, error: 'Turn the printer on first.' };
    return this.platform.sendToSelf(this.printer.listeningPort, buildTestReceipt({ paper: this.settings.paper, when: new Date() }));
  }

  async updateSettings(patch) {
    const before = this.settings;
    this.settings = mergeSettings(this.settings, patch ?? {});
    await Promise.resolve(this.saveSettings()).catch(() => {});
    const { settings } = this;
    if (before.port !== settings.port || before.scope !== settings.scope || before.power !== settings.power) {
      this.printer.addressChange = null;
      await this.applyListener();
    }
    if (before.autoCloseSeconds !== settings.autoCloseSeconds) {
      clearTimeout(this.drawerTimer);
      if (this.drawer.open && settings.autoCloseSeconds > 0) {
        this.drawerTimer = setTimeout(() => this.setDrawer(false, 'timer'), settings.autoCloseSeconds * 1000);
      }
    }
    this.platform.onSettingsChanged?.(settings, before);
    this.pushState();
    return this.publicState();
  }

  async shutdown() {
    clearInterval(this.networkTimer);
    await this.listener?.stop().catch(() => {});
  }
}

function randomId() {
  if (globalThis.crypto?.randomUUID) return globalThis.crypto.randomUUID();
  return `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
}
