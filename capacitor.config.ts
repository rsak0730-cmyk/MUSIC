import type { CapacitorConfig } from '@capacitor/cli';

/**
 * Capacitor configuration — the Android shell for the existing SyncBeat app.
 *
 * Why Capacitor over the alternatives:
 *  - the product is already a self-contained SPA with no server-side rendering,
 *    which is exactly the shape Capacitor is built for;
 *  - it ships real native plugins for the things the brief asks for (status bar,
 *    splash screen, keyboard, back button, app lifecycle, network), so those do
 *    not have to be hand-written Java;
 *  - `webDir` points at the same `dist/` the web build produces, so there is one
 *    codebase and one build. A hand-rolled WebView wrapper would have meant
 *    maintaining a second project; a TWA would have forced the app to load from
 *    a remote origin, which puts a browser chrome back on the screen.
 *
 * The WebView loads bundled assets from `https://localhost`, which is the
 * origin the server must allow (ALLOWED_ORIGINS) for cookies to cross over.
 */
const config: CapacitorConfig = {
  appId: 'com.syncbeat.app',
  appName: 'SyncBeat',
  webDir: 'dist',

  android: {
    // Bundled assets, not a remote URL: the shell opens instantly and works
    // offline. The backend is reached over HTTP(S), configured in-app.
    allowMixedContent: false,
    captureInput: true,
    webContentsDebuggingEnabled: false,
    backgroundColor: '#07080f',
  },

  server: {
    // `https` gives the WebView a secure origin, which is required for
    // getUserMedia, service workers and SameSite=None cookies to behave the
    // same as they do on the web.
    androidScheme: 'https',
    // Never load the app from the network: the APK must open without a browser
    // and without a server round-trip for its own UI.
    hostname: 'localhost',
    cleartext: false,
  },

  plugins: {
    SplashScreen: {
      // Hidden by the app itself once the shell has painted, so a slow first
      // frame never flashes a white screen.
      launchAutoHide: false,
      launchShowDuration: 0,
      backgroundColor: '#07080f',
      androidScaleType: 'CENTER_CROP',
      showSpinner: false,
      splashFullScreen: true,
      splashImmersive: true,
    },
    StatusBar: {
      style: 'DARK',
      backgroundColor: '#07080f',
      overlaysWebView: false,
    },
  },
};

export default config;
