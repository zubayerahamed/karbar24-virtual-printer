# Changelog — K24 Virtual Printer

All notable changes to this project are written here, newest first.

The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and the project uses
[Semantic Versioning](https://semver.org/spec/v2.0.0.html): a fix raises the last number (1.0.1), a new feature the
middle one (1.1.0), and a change that breaks how the POS connects the first one (2.0.0).

## [Unreleased]

## [1.1.0] — 2026-12-04

The app now runs on Android and can be published to the Microsoft Store and Google Play, and it looks out for
problems before they break printing.

### Added

- **Android app** (phones and tablets, Android 8 or newer), built with Capacitor from the same screens and printer
  code as the desktop app. A POS on the same tablet prints to `127.0.0.1:9100`; one on another device uses the
  tablet's network address. A foreground service keeps the printer listening in the background, shows a
  "Printer ready" notification with **Turn off**, and keeps prints that arrive while the app is closed until it opens.
  PDFs are saved in the app and, optionally, in `Downloads/K24 Virtual Printer`; **Share** sends one to any app.
- **Microsoft Store package** (`npm run package:store`), with Store tiles made from the logo. The Store identity comes
  from Partner Center through environment variables; see `RELEASING.md`.
- **Google Play bundle** (`npm run android:release`), signed with a key from `android/keystore.properties` or the
  environment. The Android version number follows `package.json`.
- **Notification-area icon (Windows):** closing the window keeps the printer running; its menu turns the printer on
  and off, sends a test receipt, opens or closes the drawer, copies the address and opens the PDF folder.
- **Start with Windows** (installer build), quietly in the notification area.
- **Notifications** for a printed receipt, a POS drawer kick, a PDF that could not be saved and a printer that could
  not start, while the app is in the background. Can be turned off.
- **One-click fixes:** **Use port N** when the port is taken (the app finds a free one), **Switch to 80 mm** when a
  receipt is wider than 58 mm paper, **Choose a folder** when a PDF could not be saved.
- **Address watch:** a banner with the new address and **Copy** when this device's network address changes while
  other devices print to it.
- **Receipt search** by number or any text on the receipt, the receipt's first line in the list, and a count of
  today's receipts and drawer openings.
- **Copy text** and **Remove from list** for each receipt.
- **Battery check (Android):** when Android may pause the app to save battery, a panel leads to the setting.
- **Keyboard shortcuts (Windows):** `Ctrl+T`, `Ctrl+D`, `Ctrl+F`, `Ctrl+O`, `Ctrl+Shift+C`, `Alt+1/2/3`, and arrow
  keys and `Delete` in the receipt list.
- `npm run icon` now also makes the Store tiles and the Android launcher icons and launch screen.
- Tests for the shared printer host (`test/host.test.mjs`).

### Changed

- The printer logic moved from the Electron main process into `src/core/printer-host.mjs`, shared by both apps. The
  ESC/POS decoder and the test receipt no longer need Node's `Buffer`.
- `builder.json` is replaced by `electron-builder.config.cjs`.
- Node.js 24 or newer is needed to build (the Capacitor tools require it).

## [1.0.0] — 2026-11-20

The first release.

### Added

- **Network printer:** a pretend thermal receipt printer that listens like a LAN printer (port `9100` by default) and
  reads the ESC/POS commands a POS sends. It can answer this computer only, or other devices on the network too.
- **Receipt preview:** every receipt is drawn as it arrives, with bold, underline, reverse, sizes, fonts A and B,
  alignment, line spacing, tabs, feeds, cuts, and raster and column pictures (so Bangla text sent as pictures shows).
- **PDF per receipt:** each receipt is saved as a PDF named by date, time and number, in
  `Documents\K24 Virtual Printer` or a folder you choose. A receipt whose PDF could not be saved says why and has
  **Try saving again**. Optionally, the raw printer bytes are saved next to it as a `.bin` file.
- **Cash drawer:** the POS's drawer kick (`ESC p`, `DLE DC4`) slides the drawer open; you close it, or it closes
  itself after 5, 10 or 30 seconds. Status questions (`DLE EOT`, `GS r`) get real printer answers, including the
  drawer switch.
- **Power switch** on the printer, to test what the POS does when the printer is off.
- **58 mm and 80 mm paper**, with a warning on a receipt that was made for wider paper.
- **Warnings on the receipt** for barcodes and QR codes (shown as text) and for printer commands it does not
  recognise.
- **How it works** tab: the exact values to enter in the Karbar24 POS, what to know (closing the drawer, POS on
  another device, web POS, Bangla text), the POS switch that makes prints match the screen, and fixes for common
  problems.
- **Test receipt** button, to check the app without a POS.
- **Settings:** PDF folder, paper width, who can print, port number, drawer timer, sound and raw-byte saving.
- Light and dark appearance, following Windows.
- **App logo** as the icon of the window, taskbar, Start menu and Desktop shortcuts and the installer, and as the
  mark in the app header: a printer with a paper and a blue swirl.
- **Windows installer** for the current user (no administrator rights needed), with Desktop and Start menu shortcuts.
  Installing a newer version keeps your settings and receipts.
- Only one copy of the app runs at a time; starting it again brings the open window forward.
- Tests for the ESC/POS decoder and the network listener (`npm test`).

[Unreleased]: #unreleased
[1.1.0]: #110--2026-12-04
[1.0.0]: #100--2026-11-20
