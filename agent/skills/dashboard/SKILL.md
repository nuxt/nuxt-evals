---
description: Run what the maintainer checked on the Evals Dashboard issue, one box at a time, and keep the dashboard current.
---

# Run the Evals Dashboard

The maintainer's check is the approval. Only act on the box ids named in this turn's request. Requests from earlier turns in this thread were already handled, so never run them again, and never act on boxes you find checked yourself.

## 1. Start

Call `dashboard` with `running` set to one line naming what you are about to do and the time in UTC as `HH:MM UTC`, like `Sweep of #71 started 11:00 UTC.` A line without that time is dropped at the next refresh. That rewrites the issue, which unchecks the boxes, so the maintainer sees the request was taken. During a sweep, the `sweep` tool rewrites that line itself every few minutes with its progress.

## 2. Run each box, in order

| Box | Do |
|---|---|
| `sweep-tier1` | Call `sweep` with `{}`, then follow steps 2 and 3 of the sweep skill. |
| `sweep-pr-<n>` | Call `sweep` with `{ pullRequest: <n> }`, then follow steps 2 and 3 of the sweep skill. |
| `smoke-tier1` | Call `sweep` with `{ smoke: true }`. Nothing to push. |
| `run-model-watch` | Load the add-model skill and run it. |
| `run-publish-results` | Load the publish-results skill and run it. |
| `fix-prices` | Load the fix-prices skill and run it. |
| `refresh` | Nothing beyond steps 1 and 3. |

Several boxes run one after another, never at the same time. Between two of them, call `dashboard` again with the next `running` line.

When `sweep` says a pull request is behind main, rebase its branch, then call `sweep` again once:

```bash
git fetch origin main agent/add-<name>
git checkout -B agent/add-<name> origin/agent/add-<name>
git rebase origin/main
pnpm run test:cost
```

`agent-results.json` conflicts whenever main exported since the branch's last sweep. It is built from `results/`, and the sweep of a registration always exports it again, so keep main's copy and go on, as often as the rebase stops on it:

```bash
git checkout --ours agent-results.json
git add agent-results.json
GIT_EDITOR=true git rebase --continue
```

During a rebase, `--ours` is main. Don't run the export yourself here: the sweep checks the pull request before any of its code runs. On a conflict in any other file, run `git rebase --abort` and report it instead. Push with the GitHub tool, in exactly this form:

```bash
git push --no-follow-tags --force-with-lease origin HEAD:refs/heads/agent/add-<name>
```

The tool only allows it on a registration branch where every commit is yours. When it refuses, someone else pushed to the branch: report it and leave the branch alone.

## 3. Finish

Call `dashboard` with `running: null`. The board now shows what is left.

When `refresh` was the only box, skip step 1, call `dashboard` with `running: null` once, and don't reply: the rewritten board is the answer.

Then reply once, here on the dashboard: one line per box with what happened, the sweep's `board` in a code block, and every entry of `incomplete` with the evals it is missing. When something threw, say what it said. Checking the box again retries it: a sweep commits what an earlier call paid for without running it twice.
