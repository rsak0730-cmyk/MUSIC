#!/usr/bin/env node
/**
 * Keeps the APK version in step with package.json.
 *
 * Two things must not drift: what the web build reports (`__APP_VERSION__`) and
 * what Android reports in Settings → Apps. `versionName` comes straight from
 * package.json; `versionCode` is derived from the same semver as
 * major*10000 + minor*100 + patch, which is monotonic for any sane version and
 * fits Android's 2100000000 ceiling.
 */

import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(fileURLToPath(new URL('..', import.meta.url)));
const pkg = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'));
const version = String(pkg.version ?? '0.0.0');

const match = /^(\d+)\.(\d+)\.(\d+)/.exec(version);
if (!match) {
  console.error(`stamp-android-version: package.json version "${version}" is not semver`);
  process.exit(1);
}

const [, major, minor, patch] = match.map(Number);
const versionCode = major * 10000 + minor * 100 + patch;
const target = join(root, 'android/variables.gradle');
const source = readFileSync(target, 'utf8');

const stamped = source
  .replace(/appVersionCode\s*=\s*\d+/, `appVersionCode = ${versionCode}`)
  .replace(/appVersionName\s*=\s*'[^']*'/, `appVersionName = '${version}'`);

if (stamped === source) {
  console.log(`stamp-android-version: already at ${version} (${versionCode})`);
} else {
  writeFileSync(target, stamped);
  console.log(`stamp-android-version: ${version} -> versionCode ${versionCode}`);
}
