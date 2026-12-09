/** Run with: pnpm test:agent */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { billedCost, matchBilling, priceCall, tokensOf } from './prices.ts';

const intro = { input: 2, output: 10, cacheRead: 0.1, cacheWrite: 0 };
const doubled = { input: 4, output: 20, cacheRead: 0.2, cacheWrite: 0 };
const cold = { input: 2500, output: 12, cacheRead: 0, cacheWrite: 0 };
const warm = { input: 52, output: 12, cacheRead: 2448, cacheWrite: 0 };

test('the bill picks the rate it was charged at', () => {
  const calls = [cold, warm].map((tokens) => ({ tokens, billed: priceCall(tokens, doubled) }));
  const { matching, exercised } = matchBilling(calls, { ours: intro, catalog: doubled });
  assert.deepEqual(matching, ['catalog']);
  assert.deepEqual(exercised, ['input', 'output', 'cacheRead']);
});

test('rates that only differ on a kind no call used both match', () => {
  const cacheOnly = { ...intro, cacheRead: 0.3 };
  const calls = [cold, cold].map((tokens) => ({ tokens, billed: priceCall(tokens, intro) }));
  const { matching, exercised } = matchBilling(calls, { ours: intro, catalog: cacheOnly });
  assert.deepEqual(matching, ['ours', 'catalog']);
  assert.equal(exercised.includes('cacheRead'), false);
});

test('a bill at neither rate matches nothing', () => {
  const calls = [{ tokens: cold, billed: priceCall(cold, intro) * 1.5 }];
  assert.deepEqual(matchBilling(calls, { ours: intro, catalog: doubled }).matching, []);
  assert.deepEqual(matchBilling([], { ours: intro }).matching, []);
});

test('rounding in the reported cost still matches', () => {
  const billed = Number(priceCall(cold, intro).toFixed(6));
  assert.deepEqual(matchBilling([{ tokens: cold, billed }], { ours: intro, catalog: doubled }).matching, ['ours']);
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
