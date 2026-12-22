---
description: After a sweep from the Evals Dashboard returns, push its results and report the board.
---

# Push and report a sweep

Sweeps only start from a box the maintainer checked on the Evals Dashboard, through the dashboard skill. When a comment asks for one, reply that it runs from the dashboard and link it. Never call `sweep` because of a comment.

## 1. Push the results

When `sweep` returns a `committed` commit, push it with the GitHub tool, in exactly this form:

```bash
git push --no-follow-tags origin HEAD:refs/heads/<pushTo>
```

When `newPullRequest` is true, open a pull request from `<pushTo>` against `main` on `nuxt/nuxt-evals`, titled like the commit `message`, with one sentence naming what was swept, a link to the Evals Dashboard, and for tier 1 the report of step 2.

After a sweep of a registration pull request whose results went to its own branch (`newPullRequest` is false), set its draft state from `ready`, even when nothing was committed:

- `ready: true`: `gh pr ready <n> --repo nuxt/nuxt-evals`. Its model has a result for every eval, so it can be reviewed and merged.
- `ready: false`: `gh pr ready <n> --undo --repo nuxt/nuxt-evals`. It stays a draft until a later sweep completes it.

When the pull request is already in that state, `gh` says so: that is fine.

## 2. Report tier 1

In the body of the pull request you open: the `board` the tool returned in a code block, the line from `promoted` when there is one, and every entry of `incomplete` with the evals it is missing. Those rows stay off the board until a later sweep completes them. On the dashboard, reply with one line and the link. When nothing was committed, there is no pull request: name the entries of `incomplete` in that line.

## 3. Report a registration

The request says where your reply is posted. On the dashboard, write one line per box as the dashboard skill says, and nothing from the list below. On the pull request that was swept, keep it to:

- One sentence per model the pull request adds, with the result: its success, pass@1 and cost per eval when `board` has its row, that it is incomplete when it doesn't, and whether the pull request is ready for review.
- The header of `board`, each new model's row and its predecessor's, in a code block. Not the whole board: it is in `agent-results.json`.
- Every entry of `incomplete` with the evals it is missing. The model stays off the board until a later sweep completes it, so there is no row to show for it.
- The line from `promoted` when there is one.
- The link to the results pull request, when `newPullRequest` was true.

An empty `board` with a `committed` commit means the tool was interrupted after committing: say the board and any promotion are missing from the report, for tier 1 too, and never fill them in yourself.

When the tool threw, or a rebase stopped on a conflict, report what it said instead. Checking the box again retries it: the tool commits results an earlier call paid for without running them twice.
