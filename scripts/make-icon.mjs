/**
 * `npm run icon`: turns the logo (assets/logo.png) into every icon the app needs:
 *
 *   assets/icon.png, assets/icon.ico    Windows window, taskbar, exe, installer and shortcuts
 *   src/ui/logo.png                     the mark in the app header
 *   assets/appx/*.png                   Microsoft Store tiles (npm run package:store)
 *   android/app/src/main/res/...        Android launcher icons (adaptive and legacy) and the launch screen
 *
 * Runs inside Electron because it uses Chromium's canvas to place the logo on each picture. Run it again after the logo
 * changes, then rebuild (`npm run package`, `npm run package:store`, `npm run android:apk`).
 */
import { BrowserWindow, app, nativeImage } from 'electron';
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const assets = join(root, 'assets');
const androidRes = join(root, 'android', 'app', 'src', 'main', 'res');
const CANVAS = 512;
const ICO_SIZES = [16, 20, 24, 32, 40, 48, 64, 96, 128, 256];
const HEADER_SIZE = 128;
/** The colour behind the logo on Android's launch screen (the app's top bar colour). */
const SPLASH_BACKGROUND = '#2a2c3d';

/** Packs PNG pictures into one .ico file (PNG-in-ICO, which Windows Vista and later read). */
function toIco(pngs) {
  const header = Buffer.alloc(6);
  header.writeUInt16LE(1, 2);
  header.writeUInt16LE(pngs.length, 4);
  let offset = 6 + 16 * pngs.length;
  const entries = pngs.map(({ size, data }) => {
    const entry = Buffer.alloc(16);
    entry[0] = size === 256 ? 0 : size;
    entry[1] = size === 256 ? 0 : size;
    entry.writeUInt16LE(1, 4);
    entry.writeUInt16LE(32, 6);
    entry.writeUInt32LE(data.length, 8);
    entry.writeUInt32LE(offset, 12);
    offset += data.length;
    return entry;
  });
  return Buffer.concat([header, ...entries, ...pngs.map((png) => png.data)]);
}

/** Scales the square master picture down in halving steps, which keeps small sizes sharper than one big jump. */
function scaled(master, size) {
  let image = master;
  let current = master.getSize().width;
  while (current / 2 >= size) {
    current = Math.round(current / 2);
    image = image.resize({ width: current, height: current, quality: 'best' });
  }
  return current === size ? image : image.resize({ width: size, height: size, quality: 'best' });
}

let logoUrl;
let workDir;
let painter;

/** One hidden page that draws on a <canvas>, so any picture size works whatever the screen size. */
async function openPainter() {
  painter = new BrowserWindow({ show: false, width: 200, height: 200, webPreferences: { offscreen: true } });
  // A page file, not a data: URL: the logo is large and data: URLs have a size limit.
  const page = join(workDir, 'painter.html');
  writeFileSync(page, `<!doctype html><img id="logo" src="${logoUrl}">`);
  await painter.loadFile(page);
  await painter.webContents.executeJavaScript('document.getElementById("logo").decode()');
}

/**
 * Draws the logo centred on a width x height canvas, `share` of the shorter side, over `background` (CSS colour or
 * 'transparent'), optionally clipped to a circle. Returns a nativeImage exactly width x height.
 */
async function compose(width, height, { share = 1, background = 'transparent', round = false } = {}) {
  const options = JSON.stringify({ width, height, share, background, round });
  const dataUrl = await painter.webContents.executeJavaScript(`(() => {
    const { width, height, share, background, round } = ${options};
    const logo = document.getElementById('logo');
    const canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
    const context = canvas.getContext('2d');
    context.imageSmoothingQuality = 'high';
    if (round) {
      context.beginPath();
      context.arc(width / 2, height / 2, Math.min(width, height) / 2, 0, Math.PI * 2);
      context.clip();
    }
    if (background !== 'transparent') {
      context.fillStyle = background;
      context.fillRect(0, 0, width, height);
    }
    const side = Math.min(width, height) * share;
    const fit = Math.min(side / logo.naturalWidth, side / logo.naturalHeight);
    const w = logo.naturalWidth * fit;
    const h = logo.naturalHeight * fit;
    context.drawImage(logo, (width - w) / 2, (height - h) / 2, w, h);
    return canvas.toDataURL('image/png');
  })()`);
  return nativeImage.createFromDataURL(dataUrl);
}

