/**
 * Compares `MODEL_PRICING` with the AI Gateway catalog. Free: it reads the
 * public catalog and calls no model.
 *
 *   pnpm run prices          # a table of the rows that differ
 *   pnpm run prices --json   # the same, for the agent's dashboard
 *
 * The catalog can differ from what is billed, so a row it flags is checked
 * against `usage.cost` from a real call before it changes.
 */
import { readdirSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { CATALOG_MISMATCHES, MODEL_PRICING, type Pricing } from './cost.ts';
import { TIER_1 } from './tier-one.ts';

export const CATALOG_URL = 'https://ai-gateway.vercel.sh/v1/models';

export interface CatalogModel {
  id: string;
  pricing?: Record<string, unknown>;
}

export interface Experiment {
  name: string;
  agent: string;
  model: string;
}

export interface PriceDrift {
  name: string;
  /** The catalog id, like `google/gemini-4-argon`. */
  model: string;
  fields: Array<{ field: keyof Pricing; ours: number; catalog: number }>;
  /** Our whole row, and the same row at the catalog's prices: the two rates a billing check tells apart. */
  ours: Pricing;
  catalog: Pricing;
}

/** Which `Pricing` field each catalog key prices, per token. */
const CATALOG_FIELDS: Array<[keyof Pricing, string]> = [
  ['input', 'input'],
  ['output', 'output'],
  ['cacheRead', 'input_cache_read'],
  ['cacheWrite', 'input_cache_write'],
];

/** `vercel/google/gemini-4-argon` and `openai/gpt-5.4?reasoningEffort=xhigh` as catalog ids. */
export const catalogId = (model: string) => model.replace(/^vercel\//, '').replace(/\?.*$/, '');

const perMillion = (value: unknown) =>
  typeof value === 'string' && value !== '' && Number.isFinite(Number(value)) ? Number((Number(value) * 1_000_000).toFixed(4)) : null;

const same = (a: number, b: number) => Math.abs(a - b) < 1e-9;

/**
 * The rows whose price differs from the catalog's base tier, and the gateway
 * models the catalog no longer lists. Only fields the catalog prices are
 * compared. A field matching the catalog price noted in `mismatches` was
 * already checked against billing, so it is not drift.
 */
export function priceDrift(
  experiments: readonly Experiment[],
  catalog: readonly CatalogModel[],
  pricing: Record<string, Pricing | null> = MODEL_PRICING,
  mismatches: Record<string, Partial<Pricing>> = CATALOG_MISMATCHES,
): { drift: PriceDrift[]; missing: string[] } {
  const byId = new Map(catalog.map((model) => [model.id, model]));
  const drift: PriceDrift[] = [];
  const missing: string[] = [];
  for (const { name, agent, model } of experiments) {
    // Cursor runs outside the gateway, at cursor.com's prices.
    if (!agent.startsWith('vercel-ai-gateway/')) continue;
    const ours = pricing[name];
    if (!ours) continue;
    const id = catalogId(model);
    const entry = byId.get(id);
    if (!entry) {
      missing.push(name);
      continue;
    }
    const fields: PriceDrift['fields'] = [];
    for (const [field, key] of CATALOG_FIELDS) {
      const listed = perMillion(entry.pricing?.[key]);
      if (listed === null || same(ours[field], listed)) continue;
      const checked = mismatches[name]?.[field];
      if (checked !== undefined && same(checked, listed)) continue;
      fields.push({ field, ours: ours[field], catalog: listed });
    }
    if (fields.length > 0) {
      const catalogRow = { ...ours, ...Object.fromEntries(fields.map(({ field, catalog }) => [field, catalog])) };
      drift.push({ name, model: id, fields, ours, catalog: catalogRow });
    }
  }
  return { drift, missing };
}

/** Every experiment's harness and model, from its plain config. */
export function readExperiments(directory = join(import.meta.dirname, '..', 'experiments')): Experiment[] {
  return readdirSync(directory)
    .filter((file) => file.endsWith('.ts'))
    .sort()
    .flatMap((file) => {
      const source = readFileSync(join(directory, file), 'utf-8');
      const agent = source.match(/^  agent: '([^']+)',$/m)?.[1];
      const model = source.match(/^  model: '([^']+)',$/m)?.[1];
      return agent && model ? [{ name: file.replace(/\.ts$/, ''), agent, model }] : [];
    });
}

async function main() {
  const response = await fetch(CATALOG_URL);
  if (!response.ok) throw new Error(`The gateway catalog answered ${response.status}.`);
  const { data } = await response.json() as { data: CatalogModel[] };
  const { drift, missing } = priceDrift(readExperiments(), data);
  // Tier 2 is never rerun, so a retired model there needs nothing.
  const result = { drift, missing: missing.filter((name) => TIER_1.has(name)) };

  if (process.argv.includes('--json')) {
    console.log(JSON.stringify(result));
    return;
  }
  if (result.drift.length === 0) {
    console.log('No unchecked price differences were found. Fields the catalog does not price, and the differences billing confirmed in CATALOG_MISMATCHES, are not listed.');
  } else {
    console.log([
      '| Experiment | Catalog model | Ours | Catalog |',
      '|---|---|---|---|',
      ...result.drift.map(({ name, model, fields }) =>
        `| \`${name}\` | \`${model}\` | ${fields.map(({ field, ours }) => `${field} ${ours}`).join(', ')} | ${fields.map(({ field, catalog }) => `${field} ${catalog}`).join(', ')} |`),
    ].join('\n'));
  }
  if (result.missing.length > 0) console.log(`\nTier-1 models not in the catalog: ${result.missing.join(', ')}`);
}

if (process.argv[1] && resolve(process.argv[1]) === import.meta.filename) await main();
