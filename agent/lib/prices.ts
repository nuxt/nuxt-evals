/**
 * Telling two prices apart from what the gateway billed. The gateway reports
 * one total per call, not a rate per token kind, so a call is priced at each
 * candidate rate and compared with that total. A call with a cache hit is
 * what can tell two cache read rates apart.
 */

/** Per 1M tokens, like `MODEL_PRICING` in `scripts/cost.ts`. */
export interface Rates {
  input: number;
  output: number;
  cacheRead: number;
  cacheWrite: number;
}

/** One call: its tokens by kind, and what the gateway billed for it in USD. */
export interface BilledCall {
  tokens: Rates;
  billed: number;
}

/**
 * Float error, and nothing more. The gateway reports the exact cost to nine
 * decimals or more (0.002283336 for DeepSeek, 0.0187832 for 2,054 input, 495
 * output and 3,336 cache read tokens of Gemini 4 Argon), so a few tokens at
 * the wrong rate are enough to rule a row out. 2% used to hide a cache read
 * rate that was off by half and 3 input tokens at twice the rate.
 */
const TOLERANCE = 1e-6;

const KINDS: Array<keyof Rates> = ['input', 'output', 'cacheRead', 'cacheWrite'];

export const priceCall = (tokens: Rates, rates: Rates) =>
  (tokens.input * rates.input + tokens.output * rates.output + tokens.cacheRead * rates.cacheRead + tokens.cacheWrite * rates.cacheWrite) / 1_000_000;

const matches = (expected: number, billed: number) => Math.abs(expected - billed) <= Math.max(billed * TOLERANCE, 1e-9);

/**
 * Which rate billing confirms for each field where `ours` and `catalog`
 * differ. A single total can match a candidate while one of its fields is
 * wrong, when that field's tokens weigh too little to move the total past the
 * tolerance. So every mix of the two rows, field by field, is priced against
 * every call: a field is confirmed only when all the mixes that match every
 * bill agree on it. Anything else is `unconfirmed`.
 */
export function confirmFields(calls: readonly BilledCall[], ours: Rates, catalog: Rates) {
  const differing = KINDS.filter((kind) => ours[kind] !== catalog[kind]);
  const mixes = Array.from({ length: 2 ** differing.length }, (_, mask) => {
    const picks = Object.fromEntries(differing.map((kind, bit) => [kind, mask & (1 << bit) ? 'catalog' : 'ours'])) as Partial<Record<keyof Rates, 'ours' | 'catalog'>>;
    const rates = { ...ours, ...Object.fromEntries(differing.map((kind) => [kind, picks[kind] === 'catalog' ? catalog[kind] : ours[kind]])) };
    return { picks, rates };
  });
  const consistent = calls.length === 0 ? [] : mixes.filter(({ rates }) => calls.every(({ tokens, billed }) => matches(priceCall(tokens, rates), billed)));
  const fields = Object.fromEntries(differing.map((kind) => {
    const picked = new Set(consistent.map(({ picks }) => picks[kind]));
    return [kind, picked.size === 1 ? [...picked][0]! : 'unconfirmed'];
  })) as Partial<Record<keyof Rates, 'ours' | 'catalog' | 'unconfirmed'>>;
  return {
    fields,
    calls: calls.map(({ tokens, billed }) => ({
      tokens,
      billed,
      expected: { ours: Number(priceCall(tokens, ours).toPrecision(6)), catalog: Number(priceCall(tokens, catalog).toPrecision(6)) },
    })),
    /** No mix of the two rows explains the bills: the gateway billed some other rate. */
    neither: consistent.length === 0,
  };
}

/** The AI SDK's usage, by the token kinds `MODEL_PRICING` prices. Reasoning counts as output. */
export function tokensOf(usage: {
  inputTokens?: number;
  inputTokenDetails?: { noCacheTokens?: number; cacheReadTokens?: number; cacheWriteTokens?: number };
  outputTokens?: number;
}): Rates {
  const cacheRead = usage.inputTokenDetails?.cacheReadTokens ?? 0;
  const cacheWrite = usage.inputTokenDetails?.cacheWriteTokens ?? 0;
  return {
    input: usage.inputTokenDetails?.noCacheTokens ?? Math.max(0, (usage.inputTokens ?? 0) - cacheRead - cacheWrite),
    output: usage.outputTokens ?? 0,
    cacheRead,
    cacheWrite,
  };
}

/** The billed USD in the gateway's provider metadata, a number or a numeric string. null when it reports none. */
export function billedCost(metadata: unknown): number | null {
  const cost = (metadata as { cost?: unknown } | null)?.cost;
  const value = typeof cost === 'number' ? cost : typeof cost === 'string' && cost.trim() !== '' ? Number(cost) : Number.NaN;
  return Number.isFinite(value) ? value : null;
}

/**
 * A prompt of about 2,500 tokens for one check: both calls send it, so the
 * second can hit the provider's prompt cache, which starts at 1,024 tokens for
 * most of them. It opens with `run`, unique to the check, because caches match
 * on the prefix: a prompt that is the same on every check let the first call
 * read an earlier check's cache, and with 3 uncached input tokens its input
 * rate stayed unconfirmed. The answer runs to a few hundred tokens, so the
 * output rate weighs on the total too.
 */
export const cacheablePrompt = (run: string) => [
  `Pricing check ${run}. The lines below are filler. Ignore them.`,
  ...Array.from({ length: 200 }, (_, index) => `Line ${index + 1}: a fixed sentence about Nuxt, Vue and the evals board, repeated to fill the prompt.`),
  'Reply with the whole numbers from 1 to 150, separated by spaces, and nothing else.',
].join('\n');
