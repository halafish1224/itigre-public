import { cp, readdir, readFile, writeFile, access } from 'node:fs/promises';
import { basename, join, resolve, sep } from 'node:path';
import { siteLayout } from './site-layout.mjs';

// Build outside the checkout. Never remove the repository's source files.
const root = process.cwd();
const target = resolve(process.argv[2] || '.');
if (target === root || target.startsWith(root + sep)) throw new Error('Use an external Pages staging directory');
const excluded = new Set(['.git','.github','AGENTS.md','wrangler.jsonc','.assetsignore']);
await cp(root, target, {recursive:true, errorOnExist:true, force:false,
  filter: file => !excluded.has(basename(file))});
for (const name of excluded) {
  try { await access(join(target,name)); }
  catch (error) { if (error.code === 'ENOENT') continue; throw error; }
  throw new Error('Unexpected Pages artifact entry: ' + name);
}
// Public-only articles and exhibits keep their bodies, OG, IDs and canonical URLs.
let count = 0;
for (const file of await readdir(target, {recursive:true})) {
  if (!/\.html?$/iu.test(file) || /^(?:admin|backup)\//u.test(file)) continue;
  const name = join(target,file);
  const original = await readFile(name,'utf8');
  const next = siteLayout(original);
  if (next !== original) { await writeFile(name,next); count++; }
}
console.log('Shared layout applied to',count,'additional pages');
