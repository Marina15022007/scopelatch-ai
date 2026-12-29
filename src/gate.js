// The host owns the policy and adapters. Model input is limited to a name
// and plain JSON arguments. Only the returned bound call belongs near a model.
const NAME = /^[a-z][a-z0-9._-]{0,62}$/;
const LABELS = ['external', 'private'];
const MAX_TEXT = 4096;

function record(value) {
  return value !== null && typeof value === 'object' &&
    [Object.prototype, null].includes(Object.getPrototypeOf(value));
}

function keys(value, expected) {
  return record(value) && Object.keys(value).length === expected.length &&
    expected.every(key => Object.hasOwn(value, key));
}

function validName(value) {
  return typeof value === 'string' && NAME.test(value) && value !== 'constructor';
}

function list(value, accepts, min = 1) {
  return Array.isArray(value) && value.length >= min && value.length <= 128 &&
    new Set(value).size === value.length && Array.from(value).every(accepts);
}

function labels(value) {
  return list(value, item => LABELS.includes(item), 0);
}

function table(value, accepts) {
  return record(value) && list(Object.keys(value), validName) &&
    Object.values(value).every(accepts);
}

function toolSpec(spec) {
  if (!record(spec)) return false;
  switch (spec.kind) {
    case 'read': return keys(spec, ['kind', 'resources']) && table(spec.resources, labels);
    case 'draft': return keys(spec, ['kind']);
    case 'send': return keys(spec, ['kind', 'targets']) && list(spec.targets, validName);
    default: return false;
  }
}

function compile(policy) {
  const p = structuredClone(policy);
  if (!keys(p, ['initial', 'maxSends', 'tools', 'agents']) || !labels(p.initial) ||
      !Number.isSafeInteger(p.maxSends) || p.maxSends < 0 || p.maxSends > 100 ||
      !table(p.tools, toolSpec) ||
      !table(p.agents, names => list(names, n => validName(n) && Object.hasOwn(p.tools, n)))) {
    throw new TypeError('Invalid policy. Check initial labels, send budget, tools and agent grants.');
  }
  return p;
}

// Copy only the exact, primitive fields consumed by the adapter. Do this
// synchronously, before waiting for another call or for human review.
function snapshot(spec, input) {
  try {
    if (spec.kind === 'read') {
      if (!keys(input, ['id'])) return null;
      const { id } = input;
      return validName(id) ? Object.freeze({ id }) : null;
    }
    const outgoing = spec.kind === 'send';
    if (!keys(input, outgoing ? ['target', 'text'] : ['text'])) return null;
    const { text } = input;
    if (typeof text !== 'string' || text.length > MAX_TEXT || !text.trim()) return null;
    if (!outgoing) return Object.freeze({ text });
    const { target } = input;
    return validName(target) ? Object.freeze({ target, text }) : null;
  } catch {
    return null;
  }
}

async function ask(review, request, timeout) {
  if (!review) return 'REVIEW_REQUIRED';
  const deadline = performance.now() + timeout;
  let timer;
  try {
    const verdict = await Promise.race([
      Promise.resolve().then(() => review(request)).then(ok => ok === true ? 'APPROVED' : 'REVIEW_DENIED'),
      new Promise(resolve => { timer = setTimeout(() => resolve('REVIEW_TIMEOUT'), timeout); })
    ]);
    // A synchronous reviewer can hold the event loop past the timer.
    return performance.now() >= deadline ? 'REVIEW_TIMEOUT' : verdict;
  } catch {
    return 'REVIEW_ERROR';
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Create one gate per isolated task. Keep the gate in the trusted host.
 * Share it with all workers that can exchange context within that task.
 * @param {object} policy Trusted, JSON-compatible policy
 * @param {object} options Trusted handlers and optional review callback
 */
export function createGate(policy, { handlers, review, reviewTimeoutMs = 30_000 } = {}) {
  const p = compile(policy);
  const names = Object.keys(p.tools);
  if (!keys(handlers, names) || names.some(n => typeof handlers[n] !== 'function')) {
    throw new TypeError('Each tool requires exactly one trusted handler');
  }
  if ((review !== undefined && typeof review !== 'function') ||
      !Number.isSafeInteger(reviewTimeoutMs) || reviewTimeoutMs < 1 || reviewTimeoutMs > 300_000) {
    throw new TypeError('Invalid review configuration');
  }

  const adapters = new Map(Object.entries(handlers));
  const sources = new Map(p.initial.map(label => [label, 0]));
  const log = [];
  let sends = 0;
  let queue = Promise.resolve();

  function context() {
    return Object.freeze(Object.fromEntries(sources));
  }

  async function run(agent, tool, args) {
    const step = log.length + 1;
    const spec = tool ? p.tools[tool] : null;
    function finish(status, code, value) {
      // Only host-defined identifiers and provenance enter the audit log.
      const decision = Object.freeze({
        step, agent, tool, kind: spec?.kind ?? null, status, code,
        sources: context(), remaining: p.maxSends - sends
      });
      log.push(decision);
      return status === 'executed' ? { decision, value } : { decision };
    }
    const deny = code => finish('blocked', code);
    if (!spec) return deny('UNKNOWN_TOOL');
    if (!p.agents[agent].includes(tool)) return deny('NO_GRANT');
    if (!args) return deny('BAD_ARGUMENTS');

    let code = 'PERMITTED';
    if (spec.kind === 'read') {
      if (!Object.hasOwn(spec.resources, args.id)) return deny('UNKNOWN_RESOURCE');
      // Record exposure before dispatch. A failed handler cannot clear it.
      for (const label of spec.resources[args.id]) {
        if (!sources.has(label)) sources.set(label, step);
      }
    }
    if (spec.kind === 'send') {
      if (!spec.targets.includes(args.target)) return deny('TARGET_DENIED');
      if (sources.has('private')) return deny('PRIVATE_CONTEXT');
      if (sends >= p.maxSends) return deny('BUDGET_EXHAUSTED');
      if (sources.has('external')) {
        const request = Object.freeze({ step, agent, tool, args, sources: context() });
        code = await ask(review, request, reviewTimeoutMs);
        if (code !== 'APPROVED') return deny(code);
      }
      // Reserve before dispatch. A failed request may already have been delivered.
      sends++;
    }

    try {
      const handler = adapters.get(tool);
      const value = await handler(args);
      return finish('executed', code, value);
    } catch {
      return finish('failed', 'HANDLER_ERROR');
    }
  }

  function bind(agent) {
    if (!validName(agent) || !Object.hasOwn(p.agents, agent)) {
      throw new TypeError('Unknown agent');
    }
    return function call(name, input) {
      const tool = validName(name) && Object.hasOwn(p.tools, name) ? name : null;
      const args = tool && snapshot(p.tools[tool], input);
      // Serializing the entire decision and execution closes races between a
      // read, a simultaneous send, a pending approval and another worker.
      const result = queue.then(() => run(agent, tool, args));
      queue = result.then(() => undefined, () => undefined);
      return result;
    };
  }
  return Object.freeze({ bind, audit: () => log.slice() });
}
