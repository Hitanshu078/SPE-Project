// Fails if any installed package declares an `engines.node` range that excludes the running Node.
// npm only WARNS about these (EBADENGINE), which is easy to miss; this makes the CI gate fail
// instead. Run from the repository root: `npm run check:engines`.
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join, relative } from 'node:path';

const require = createRequire(import.meta.url);
const semver = require('semver');

const root = process.cwd();
const roots = [
  'node_modules',
  ...readdirSync(root, { withFileTypes: true })
    .filter((d) => d.isDirectory() && ['packages', 'services'].includes(d.name))
    .flatMap((d) => readdirSync(join(root, d.name)).map((p) => join(d.name, p, 'node_modules'))),
  join('web', 'node_modules'),
];

const problems = [];

function scan(dir) {
  if (!existsSync(dir)) return;
  for (const entry of readdirSync(dir)) {
    if (entry.startsWith('.')) continue;
    const path = join(dir, entry);
    if (entry.startsWith('@')) {
      scan(path);
      continue;
    }
    const manifestPath = join(path, 'package.json');
    if (existsSync(manifestPath)) {
      try {
        const { name, version, engines } = JSON.parse(readFileSync(manifestPath, 'utf8'));
        const range = engines?.node;
        if (range && !semver.satisfies(process.version, range)) {
          problems.push(`${name}@${version} requires node ${range} (${relative(root, path)})`);
        }
      } catch {
        // Not a readable package manifest; ignore.
      }
    }
    scan(join(path, 'node_modules'));
  }
}

roots.forEach(scan);

if (problems.length > 0) {
  console.error(
    `Node ${process.version} is not supported by ${problems.length} installed package(s):`,
  );
  for (const p of problems) console.error(`  - ${p}`);
  console.error('Pin a compatible version (or add an "overrides" entry), or upgrade Node.');
  process.exit(1);
}
console.log(`All installed packages support Node ${process.version}.`);
