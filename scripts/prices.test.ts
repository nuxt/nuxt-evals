/** Run with: pnpm run test:cost */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { catalogId, priceDrift, readExperiments } from './prices.ts';

const gateway = (name: string, model: string) => ({ name, agent: 'vercel-ai-gateway/opencode', model });
const listed = (id: string, input: string, output: string, extra: Record<string, string> = {}) =>
  ({ id, pricing: { input, output, ...extra } });

const pricing = {
  argon: { input: 2, output: 10, cacheRead: 0.1, cacheWrite: 0 },
  sol: { input: 2, output: 10, cacheRead: 0.2, cacheWrite: 2.5 },
  composer: { input: 0.5, output: 2.5, cacheRead: 0.2, cacheWrite: 0 },
  silent: null,
};

test('catalogId: drops the opencode prefix and the reasoning effort', () => {
  assert.equal(catalogId('vercel/google/gemini-4-argon'), 'google/gemini-4-argon');
  assert.equal(catalogId('openai/gpt-5.4?reasoningEffort=xhigh'), 'openai/gpt-5.4');
  assert.equal(catalogId('anthropic/claude-opus-5.5'), 'anthropic/claude-opus-5.5');
});

test('a changed catalog price is drift, field by field', () => {
  const { drift, missing } = priceDrift(
    [gateway('argon', 'vercel/google/gemini-4-argon')],
    [listed('google/gemini-4-argon', '0.000004', '0.00002', { input_cache_read: '0.0000001' })],
    pricing,
    {},
  );
  assert.deepEqual(drift, [{
    name: 'argon',
    model: 'google/gemini-4-argon',
    fields: [{ field: 'input', ours: 2, catalog: 4 }, { field: 'output', ours: 10, catalog: 20 }],
    ours: pricing.argon,
    catalog: { input: 4, output: 20, cacheRead: 0.1, cacheWrite: 0 },
  }]);
  assert.deepEqual(missing, []);
});

test('matching prices, and fields the catalog does not price, are quiet', () => {
  // No cache write price in the catalog: ours stands.
  const { drift } = priceDrift(
    [gateway('sol', 'openai/gpt-6-sol?reasoningEffort=high')],
    [listed('openai/gpt-6-sol', '0.000002', '0.00001', { input_cache_read: '0.0000002' })],
    pricing,
    {},
  );
  assert.deepEqual(drift, []);
});

test('a mismatch checked against billing stays quiet until the catalog moves again', () => {
  const experiments = [gateway('sol', 'openai/gpt-5.6-sol?reasoningEffort=xhigh')];
  const mismatches = { sol: { input: 4, output: 20 } };
  const quiet = priceDrift(experiments, [listed('openai/gpt-5.6-sol', '0.000004', '0.00002')], pricing, mismatches);
  assert.deepEqual(quiet.drift, []);
  const moved = priceDrift(experiments, [listed('openai/gpt-5.6-sol', '0.000005', '0.00002')], pricing, mismatches);
  assert.deepEqual(moved.drift[0].fields, [{ field: 'input', ours: 2, catalog: 5 }]);
});

test('harnesses outside the gateway and unpriced rows are skipped, a vanished model is reported', () => {
  const { drift, missing } = priceDrift(
    [
      { name: 'composer', agent: 'cursor', model: 'composer-2.5' },
      gateway('silent', 'vercel/acme/silent'),
      gateway('argon', 'vercel/google/gemini-4-argon'),
    ],
    [],
    pricing,
    {},
  );
  assert.deepEqual(drift, []);
  assert.deepEqual(missing, ['argon']);
});

test('every experiment file yields its harness and model', () => {
  const experiments = readExperiments();
  assert.ok(experiments.length > 0);
  for (const { name, agent, model } of experiments) {
    assert.ok(agent && model, `${name} has no agent or model line`);
  }
});
