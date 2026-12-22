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
| `sweep-tier1` | Call `sweep` with `{}`, then follow the sweep skill. |
| `sweep-pr-<n>` | Call `sweep` with `{ pullRequest: <n> }`, then follow the sweep skill. |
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

When `refresh` was the only box, skip step 1, call `dashboard` with `running: null` once, and reply with exactly `NO_REPLY`, which posts nothing: the rewritten board is the answer. When that call throws, reply with what it said instead.

Then reply once. The request says where the reply is posted, and you don't choose it:

- On a pull request, for the sweep of a registration: step 3 of the sweep skill says what to write.
- On the dashboard, for everything else: one line per box with what happened and a link to the pull request it opened. The details are in that pull request's body, so don't repeat them. When there is no pull request, say why in that line. For `smoke-tier1`, name every model that failed. For a registration swept along with other boxes, give the model's result, whether its pull request is ready for review, and the evals of `incomplete`. When a tier-1 sweep committed results but the push or its pull request failed, give the whole report of step 2 of the sweep skill here.

Leave out the steps that went as expected, like a clean rebase or a push. When something threw, say what it said, for `refresh` too. Checking the box again retries it: a sweep commits what an earlier call paid for without running it twice.
