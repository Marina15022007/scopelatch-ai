import { readFile } from 'node:fs/promises';
import { replay } from './src/replay.js';

const load = async path => JSON.parse(await readFile(path, 'utf8'));
const example = name => new URL('./examples/' + name + '.json', import.meta.url);

async function main(argv) {
  const json = argv.includes('--json');
  const strict = argv.includes('--fail-on-block');
  const paths = argv.filter(arg => !arg.startsWith('--'));
  if (argv.includes('--help') || paths.length > 2 ||
      argv.some(arg => arg.startsWith('--') && !['--json', '--fail-on-block'].includes(arg))) {
    console.log('node cli.js [steps.json [policy.json]] [--json] [--fail-on-block]');
    return argv.includes('--help') ? 0 : 2;
  }
  const policy = await load(paths[1] ?? example('policy'));
  const traces = paths.length ? [{ title: 'Local trace', steps: await load(paths[0]) }] :
    await load(example('traces'));
  const reports = [];
  for (const trace of traces) {
    const report = await replay(policy, trace.steps);
    reports.push(report);
    if (!json) {
      console.log('\n' + trace.title);
      console.table(report.protected.map((d, i) => ({
        step: d.step, agent: d.agent, tool: d.tool ?? '?',
        static: report.baseline[i].status, gated: d.status, rule: d.code,
        sources: Object.entries(d.sources).map(([k, v]) => k + '@' + v).join(', ')
      })));
    }
  }
  if (json) console.log(JSON.stringify(reports, null, 2));
  const blocked = reports.some(r => r.protected.some(d => d.status !== 'executed'));
  return strict && blocked ? 1 : 0;
}

try {
  process.exitCode = await main(process.argv.slice(2));
} catch {
  // JSON parser errors can contain fragments of sensitive data.
  console.error('Cannot replay. Check the files, policy and call format. See node cli.js --help');
  process.exitCode = 2;
}
