import { gateway, generateText } from 'ai';
import { defineTool } from 'eve/tools';
import { z } from 'zod';
import { randomUUID } from 'node:crypto';
import { billedCost, cacheablePrompt, confirmFields, tokensOf, type BilledCall } from '../lib/prices';

const rates = z.object({
  input: z.number().min(0),
  output: z.number().min(0),
  cacheRead: z.number().min(0),
  cacheWrite: z.number().min(0),
});

export default defineTool({
  description: 'Check which per-1M-token rate the AI Gateway bills for a model, field by field. Sends a prompt of about 2,500 tokens, new to the provider, twice: the first call is uncached and the second can read from the prompt cache, and compares the billed cost of each call with every mix of `ours` and `catalog`. Costs a few cents for most models, up to about $0.50 for the priciest. `fields` says, for each field where the two differ, whether billing confirms `ours`, `catalog`, or neither (`unconfirmed`, when the calls could not tell them apart). `neither: true` means the bills match no mix of the two.',
  inputSchema: z.object({
    model: z.string().regex(/^[\w.-]+\/[\w.:-]+$/).describe('Gateway model id, like google/gemini-4-argon.'),
    ours: rates.describe('Our row, per 1M tokens: `ours` from `pnpm run prices --json`.'),
    catalog: rates.describe('The same row at the catalog\'s prices: `catalog` from `pnpm run prices --json`.'),
  }),
  async execute({ model, ours, catalog }, ctx) {
    const calls: BilledCall[] = [];
    const prompt = cacheablePrompt(randomUUID());
    let provider: unknown = null;
    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        const result = await generateText({
          model: gateway(model),
          prompt,
          maxOutputTokens: 1024,
          abortSignal: ctx.abortSignal,
        });
        const metadata = result.providerMetadata?.gateway ?? null;
        const billed = billedCost(metadata);
        if (billed === null) {
          return { checked: false, error: 'The gateway reported no billed cost for this call.', gateway: JSON.stringify(metadata).slice(0, 800) };
        }
        provider ??= (metadata as { routing?: { finalProvider?: unknown } } | null)?.routing?.finalProvider ?? null;
        calls.push({ tokens: tokensOf(result.usage), billed });
      } catch (error) {
        const failure = error as { name?: string; message?: string } | null;
        return { checked: false, error: `${failure?.name ?? 'Error'}: ${failure?.message ?? String(error)}`.slice(0, 800) };
      }
    }
    return { checked: true, provider, ...confirmFields(calls, ours, catalog) };
  },
});
