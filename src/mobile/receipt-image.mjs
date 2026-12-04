/**
 * Android app only: draws a receipt on a canvas and wraps it in a one-page PDF. The desktop app makes its PDFs with
 * Chromium's printToPDF, which an Android WebView does not offer, so this redraws the same layout rules as
 * src/ui/receipt-render.js and src/ui/receipt.css (sizes in printer dots, 8 dots per millimetre).
 */
import { concatBytes, fromBase64, fromLatin1 } from '../core/bytes.mjs';

const PAPER = { 58: { printable: 384, total: 464, mm: 58 }, 80: { printable: 576, total: 640, mm: 80 } };
const FONTS = { A: { width: 12, height: 24 }, B: { width: 9, height: 17 } };
const PADDING_DOTS = 28;
const FONT_FAMILY = '"Roboto Mono", "Droid Sans Mono", monospace';
const MAX_PIXELS = 14_000_000;
const MM_PER_DOT = 0.125;

/** Font size (in dots) that makes one character exactly 12 dots wide, like the screen. */
const glyphSize = (() => {
  const context = document.createElement('canvas').getContext('2d');
  context.font = `100px ${FONT_FAMILY}`;
  return 12 / (context.measureText('M').width / 100);
})();

function placeholderLines(block, paper) {
  const perLine = Math.max(8, Math.floor((paper.printable - 28) / 12));
  const lines = [];
  for (let at = 0; at < block.text.length; at += perLine) lines.push(block.text.slice(at, at + perLine));
  return lines.length ? lines : [''];
}

function imageSize(block, paper) {
  const width = block.widthDots * block.sx;
  const shrink = Math.min(1, paper.printable / width);
  return { width: width * shrink, height: block.height * block.sy * shrink };
}

function blockHeight(block, paper) {
  if (block.t === 'line' || block.t === 'space') return block.dots;
  if (block.t === 'image') return imageSize(block, paper).height;
  if (block.t === 'placeholder') return placeholderLines(block, paper).length * 24 + 12 + 12 + 4;
  return 0;
}

function alignX(align, width, paper) {
  const left = (paper.total - paper.printable) / 2;
  if (align === 'center') return left + (paper.printable - width) / 2;
  if (align === 'right') return left + paper.printable - width;
  return left;
}

function drawLine(context, block, top, paper) {
  const width = block.runs.reduce((sum, run) => sum + run.text.length * FONTS[run.font].width * run.w, 0);
  let x = alignX(block.align, width, paper);
  for (const run of block.runs) {
    const font = FONTS[run.font];
    const boxWidth = run.text.length * font.width * run.w;
    const boxHeight = font.height * run.h;
    const boxTop = top + block.dots - boxHeight;
    if (run.reverse) {
      context.fillStyle = '#000';
      context.fillRect(x, boxTop, boxWidth, boxHeight);
    }
    context.save();
    context.translate(x, boxTop);
    context.scale((font.width / 12) * run.w, (font.height / 24) * run.h);
    context.fillStyle = run.reverse ? '#fff' : '#000';
    context.font = `${run.bold ? 'bold ' : ''}${glyphSize}px ${FONT_FAMILY}`;
    context.textBaseline = 'middle';
    // One character per 12-dot cell, so columns line up even if the font is not perfectly monospaced.
    [...run.text].forEach((ch, i) => context.fillText(ch, i * 12, 12));
    if (run.underline) context.fillRect(0, 21, run.text.length * 12, 2);
    context.restore();
    x += boxWidth;
  }
}

function drawImage(context, block, top, paper) {
  const bits = fromBase64(block.data);
  const source = document.createElement('canvas');
  source.width = block.widthDots;
  source.height = block.height;
  const sourceContext = source.getContext('2d');
  const pixels = sourceContext.createImageData(block.widthDots, block.height);
  for (let y = 0; y < block.height; y++) {
    for (let x = 0; x < block.widthDots; x++) {
      const on = (bits[y * block.widthBytes + (x >> 3)] & (0x80 >> (x & 7))) !== 0;
      const at = (y * block.widthDots + x) * 4;
      pixels.data[at + 3] = on ? 255 : 0;
    }
  }
  sourceContext.putImageData(pixels, 0, 0);
  const size = imageSize(block, paper);
  context.imageSmoothingEnabled = false;
  context.drawImage(source, alignX(block.align, size.width, paper), top, size.width, size.height);
}

