---
description: Check the prices that differ from the AI Gateway catalog against what the gateway bills, and open one pull request with the prices billing confirms.
---

# Fix the prices that drifted

Work in `/workspace`, on `main`. Billing decides, never the catalog alone: the catalog has shown rates the gateway did not bill.

## 1. Find the rows

```bash
pnpm run prices --json
```

Each entry of `drift` is a row of `MODEL_PRICING` in `scripts/cost.ts` that differs from the catalog, with `ours` and `catalog`, the two rates to tell apart. An empty `drift` is the normal outcome: report it and stop.

Check that no earlier run is still waiting for review: `gh pr list --repo nuxt/nuxt-evals --state open --limit 100 --json number,title,headRefName`. When one has a `headRefName` starting with `agent/fix-prices-`, name it in your report and stop. Its prices are not merged yet, so they would show up again here.

## 2. Check each row against billing

Call `gateway__price_check` once per row, with `model` set to the entry's `model` and `candidates` set to `{ "ours": <ours>, "catalog": <catalog> }`. Each call costs a few cents.

| Result | Do |
|---|---|
| `checked: false` | Leave the row. Report the error. |
| `matching` is `["catalog"]` | Billing confirms the catalog. Set the row in `MODEL_PRICING` to `catalog`. |
| `matching` is `["ours"]` | Billing confirms our row. Leave it, and add the catalog prices of its drifted `fields` to `CATALOG_MISMATCHES`, so the check stays quiet until the catalog changes again. |
| `matching` has both | Billing can't tell them apart, because no call used the fields that differ. Leave the row. Report which fields `exercised` is missing. |
| `matching` is empty | The bill matches neither. Leave the row. Report the billed and expected cost of each call. |

A drifted field missing from `exercised` was not checked by billing. When you change a row anyway, say so in the pull request.

## 3. Write the change

Edit only `scripts/cost.ts`, and only these two tables:

- In `MODEL_PRICING`, replace the row's numbers and put one `//` comment above it: `// Billed at this rate via gateway__price_check on <YYYY-MM-DD>.` Replace any comment the row had that the new numbers make wrong.
- In `CATALOG_MISMATCHES`, add one row per confirmed mismatch, like `'gpt-5.6-sol-xhigh': { input: 4, output: 20 }, // Catalog rate; billed at MODEL_PRICING via gateway__price_check on <YYYY-MM-DD>.` Only the drifted fields.

```bash
pnpm run test:cost
pnpm run prices
```

The tests must pass, and `pnpm run prices` must no longer list the rows you changed. `git status --short` must show only `scripts/cost.ts`. When no row changed, stop here and report.

## 4. Open the pull request

Commit on a branch named `agent/fix-prices-<YYYY-MM-DD>` with the message `fix(cost): update the prices billing confirmed`. Push it with the GitHub tool, in exactly this form:

```bash
git push --no-follow-tags origin HEAD:refs/heads/agent/fix-prices-<YYYY-MM-DD>
```

Then `gh pr create --head agent/fix-prices-<YYYY-MM-DD> --base main` on `nuxt/nuxt-evals`, titled like the commit, not as a draft. Body, in this order and nothing else:

- One line per row: the experiment, the old and the new rate, and whether it changed `MODEL_PRICING` or `CATALOG_MISMATCHES`.
- The provider and the billed cost of each call, against the expected cost at each rate.
- Every drifted field billing did not exercise.
- The rows you left, and why.
- The last line: `agent-results.json picks the new prices up at its next export.`
