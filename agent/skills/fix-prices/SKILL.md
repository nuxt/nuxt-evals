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

Call `gateway__price_check` once per row, with `model`, `ours` and `catalog` set to the entry's. Each call costs a few cents for most models, and up to about $0.50 for the priciest, like `gpt-5.5-pro`.

The gateway bills one total per call, so the tool prices every mix of the two rows, field by field, and only confirms a field when every mix that matches the bills agrees on it. Act on `fields`, one field at a time, and never on a field it did not confirm:

| Field | Do |
|---|---|
| `"catalog"` | Billing confirms the catalog. Set this field of the row in `MODEL_PRICING` to the catalog's price. |
| `"ours"` | Billing confirms our price. Leave the field, and add the catalog's price for it to the row's entry in `CATALOG_MISMATCHES`, so the check stays quiet until the catalog changes again. |
| `"unconfirmed"` | The calls could not tell the two apart, usually a cache rate when the provider did not cache. Leave the field. Report it. |

When `checked` is `false`, leave the row and report the error. When `neither` is `true`, the bills match no mix of the two rows: leave the row and report the billed and expected cost of each call.

## 3. Write the change

Edit only `scripts/cost.ts`, and only these two tables:

- In `MODEL_PRICING`, replace the numbers of the fields confirmed as `"catalog"` and put one `//` comment above the row: `// Billed at this rate via gateway__price_check on <YYYY-MM-DD>.` Replace any comment the row had that the new numbers make wrong.
- In `CATALOG_MISMATCHES`, add one row per experiment with a field confirmed as `"ours"`, like `'gpt-5.6-sol-xhigh': { input: 4, output: 20 }, // Catalog rate; billed at MODEL_PRICING via gateway__price_check on <YYYY-MM-DD>.` Only the confirmed fields.

```bash
pnpm run test:cost
pnpm run prices
```

The tests must pass, and `pnpm run prices` must no longer list the fields you changed. `git status --short` must show only `scripts/cost.ts`. When no row changed, stop here and report.

## 4. Open the pull request

Commit on a branch named `agent/fix-prices-<YYYY-MM-DD>` with the message `fix(cost): update the prices billing confirmed`. Push it with the GitHub tool, in exactly this form:

```bash
git push --no-follow-tags origin HEAD:refs/heads/agent/fix-prices-<YYYY-MM-DD>
```

Then `gh pr create --head agent/fix-prices-<YYYY-MM-DD> --base main` on `nuxt/nuxt-evals`, titled like the commit, not as a draft. Body, in this order and nothing else:

- One line per row: the experiment, the old and the new price of each confirmed field, and whether it changed `MODEL_PRICING` or `CATALOG_MISMATCHES`.
- The provider and the billed cost of each call, against the expected cost at each rate.
- Every field you left unconfirmed, and every row you left, and why.
- The last line: `agent-results.json picks the new prices up at its next export.`
