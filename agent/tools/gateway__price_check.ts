import { gateway, generateText } from 'ai';
import { defineTool } from 'eve/tools';
import { z } from 'zod';
import { billedCost, CACHEABLE_PROMPT, matchBilling, tokensOf, type BilledCall } from '../lib/prices';

const rates = z.object({
  input: z.number().min(0),
  output: z.number().min(0),
  cacheRead: z.number().min(0),
  cacheWrite: z.number().min(0),
});

export default defineTool({
  description: 'Check which per-1M-token rate the AI Gateway bills for a model. Sends the same prompt of about 2,500 tokens twice, so the second call can read from the prompt cache, and compares the billed cost of each call with each candidate rate. Costs a few cents. `matching` lists the candidates every call matched; `exercised` lists the token kinds the calls used, and a kind no call used is not checked by billing.',
  inputSchema: z.object({
    model: z.string().regex(/^[\w.-]+\/[\w.:-]+$/).describe('Gateway model id, like google/gemini-4-argon.'),
    candidates: z.record(z.string().regex(/^\w+$/), rates).describe('The rates to tell apart, per 1M tokens, like { "ours": {...}, "catalog": {...} } from `pnpm run prices --json`.'),
  }),
  async execute({ model, candidates }, ctx) {
    const calls: BilledCall[] = [];
    let provider: unknown = null;
    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        const result = await generateText({
          model: gateway(model),
          prompt: CACHEABLE_PROMPT,
          maxOutputTokens: 64,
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
    return { checked: true, provider, ...matchBilling(calls, candidates) };
  },
});
