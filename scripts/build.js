// Tiny offline bundle. Source is trusted and checked into this repository.
import { readFile, writeFile } from 'node:fs/promises';

const file = path => new URL('../' + path, import.meta.url);
const read = path => readFile(file(path), 'utf8');
const json = async name => JSON.stringify(JSON.parse(await read('examples/' + name + '.json')))
  .replaceAll('<', '\\u003c');

const shared = (await read('src/gate.js') + '\n' + await read('src/replay.js'))
  .replace(/^import .* from '\.\/gate\.js';$/m, '')
  .replace(/^export /gm, '');
const script = [
  "'use strict';", shared,
  'const defaults = ' + await json('policy') + ';',
  'const scenarios = ' + await json('traces') + ';',
  await read('web/lab.js')
].join('\n');
const css = await read('web/lab.css');
const html = (await read('web/layout.html'))
  .replace('/* STYLE */', () => css)
  .replace('/* SCRIPT */', () => script.replace(/<\/script/gi, '<\\/script'));

if (process.argv.includes('--check')) {
  if (html !== await read('index.html')) throw Error('Run node scripts/build.js');
} else {
  await writeFile(file('index.html'), html);
}
