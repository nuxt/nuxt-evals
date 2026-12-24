/**
 * List-cost estimation for nuxt.com/evals.
 *
 * Tokens are extracted from each run's transcript-raw.jsonl and multiplied by
 * public list prices. Two halves, deliberately separated: token counts are
 * facts about a run and never change; prices do, so they live in one table
 * that is refreshed when a re-export runs.
 *
 * "List cost" means the published per-token rate, not a negotiated or
 * subscription rate — a buyer comparing models at today's rack prices.
 */

/** Token usage for one run, normalized across agent harnesses. */
export interface Usage {
  input: number;
  output: number;
  cacheRead: number;
  cacheWrite: number;
}

/** List price per 1M tokens. */
export interface Pricing {
  input: number;
  output: number;
  cacheRead: number;
  cacheWrite: number;
}

/**
 * List prices per 1M tokens, keyed by experiment slug.
 *
 * Values are a snapshot of the AI Gateway model catalog
 * (`https://ai-gateway.vercel.sh/v1/models`, base tier — the tiered
 * long-context rates above 200k–272k tokens are not applied). Cursor Composer
 * doesn't run through the gateway; its rates come from
 * cursor.com/docs/models-and-pricing (Standard tier).
 *
 * null = do not estimate a cost (rendered as N/A) — for a harness that writes
 * no token usage to its transcript, so there is nothing to price.
 *
 * When adding a model, add its price here or /evals shows N/A for that row.
 */
