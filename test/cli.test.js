import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { readFile, mkdtemp, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const cli = fileURLToPath(new URL('../cli.js', import.meta.url));
const run = (...args) => spawnSync(process.execPath, [cli, ...args], { encoding: 'utf8' });

test('JSON output is redacted and --fail-on-block works for CI', () => {
  const result = run('--json', '--fail-on-block');
  assert.equal(result.status, 1);
  assert.equal(JSON.parse(result.stdout).length, 5);
  assert.doesNotMatch(result.stdout, /payroll|support|ticket-82/);
  assert.equal(run('--json').status, 0);
});

test('local trace replay handles success and malformed input without echoing private data', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'scopelatch-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const file = join(dir, 'trace.json');
  await writeFile(file, JSON.stringify([{ agent: 'reader', tool: 'vault.read', args: { id: 'hours' } }]));
  assert.equal(run(file, '--fail-on-block').status, 0);
  await writeFile(file, 'invalid sensitive input');
  const result = run(file);
  assert.equal(result.status, 2);
  assert.doesNotMatch(result.stdout + result.stderr, /sensitive/);
});

test('offline UI has unique static IDs and no external script or stylesheet dependencies', async () => {
  const page = await readFile(new URL('../index.html', import.meta.url), 'utf8');
  const markup = page.split('<script>')[0];
  const ids = [...markup.matchAll(/\sid="([^"]+)"/g)].map(match => match[1]);
  assert.ok(ids.includes('play'));
  assert.equal(new Set(ids).size, ids.length);
  assert.doesNotMatch(page, /<script\s+src=|<link\s+rel="stylesheet"/);
});
