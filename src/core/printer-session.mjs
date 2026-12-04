/**
 * One connection to the pretend printer: one stream of printer commands from a POS. It does not care how the bytes
 * arrive, so the desktop app (Node sockets) and the Android app (a native socket plugin) share it.
 *
 * Documents are handed over when the sender hangs up, or after a short silence for senders that keep the connection
 * open. Status questions are answered at once through `write`.
 */
import { concatBytes } from './bytes.mjs';
import { EscPosDecoder } from './escpos-decoder.mjs';

export const MAX_JOB_BYTES = 16 * 1024 * 1024;
export const IDLE_FLUSH_MS = 1500;

/**
 * Events passed to `onEvent(name, payload)`: `receiving` (first bytes of a job), `documents` ({docs, raw, remote}),
 * `idle` (bytes came but nothing printable), `drawer` ({remote}), `rejected` ({reason, remote}).
 */
export class PrinterSession {
  /**
   * @param {{remote: string, paperDots: number, isDrawerOpen: () => boolean, write: (bytes: Uint8Array) => void,
   *   onEvent: (name: string, payload?: object) => void}} options
   */
  constructor({ remote, paperDots, isDrawerOpen, write, onEvent }) {
    this.remote = remote;
    this.onEvent = onEvent;
    this.chunks = [];
    this.received = 0;
    this.announced = false;
    this.idleTimer = null;
    this.closed = false;
    this.decoder = new EscPosDecoder({
      paperDots,
      isDrawerOpen,
      onReply: (bytes) => {
        if (!this.closed) write(bytes);
      },
      onDrawer: () => onEvent('drawer', { remote }),
    });
  }

  /** Adds received bytes. Returns false when the job grew too large: the caller should hang up. */
  feed(chunk) {
    if (this.closed) return false;
    this.received += chunk.length;
    if (this.received > MAX_JOB_BYTES) {
      this.onEvent('rejected', { reason: 'The print job was larger than 16 MB, so it was dropped.', remote: this.remote });
      this.chunks.length = 0;
      this.decoder.takeDocuments();
      this.announced = false;
      this.closed = true;
      clearTimeout(this.idleTimer);
      return false;
    }
    if (!this.announced) {
      this.announced = true;
      this.onEvent('receiving');
    }
    this.chunks.push(chunk);
    this.decoder.feed(chunk);
    clearTimeout(this.idleTimer);
    this.idleTimer = setTimeout(() => this.flush(), IDLE_FLUSH_MS);
    return true;
  }

  flush() {
    clearTimeout(this.idleTimer);
    const hadBytes = this.announced;
    this.announced = false;
    const docs = this.decoder.takeDocuments();
    const raw = concatBytes(this.chunks);
    this.chunks.length = 0;
    if (docs.length) this.onEvent('documents', { docs, raw, remote: this.remote });
    else if (hadBytes) this.onEvent('idle');
  }

  /** The sender hung up: hands over whatever is left. */
  close() {
    if (this.closed && !this.announced) return;
    this.flush();
    this.closed = true;
  }
}
