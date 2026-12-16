import { join, resolve } from 'node:path';

if (!process.env.GEODE_CHECKOUT) throw new Error('Set GEODE_CHECKOUT to the built Geode checkout.');
const checkout = resolve(process.env.GEODE_CHECKOUT);
if (!await Bun.file(join(checkout, 'dist/sdk/server.js')).exists()) throw new Error('Build GEODE_CHECKOUT before running the feature suite.');
const files = process.argv.slice(2);
const child = Bun.spawn([process.execPath, 'test', '--preload', './tests/setup.ts', ...(files.length ? files : ['tests'])], {
  cwd: import.meta.dir,
  env: { ...process.env, GEODE_CHECKOUT: checkout },
  stdin: 'inherit', stdout: 'inherit', stderr: 'inherit',
});
process.exitCode = await child.exited;
