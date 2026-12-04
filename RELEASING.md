# Releasing K24 Virtual Printer

One version number for every build: `version` in `package.json`. Raise it (and add a `CHANGELOG.md` entry) before
each release. Android's `versionCode` is made from it (`1.2.3` → `10203`), so Google Play always sees a higher number.

| Build | Command | Output |
|---|---|---|
| Windows installer (direct download) | `npm run package` | `dist/K24-Virtual-Printer-Setup-<version>.exe` |
| Microsoft Store package | `npm run package:store` | `dist/K24-Virtual-Printer-<version>.appx` |
| Android test APK | `npm run android:apk` | `android/app/build/outputs/apk/debug/app-debug.apk` |
| Android release (Play) | `npm run android:release` | `android/app/build/outputs/bundle/release/app-release.aab` (and a signed `.apk`) |

Always run `npm test` first.

## Microsoft Store

### One-time setup

1. Sign in to [Partner Center](https://partner.microsoft.com/dashboard) with a Microsoft developer account and
   **reserve the name** "K24 Virtual Printer" (Apps and games → New product → MSIX or PWA app).
2. Open **Product management → Product identity** and copy three values:

   | Partner Center | Environment variable |
   |---|---|
   | Package/Identity/Name | `MS_STORE_IDENTITY_NAME` |
   | Package/Identity/Publisher (starts with `CN=`) | `MS_STORE_PUBLISHER` |
   | Package/Properties/PublisherDisplayName | `MS_STORE_PUBLISHER_NAME` |

### Each release

```powershell
$env:MS_STORE_IDENTITY_NAME = '<Package/Identity/Name>'
$env:MS_STORE_PUBLISHER = 'CN=<...>'
$env:MS_STORE_PUBLISHER_NAME = 'Zayaan IT'
npm run package:store
```

Upload `dist/K24-Virtual-Printer-<version>.appx` in a new submission. The Store signs it, so no certificate is needed.

Things the submission asks for:

- **Category:** Developer tools (or Business → Point of sale tools).
- **Privacy policy URL:** required. The app collects nothing and sends nothing anywhere: it only listens for print jobs
  on this computer (or the local network, if the user turns that on) and saves PDFs where the user chooses.
- **Restricted capability `runFullTrust`:** every Electron app has it. Explanation for certification: "Desktop app
  (Electron) that listens on a local TCP port as a virtual receipt printer and saves PDFs to the user's chosen folder."
- **Screenshots:** at least one at 1366×768 or larger; the Printer tab with a receipt and the drawer open shows it best.
- **Notes for certification:** "To test: open the app and press Send test receipt. A receipt appears, is saved as a
  PDF in Documents\K24 Virtual Printer, and the cash drawer opens."

What is different in the Store build (the app detects it with `process.windowsStore`):

- **Start with Windows** is hidden: a Store app cannot register itself to start from code.
- Settings and the receipt list live in the package's private copy of `%APPDATA%`; PDFs still go to
  `Documents\K24 Virtual Printer` or the folder the user picks.
- Updates come from the Store.

### Testing a Store package locally (optional)

An unsigned `.appx` cannot be installed. To try it before uploading, sign it with a test certificate whose subject is
exactly the `MS_STORE_PUBLISHER` value, trust that certificate on the test PC, then `Add-AppxPackage <file>.appx`.
Or install with Developer Mode on: unpack it and run `Add-AppxPackage -Register .\AppxManifest.xml` from the folder.

## Google Play (Android)

### What you need once

- **Android Studio** (it brings the Android SDK and Java). `npm run android:*` finds both on their own.
- **Node.js 24 or newer** (the Capacitor CLI needs it).
- A **Google Play Console** developer account.
- A **release key** (upload key). Make it once and keep it safe; losing it means you can no longer update the app
  unless Play App Signing is on (it is the default for new apps, so Google can reset the upload key):

```powershell
& "C:\Program Files\Android\Android Studio\jbr\bin\keytool.exe" -genkeypair -v -keystore k24-upload.jks -alias k24 -keyalg RSA -keysize 2048 -validity 10000
```

Put the `.jks` file in `android/` and create `android/keystore.properties` (both are ignored by git):

```properties
storeFile=k24-upload.jks
storePassword=...
keyAlias=k24
keyPassword=...
```

Or set `K24_KEYSTORE_FILE`, `K24_KEYSTORE_PASSWORD`, `K24_KEY_ALIAS` and `K24_KEY_PASSWORD` in the environment (for
CI). Without either, `android:release` still builds, but unsigned.

### Each release

```powershell
npm test
npm run android:release
```

Upload `android/app/build/outputs/bundle/release/app-release.aab` to a Play Console track (start with Internal
testing). The signed `app-release.apk` next to it is for sideloading or other stores.

Play Console declarations the app needs:

- **Foreground service type: connected device.** Justification: "The app is a virtual network receipt printer. A
  point-of-sale app on this device or on another device on the local network sends print jobs and cash drawer
  commands to it over TCP (port 9100). The foreground service keeps that connection to the external POS device open
  while the app is in the background." A short video of the POS printing while the app is in the background helps.
- **Notifications:** used for the "Printer ready" status and for receipts and drawer events.
- **Data safety:** no data collected, no data shared. Receipts stay on the device.
- **Target audience:** adults (business tool). **Category:** Business or Tools.
- **Privacy policy URL:** required (same text as the Store one above).

### Working on the Android app

```powershell
npm run android:sync    # after changing anything in src/: rebuilds www/ and copies it into android/
npm run android:open    # opens the project in Android Studio (run it on a device or emulator from there)
npm run android:apk     # a debug APK to install with: adb install -r android/app/build/outputs/apk/debug/app-debug.apk
```

`src/ui` (screens) and `src/core` (printer code) are shared with the desktop app. Only `src/mobile` (the bridge and
the PDF drawing) and `android/app/src/main/java/...` (the native socket, service and files) are Android-only.

After changing the logo: `npm run icon` remakes the Windows icons, the Store tiles and the Android icons and launch
screen.
