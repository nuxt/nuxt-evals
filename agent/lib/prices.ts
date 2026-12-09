/**
 * Telling two prices apart from what the gateway billed. The gateway reports
 * one total per call, not a rate per token kind, so a call is priced at each
 * candidate rate and compared with that total. A call with a cache hit is
 * what tells two cache read rates apart.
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

/** Rounding in the reported cost, and nothing more. Two candidate rates a few percent apart are not told apart. */
const TOLERANCE = 0.02;

export const priceCall = (tokens: Rates, rates: Rates) =>
  (tokens.input * rates.input + tokens.output * rates.output + tokens.cacheRead * rates.cacheRead + tokens.cacheWrite * rates.cacheWrite) / 1_000_000;

const matches = (expected: number, billed: number) => Math.abs(expected - billed) <= Math.max(billed * TOLERANCE, 2e-7);

/**
 * Which candidates every call's bill matches. `exercised` names the token
 * kinds the calls used: a field no call used was not checked by billing,
 * whatever the verdict.
 */
export function matchBilling(calls: readonly BilledCall[], candidates: Record<string, Rates>) {
  const kinds: Array<keyof Rates> = ['input', 'output', 'cacheRead', 'cacheWrite'];
  return {
    calls: calls.map(({ tokens, billed }) => ({
      tokens,
      billed,
      expected: Object.fromEntries(Object.entries(candidates).map(([name, rates]) => [name, Number(priceCall(tokens, rates).toPrecision(6))])),
    })),
    matching: Object.keys(candidates).filter((name) => calls.length > 0 && calls.every(({ tokens, billed }) => matches(priceCall(tokens, candidates[name]), billed))),
    exercised: kinds.filter((kind) => calls.some(({ tokens }) => tokens[kind] > 0)),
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
 * A prompt of about 2,500 tokens that is the same on every call, so the
 * second call can hit the provider's prompt cache, which starts at 1,024
 * tokens for most of them.
 */
export const CACHEABLE_PROMPT = [
  'The lines below are filler for a pricing check. Ignore them.',
  ...Array.from({ length: 200 }, (_, index) => `Line ${index + 1}: a fixed sentence about Nuxt, Vue and the evals board, repeated to fill the prompt.`),
  'Reply with the single word: ok',
].join('\n');
