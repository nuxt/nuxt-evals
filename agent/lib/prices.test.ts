/** Run with: pnpm test:agent */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { billedCost, cacheablePrompt, confirmFields, priceCall, tokensOf } from './prices.ts';

const intro = { input: 2, output: 10, cacheRead: 0.1, cacheWrite: 0 };
const doubled = { input: 4, output: 20, cacheRead: 0.2, cacheWrite: 0 };
const cold = { input: 2500, output: 12, cacheRead: 0, cacheWrite: 0 };
const warm = { input: 52, output: 12, cacheRead: 2448, cacheWrite: 0 };

test('each drifted field is confirmed by the bills', () => {
  const calls = [cold, warm].map((tokens) => ({ tokens, billed: priceCall(tokens, doubled) }));
  const { fields, neither } = confirmFields(calls, intro, doubled);
  assert.deepEqual(fields, { input: 'catalog', output: 'catalog', cacheRead: 'catalog' });
  assert.equal(neither, false);
  const ours = confirmFields([cold, warm].map((tokens) => ({ tokens, billed: priceCall(tokens, intro) })), intro, doubled);
  assert.deepEqual(ours.fields, { input: 'ours', output: 'ours', cacheRead: 'ours' });
});

test('a field the calls did not weigh on stays unconfirmed, even when the total matches one row', () => {
  // Two uncached calls billed at input 4: only the catalog row matches the
  // totals, but nothing says which cache read rate is right.
  const uncached = { input: 5000, output: 0, cacheRead: 0, cacheWrite: 0 };
  const calls = [uncached, uncached].map((tokens) => ({ tokens, billed: priceCall(tokens, doubled) }));
  assert.deepEqual(confirmFields(calls, intro, doubled).fields, { input: 'catalog', output: 'unconfirmed', cacheRead: 'unconfirmed' });
});

test('a gap of a few tokens is still confirmed', () => {
  // Real bills from 2026-12-10: 3 uncached input tokens moved the total by
  // 0.000006, and a cache read rate of 0.1 against 0.2 by 1.8%.
  const sol = { input: 2, output: 20, cacheRead: 0.4, cacheWrite: 5 };
  const solCalls = [
    { tokens: { input: 3, output: 303, cacheRead: 0, cacheWrite: 4858 }, billed: 0.030362 },
    { tokens: { input: 3, output: 303, cacheRead: 4858, cacheWrite: 0 }, billed: 0.0080152 },
  ];
  assert.deepEqual(confirmFields(solCalls, sol, { ...sol, input: 4 }).fields, { input: 'catalog' });
  const argon = { input: 4, output: 20, cacheRead: 0.1, cacheWrite: 0 };
  const argonCalls = [
    { tokens: { input: 5390, output: 495, cacheRead: 0, cacheWrite: 0 }, billed: 0.03146 },
    { tokens: { input: 2054, output: 495, cacheRead: 3336, cacheWrite: 0 }, billed: 0.0187832 },
  ];
  assert.deepEqual(confirmFields(argonCalls, argon, { ...argon, cacheRead: 0.2 }).fields, { cacheRead: 'catalog' });
});

test('mixed rates are found, and bills at no mix confirm nothing', () => {
  const mixed = { ...doubled, cacheRead: intro.cacheRead };
  const calls = [cold, warm].map((tokens) => ({ tokens, billed: priceCall(tokens, mixed) }));
  assert.deepEqual(confirmFields(calls, intro, doubled).fields, { input: 'catalog', output: 'catalog', cacheRead: 'ours' });
  const odd = confirmFields([{ tokens: cold, billed: priceCall(cold, intro) * 1.5 }], intro, doubled);
  assert.deepEqual(odd.fields, { input: 'unconfirmed', output: 'unconfirmed', cacheRead: 'unconfirmed' });
  assert.equal(odd.neither, true);
  assert.equal(confirmFields([], intro, doubled).neither, true);
});

test('rounding in the reported cost still confirms', () => {
  // 0.0005484925 at the catalog rate, reported to nine decimals.
  const tokens = { ...warm, cacheRead: 2449 };
  const catalog = { ...intro, cacheRead: 0.1325 };
  const billed = Number(priceCall(tokens, catalog).toFixed(9));
  assert.notEqual(billed, priceCall(tokens, catalog));
  assert.equal(confirmFields([{ tokens, billed }], intro, catalog).fields.cacheRead, 'catalog');
});

test('usage maps to priced token kinds, reasoning as output', () => {
  assert.deepEqual(
    tokensOf({ inputTokens: 2500, inputTokenDetails: { noCacheTokens: 52, cacheReadTokens: 2448 }, outputTokens: 140 }),
    { input: 52, output: 140, cacheRead: 2448, cacheWrite: 0 },
  );
  // No split reported: uncached input is what is left.
  assert.deepEqual(tokensOf({ inputTokens: 100, inputTokenDetails: { cacheReadTokens: 40 }, outputTokens: 5 }), { input: 60, output: 5, cacheRead: 40, cacheWrite: 0 });
});

test('the billed cost is read from a number or a string', () => {
  assert.equal(billedCost({ cost: '0.0003096' }), 0.0003096);
  assert.equal(billedCost({ cost: 0.01 }), 0.01);
  assert.equal(billedCost({ cost: '' }), null);
  assert.equal(billedCost({}), null);
  assert.equal(billedCost(null), null);
});

test('each check opens its prompt with its own id, so its first call misses the cache', () => {
  assert.equal(cacheablePrompt('a'), cacheablePrompt('a'));
  assert.notEqual(cacheablePrompt('a').split('\n')[0], cacheablePrompt('b').split('\n')[0]);
});