function write(path, image) {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, image.toPNG());
}

async function windowsIcons() {
  const master = await compose(CANVAS, CANVAS);
  write(join(assets, 'icon.png'), scaled(master, 256));
  writeFileSync(join(assets, 'icon.ico'), toIco(ICO_SIZES.map((size) => ({ size, data: scaled(master, size).toPNG() }))));
  write(join(root, 'src', 'ui', 'logo.png'), scaled(master, HEADER_SIZE));
}

/** Microsoft Store tiles. electron-builder copies assets/appx/ into the package. */
async function storeTiles() {
  const dir = join(assets, 'appx');
  const tiles = [
    ['StoreLogo.png', 50, 50, 0.9],
    ['Square44x44Logo.png', 44, 44, 1],
    ['SmallTile.png', 71, 71, 0.8],
    ['Square150x150Logo.png', 150, 150, 0.66],
    ['LargeTile.png', 310, 310, 0.62],
    ['Wide310x150Logo.png', 310, 150, 0.74],
  ];
  for (const [name, width, height, share] of tiles) {
    // Drawn at 4x and scaled down, which keeps the small tiles crisp.
    const big = await compose(width * 4, height * 4, { share });
    write(join(dir, name), big.resize({ width, height, quality: 'best' }));
  }
}

/** Android launcher icons and launch screen, if the Android project exists (npx cap add android). */
async function androidIcons() {
  if (!existsSync(androidRes)) return false;
  const densities = { mdpi: 1, hdpi: 1.5, xhdpi: 2, xxhdpi: 3, xxxhdpi: 4 };
  const legacy = await compose(768, 768, { share: 0.8, background: '#ffffff', round: false });
  const round = await compose(768, 768, { share: 0.72, background: '#ffffff', round: true });
  // Adaptive icon foreground: 108 dp with the logo inside the 66 dp safe circle.
  const foreground = await compose(864, 864, { share: 0.58 });
  for (const [density, factor] of Object.entries(densities)) {
    const dir = join(androidRes, `mipmap-${density}`);
    write(join(dir, 'ic_launcher.png'), legacy.resize({ width: 48 * factor, height: 48 * factor, quality: 'best' }));
    write(join(dir, 'ic_launcher_round.png'), round.resize({ width: 48 * factor, height: 48 * factor, quality: 'best' }));
    write(join(dir, 'ic_launcher_foreground.png'), foreground.resize({ width: 108 * factor, height: 108 * factor, quality: 'best' }));
  }
  const splashes = {
    drawable: [480, 320],
    'drawable-port-mdpi': [320, 480],
    'drawable-port-hdpi': [480, 800],
    'drawable-port-xhdpi': [720, 1280],
    'drawable-port-xxhdpi': [960, 1600],
    'drawable-port-xxxhdpi': [1280, 1920],
    'drawable-land-mdpi': [480, 320],
    'drawable-land-hdpi': [800, 480],
    'drawable-land-xhdpi': [1280, 720],
    'drawable-land-xxhdpi': [1600, 960],
    'drawable-land-xxxhdpi': [1920, 1280],
  };
  for (const [folder, [width, height]] of Object.entries(splashes)) {
    write(join(androidRes, folder, 'splash.png'), await compose(width, height, { share: 0.36, background: SPLASH_BACKGROUND }));
  }
  return true;
}

app.disableHardwareAcceleration();
// Each picture gets its own short-lived window; do not quit when one closes.
app.on('window-all-closed', () => {});
app.whenReady().then(async () => {
  logoUrl = pathToFileURL(join(assets, 'logo.png')).href;
  workDir = mkdtempSync(join(tmpdir(), 'k24-icons-'));
  await openPainter();
  await windowsIcons();
  await storeTiles();
  const android = await androidIcons();
  painter.destroy();
  rmSync(workDir, { recursive: true, force: true });
  console.log('Written from assets/logo.png:');
  console.log('  assets/icon.png, assets/icon.ico, src/ui/logo.png (Windows)');
  console.log('  assets/appx/*.png (Microsoft Store tiles)');
  console.log(android ? '  android/app/src/main/res/mipmap-*, drawable*/splash.png (Android)' : '  (no android/ folder yet: run `npx cap add android`, then this again)');
  app.quit();
});
