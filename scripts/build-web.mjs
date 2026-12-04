/**
 * `npm run build:web`: assembles the Android app's web files in www/ (Capacitor copies them into the APK).
 *
 * The Android app shows the same screens as the desktop app (src/ui) and runs the same printer code (src/core). Only
 * the bridge differs: src/mobile/bridge.mjs gives the screens the same `window.vp` API the desktop preload gives,
 * backed by the native socket plugin instead of Electron.
 */
import { cpSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const out = join(root, 'www');
// Node-only files the WebView must not load.
const NODE_ONLY = new Set(['printer-server.mjs']);

rmSync(out, { recursive: true, force: true });
mkdirSync(out, { recursive: true });

for (const name of ['styles.css', 'receipt.css', 'icons.js', 'receipt-render.js', 'app.js', 'logo.png']) {
  cpSync(join(root, 'src', 'ui', name), join(out, name));
}
cpSync(join(root, 'src', 'core'), join(out, 'core'), { recursive: true, filter: (path) => !NODE_ONLY.has(path.split(/[\\/]/).pop()) });
cpSync(join(root, 'src', 'mobile'), join(out, 'mobile'), { recursive: true });
cpSync(join(root, 'node_modules', '@capacitor', 'core', 'dist', 'capacitor.js'), join(out, 'capacitor.js'));

const version = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')).version;
let html = readFileSync(join(root, 'src', 'ui', 'index.html'), 'utf8');
const scripts = '<script src="icons.js"></script>';
if (!html.includes(scripts)) throw new Error('index.html changed: cannot find where the scripts start');
writeFileSync(join(out, 'version.js'), `window.K24_VERSION = ${JSON.stringify(version)};\n`);
html = html.replace(scripts, `<script src="capacitor.js"></script>\n    <script src="version.js"></script>\n    ${scripts}`);
html = html.replace('<script src="app.js"></script>', '<script src="app.js"></script>\n    <script type="module" src="mobile/bridge.mjs"></script>');
writeFileSync(join(out, 'index.html'), html);
console.log(`www/ ready for Android (version ${version})`);
