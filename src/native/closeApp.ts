/**
 * Exits the app.
 *
 * Kept in its own module so `App` never imports the Capacitor App plugin
 * directly and the web bundle keeps a single, tree-shakeable seam to it.
 */
import { isNative } from './platform';

export async function closeApp(): Promise<void> {
  if (!isNative()) return;
  try {
    const { App } = await import('@capacitor/app');
    await App.exitApp();
  } catch {
    /* ignore */
  }
}
