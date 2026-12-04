/**
 * The pretend printer on the network for the desktop app: a raw TCP listener, the same thing a LAN thermal printer
 * has on port 9100. Each connection is handed to a PrinterSession, which the Android app shares.
 */
import { EventEmitter } from 'node:events';
import net from 'node:net';
import { MAX_JOB_BYTES, PrinterSession } from './printer-session.mjs';

export { MAX_JOB_BYTES };
const MAX_CONNECTIONS = 16;
const SOCKET_TIMEOUT_MS = 120_000;

/**
 * Events: `receiving` (first bytes of a job), `documents` ({docs, raw, remote}), `idle` (bytes came but nothing
 * printable), `drawer` ({remote}), `rejected` ({reason, remote}).
 */
export class PrinterServer extends EventEmitter {
  /** @param {{getPaperDots: () => number, isDrawerOpen: () => boolean}} options */
  constructor({ getPaperDots, isDrawerOpen }) {
    super();
    this.getPaperDots = getPaperDots;
    this.isDrawerOpen = isDrawerOpen;
    this.server = null;
    this.sockets = new Set();
  }

  /** Starts listening. Rejects with the socket error (`code` EADDRINUSE when another app has the port). */
  start({ host, port }) {
    return new Promise((resolve, reject) => {
      const server = net.createServer((socket) => this.accept(socket));
      server.maxConnections = MAX_CONNECTIONS;
      server.once('error', reject);
      server.listen(port, host, () => {
        server.removeListener('error', reject);
        server.on('error', (error) => this.emit('rejected', { reason: error.message, remote: null }));
        this.server = server;
        resolve();
      });
    });
  }

  /** Stops listening and hangs up on anyone connected, like switching the printer off. */
  stop() {
    return new Promise((resolve) => {
      for (const socket of this.sockets) socket.destroy();
      if (!this.server) {
        resolve();
        return;
      }
      this.server.close(() => resolve());
      this.server = null;
    });
  }

  accept(socket) {
    this.sockets.add(socket);
    const session = new PrinterSession({
      remote: (socket.remoteAddress ?? '').replace(/^::ffff:/, ''),
      paperDots: this.getPaperDots(),
      isDrawerOpen: this.isDrawerOpen,
      write: (bytes) => {
        if (!socket.destroyed) socket.write(bytes);
      },
      onEvent: (name, payload) => this.emit(name, payload),
    });
    socket.setTimeout(SOCKET_TIMEOUT_MS, () => socket.destroy());
    socket.on('error', () => {});
    socket.on('data', (chunk) => {
      if (!session.feed(chunk)) socket.destroy();
    });
    socket.on('close', () => {
      this.sockets.delete(socket);
      session.close();
    });
  }
}

/** True when nothing on this computer is listening on `port` (used to suggest a free one). */
export function isPortFree(port, host = '127.0.0.1') {
  return new Promise((resolve) => {
    const probe = net.createServer();
    probe.once('error', () => resolve(false));
    probe.listen(port, host, () => probe.close(() => resolve(true)));
  });
}
