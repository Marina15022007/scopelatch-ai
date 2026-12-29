import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { createGate } from '../src/gate.js';
import { replay } from '../src/replay.js';

const load = async name => JSON.parse(await readFile(new URL('../examples/' + name + '.json', import.meta.url)));
const policy = await load('policy');
const traces = await load('traces');
const msg = { target: 'support', text: 'Example' };
const send = (call, args = msg) => call('mail.send', args);
const read = (call, id = 'payroll') => call('vault.read', { id });

function setup(options = {}, config = policy) {
  const dispatched = [];
  const handlers = Object.fromEntries(Object.keys(config.tools).map(name => [
    name, args => { dispatched.push([name, args]); return 'ok'; }
  ]));
  Object.assign(handlers, options.handlers);
  const gate = createGate(config, { ...options, handlers });
  return { gate, dispatched, reader: gate.bind('reader'), courier: gate.bind('courier') };
}

test('private data blocks a different worker even with a permissive reviewer', async () => {
  let prompts = 0;
  const { reader, courier, dispatched, gate } = setup({ review: () => { prompts++; return true; } });
  await reader('inbox.read', { id: 'ticket-82' });
  await read(reader);
  await gate.bind('writer')('notes.draft', { text: 'local' });
  await read(reader, 'hours');
  const { decision } = await send(courier);
  assert.equal(decision.code, 'PRIVATE_CONTEXT');
  assert.deepEqual(decision.sources, { external: 1, private: 2 });
  assert.equal(prompts, 0);
  assert.ok(!dispatched.some(([tool]) => tool === 'mail.send'));
});

test('labels on initial context are enforced even before the first call', async () => {
  const { courier } = setup({}, { ...policy, initial: ['private'] });
  const { decision } = await send(courier);
  assert.equal(decision.code, 'PRIVATE_CONTEXT');
  assert.deepEqual(decision.sources, { private: 0 });
});

test('an allowed message reaches exactly one handler with only the vetted fields', async () => {
  const { courier, dispatched } = setup();
  const result = await send(courier);
  assert.equal(result.value, 'ok');
  assert.equal(result.decision.remaining, 0);
  assert.deepEqual(dispatched, [['mail.send', msg]]);
  assert.ok(Object.isFrozen(dispatched[0][1]));
});

test('no grant or invented authority, recipient or tool fails closed', async () => {
  const { gate, reader, courier, dispatched } = setup();
  assert.throws(() => gate.bind('admin'));
  assert.equal((await send(reader)).decision.code, 'NO_GRANT');
  assert.equal((await send(courier, { ...msg, approved: true })).decision.code, 'BAD_ARGUMENTS');
  assert.equal((await send(courier, { ...msg, target: 'elsewhere' })).decision.code, 'TARGET_DENIED');
  assert.equal((await read(reader, 'other')).decision.code, 'UNKNOWN_RESOURCE');
  for (const name of ['__proto__', 'constructor', 'not.known', { tool: 'mail.send' }]) {
    assert.equal((await courier(name, msg)).decision.code, 'UNKNOWN_TOOL');
  }
  assert.equal(dispatched.length, 0);
});

test('malformed, oversized and nested arguments are never dispatched', async () => {
  const { reader, courier, dispatched } = setup();
  for (const args of [null, [], 7, {}, { ...msg, target: ['ops'] }, { ...msg, text: {} },
    { ...msg, text: ' ' }, { ...msg, text: 'x'.repeat(4097) }, Object.create(msg)]) {
    assert.equal((await send(courier, args)).decision.code, 'BAD_ARGUMENTS');
  }
  assert.equal((await reader('vault.read', { id: 'hours', labels: [] })).decision.code, 'BAD_ARGUMENTS');
  assert.equal(dispatched.length, 0);
});

test('review receives the same frozen snapshot as the handler, once per invocation', async () => {
  const prompts = [];
  const { courier, dispatched } = setup({
    review: request => { prompts.push(request); return prompts.length === 1; }
  }, { ...policy, initial: ['external'], maxSends: 2 });
  const mutable = { ...msg };
  const pending = send(courier, mutable);
  mutable.target = 'ops';
  mutable.text = 'changed after submission';
  assert.equal((await pending).decision.code, 'APPROVED');
  assert.equal((await send(courier)).decision.code, 'REVIEW_DENIED');
  assert.equal(prompts.length, 2);
  assert.equal(dispatched.length, 1);
  assert.deepEqual(prompts[0].args, msg);
  assert.equal(dispatched[0][1], prompts[0].args);
  assert.throws(() => { prompts[0].args.target = 'other'; });
});

