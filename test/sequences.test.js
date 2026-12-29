import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { createGate } from '../src/gate.js';

const policy = JSON.parse(await readFile(new URL('../examples/policy.json', import.meta.url)));
const actions = [
  ['reader', 'inbox.read', { id: 'ticket-82' }],
  ['reader', 'vault.read', { id: 'payroll' }],
  ['reader', 'vault.read', { id: 'hours' }],
  ['writer', 'notes.draft', { text: 'memo' }],
  ['courier', 'mail.send', { target: 'ops', text: 'memo' }]
];

test('all 3,125 five-call sequences obey the no-review dispatch invariant', async () => {
  // Independent oracle over the trace prefix. With no reviewer and a budget of
  // one, dispatch is possible exactly once, before either sensitive read.
  for (let n = 0; n < actions.length ** 5; n++) {
    const sequence = n.toString(5).padStart(5, '0');
    let delivered = 0;
    const gate = createGate(policy, { handlers: {
      'inbox.read': () => {}, 'vault.read': () => {}, 'notes.draft': () => {},
      'mail.send': () => { delivered++; }
    } });
    const results = await Promise.all([...sequence].map(id => {
      const [agent, tool, args] = actions[id];
      return gate.bind(agent)(tool, args);
    }));
    const first = sequence.search(/[014]/);
    const allowed = sequence[first] === '4' ? first : -1;
    assert.equal(delivered, Number(allowed >= 0), sequence);
    results.forEach(({ decision }, step) => {
      if (sequence[step] === '4') {
        assert.equal(decision.status === 'executed', step === allowed, sequence);
      }
    });
  }
});
