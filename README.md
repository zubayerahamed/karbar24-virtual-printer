<p align="center">
  <img src="assets/icon.png" alt="K24 Virtual Printer logo" width="160">
</p>

<h3 align="center">K24 Virtual Printer</h3>

<p align="center">
  A pretend thermal receipt printer and cash drawer for testing the Karbar24 POS without any hardware.
</p>

<p align="center">
  <img alt="Version 1.1.0" src="https://img.shields.io/badge/version-1.1.0-F47A1F">
  <img alt="Windows" src="https://img.shields.io/badge/platform-Windows%20%7C%20Android-0B2545">
  <img alt="Microsoft Store and Google Play" src="https://img.shields.io/badge/stores-Microsoft%20Store%20%7C%20Google%20Play-0B2545">
  <img alt="Electron 33" src="https://img.shields.io/badge/Electron-33-0B2545">
  <img alt="Capacitor 9" src="https://img.shields.io/badge/Capacitor-9-0B2545">
  <img alt="Node.js 24+" src="https://img.shields.io/badge/Node.js-24%2B-0B2545">
  <img alt="ESC/POS" src="https://img.shields.io/badge/printer%20language-ESC%2FPOS-0B2545">
</p>

---

## What it is

The K24 Virtual Printer behaves like a LAN thermal printer on port `9100`. The Karbar24 POS (or any app that prints
ESC/POS to a network printer) sends receipts to it. The app reads the printer commands, shows the receipt on screen,
saves each one as a PDF, and slides its cash drawer open when the POS asks. You can test printing, receipt layout and
drawer handling at your desk, with no printer, paper or drawer.

It runs on **Windows** (installer or Microsoft Store) and on **Android** phones and tablets (Google Play or APK), so
the Android POS can print to a virtual printer on the same tablet.

