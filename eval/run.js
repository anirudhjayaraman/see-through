// Runs the baseline tasks on each model and writes the comparison table into the README.
//   npm run compare             finding claims (15 tasks per model)
//   npm run compare -- --web    also checking facts on the web (3 tasks per model, costs more)
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { parseArgs } from 'node:util';
import { MODELS, checkFacts, cost, findClaims } from '../src/claude.js';
import { mark } from '../src/schema.js';

const { values: args } = parseArgs({ options: {
  models: { type: 'string', default: Object.keys(MODELS).join(',') },
  web: { type: 'boolean', default: false },
  'at-once': { type: 'string', default: '4' }, // use 1 for a model on your own computer, or its times will be too high
  out: { type: 'string' }, // where to save every reply; implies no README change
} });
const here = (path) => new URL(path, import.meta.url);
if (existsSync(here('../.env'))) process.loadEnvFile(here('../.env'));
const { ANTHROPIC_API_KEY: apiKey, ANTHROPIC_BASE_URL: baseUrl } = process.env;
if (!apiKey) {
  console.error('Set ANTHROPIC_API_KEY in .env first (see .env.example).');
  process.exit(1);
}

const tasks = JSON.parse(readFileSync(here('tasks.json')));
const share = (claims) => claims.filter((c) => mark(c) === 'bs').length / claims.length;
const EXPECTED = {
  none: (claims) => claims.length === 0,
  zero: (claims) => claims.every((c) => mark(c) !== 'bs'), // claims are fine, as long as none is called BS
  few: (claims) => claims.length > 0 && share(claims) <= 1 / 3,
  some: (claims) => claims.length > 0 && share(claims) >= 0.2 && share(claims) <= 0.8,
  most: (claims) => claims.length > 0 && share(claims) >= 2 / 3,
};

const runs = [];
async function record(step, model, task, call, judge) {
  const run = { step, model, task: task.id };
  try {
    Object.assign(run, await call({ model, apiKey, ...(baseUrl && { baseUrl }) }));
    run.success = run.ok && judge(run.data);
  } catch (error) {
    Object.assign(run, { ok: false, success: false, error: error.message, attempts: [] });
  }
  runs.push(run);
  const got = run.error || (!run.ok ? run.attempts.at(-1).errors[0]
    : step === 'claims' ? run.data.claims.map((c) => c.kind).join(', ') || 'no claims'
      : run.data.checks.map((c) => c.result).join(', '));
  console.log(`${run.success ? 'pass' : 'FAIL'}  ${model}  ${task.id}: ${got}`);
}

const jobs = args.models.split(',').flatMap((model) => [
  ...tasks.claims.map((task) => () => {
    const page = { type: task.type, title: '', url: '', text: task.text, videos: task.videos };
    return record('claims', model, task, (options) => findClaims({ page, ...options }),
      ({ claims }) => EXPECTED[task.bs](claims) && (!task.kind || claims.some((c) => c.kind === task.kind)));
  }),
  ...(args.web ? tasks.facts : []).map((task) => () => {
    const claims = task.claims.map(({ quote }) => ({ quote, kind: 'fact' }));
    return record('facts', model, task, (options) => checkFacts({ page: { title: '', url: '' }, claims, ...options }),
      ({ checks }) => checks.every((c) => task.claims[c.claim - 1].expect.includes(c.result)));
  }),
]);
const worker = async () => { while (jobs.length) await jobs.shift()(); };
await Promise.all(Array.from({ length: Number(args['at-once']) }, worker));

const median = (list) => {
  const sorted = [...list].sort((a, b) => a - b);
  const mid = sorted.length / 2;
  return sorted.length ? (sorted[Math.floor(mid)] + sorted[Math.ceil(mid) - 1 + (sorted.length % 2)]) / 2 : NaN;
};
const NAMES = { claims: 'Finding claims', facts: 'Checking facts' };
const rows = [...new Set(runs.map((r) => `${r.step}|${r.model}`))].sort().map((key) => {
  const [step, model] = key.split('|');
  const mine = runs.filter((r) => r.step === step && r.model === model);
  const answered = mine.filter((r) => r.attempts.length);
  const count = (test) => `${mine.filter(test).length}/${mine.length}`;
  const seconds = (pick) => `${(median(answered.map(pick)) / 1000).toFixed(1)} s`;
  const total = cost(model, mine.flatMap((r) => r.attempts));
  return `| ${[
    NAMES[step], MODELS[model]?.name || model,
    count((r) => r.success),
    count((r) => r.attempts[0]?.isJson),
    count((r) => r.attempts[0]?.errors.length === 0),
    count((r) => r.ok),
    seconds((r) => r.attempts.reduce((sum, a) => sum + a.ms, 0)),
    total === null ? 'free' : `$${(total / mine.length).toFixed(4)}`,
  ].join(' | ')} |`;
});
const table = [
  '| Step | Model | Right answer | Valid JSON, first try | All checks, first try | All checks, after retry | Time (median) | Cost per page |',
  '|---|---|---|---|---|---|---|---|', ...rows,
].join('\n');
console.log(`\n${table}`);

writeFileSync(args.out || here('results.json'), JSON.stringify({ date: new Date().toISOString(), runs }, null, 2));
if (!args.out && runs.every((r) => !r.error)) {
  const readme = readFileSync(here('../README.md'), 'utf8');
  const date = new Date().toISOString().slice(0, 10);
  writeFileSync(here('../README.md'), readme.replace(/(<!-- comparison -->)[\s\S]*(<!-- \/comparison -->)/, () => `<!-- comparison -->\n${table}\n\nRun on ${date}, one run per task.\n<!-- /comparison -->`));
} else if (!args.out) {
  console.error('\nSome calls failed, so the README was left alone.');
  process.exitCode = 1;
}
