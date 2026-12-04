import assert from 'node:assert/strict';
import { test } from 'node:test';
import { PrinterHost, receiptText } from '../src/core/printer-host.mjs';
import { PrinterServer, isPortFree } from '../src/core/printer-server.mjs';
import { buildTestReceipt } from '../src/core/test-receipt.mjs';
import { EscPosDecoder } from '../src/core/escpos-decoder.mjs';
import net from 'node:net';

/** A platform with no files or screen: records what the host asks for. */
function fakePlatform(overrides = {}) {
  const calls = { notify: [], emit: [], saved: [], removed: [] };
  let addresses = ['192.168.1.20'];
  const platform = {
    calls,
    setAddresses: (next) => (addresses = next),
    info: { kind: 'test' },
    defaultFolder: '/receipts',
    version: '9.9.9',
    loadSettings: async () => null,
    saveSettings: () => {},
    loadJobs: async () => [],
    saveJob: (job) => calls.saved.push(job.id),
    removeJob: (id) => calls.removed.push(id),
    createListener: ({ getPaperDots, isDrawerOpen, onEvent }) => {
      const server = new PrinterServer({ getPaperDots, isDrawerOpen });
      for (const name of ['receiving', 'idle', 'documents', 'drawer', 'rejected']) server.on(name, (p) => onEvent(name, p));
      platform.server = server;
      return { start: (o) => server.start(o), stop: () => server.stop() };
    },
    savePdf: async (job) => ({ path: `/receipts/${job.fileBase}.pdf`, fileName: `${job.fileBase}.pdf` }),
    networkAddresses: () => addresses,
    findFreePort: async (from) => from,
    sendToSelf: (port, bytes) =>
      new Promise((resolve) => {
        const socket = net.connect(port, '127.0.0.1', () => socket.end(bytes, () => resolve({ ok: true })));
        socket.once('error', (error) => resolve({ ok: false, error: error.message }));
      }),
    emit: (channel, payload) => calls.emit.push([channel, payload]),
    isForeground: () => false,
    notify: (message) => calls.notify.push(message),
    confirm: async () => true,
    ...overrides,
  };
  return platform;
}

async function freePort() {
  for (let port = 39100; port < 39200; port++) if (await isPortFree(port)) return port;
  throw new Error('no free port');
}

function waitFor(check, ms = 4000) {
  return new Promise((resolve, reject) => {
    const started = Date.now();
    const tick = () => {
      if (check()) resolve();
      else if (Date.now() - started > ms) reject(new Error('timed out'));
      else setTimeout(tick, 20);
    };
    tick();
  });
}

test('a test receipt becomes a saved, searchable job and a background notification', async () => {
  const platform = fakePlatform({ loadSettings: async () => ({ port: await freePort() }) });
  const host = new PrinterHost(platform);
  await host.init();
  try {
    assert.equal(host.printer.status, 'on');
    assert.deepEqual(await host.sendTest(), { ok: true });
    await waitFor(() => host.jobs[0]?.status === 'saved');
    const [job] = host.jobs;
    assert.equal(job.number, 1);
    assert.equal(job.drawerKick, true);
    assert.match(job.text, /Test receipt/);
    assert.match(job.text, /Total\s+Tk 330\.75/);
    assert.equal(job.title, 'Test receipt');
    assert.equal(host.drawer.open, true);
    assert.equal(host.publicState().stats.receiptsToday, 1);
    assert.equal(host.publicState().stats.drawerOpensToday, 1);
    assert.ok(platform.calls.notify.some((n) => n.title === 'Receipt 0001 printed'));
    assert.ok(platform.calls.notify.some((n) => n.title === 'Cash drawer opened'));
    assert.equal(host.publicState().jobs[0].blocks, undefined, 'the list never carries the full drawing');
  } finally {
    await host.shutdown();
  }
});

test('no notifications while the person is looking, or when turned off', async () => {
  const platform = fakePlatform({ isForeground: () => true });
  const host = new PrinterHost(platform);
  await host.init();
  host.addDocuments({ docs: new EscPosDecoder().takeDocuments().concat([{ blocks: [], drawerKick: false, skipped: [], widestDots: 0 }]), raw: null, remote: 'x' });
  await host.shutdown();
  assert.equal(platform.calls.notify.length, 0);
});

test('a taken port is reported with a free port to switch to', async () => {
  const port = await freePort();
  const blocker = new PrinterServer({ getPaperDots: () => 576, isDrawerOpen: () => false });
  await blocker.start({ host: '127.0.0.1', port });
  const platform = fakePlatform({ loadSettings: async () => ({ port }), findFreePort: async (from) => from + 1 });
  const host = new PrinterHost(platform);
  try {
    await host.init();
    assert.equal(host.printer.status, 'error');
    assert.match(host.printer.message, /already using port/);
    assert.equal(host.printer.suggestedPort, port + 2);
  } finally {
    await host.shutdown();
    await blocker.stop();
  }
});

test('a changed network address is flagged when other devices print to it', async () => {
  const platform = fakePlatform({ loadSettings: async () => ({ port: await freePort(), scope: 'network' }) });
  const host = new PrinterHost(platform);
  await host.init();
  try {
    assert.match(host.address(), /^192\.168\.1\.20:/);
    platform.setAddresses(['192.168.1.77']);
    await host.checkNetwork();
    assert.match(host.printer.addressChange.to, /^192\.168\.1\.77:/);
    assert.ok(platform.calls.notify.some((n) => n.title === 'The printer address changed'));
    host.dismissAddressChange();
    assert.equal(host.printer.addressChange, null);
  } finally {
    await host.shutdown();
  }
});

test('a receipt wider than 58 mm paper offers the switch to 80 mm, and jobs can be removed one by one', async () => {
  const platform = fakePlatform({ loadSettings: async () => ({ paper: 58, power: false }) });
  const host = new PrinterHost(platform);
  await host.init();
  const decoder = new EscPosDecoder({ paperDots: 576 });
  decoder.feed(new TextEncoder().encode(`${'x'.repeat(40)}\n`));
  host.addDocuments({ docs: decoder.takeDocuments(), raw: null, remote: '' });
  const [job] = host.jobs;
  assert.equal(job.suggestPaper, 80);
  assert.equal(job.warnings.length, 1);
  assert.equal(await host.deleteJob(job.id), true);
  assert.equal(host.jobs.length, 0);
  assert.deepEqual(platform.calls.removed, [job.id]);
  await host.shutdown();
});

test('receipt text keeps alignment and marks pictures', () => {
  const run = (text) => ({ text, font: 'A', w: 1, h: 1 });
  const text = receiptText([
    { t: 'image', data: '' },
    { t: 'line', align: 'center', runs: [run('Shop')] },
    { t: 'space', dots: 30 },
    { t: 'line', align: 'left', runs: [run('Tea'), run('  10')] },
    { t: 'placeholder', text: 'QR code: X' },
  ]);
  assert.equal(text, `[picture]\n${' '.repeat(22)}Shop\n\nTea  10\n[QR code: X]`);
});