function drawPlaceholder(context, block, top, paper) {
  const lines = placeholderLines(block, paper);
  const width = Math.min(paper.printable, Math.max(...lines.map((line) => line.length)) * 12 + 28);
  const x = alignX(block.align, width, paper);
  const height = lines.length * 24 + 12 + 4;
  context.save();
  context.strokeStyle = '#000';
  context.lineWidth = 2;
  context.setLineDash([6, 4]);
  context.strokeRect(x + 1, top + 7, width - 2, height - 2);
  context.restore();
  context.fillStyle = '#000';
  context.font = `${glyphSize}px ${FONT_FAMILY}`;
  context.textBaseline = 'middle';
  lines.forEach((line, i) => context.fillText(line, x + 14, top + 6 + 8 + i * 24 + 12));
}

/** Draws the job on a white canvas. Returns the canvas and its size in printer dots. */
export function drawReceipt(job) {
  const paper = PAPER[job.paper] ?? PAPER[80];
  const heightDots = Math.ceil(PADDING_DOTS * 2 + job.blocks.reduce((sum, block) => sum + blockHeight(block, paper), 0));
  const scale = Math.max(1, Math.min(2, Math.sqrt(MAX_PIXELS / (paper.total * heightDots))));
  const canvas = document.createElement('canvas');
  canvas.width = Math.round(paper.total * scale);
  canvas.height = Math.max(1, Math.round(heightDots * scale));
  const context = canvas.getContext('2d');
  context.fillStyle = '#fff';
  context.fillRect(0, 0, canvas.width, canvas.height);
  context.scale(scale, scale);
  let top = PADDING_DOTS;
  for (const block of job.blocks) {
    if (block.t === 'line') drawLine(context, block, top, paper);
    else if (block.t === 'image') drawImage(context, block, top, paper);
    else if (block.t === 'placeholder') drawPlaceholder(context, block, top, paper);
    top += blockHeight(block, paper);
  }
  return { canvas, widthDots: paper.total, heightDots, paper };
}

/** A minimal PDF 1.4 file: one page exactly the size of the paper strip, showing one JPEG picture. */
export function jpegPdf(jpeg, imageWidth, imageHeight, pageWidthPt, pageHeightPt) {
  const w = pageWidthPt.toFixed(2);
  const h = pageHeightPt.toFixed(2);
  const content = `q ${w} 0 0 ${h} 0 0 cm /Im0 Do Q\n`;
  const parts = [];
  const offsets = [];
  let length = 0;
  const push = (bytes) => {
    parts.push(bytes);
    length += bytes.length;
  };
  const text = (value) => push(fromLatin1(value));
  const object = (number, body) => {
    offsets[number] = length;
    text(`${number} 0 obj\n${body}\nendobj\n`);
  };

  text('%PDF-1.4\n%\xe2\xe3\xcf\xd3\n');
  object(1, '<< /Type /Catalog /Pages 2 0 R >>');
  object(2, '<< /Type /Pages /Kids [3 0 R] /Count 1 >>');
  object(3, `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${w} ${h}] /Resources << /XObject << /Im0 4 0 R >> >> /Contents 5 0 R >>`);
  offsets[4] = length;
  text(
    `4 0 obj\n<< /Type /XObject /Subtype /Image /Width ${imageWidth} /Height ${imageHeight} /ColorSpace /DeviceRGB ` +
      `/BitsPerComponent 8 /Filter /DCTDecode /Length ${jpeg.length} >>\nstream\n`,
  );
  push(jpeg);
  text('\nendstream\nendobj\n');
  object(5, `<< /Length ${content.length} >>\nstream\n${content}endstream`);
  const xref = length;
  text(`xref\n0 6\n0000000000 65535 f \n`);
  for (let n = 1; n <= 5; n++) text(`${String(offsets[n]).padStart(10, '0')} 00000 n \n`);
  text(`trailer\n<< /Size 6 /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`);
  return concatBytes(parts);
}

/** The PDF bytes for one receipt: as wide as the paper, as long as the receipt. */
export function receiptPdf(job) {
  const { canvas, widthDots, heightDots } = drawReceipt(job);
  const jpeg = fromBase64(canvas.toDataURL('image/jpeg', 0.92).split(',')[1]);
  const pt = (dots) => (dots * MM_PER_DOT * 72) / 25.4;
  return jpegPdf(jpeg, canvas.width, canvas.height, pt(widthDots), pt(heightDots));
}