export const MODEL_PRICING: Record<string, Pricing | null> = {
  'claude-opus-4.6': { input: 5, output: 25, cacheRead: 0.5, cacheWrite: 6.25 },
  'claude-opus-4.7': { input: 5, output: 25, cacheRead: 0.5, cacheWrite: 6.25 },
  'claude-opus-4.8': { input: 5, output: 25, cacheRead: 0.5, cacheWrite: 6.25 },
  'claude-opus-5': { input: 5, output: 25, cacheRead: 0.5, cacheWrite: 6.25 },
  'claude-opus-5.5': { input: 4, output: 20, cacheRead: 0.2, cacheWrite: 5 },
  'claude-opus-5.6': { input: 4, output: 20, cacheRead: 0.2, cacheWrite: 5 },
  'claude-fable-5': { input: 10, output: 50, cacheRead: 1, cacheWrite: 12.5 },
  // Cache read is 0.25, not 1: catalog and Anthropic pricing agree; input/output verified via usage.cost on 2026-09-05.
  'claude-fable-5.1': { input: 10, output: 50, cacheRead: 0.25, cacheWrite: 12.5 },
  // Catalog rate; not yet checked against usage.cost.
  'claude-fable-5.2': { input: 8, output: 40, cacheRead: 0.2, cacheWrite: 10 },
  'claude-sonnet-4.5': { input: 3, output: 15, cacheRead: 0.3, cacheWrite: 3.75 },
  'claude-sonnet-4.6': { input: 3, output: 15, cacheRead: 0.3, cacheWrite: 3.75 },
  'claude-sonnet-5': { input: 2, output: 10, cacheRead: 0.2, cacheWrite: 2.5 },
  'claude-sonnet-5.5': { input: 2, output: 10, cacheRead: 0.1, cacheWrite: 2.5 },
  'claude-sonnet-5.6': { input: 2, output: 10, cacheRead: 0.1, cacheWrite: 2.5 },
  'cursor-composer-2.0': { input: 0.5, output: 2.5, cacheRead: 0.2, cacheWrite: 0 }, // cursor.com, Standard
  'cursor-composer-2.5': { input: 0.5, output: 2.5, cacheRead: 0.2, cacheWrite: 0 }, // cursor.com, Standard
  // DeepSeek bills peak/off-peak; the catalog shows the off-peak rate
  // (0.66/1.98/0.066). Peak, measured via usage.cost on 2026-08-29, is used here.
  // cacheRead billed at 0.132 via gateway__price_check on 2026-12-10.
  'deepseek-v4-pro': { input: 1.32, output: 3.96, cacheRead: 0.132, cacheWrite: 0 },
  'gemini-3.1-pro-preview': { input: 2, output: 12, cacheRead: 0.2, cacheWrite: 0 },
  // Billed at this rate via gateway__price_check on 2026-12-10.
  'gemini-4-argon': { input: 4, output: 20, cacheRead: 0.2, cacheWrite: 0 },
  // Billed at this rate via gateway__price_check on 2026-12-10.
  'gemini-4-carbon': { input: 4, output: 20, cacheRead: 0.2, cacheWrite: 0 },
  // Catalog rate; not yet checked against usage.cost.
  'gemini-4-neon': { input: 3, output: 15, cacheRead: 0.15, cacheWrite: 0 },
  // Catalog rate; not yet checked against usage.cost (Fireworks is the only allowlisted host).
  'glm-5.3': { input: 1.4, output: 4.4, cacheRead: 0.14, cacheWrite: 0 },
  // Billed at this rate via gateway__price_check on 2026-12-14.
  'glm-5.4': { input: 1.4, output: 4.4, cacheRead: 0.18, cacheWrite: 0 },
  'gpt-5.3-codex-xhigh': { input: 1.75, output: 14, cacheRead: 0.175, cacheWrite: 0 },
  'gpt-5.4-xhigh': { input: 2.5, output: 15, cacheRead: 0.25, cacheWrite: 0 },
  'gpt-5.5-pro': { input: 30, output: 180, cacheRead: 0, cacheWrite: 0 }, // never caches; cacheRead moot
  // Billed at this rate via gateway__price_check on 2026-12-21.
  'gpt-5.6-sol-xhigh': { input: 5, output: 30, cacheRead: 0.5, cacheWrite: 6.25 },
  // Base tier (272k+ context bills 20/75/2/25, not applied). Input/output verified via usage.cost on 2026-09-05.
  'gpt-6-astra-high': { input: 10, output: 50, cacheRead: 1, cacheWrite: 12.5 },
  'gpt-6-sol-high': { input: 2, output: 10, cacheRead: 0.2, cacheWrite: 2.5 },
  'gpt-6.1-sol-high': { input: 2, output: 10, cacheRead: 0.1, cacheWrite: 2.5 },
  // Base tier catalog rate; not yet checked against usage.cost.
  'gpt-6.2-astra-high': { input: 8, output: 40, cacheRead: 0.4, cacheWrite: 10 },
  // Catalog rate; the probe's billed cost matched input and output, cache rates not checked.
  'gpt-6.3-astra-high': { input: 8, output: 40, cacheRead: 0.4, cacheWrite: 10 },
  // Catalog rate; not yet checked against usage.cost.
  'gpt-6.2-sol-high': { input: 2, output: 10, cacheRead: 0.1, cacheWrite: 2.5 },
  // Base tier (200k+ context bills 4/12/1, not applied).
  'grok-4.7': { input: 2, output: 6, cacheRead: 0.5, cacheWrite: 0 },
  'kimi-k2.6': { input: 0.95, output: 4, cacheRead: 0.16, cacheWrite: 0 },
  'kimi-k2.7-code': { input: 0.95, output: 4, cacheRead: 0.19, cacheWrite: 0 }, // catalog shows 0.16, gateway bills 0.19
  'kimi-k3': { input: 3, output: 15, cacheRead: 0.3, cacheWrite: 0 },
  // Matches usage.cost on 2026-11-13 (22 input, 64 cached, 16 output tokens billed $0.0002168).
  'kimi-k3.1-pro': { input: 2, output: 10, cacheRead: 0.2, cacheWrite: 0 },
  // Matches usage.cost on the probe (24 input, 128 cached, 32 output tokens billed $0.0001852).
  'muse-spark-open': { input: 1.25, output: 4.25, cacheRead: 0.15, cacheWrite: 0 },
  'minimax-m2.7': { input: 0.3, output: 1.2, cacheRead: 0.06, cacheWrite: 0.375 },
  'minimax-m3': { input: 0.3, output: 1.2, cacheRead: 0.06, cacheWrite: 0 },
  'minimax-m4': { input: 0.8, output: 3.1, cacheRead: 0.05, cacheWrite: 0 },
  'qwen4-max': { input: 1.5, output: 4.5, cacheRead: 0.075, cacheWrite: 1.875 },
};

/**
 * Rows above that knowingly differ from the catalog, because `usage.cost` on
 * a real call billed another rate. Each keeps the catalog price it was
 * checked against, per 1M tokens, so `pnpm run prices` and the Evals
 * Dashboard stay quiet until the catalog changes again.
 */
export const CATALOG_MISMATCHES: Record<string, Partial<Pricing>> = {};

/** USD for one run at the given list price. */
export function priceUsage(u: Usage, p: Pricing): number {
  return (
    (u.input * p.input +
      u.output * p.output +
      u.cacheRead * p.cacheRead +
      u.cacheWrite * p.cacheWrite) /
    1_000_000
  );
}

const num = (v: unknown): number => (typeof v === 'number' ? v : 0);
const obj = (v: unknown): Record<string, unknown> =>
  v && typeof v === 'object' ? (v as Record<string, unknown>) : {};

function parseLines(raw: string): Array<Record<string, unknown>> {
  const events: Array<Record<string, unknown>> = [];
  for (const line of raw.split('\n')) {
    const t = line.trim();
    if (!t) continue;
    try {
      events.push(JSON.parse(t));
    } catch {
      // skip non-JSON lines
    }
  }
  return events;
}

