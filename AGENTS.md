# AGENTS.md

Guidance for agents working in this repo. This is a benchmark suite that runs coding agents against Nuxt tasks using [`@vercel/agent-eval`](https://www.npmjs.com/package/@vercel/agent-eval).

## Adding a new experiment (model)

When asked to add a new model/experiment, do all of the following, then commit:

1. **Create `experiments/<name>.ts`** with an `ExperimentConfig` default export (see conventions below).
2. **Add a display name** to the `MODEL_NAMES` map in `scripts/export-results.ts` (e.g. `'kimi-k2.6': 'Kimi K2.6'`). Without this, exported results fall back to the raw key.
3. **Check `HARNESS_NAMES`** in `scripts/export-results.ts`. If the experiment's `agent` value isn't already a key there, add it (e.g. `'vercel-ai-gateway/opencode': 'OpenCode'`). Without this, the harness falls back to the raw `agent` string.
4. **Add the list price** to the `MODEL_PRICING` map in `scripts/cost.ts` (per 1M tokens, from the AI Gateway model catalog base tier). Without this, the exported `avgCostUsd` is `null` and the cost column shows N/A. `pnpm run test:cost` fails when an experiment has no entry.
5. **Add a row** to the Models table in `README.md` with `| \`<name>\` | \`<agent>\` | \`<model>\` |`.
6. **Decide the tier** in `TIER_ONE_EXPERIMENTS` in `scripts/tier-one.ts`, following the README's "Model retention policy". A newer version of a line moves its predecessor to tier 2, but only once the new one has a complete run, so the line never drops off the board. Only add flagship or coding-focused models, never a budget or fast sibling.
7. **Commit per model** with message `feat(experiments): add <name>` (one model = one commit, bundling all the file changes).

When an eval is added or changed, rerun tier-1 experiments only. Never rerun tier 2: `gpt-5.5-pro` costs $200+ per sweep and `minimax-m2.7` can't be served on the gateway any more.

Keep these in sync. Every `experiments/*.ts` file must have a matching `MODEL_NAMES` entry, a known `HARNESS_NAMES` key for its `agent`, a `MODEL_PRICING` entry, and a README table row.

## Experiment config conventions

```ts
import type { ExperimentConfig } from '@vercel/agent-eval';

const config: ExperimentConfig = {
  agent: 'vercel-ai-gateway/opencode',
  model: 'vercel/moonshotai/kimi-k2.6',
  scripts: ['build'],
  runs: 4,
  earlyExit: true,
  timeout: 720,
  sandbox: 'vercel',
};

export default config;
```

- Use **single quotes** and 2-space indentation.
- Default `runs: 4`, `earlyExit: true`, `sandbox: 'vercel'`, `scripts: ['build']`, `timeout: 720`.
- Do **not** add a `setup` step that bumps a framework canary (the upstream next-evals repo does this for Next.js; we don't for Nuxt).

### Agent + model string by harness

| Harness (`agent`) | `model` format | Example |
|-------------------|----------------|---------|
| `claude-code` | dashed name | `claude-opus-4-8` |
| `cursor` | composer id | `composer-2.5` |
| `vercel-ai-gateway/opencode` | `vercel/<provider>/<model>` | `vercel/minimax/minimax-m2.7` |
| `vercel-ai-gateway/codex` | `openai/<model>` | `openai/gpt-5.5-pro` |
| `codex` | `<model>?reasoningEffort=<level>` | `gpt-5.3-codex?reasoningEffort=xhigh` |

- Bleeding-edge Claude models may need a canary CLI via `agentOptions: { cliPackage: '@anthropic-ai/claude-code@next' }` and a higher `timeout` (e.g. `1200`).
- Codex runs default `reasoningEffort` to `medium`; set it explicitly in the model string when you need otherwise.

## Adding a new eval

Follow "Adding a new eval" in `README.md`. End every new `PROMPT.md` with this paragraph, exactly:

```
Work from the project files and the official documentation. Don't look up this task or existing solutions to it online.
```

Sandbox agents can browse, and one read this repository's graders on GitHub. `scripts/leaks.ts` marks such runs invalid, and the paragraph gives the model the rule it broke. Don't add it to an existing eval without a reason: it changes the eval's fingerprint, so every tier-1 model reruns it.

## Automation

- The agent in `agent/` runs sweeps with its `sweep` tool, when the maintainer checks a box on the Evals Dashboard issue (`agent/lib/dashboard.ts`). The repository side lives in `scripts/sweep.ts`. It refuses an experiment file that is not a plain config literal (the import, the `config` object with literal fields and comments, the default export), so keep experiments in that shape. An experiment that needs `agentOptions` is refused too and has to be swept by hand, since `cliPackage` chooses the package that runs next to the gateway token.
- The sweep also refuses a pull request that changes more than a registration's data: in `scripts/export-results.ts`, `scripts/cost.ts` and `scripts/tier-one.ts`, only table rows, tier entries and `//` comments. Result JSON an earlier sweep committed for the new experiments, and `agent-results.json`, count as data. Its export runs the pull request's code, so a pull request with other changes is swept by hand.
- A predecessor waiting for its successor is marked in `scripts/tier-one.ts` as `'<old>', // Until <new> has a complete run.` The sweep deletes that line once the successor's run is complete. Keep the comment exact.
- The agent opens registration pull requests as drafts from `agent/add-<name>` branches, and marks one ready for review only when a sweep gives its model a result for every eval. Its procedure in `agent/skills/add-model/SKILL.md` follows the checklist above, so change both together.
