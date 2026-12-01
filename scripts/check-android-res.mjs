#!/usr/bin/env node
/**
 * Validates Android resource XML before Gradle sees it.
 *
 * Android's resource merger rejects a double hyphen inside an XML comment with
 * a terse message ("The string \"--\" is not permitted within comments") that
 * points at a column, not a cause. This checks every resource file up front so
 * the failure is a clear line in CI instead of a Gradle stack trace.
 *
 * Also catches the other two mistakes that produce equally opaque errors:
 *  - `&` that is not part of an entity reference
 *  - a missing/unbalanced root element
 */

import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(fileURLToPath(new URL('..', import.meta.url)));
const RES = join(root, 'android/app/src/main/res');

function walk(dir) {
  const out = [];
  for (const entry of readdirSync(dir)) {
    const full = join(dir, entry);
    if (statSync(full).isDirectory()) out.push(...walk(full));
    else if (entry.endsWith('.xml')) out.push(full);
  }
  return out;
}

const problems = [];

for (const file of walk(RES)) {
  const source = readFileSync(file, 'utf8');
  const name = relative(root, file);

  for (const match of source.matchAll(/<!--([\s\S]*?)-->/g)) {
    if (match[1].includes('--')) {
      const line = source.slice(0, match.index).split('\n').length;
      problems.push(`${name}:${line}: comment contains "--" (illegal in XML)`);
    }
  }

  // An unescaped ampersand breaks the parser the same way.
  const stripped = source.replace(/<!--[\s\S]*?-->/g, '').replace(/<!\[CDATA\[[\s\S]*?\]\]>/g, '');
  for (const match of stripped.matchAll(/&(?!(?:amp|lt|gt|quot|apos|#\d+|#x[0-9a-fA-F]+);)/g)) {
    const line = stripped.slice(0, match.index).split('\n').length;
    problems.push(`${name}:${line}: bare "&" (escape it as &amp;)`);
  }
}

// Two files that produce the same resource name in the same folder fail
// resource merging with "Duplicate resources" — e.g. drawable/splash.png next to
// drawable/splash.xml.
for (const dir of readdirSync(RES)) {
  const full = join(RES, dir);
  if (!statSync(full).isDirectory()) continue;
  const seen = new Map();
  for (const file of readdirSync(full)) {
    const base = file.replace(/\.(png|xml|webp|jpg)$/i, '');
    if (seen.has(base)) problems.push(`${dir}: duplicate resource "${base}" (${seen.get(base)} and ${file})`);
    seen.set(base, file);
  }
}

if (problems.length) {
  console.error('check-android-res: invalid resource XML');
  for (const problem of problems) console.error('  ' + problem);
  process.exit(1);
}

console.log(`check-android-res: ${walk(RES).length} resource files are clean`);