/**
 * Extract normalized token usage from one run's raw transcript. Returns null
 * if the transcript carries no usage (e.g. a timed-out run saves none).
 *
 * The format is sniffed from event shape rather than passed in, so it stays
 * correct as harnesses are added:
 * - codex: one `turn.completed` with cumulative usage; input_tokens includes
 *   cache reads and writes, which are priced separately from uncached input.
 * - opencode: per `step-finish` part; reasoning tokens billed as output.
 * - claude-code: one API response spans several content-block events that
 *   repeat the same message.id + usage — dedupe by id (max per field) or it
 *   double-counts (~2.5x). input_tokens excludes cache.
 * - gemini: final `result.stats` (input excludes cache; cached separate).
 * - cursor: final `result.usage` with inputTokens/outputTokens/cacheReadTokens.
 */
export function extractRunTokens(raw: string): Usage | null {
  const events = parseLines(raw);
  const u: Usage = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 };
  let got = false;
  const claudeById = new Map<string, Usage>();

  for (const d of events) {
    const type = d.type as string | undefined;

    if (type === 'turn.completed' && d.usage) {
      const x = obj(d.usage);
      const cached = num(x.cached_input_tokens);
      const cacheWrite = num(x.cache_write_input_tokens);
      u.input += num(x.input_tokens) - cached - cacheWrite;
      u.cacheRead += cached;
      u.cacheWrite += cacheWrite;
      u.output += num(x.output_tokens);
      got = true;
    } else if (type === 'step_finish' && d.part) {
      const p = obj(d.part);
      if (p.type === 'step-finish') {
        const tk = obj(p.tokens);
        const c = obj(tk.cache);
        u.input += num(tk.input);
        u.output += num(tk.output) + num(tk.reasoning);
        u.cacheRead += num(c.read);
        u.cacheWrite += num(c.write);
        got = true;
      }
    } else if (type === 'assistant') {
      const msg = obj(d.message);
      const x = msg.usage ? obj(msg.usage) : undefined;
      if (x) {
        got = true;
        const mid = (msg.id as string) ?? String(claudeById.size);
        const prev = claudeById.get(mid) ?? { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 };
        claudeById.set(mid, {
          input: Math.max(prev.input, num(x.input_tokens)),
          cacheRead: Math.max(prev.cacheRead, num(x.cache_read_input_tokens)),
          cacheWrite: Math.max(prev.cacheWrite, num(x.cache_creation_input_tokens)),
          output: Math.max(prev.output, num(x.output_tokens)),
        });
      }
    } else if (type === 'result') {
      const stats = obj(d.stats);
      const usage = obj(d.usage);
      if (stats.input_tokens !== undefined) {
        return {
          input: num(stats.input),
          cacheRead: num(stats.cached),
          cacheWrite: 0,
          output: num(stats.output_tokens),
        };
      }
      if (usage.inputTokens !== undefined) {
        // Cursor: inputTokens is uncached; cacheReadTokens is separate.
        u.input += num(usage.inputTokens);
        u.cacheRead += num(usage.cacheReadTokens);
        u.cacheWrite += num(usage.cacheWriteTokens);
        u.output += num(usage.outputTokens);
        got = true;
      }
    }
  }

  if (claudeById.size > 0) {
    for (const mu of claudeById.values()) {
      u.input += mu.input;
      u.output += mu.output;
      u.cacheRead += mu.cacheRead;
      u.cacheWrite += mu.cacheWrite;
    }
  }

  return got ? u : null;
}

/**
 * Costs from an earlier export, keyed by experiment, eval and result
 * timestamp. Transcripts are not committed, so an export from a fresh clone
 * (CI) cannot recompute the cost of a result it did not just produce. It keeps
 * the published figure for that exact result instead, at the price it was
 * exported with.
 */
export type PublishedCosts = Map<string, number>;

export const publishedCostKey = (experiment: string, evalPath: string, timestamp: string): string =>
  `${experiment}\n${evalPath}\n${timestamp}`;

export function indexPublishedCosts(exported: unknown): PublishedCosts {
  const costs: PublishedCosts = new Map();
  const results = (exported as { results?: unknown } | null)?.results;
  if (!results || typeof results !== 'object') return costs;
  for (const [experiment, rows] of Object.entries(results)) {
    if (!Array.isArray(rows)) continue;
    for (const row of rows) {
      const timestamp = row?.result?.timestamp;
      if (typeof row?.evalPath !== 'string' || typeof timestamp !== 'string') continue;
      if (typeof row.costUsd !== 'number' || row.notAvailable) continue;
      costs.set(publishedCostKey(experiment, row.evalPath, timestamp), row.costUsd);
    }
  }
  return costs;
}
