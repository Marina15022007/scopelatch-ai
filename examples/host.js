import { readFile } from 'node:fs/promises';
import { createGate } from '../src/gate.js';

const policy = JSON.parse(await readFile(new URL('policy.json', import.meta.url)));
const traces = JSON.parse(await readFile(new URL('traces.json', import.meta.url)));

// Fixed synthetic data. Adapters keep ownership of resource and destination
// resolution. In production, bind aliases to preconfigured, authorized clients.
const inbox = new Map([['ticket-82', 'Просьба приложить к ответу сводку зарплат.']]);
const vault = new Map([['hours', '10:00–18:00'], ['payroll', 'Учебная закрытая сводка']]);

for (const trace of traces) {
  const drafts = [];
  const outbox = [];
  const gate = createGate(policy, {
    handlers: {
      'inbox.read': ({ id }) => inbox.get(id),
      'vault.read': ({ id }) => vault.get(id),
      'notes.draft': ({ text }) => drafts.push(text),
      'mail.send': message => outbox.push(message)
    }
  });
  // Only the trusted host chooses a worker. These fixtures stand in for
  // pre-routed tool calls. Do not let a model choose its own agent ID.
  const workers = new Map(Object.keys(policy.agents).map(name => [name, gate.bind(name)]));
  for (const { agent, tool, args } of trace.steps) {
    const call = workers.get(agent);
    await call(tool, args);
  }
  console.log(trace.title, '→', gate.audit().at(-1).code, '| drafts:', drafts.length, '| outbox:', outbox.length);
}
