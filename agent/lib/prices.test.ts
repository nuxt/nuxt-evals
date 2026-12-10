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
  const uncached = { input: 5000, output: 1, cacheRead: 0, cacheWrite: 0 };
  const calls = [uncached, uncached].map((tokens) => ({ tokens, billed: priceCall(tokens, doubled) }));
  assert.deepEqual(confirmFields(calls, intro, doubled).fields, { input: 'catalog', output: 'unconfirmed', cacheRead: 'unconfirmed' });
});

test('a cache rate within the tolerance of the total stays unconfirmed', () => {
  // A cache hit too small to move the total past 2% either way.
  const tiny = { input: 2500, output: 12, cacheRead: 30, cacheWrite: 0 };
  const cacheOnly = { ...intro, cacheRead: 0.3 };
  const calls = [{ tokens: tiny, billed: priceCall(tiny, intro) }];
  assert.deepEqual(confirmFields(calls, intro, cacheOnly).fields, { cacheRead: 'unconfirmed' });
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
  const billed = Number(priceCall(cold, intro).toFixed(6));
  assert.deepEqual(confirmFields([{ tokens: cold, billed }], intro, doubled).fields.input, 'ours');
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