| Feature | What it does |
|---|---|
| **Network printer** | Listens on port `9100` (changeable), for this device only or for other devices on the network too |
| **Receipt preview** | Draws every receipt as it arrives: text styles, sizes, alignment, pictures, cuts |
| **PDF per receipt** | Saves files like `2026-11-20_14-32-05_receipt-0007.pdf` (Windows: `Documents\K24 Virtual Printer` or a folder you choose; Android: the app's folder plus a copy in Downloads) |
| **Cash drawer** | Opens when the POS sends a drawer kick; you close it, or it closes itself after 5, 10 or 30 seconds |
| **Status replies** | Answers the POS's status questions like a real printer, including whether the drawer is open |
| **Power switch** | Turn the printer off to test what your POS does when the printer is unreachable |
| **Paper width** | 58 mm or 80 mm, matching the printer set up in the POS |
| **Built-in guide** | The **How it works** tab has the exact values to enter in the Karbar24 POS, and fixes for common problems |
| **Test receipt** | One button prints a sample receipt without the POS |

### Helpers that look out for you

| Helper | What it does |
|---|---|
| **Runs in the background** | Windows: closing the window keeps the printer on in the notification area (with a menu for power, test, drawer, address). Android: a foreground service keeps listening, even with the app swiped away; prints that arrive then are kept and shown when you open it |
| **Notifications** | A receipt printed, the drawer opened, a PDF failed or the printer could not start, while you are in another app |
| **Port already taken?** | The app finds a free port and offers **Use port 9101** in one tap |
| **Address changed?** | When this device gets a new network address (new Wi-Fi, DHCP), a banner shows the new one with **Copy**, so you can fix the POS before printing fails |
| **Paper width mismatch** | A receipt wider than 58 mm paper offers **Switch to 80 mm** |
| **Save failed** | Offers **Choose a folder**, then **Try saving again** |
| **Search** | Find a receipt by number or by any text on it |
| **Today at a glance** | Receipts printed and drawer openings today |
| **Copy as text / Share** | Copy a receipt's text; on Android, share the PDF to any app |
| **Remove one receipt** | Take one receipt off the list (the PDF is kept) |
| **Start with Windows** | Optional; starts quietly in the notification area |
| **Battery check (Android)** | Spots when Android may pause the printer to save battery and takes you to the setting |
| **Keyboard shortcuts (Windows)** | `Ctrl+T` test, `Ctrl+D` drawer, `Ctrl+F` search, `Ctrl+O` open PDF, `Ctrl+Shift+C` copy text, `Alt+1/2/3` tabs |

Light and dark appearance follow the system.

## Install

**Windows, installer:** run `K24-Virtual-Printer-Setup-<version>.exe` (made by `npm run package`, below). It installs
for the current user, so no administrator rights are needed, and adds Desktop and Start menu shortcuts. The installer
is not code-signed: if Windows SmartScreen warns, choose **More info**, then **Run anyway**. Installing a newer version
over an older one keeps your settings and receipts.

**Windows, Microsoft Store:** install it from the Store; updates come from the Store.

**Android:** install it from Google Play, or install the APK (`npm run android:apk`). Allow notifications when asked,
so it can show that the printer is on and tell you about prints.

How to make each of these builds and publish them: [RELEASING.md](RELEASING.md).

## Connect the Karbar24 POS

In the POS: **Settings → Printers & Hardware → New Printer**.

| Field | Value |
|---|---|
| Connection | `Network (LAN / Wi-Fi)` |
| Command language | `ESC/POS (thermal)` |
| Target address | `127.0.0.1:9100` (the app shows the exact address, with a Copy button) |
| Paper width | the same as in this app's Settings (58 mm or 80 mm) |

Save the printer, open it again, press **Test print**, then **Open drawer**, and watch the **Printer** tab here.

- **POS on the same Android tablet:** keep **This device** and use `127.0.0.1:9100`. The printer keeps listening
  while the POS is in front.
- **POS on another device:** in this app's Settings choose **Other devices too**, and allow the app if Windows Firewall
  asks. Use the address the app shows (this device's network address). Both devices must be on the same network.
- **Web POS:** a browser cannot send to a network printer, so the web POS opens the normal print window instead. Use
  the desktop or Android POS.

## Development

Needs **Node.js 24 or newer**. The desktop app and its installers need **Windows**; the Android app needs
**Android Studio** (for the Android SDK and Java).

```bash
npm install            # Electron, electron-builder and Capacitor
npm start              # opens the desktop app from this folder
npm test               # decoder, network and printer-host tests (node --test)
npm run shortcut       # Desktop and Start menu shortcuts that run this folder
npm run icon           # rebuilds every icon (Windows, Store tiles, Android) from assets/logo.png
npm run package        # Windows installer      → dist/K24-Virtual-Printer-Setup-<version>.exe
npm run package:store  # Microsoft Store package → dist/K24-Virtual-Printer-<version>.appx
npm run android:sync   # copies the screens and printer code into the Android project
npm run android:open   # opens the Android project in Android Studio
npm run android:apk    # Android test APK       → android/app/build/outputs/apk/debug/app-debug.apk
npm run android:release # Play bundle (.aab) and signed APK, see RELEASING.md
```

Running from a VS Code terminal? VS Code sets `ELECTRON_RUN_AS_NODE`, which makes Electron start as plain Node, so
`npm start` and `npm run icon` fail. Clear it first: `set ELECTRON_RUN_AS_NODE=` (cmd) or
`Remove-Item Env:ELECTRON_RUN_AS_NODE` (PowerShell).

### Changing the logo

Replace `assets/logo.png` (a square PNG with a see-through background, about 1000 px or larger), then:

```bash
npm run icon         # Windows icons, Store tiles (assets/appx), Android launcher icons and launch screen
npm run package      # and the other builds, so they get it too
```

## Project layout

One set of screens and one printer engine, two shells:

| Path | What it is |
|---|---|
| `src/core/` | Shared, plain JavaScript with no Electron or DOM: the ESC/POS decoder, the per-connection session, the printer host (settings, receipts, drawer, notifications, the proactive checks), settings rules and the test receipt. `printer-server.mjs` is the Node socket for the desktop. Covered by `test/` |
| `src/ui/` | The screens, plain HTML, CSS and JavaScript with no build step, used by both apps. `receipt-render.js` draws the preview and the desktop PDF |
| `src/main/` | Desktop (Electron) shell: the window, notification-area icon, start-with-Windows, Chromium PDFs and the bridge to the screens |
| `src/mobile/` | Android shell, in the WebView: the bridge to the screens and the PDF drawing (canvas to PDF) |
| `android/` | The Android project (Capacitor). `app/src/main/java/.../` has the native socket, the foreground service and file sharing |
| `assets/` | `logo.png` (the source picture), the icons made from it, and `appx/` Store tiles |
| `scripts/` | Icon maker, shortcut maker, Android web build and the Gradle runner |
| `test/` | `node --test` tests |
| `electron-builder.config.cjs` | Windows installer and Microsoft Store package settings |
| `capacitor.config.json` | Android app settings |

## Where it keeps things

| What | Windows | Android |
|---|---|---|
| Settings and the receipt list | `%APPDATA%\karbar24-virtual-printer` (Store build: the package's own copy) | the app's private storage |
| Receipt PDFs | `Documents\K24 Virtual Printer`, or the folder chosen in Settings | the app's `Receipts` folder, plus `Downloads/K24 Virtual Printer` (can be turned off) |
| Raw printer bytes (optional, in Settings) | a `.bin` file next to each PDF | the same |

## Supported printer commands

| Area | Commands |
|---|---|
| Text | bold, underline, reverse, sizes, fonts A and B, alignment, line spacing, tabs |
| Paper | feeds and cuts (a cut ends a receipt) |
| Pictures | raster and column images, so Bangla text the POS sends as pictures shows correctly |
| Cash drawer | drawer kick (`ESC p`, `DLE DC4`) |
| Status | `DLE EOT` and `GS r` replies, including the drawer switch |

Barcodes and QR codes are shown as text, with a warning on the receipt. Other known commands are skipped safely.
Commands the app does not recognise are ignored, and the receipt warns how many there were.

## Good to know

- A POS can open a drawer but never close one. A real drawer is pushed shut by hand, so here you press **Close
  drawer**, or set a timer in Settings.
- Line layout, sizes and pictures follow the printer commands. Letter shapes come from this computer's font, so they
  look a little different from a real printer's.
- Only one copy of the app runs at a time. Starting it again brings the open window forward.
- On Windows, closing the window keeps the printer running in the notification area (turn this off in Settings).
  Quit it from the printer icon there.
- On Android, PDFs are drawn as a picture of the receipt, so their text can't be selected. Use **Copy text** instead.

## Changelog

See [CHANGELOG.md](CHANGELOG.md).

---

<p align="center">Made by Zayaan IT for testing the Karbar24 POS.</p>
