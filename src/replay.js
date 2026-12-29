import { createGate } from './gate.js';

// The replay surface is deliberately disconnected from real adapters.
// Its optional approvals apply only to this simulation, never to a live gate.
export async function replay(policy, steps, { approve = [] } = {}) {
  if (!Array.isArray(steps) || steps.length < 1 || steps.length > 100) {
    throw new TypeError('Expected 1–100 calls');
  }
  if (!Array.isArray(approve) || !approve.every(n => Number.isInteger(n) && n > 0 && n <= steps.length)) {
    throw new TypeError('Invalid simulated approvals');
  }
  const handlers = Object.fromEntries(Object.keys(policy.tools).map(name => [name, () => undefined]));
  const review = approve.length ? ({ step }) => approve.includes(step) : undefined;
  const gate = createGate(policy, { handlers, review });

  // Control run: preserve grants, targets, schemas and budget. Remove only
  // source labels. Recompute the full sequence including budget consumption.
  const control = structuredClone(policy);
  control.initial = [];
  for (const spec of Object.values(control.tools)) {
    if (spec.kind === 'read') {
      for (const id of Object.keys(spec.resources)) spec.resources[id] = [];
    }
  }
  const baseline = createGate(control, { handlers });
  for (const step of steps) {
    if (!step || Object.keys(step).length !== 3 ||
        !['agent', 'tool', 'args'].every(k => Object.hasOwn(step, k)) ||
        typeof step.tool !== 'string') throw new TypeError('Expected agent, tool and args');
    await gate.bind(step.agent)(step.tool, step.args);
    await baseline.bind(step.agent)(step.tool, step.args);
  }
  return { protected: gate.audit(), baseline: baseline.audit() };
}
