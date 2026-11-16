import { describe, expect, it, vi } from 'vitest';
import type { LLMProvider, LLMResponse } from '../src/modules/agent/llm/llm.types';
import type { ScenarioResult } from './eval.types';
import { QuotaExhaustedError, RateLimitedProvider, retryAfterMs } from './rate-limited.provider';
import { renderScorecard, summarize, type RunFile } from './report';

const ok: LLMResponse = { content: 'hi', toolCalls: [], stopReason: 'end', usage: { inputTokens: 1, outputTokens: 1 }, model: 'm' };
const rateLimited = (message: string) => Object.assign(new Error(message), { status: 429 });

function flaky(errors: unknown[]): LLMProvider {
  return { name: 'fake', model: 'm', generate: vi.fn(async () => (errors.length ? Promise.reject(errors.shift()) : ok)) };
}

describe('retryAfterMs', () => {
  it('reads the wait from the retry-after header or the provider message', () => {
    expect(retryAfterMs(Object.assign(new Error(''), { status: 429, headers: { 'retry-after': '3' } }), 0)).toBe(3000);
    expect(retryAfterMs(rateLimited('Please try again in 9.2475s.'), 0)).toBeCloseTo(9247.5);
    expect(retryAfterMs(rateLimited('Please try again in 2m30.5s.'), 0)).toBe(150_500);
    expect(retryAfterMs(rateLimited('Please try again in 1h2m'), 0)).toBe(3_720_000);
  });

  it('backs off on 5xx and gives up on client errors', () => {
    expect(retryAfterMs({ status: 503 }, 2)).toBe(4000);
    expect(retryAfterMs({ status: 400 }, 0)).toBeNull();
  });
});

describe('RateLimitedProvider', () => {
  it('waits out rate limits and reports the time spent waiting', async () => {
    const sleep = vi.fn(async () => {});
    const provider = new RateLimitedProvider(flaky([rateLimited('try again in 2s'), { status: 503 }]), { sleep });
    await expect(provider.generate({ system: '', messages: [], tools: [], maxTokens: 10 })).resolves.toBe(ok);
    expect(sleep).toHaveBeenCalledTimes(2);
    expect(provider.overheadMs).toBeGreaterThanOrEqual(2000 + 1000);
  });

  it('stops instead of sitting through a daily quota reset', async () => {
    const provider = new RateLimitedProvider(flaky([rateLimited('tokens per day (TPD) ... try again in 3h10m')]), {
      sleep: async () => {},
    });
    await expect(provider.generate({ system: '', messages: [], tools: [], maxTokens: 10 })).rejects.toBeInstanceOf(QuotaExhaustedError);
    expect(provider.exhausted).toMatch(/TPD/);
  });

  it('does not retry errors that will not go away', async () => {
    const inner = flaky([{ status: 400, message: 'bad request' }]);
    await expect(new RateLimitedProvider(inner).generate({ system: '', messages: [], tools: [], maxTokens: 10 })).rejects.toMatchObject({
      status: 400,
    });
    expect(inner.generate).toHaveBeenCalledTimes(1);
  });
});

describe('summarize', () => {
  const result = (id: string, trial: number, pass: boolean, extra: Partial<ScenarioResult> = {}): ScenarioResult => ({
    id,
    category: 'pricing',
    description: id,
    trial,
    status: pass ? 'pass' : 'fail',
    pass,
    checks: [
      { check: 'right tool', kind: 'tools', pass: true },
      { check: 'no invented prices', kind: 'grounding', pass },
    ],
    transcript: {
      reply: '',
      system: '',
      userMessages: [],
      toolCalls: ['get_best_price'],
      calls: [],
      toolResults: [],
      actions: [],
      turns: [{ message: '', reply: '', toolCalls: [], actions: [], latencyMs: trial * 1000 }],
      initialState: { bag: [], orders: {} },
      stateBeforeConfirm: { bag: [], orders: {} },
      usage: { inputTokens: 900, outputTokens: 100, costUsd: 0.001, llmCalls: 2 },
    },
    ...extra,
  });

  it('scores pass@1 per run, pass^k per scenario, and leaves provider errors out', () => {
    const run: RunFile = {
      provider: 'groq',
      model: 'm',
      trials: 2,
      startedAt: '',
      updatedAt: '',
      results: [
        result('a', 1, true),
        result('a', 2, true),
        result('b', 1, true),
        result('b', 2, false),
        result('c', 1, false, { status: 'error', checks: [], error: 'quota: TPD' }),
      ],
    };
    const s = summarize(run);
    expect(s.passAt1).toEqual({ passed: 3, total: 4 });
    expect(s.passAllTrials).toEqual({ passed: 1, total: 2 });
    expect(s.grounded).toEqual({ passed: 3, total: 4 });
    expect(s.errors).toBe(1);
    expect(s.avgTokens).toBe(1000);
    expect(s.failures).toEqual([{ id: 'b', trial: 2, failed: ['no invented prices'] }]);
    expect(renderScorecard([s])).toContain('| Scenarios passed (pass@1) | 75.0% (3/4) |');
  });
});
