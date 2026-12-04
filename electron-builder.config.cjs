/**
 * electron-builder settings for the Windows builds.
 *
 *   npm run package         installer for direct download: dist/K24-Virtual-Printer-Setup-<version>.exe
 *   npm run package:store   Microsoft Store package:       dist/K24-Virtual-Printer-<version>.appx
 *
 * The Store package must carry the identity Microsoft gives the app in Partner Center (Product management >
 * Product identity). Put those three values in the environment before `npm run package:store`:
 *
 *   MS_STORE_IDENTITY_NAME        Package/Identity/Name, for example 12345ZayaanIT.K24VirtualPrinter
 *   MS_STORE_PUBLISHER            Package/Identity/Publisher, for example CN=1A2B3C4D-....
 *   MS_STORE_PUBLISHER_NAME       Package/Properties/PublisherDisplayName, for example Zayaan IT
 *
 * Without them the package gets placeholder values that are fine for a local test, but the Store rejects it.
 * The Store signs the package itself, so no certificate is needed for a Store upload.
 */
const store = {
  identityName: process.env.MS_STORE_IDENTITY_NAME || 'ZayaanIT.K24VirtualPrinter',
  publisher: process.env.MS_STORE_PUBLISHER || 'CN=Zayaan IT',
  publisherDisplayName: process.env.MS_STORE_PUBLISHER_NAME || 'Zayaan IT',
};

if (process.argv.includes('appx') && !process.env.MS_STORE_PUBLISHER) {
  console.warn(
    '\n[K24] MS_STORE_IDENTITY_NAME / MS_STORE_PUBLISHER / MS_STORE_PUBLISHER_NAME are not set: building a test package ' +
      'with placeholder identity. Set them from Partner Center before uploading to the Microsoft Store.\n',
  );
}

module.exports = {
  appId: 'com.zayaanit.karbar24.virtualprinter',
  productName: 'K24 Virtual Printer',
  copyright: 'Copyright (c) Zayaan IT',
  directories: {
    output: 'dist',
    buildResources: 'assets',
  },
  files: ['src/core/**/*', 'src/main/**/*', 'src/ui/**/*', 'assets/icon.png', 'package.json'],
  win: {
    icon: 'assets/icon.ico',
  },
  nsis: {
    artifactName: 'K24-Virtual-Printer-Setup-${version}.${ext}',
    oneClick: false,
    perMachine: false,
    allowToChangeInstallationDirectory: true,
    createDesktopShortcut: 'always',
    createStartMenuShortcut: true,
    shortcutName: 'K24 Virtual Printer',
    uninstallDisplayName: 'K24 Virtual Printer',
    installerIcon: 'assets/icon.ico',
    uninstallerIcon: 'assets/icon.ico',
    deleteAppDataOnUninstall: false,
  },
  // Microsoft Store (MSIX/APPX). Tiles come from assets/appx/ (made by `npm run icon`).
  appx: {
    artifactName: 'K24-Virtual-Printer-${version}.${ext}',
    applicationId: 'K24VirtualPrinter',
    identityName: store.identityName,
    publisher: store.publisher,
    publisherDisplayName: store.publisherDisplayName,
    displayName: 'K24 Virtual Printer',
    // Tiles are see-through, so the logo sits on the person's Start menu colour.
    backgroundColor: 'transparent',
    showNameOnTiles: true,
    languages: ['en-US'],
    // Windows 10 1809 or newer, like Electron itself.
    minVersion: '10.0.17763.0',
    maxVersionTested: '10.0.26100.0',
  },
};
