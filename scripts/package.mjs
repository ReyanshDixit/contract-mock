import { build } from 'esbuild';
import { chmod, readFile, rm, writeFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { join } from 'node:path';

const binary = 'dist/cli/index.js';
await rm('dist', { recursive: true, force: true });
const result = await build({
  entryPoints: ['.build/cli/index.js'],
  outfile: binary,
  banner: {
    js: "import {createRequire as nodeRequire} from 'node:module';const require=nodeRequire(import.meta.url);",
  },
  platform: 'node',
  target: 'node20',
  format: 'esm',
  bundle: true,
  minify: true,
  metafile: true,
  legalComments: 'inline',
});
await chmod(binary, 0o755);
const { name, type, version } = JSON.parse(await readFile('package.json', 'utf8'));
await writeFile('dist/package.json', JSON.stringify({ name, type, version }) + '\n');

// Ship license texts for exactly the packages that contributed to the binary.
const packages = new Set();
for (const path of Object.keys(result.metafile.inputs)) {
  const id = /^node_modules\/((?:@[^/]+\/)?[^/]+)\//.exec(path)?.[1];
  if (id) packages.add(id);
}
const notices = [];
for (const id of [...packages].sort()) {
  const dir = join('node_modules', id);
  const license = ['LICENSE', 'license', 'LICENSE.md'].find((file) => existsSync(join(dir, file)));
  if (!license) throw new Error('Missing license for ' + id);
  notices.push(id + '\n' + (await readFile(join(dir, license), 'utf8')));
}
await writeFile('dist/THIRD_PARTY_LICENSES.txt', notices.join('\n'));
await rm('.build', { recursive: true, force: true });
