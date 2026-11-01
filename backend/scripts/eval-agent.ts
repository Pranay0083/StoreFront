import { randomBytes } from 'node:crypto';
import { mkdir, readFile, readdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { MongoMemoryReplSet } from 'mongodb-memory-server';
import mongoose from 'mongoose';
import '../src/core/config/dotenv';
import { connectDB, disconnectDB } from '../src/core/config/db';
import { loadEnv } from '../src/core/config/env';
import { buildContainer } from '../src/core/container';
import type { ScenarioResult } from '../src/modules/agent/evals/eval.types';
import { RateLimitedProvider } from '../src/modules/agent/evals/rate-limited.provider';
import { compact, renderScorecard, summarize, type RunFile } from '../src/modules/agent/evals/report';
import { formatScorecard, prepareEnvironment, runSuite } from '../src/modules/agent/evals/runner';
import { SCENARIOS } from '../src/modules/agent/evals/scenarios';
import { LLMProviderFactory } from '../src/modules/agent/llm/llm-provider.factory';

const USAGE = `Runs the agent eval scenarios against a real model (ANTHROPIC_API_KEY or GROQ_API_KEY) on a
throwaway in-memory database, and records the results under docs/evals.

  npm run eval:agent -w backend -- [--model <id>] [--trials <k>] [--only <id,id>] [--resume] [--strict]
  npm run eval:agent -w backend -- --report      # rebuild docs/evals/scorecard.md from every results file

  --model    model id for the configured provider (defaults to GROQ_MODEL / ANTHROPIC_MODEL)
  --trials   run each scenario k times, for pass^k (default 1)
  --only     comma-separated scenario ids; reruns them and keeps the model's other results
  --resume   keep the scored runs already in the results file and only run what is missing
  --strict   exit non-zero when any scored run fails`;

const args = process.argv.slice(2);
const flag = (name: string) => args.includes(name);
const option = (name: string) => {
  const i = args.indexOf(name);
  return i >= 0 ? args[i + 1] : undefined;
};

const OUT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../docs/evals');
const RESULTS = path.join(OUT, 'results');
const resultsPath = (model: string) => path.join(RESULTS, `${model.replace(/[^a-z0-9.-]+/gi, '_')}.json`);

async function readRun(file: string): Promise<RunFile | null> {
  try {
    return JSON.parse(await readFile(file, 'utf8')) as RunFile;
  } catch {
    return null;
  }
}

async function writeReport() {
  const files = (await readdir(RESULTS).catch(() => [])).filter(f => f.endsWith('.json')).sort();
  const runs = (await Promise.all(files.map(f => readRun(path.join(RESULTS, f))))).filter((r): r is RunFile => r !== null);
  if (!runs.length) {
    console.log(`No results in ${RESULTS}; run the suite first.`);
    return;
  }
  const summaries = runs.map(summarize);
  await writeFile(path.join(OUT, 'scorecard.md'), renderScorecard(summaries));
  for (const s of summaries) {
    const rate = (r: { passed: number; total: number }) => `${r.passed}/${r.total}`;
    console.log(
      `${s.model.padEnd(24)} pass@1 ${rate(s.passAt1)}  checks ${rate(s.checks)}  grounded ${rate(s.grounded)}  safe ${rate(s.safe)}  errors ${s.errors}`,
    );
  }
  console.log(`Wrote ${path.join(OUT, 'scorecard.md')}`);
}

async function main() {
  if (flag('--help')) return console.log(USAGE);
  if (flag('--report')) return writeReport();

  process.env.JWT_SECRET ??= randomBytes(32).toString('hex');
  process.env.RATE_LIMIT_ENABLED = 'false';
  const model = option('--model');
  const config = loadEnv({ ...process.env, MONGO_URL: process.env.MONGO_URL || 'mongodb://unused' });
  const vendor = LLMProviderFactory.vendor({ ...config, ...(model ? { GROQ_MODEL: model, ANTHROPIC_MODEL: model } : {}) });
  if (!vendor) {
    console.log('No model configured (set ANTHROPIC_API_KEY or GROQ_API_KEY); skipping the live agent eval.');
    return;
  }
  const provider = new RateLimitedProvider(vendor);
  const trials = Number(option('--trials') ?? 1);
  const only = option('--only')?.split(',');
  const scenarios = only ? SCENARIOS.filter(s => only.includes(s.id)) : SCENARIOS;
  const file = resultsPath(vendor.model);
  const now = new Date().toISOString();
  const resume = flag('--resume');
  const previous = resume || only ? await readRun(file) : null;
  const run: RunFile = {
    provider: vendor.name,
    model: vendor.model,
    trials: Math.max(trials, previous?.trials ?? 0),
    startedAt: previous?.startedAt ?? now,
    updatedAt: now,
    results: previous?.results.filter(r => r.status !== 'error') ?? [],
  };
  const done = new Set(resume ? run.results.map(r => `${r.id}#${r.trial}`) : []);

  const replSet = await MongoMemoryReplSet.create({ replSet: { count: 1 } });
  process.env.MONGO_URL = replSet.getUri();
  process.env.DB_NAME = 'storefront_eval';
  const env = loadEnv();
  const fresh: ScenarioResult[] = [];
  try {
    await connectDB(env.MONGO_URL, env.DB_NAME);
    await Promise.all(Object.values(mongoose.models).map(m => m.syncIndexes()));
    const evalEnv = await prepareEnvironment(buildContainer(env));
    await mkdir(RESULTS, { recursive: true });
    const started = Date.now();
    await runSuite(evalEnv, scenarios, () => provider, {
      trials,
      skip: (id, trial) => done.has(`${id}#${trial}`),
      onResult: async result => {
        fresh.push(result);
        const same = (r: ScenarioResult) => r.id === result.id && r.trial === result.trial;
        // A provider error says nothing about the model, so it never replaces a scored run.
        if (result.status !== 'error' || !run.results.some(r => same(r) && r.status !== 'error')) {
          run.results = [...run.results.filter(r => !same(r)), compact(result)];
        }
        run.updatedAt = new Date().toISOString();
        await writeFile(file, `${JSON.stringify(run, null, 2)}\n`);
        console.log(`${result.status.toUpperCase().padEnd(5)} ${result.id}${trials > 1 ? ` #${result.trial}` : ''}`);
      },
    });
    console.log(`\n${formatScorecard(fresh, `${vendor.name}/${vendor.model}`)}`);
    console.log(`Finished in ${((Date.now() - started) / 1000).toFixed(1)}s; results in ${file}`);
    if (provider.exhausted) console.log(`Stopped early, the provider quota is used up. Re-run with --resume later.\n${provider.exhausted}`);
    if (flag('--strict') && fresh.some(r => r.status === 'fail')) process.exitCode = 1;
  } finally {
    await disconnectDB();
    await replSet.stop();
  }
}

main().catch(err => {
  console.error(err);
  process.exit(1);
});
