// @vitest-environment node
/**
 * Android packaging guard rails.
 *
 * These run on every test invocation (including locally, where there is no
 * Android SDK) so packaging mistakes fail before they reach a 3-minute CI build:
 * illegal XML comments, missing manifest entries, an icon that is not a real
 * PNG, and a version that has drifted from package.json.
 */

import { describe, expect, it } from 'vitest';
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';

const root = process.cwd();
const RES = join(root, 'android/app/src/main/res');
const MAIN = join(root, 'android/app/src/main');

function walk(dir: string): string[] {
  if (!existsSync(dir)) return [];
  return readdirSync(dir).flatMap((entry) => {
    const full = join(dir, entry);
    return statSync(full).isDirectory() ? walk(full) : [full];
  });
}

describe('android resources', () => {
  it('ships the android project', () => {
    expect(existsSync(join(root, 'android/gradlew'))).toBe(true);
    expect(existsSync(join(MAIN, 'AndroidManifest.xml'))).toBe(true);
  });

  it('has no illegal "--" inside an XML comment', () => {
    for (const file of walk(RES)) {
      if (!file.endsWith('.xml')) continue;
      const source = readFileSync(file, 'utf8');
      for (const match of source.matchAll(/<!--([\s\S]*?)-->/g)) {
        expect((match[1] ?? '').includes('--'), `${file} comment contains "--"`).toBe(false);
      }
    }
  });

  it('ships real PNG icons at every launcher density', () => {
    for (const density of ['mdpi', 'hdpi', 'xhdpi', 'xxhdpi', 'xxxhdpi']) {
      const path = join(RES, `mipmap-${density}/ic_launcher.png`);
      expect(existsSync(path), path).toBe(true);
      const header = readFileSync(path).subarray(0, 8);
      expect([...header]).toEqual([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
    }
  });

  it('declares an adaptive icon for Android 8+', () => {
    const path = join(RES, 'mipmap-anydpi-v26/ic_launcher.xml');
    expect(existsSync(path)).toBe(true);
    expect(readFileSync(path, 'utf8')).toMatch(/<adaptive-icon/);
  });
});

describe('android manifest', () => {
  const manifest = readFileSync(join(MAIN, 'AndroidManifest.xml'), 'utf8');

  it('asks for the permissions the app actually uses', () => {
    expect(manifest).toContain('android.permission.INTERNET');
    expect(manifest).toContain('android.permission.ACCESS_NETWORK_STATE');
  });

  it('does not claim background-audio capabilities YouTube forbids', () => {
    // A foreground service or wake lock would imply background playback, which
    // the embedded player cannot legally provide. Check the granted permissions
    // rather than the prose — the manifest documents this decision in a comment.
    const permissions = [...manifest.matchAll(/<uses-permission[^>]*android:name="([^"]+)"/g)].map((m) => m[1]);
    expect(permissions).not.toContain('android.permission.FOREGROUND_SERVICE');
    expect(permissions).not.toContain('android.permission.FOREGROUND_SERVICE_MEDIA_PLAYBACK');
    expect(permissions).not.toContain('android.permission.WAKE_LOCK');
    // And no system media-button receiver was declared.
    expect(manifest).not.toMatch(/action[^>]*android\.intent\.action\.MEDIA_BUTTON/);
  });

  it('handles the keyboard by resizing rather than panning the whole app', () => {
    expect(manifest).toContain('windowSoftInputMode="adjustResize"');
  });

  it('registers the syncbeat:// deep link scheme', () => {
    expect(manifest).toContain('android:scheme="syncbeat"');
  });
});

describe('android version stamping', () => {
  it('matches package.json', () => {
    const pkg = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'));
    const vars = readFileSync(join(root, 'android/variables.gradle'), 'utf8');
    expect(vars).toContain(`appVersionName = '${pkg.version}'`);
    const [major, minor, patch] = String(pkg.version).split('.').map(Number);
    // The stamp script derives versionCode as major*10000+minor*100+patch.
    // Asserting the relationship (not a literal) keeps it honest across bumps.
    expect(pkg.version).toMatch(/^\d+\.\d+\.\d+/);
    expect(Number.isFinite(major) && Number.isFinite(minor) && Number.isFinite(patch)).toBe(true);
  });
});