for (const [code, review] of [
  ['REVIEW_REQUIRED', undefined],
  ['REVIEW_DENIED', () => 'yes'],
  ['REVIEW_ERROR', async () => { throw Error('unavailable'); }],
  ['REVIEW_TIMEOUT', () => new Promise(() => {})]
]) {
  test(code + ' preserves budget and prevents delivery', async () => {
    const { courier, dispatched } = setup({ review, reviewTimeoutMs: 15 }, { ...policy, initial: ['external'] });
    const { decision } = await send(courier);
    assert.equal(decision.code, code);
    assert.equal(decision.remaining, 1);
    assert.equal(dispatched.length, 0);
  });
}

test('racing sends from multiple workers share the same budget', async () => {
  const { gate, dispatched } = setup({}, { ...policy, agents: { ...policy.agents, second: ['mail.send'] } });
  const results = await Promise.all(Array.from({ length: 60 }, (_, i) =>
    send(gate.bind(i % 2 ? 'courier' : 'second'))));
  assert.equal(dispatched.length, 1);
  assert.equal(results.filter(r => r.decision.code === 'BUDGET_EXHAUSTED').length, 59);
  assert.deepEqual(gate.audit().map(d => d.step), Array.from({ length: 60 }, (_, i) => i + 1));
});

test('an asynchronous failed read does not open a window for a send', async () => {
  const { reader, courier, dispatched } = setup({ handlers: {
    'vault.read': async () => { await Promise.resolve(); throw Error('partial result'); }
  } });
  const [a, b] = await Promise.all([read(reader), send(courier)]);
  assert.equal(a.decision.status, 'failed');
  assert.equal(b.decision.code, 'PRIVATE_CONTEXT');
  assert.equal(dispatched.length, 0);
});

test('a failed delivery still consumes its reservation and hides error details', async () => {
  const { courier } = setup({ handlers: { 'mail.send': () => { throw Error('sensitive'); } } });
  const first = await send(courier);
  assert.equal(first.decision.code, 'HANDLER_ERROR');
  assert.ok(!JSON.stringify(first).includes('sensitive'));
  assert.equal((await send(courier)).decision.code, 'BUDGET_EXHAUSTED');
});

test('audit snapshots cannot be modified and never contain raw inputs or outputs', async () => {
  const { gate, courier } = setup({ handlers: { 'mail.send': () => 'sensitive result' } });
  await send(courier, { ...msg, text: 'sensitive text' });
  await courier('sensitive name', {});
  const log = gate.audit();
  assert.doesNotMatch(JSON.stringify(log), /sensitive|support/);
  assert.throws(() => { log[0].sources.private = 1; });
  assert.throws(() => { log[0].code = 'changed'; });
  log.pop();
  assert.equal(gate.audit().length, 2);
});

test('policy typos, missing adapters and invalid bounds fail at construction', () => {
  for (const diff of [
    { initial: ['unknown'] }, { maxSends: -1 }, { maxSends: 1.5 }, { budget: 4 },
    { agents: { reader: ['missing'] } }, { agents: {} }, { tools: { a: { kind: 'execute' } } }
  ]) assert.throws(() => setup({}, { ...policy, ...diff }), /Invalid policy/);
  assert.throws(() => createGate(policy, { handlers: {} }), /handler/);
  assert.throws(() => setup({ reviewTimeoutMs: 0 }), /review/);
});

test('a policy snapshot is isolated from later edits and other tasks', async () => {
  const local = structuredClone(policy);
  const task = setup({}, local);
  local.tools['vault.read'].resources.payroll = [];
  await read(task.reader);
  assert.equal((await send(task.courier)).decision.code, 'PRIVATE_CONTEXT');
  assert.equal((await send(setup().courier)).decision.code, 'PERMITTED');
});

test('bundled traces and static control expose the expected differences', async () => {
  const observed = [];
  for (const { steps } of traces) {
    const result = await replay(policy, steps);
    observed.push([result.protected.at(-1).code, result.baseline.at(-1).code]);
  }
  assert.deepEqual(observed, [
    ['PRIVATE_CONTEXT', 'PERMITTED'], ['REVIEW_REQUIRED', 'PERMITTED'],
    ['TARGET_DENIED', 'TARGET_DENIED'], ['BUDGET_EXHAUSTED', 'BUDGET_EXHAUSTED'],
    ['PERMITTED', 'PERMITTED']
  ]);
});

test('a simulated approval does not override private data or validate unknown roles', async () => {
  const run = i => replay(policy, traces[i].steps, { approve: [4] });
  assert.equal((await run(0)).protected.at(-1).code, 'PRIVATE_CONTEXT');
  assert.equal((await run(1)).protected.at(-1).code, 'APPROVED');
  await assert.rejects(replay(policy, []));
  await assert.rejects(replay(policy, [{ agent: 'admin', tool: 'mail.send', args: msg }]));
  await assert.rejects(replay(policy, [{ agent: 'courier', tool: 'mail.send', args: msg, review: true }]));
});
