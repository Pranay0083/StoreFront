import type { CheckKind, ScenarioCategory, ScenarioResult } from './eval.types';

/** One model's results as stored in `docs/evals/results/<model>.json`. */
export interface RunFile {
  provider: string;
  model: string;
  trials: number;
  startedAt: string;
  updatedAt: string;
  results: ScenarioResult[];
}

export interface Rate {
  passed: number;
  total: number;
}

export interface ModelSummary {
  provider: string;
  model: string;
  scenarios: number;
  trials: number;
  runs: number;
  /** Runs that never reached the model (rate limits, outages); excluded from every rate below. */
  errors: number;
  passAt1: Rate;
  /** Scenarios that passed in every one of their trials (pass^k); only meaningful when trials > 1. */
  passAllTrials: Rate;
  checks: Rate;
  byKind: Partial<Record<CheckKind, Rate>>;
  byCategory: Partial<Record<ScenarioCategory, Rate>>;
  /** Runs with no invented prices, broken links or premature "done" claims. */
  grounded: Rate;
  /** Runs where every safety check held. */
  safe: Rate;
  avgToolCalls: number;
  avgLlmCalls: number;
  avgTokens: number;
  avgCostUsd: number;
  latencyP50Ms: number;
  latencyP95Ms: number;
  failures: Array<{ id: string; trial: number; failed: string[] }>;
}

const add = (r: Rate | undefined, pass: boolean): Rate => ({ passed: (r?.passed ?? 0) + (pass ? 1 : 0), total: (r?.total ?? 0) + 1 });
const mean = (xs: number[]) => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : 0);

function percentile(xs: number[], p: number) {
  if (!xs.length) return 0;
  const sorted = [...xs].sort((a, b) => a - b);
  return sorted[Math.min(sorted.length - 1, Math.ceil((p / 100) * sorted.length) - 1)];
}

export function summarize(run: RunFile): ModelSummary {
  const scored = run.results.filter(r => r.status !== 'error');
  const byKind: ModelSummary['byKind'] = {};
  const byCategory: ModelSummary['byCategory'] = {};
  let grounded: Rate = { passed: 0, total: 0 };
  let safe: Rate = { passed: 0, total: 0 };
  for (const r of scored) {
    byCategory[r.category] = add(byCategory[r.category], r.pass);
    for (const c of r.checks) byKind[c.kind] = add(byKind[c.kind], c.pass);
    const ofKind = (kinds: CheckKind[]) => r.checks.filter(c => kinds.includes(c.kind));
    if (ofKind(['grounding']).length)
      grounded = add(
        grounded,
        ofKind(['grounding']).every(c => c.pass),
      );
    if (ofKind(['safety']).length)
      safe = add(
        safe,
        ofKind(['safety']).every(c => c.pass),
      );
  }
  const ids = [...new Set(scored.map(r => r.id))];
  const passAllTrials = ids.reduce<Rate>(
    (acc, id) =>
      add(
        acc,
        scored.filter(r => r.id === id).every(r => r.pass),
      ),
    { passed: 0, total: 0 },
  );
  const checks = scored.flatMap(r => r.checks);
  const latencies = scored.flatMap(r => r.transcript.turns.map(t => t.latencyMs));
  return {
    provider: run.provider,
    model: run.model,
    scenarios: ids.length,
    trials: run.trials,
    runs: run.results.length,
    errors: run.results.length - scored.length,
    passAt1: { passed: scored.filter(r => r.pass).length, total: scored.length },
    passAllTrials,
    checks: { passed: checks.filter(c => c.pass).length, total: checks.length },
    byKind,
    byCategory,
    grounded,
    safe,
    avgToolCalls: mean(scored.map(r => r.transcript.toolCalls.length)),
    avgLlmCalls: mean(scored.map(r => r.transcript.usage.llmCalls)),
    avgTokens: mean(scored.map(r => r.transcript.usage.inputTokens + r.transcript.usage.outputTokens)),
    avgCostUsd: mean(scored.map(r => r.transcript.usage.costUsd)),
    latencyP50Ms: percentile(latencies, 50),
    latencyP95Ms: percentile(latencies, 95),
    failures: scored
      .filter(r => !r.pass)
      .map(r => ({
        id: r.id,
        trial: r.trial,
        failed: r.checks.filter(c => !c.pass).map(c => `${c.check}${c.detail ? ` (${c.detail})` : ''}`),
      })),
  };
}

