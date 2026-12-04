/**
 * Byte helpers that work the same in Node (Electron) and in a browser (the Android app's WebView), so the printer
 * code never needs Node's Buffer. Node's Buffer is a Uint8Array, so everything here also accepts one.
 */
const CHUNK = 0x8000;

export function concatBytes(parts) {
  const total = parts.reduce((sum, part) => sum + part.length, 0);
  const out = new Uint8Array(total);
  let at = 0;
  for (const part of parts) {
    out.set(part, at);
    at += part.length;
  }
  return out;
}

/** Bytes `start` to `end` as text, one character per byte (what a printer's code page 0 does for ASCII). */
export function latin1(bytes, start = 0, end = bytes.length) {
  let text = '';
  for (let at = start; at < end; at += CHUNK) {
    text += String.fromCharCode.apply(null, bytes.subarray(at, Math.min(end, at + CHUNK)));
  }
  return text;
}

export function fromLatin1(text) {
  const out = new Uint8Array(text.length);
  for (let i = 0; i < text.length; i++) out[i] = text.charCodeAt(i) & 0xff;
  return out;
}

export function toBase64(bytes) {
  return btoa(latin1(bytes));
}

export function fromBase64(text) {
  return fromLatin1(atob(text));
}