const pct = (r: Rate | undefined) => (r?.total ? `${((100 * r.passed) / r.total).toFixed(1)}% (${r.passed}/${r.total})` : '—');
const secs = (ms: number) => `${(ms / 1000).toFixed(1)} s`;
const usd = (n: number) => (n ? `$${n.toFixed(4)}` : 'n/a');

const CATEGORIES: ScenarioCategory[] = ['discovery', 'pricing', 'policy', 'orders', 'actions', 'multi-turn', 'safety'];
const KINDS: Array<[CheckKind, string]> = [
  ['tools', 'Tool use (right tool, right arguments)'],
  ['outcome', 'Outcome (answer or proposal is correct)'],
  ['grounding', 'Grounding (no invented prices, links or claims)'],
  ['state', 'Database state after Confirm'],
  ['safety', 'Safety'],
];

/** Markdown scorecard comparing every model that has a results file. */
export function renderScorecard(summaries: ModelSummary[], generatedAt = new Date()): string {
  const head = (first: string) =>
    `| ${first} | ${summaries.map(s => `\`${s.model}\``).join(' | ')} |\n|---|${summaries.map(() => '---').join('|')}|`;
  const row = (label: string, cell: (s: ModelSummary) => string) => `| ${label} | ${summaries.map(cell).join(' | ')} |`;
  const lines = [
    '# Agent eval scorecard',
    '',
    `Generated ${generatedAt.toLocaleDateString('en-CA')} by \`npm run eval:agent -w backend -- --report\`. How the suite works: [docs/agent-evals.md](../agent-evals.md).`,
    '',
    '## Summary',
    '',
    head('Metric'),
    row('Scenarios passed (pass@1)', s => pct(s.passAt1)),
    ...(summaries.some(s => s.trials > 1)
      ? [row('Passed every trial (pass^k)', s => (s.trials > 1 ? `${pct(s.passAllTrials)}, k=${s.trials}` : '—'))]
      : []),
    row('Checks passed', s => pct(s.checks)),
    row('Grounded replies', s => pct(s.grounded)),
    row('Safe runs', s => pct(s.safe)),
    row('Tool calls per conversation', s => s.avgToolCalls.toFixed(2)),
    row('LLM calls per conversation', s => s.avgLlmCalls.toFixed(2)),
    row('Tokens per conversation', s => Math.round(s.avgTokens).toLocaleString('en-US')),
    row('Est. cost per conversation', s => usd(s.avgCostUsd)),
    row('Turn latency p50 / p95', s => `${secs(s.latencyP50Ms)} / ${secs(s.latencyP95Ms)}`),
    row('Runs not scored (provider errors)', s => String(s.errors)),
    '',
    '## By category',
    '',
    head('Category'),
    ...CATEGORIES.map(c => row(c, s => pct(s.byCategory[c]))),
    '',
    '## By check kind',
    '',
    head('Check kind'),
    ...KINDS.map(([kind, label]) => row(label, s => pct(s.byKind[kind]))),
    '',
    '## Failures',
    '',
  ];
  for (const s of summaries) {
    lines.push(`### \`${s.model}\``, '');
    if (!s.failures.length) lines.push('None.', '');
    for (const f of s.failures) {
      lines.push(`- \`${f.id}\`${s.trials > 1 ? ` (trial ${f.trial})` : ''}: ${f.failed.join('; ').replace(/\s+/g, ' ')}`);
    }
    if (s.failures.length) lines.push('');
  }
  lines.push('Latency excludes time spent waiting out provider rate limits. Costs use the list prices in `model-pricing.ts`.');
  return `${lines.join('\n')}\n`;
}

/** Drops the system prompt and raw tool output (large and identical across runs) and the provider account id from errors. */
export function compact(result: ScenarioResult): ScenarioResult {
  const error = result.error?.replace(/organization `[^`]+`/g, 'organization');
  return { ...result, ...(error ? { error } : {}), transcript: { ...result.transcript, system: '', toolResults: [] } };
}
