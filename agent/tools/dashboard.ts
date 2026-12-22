import { defineTool } from 'eve/tools';
import { z } from 'zod';
import { DASHBOARD_MARKER, DASHBOARD_TITLE, renderDashboard, runningLine, type DashboardState, type PriceCheck, type PublishState } from '../lib/dashboard';
import { BASE_BRANCH, githubApi, REPOSITORY } from '../lib/github';
import { OPEN_POLICY, run, syncBase, type Runner } from '../lib/sandbox';
import { environment } from '../sandbox/sandbox';

interface Issue { number: number; body: string | null; html_url: string; pull_request?: unknown }
interface Pull { number: number; title: string; head: { ref: string; repo: { full_name: string } | null } }

/** The branch reaches a shell command, so its whole name is checked. */
const REGISTRATION_BRANCH = /^agent\/add-[\w.-]+$/;

export default defineTool({
  description: 'Refresh the Evals Dashboard issue on nuxt/nuxt-evals from the current state: tier-1 evals left to run, open registration pull requests, whether nuxt.com has the current results, prices that differ from the gateway catalog, and what is running. Opens it when there is none. Rewriting it unchecks every box. Pass `running` when you start work from a checked box, and `running: null` when it is done.',
  inputSchema: z.object({
    running: z.string().max(200).nullable().optional().describe('One line on what is running now, like "Sweep of #71 started 11:00 UTC." null clears it. Omit to keep the current line.'),
  }),
  async execute({ running }, ctx) {
    const sandbox = await ctx.getSandbox(environment);
    await sandbox.setNetworkPolicy(OPEN_POLICY);
    const base = await syncBase(sandbox, BASE_BRANCH);
    const tsx = 'node_modules/.bin/tsx scripts/sweep.ts plan --json';
    const plan = JSON.parse(await run(sandbox, tsx)) as { experiments: DashboardState['tier1'] };
    const smoke = JSON.parse(await run(sandbox, `${tsx} --smoke`)) as { experiments: unknown[] };
    // The catalog is a public endpoint that can be down. The board still refreshes without it.
    const prices = await run(sandbox, 'node_modules/.bin/tsx scripts/prices.ts --json')
      .then((output) => JSON.parse(output) as PriceCheck)
      .catch(() => null);

    const publish = await publishState(sandbox).catch(() => null);

    const pulls = await githubApi<Pull[]>('GET', `/repos/${REPOSITORY}/pulls?state=open&per_page=100`);
    const registrations = [];
    for (const { number, title, head } of pulls.filter((pull) => pull.head.repo?.full_name === REPOSITORY && REGISTRATION_BRANCH.test(pull.head.ref))) {
      registrations.push({ number, title, missing: await registrationMissing(sandbox, base, number, head.ref) });
    }

    const issues = await githubApi<Issue[]>('GET', `/repos/${REPOSITORY}/issues?state=open&per_page=100`);
    const existing = issues.find((issue) => !issue.pull_request && issue.body?.includes(DASHBOARD_MARKER));

    const body = renderDashboard({
      tier1: plan.experiments,
      smokeModels: smoke.experiments.length,
      registrations,
      prices,
      publish,
      running: running === undefined ? runningLine(existing?.body ?? '') : running,
      updatedAt: new Date(),
    });
    const issue = existing
      ? await githubApi<Issue>('PATCH', `/repos/${REPOSITORY}/issues/${existing.number}`, { body })
      : await githubApi<Issue>('POST', `/repos/${REPOSITORY}/issues`, { title: DASHBOARD_TITLE, body });
    return {
      issue: issue.number,
      url: issue.html_url,
      tier1Evals: plan.experiments.reduce((sum, { evals }) => sum + evals, 0),
      registrations: registrations.map(({ number, missing }) => ({ number, missing })),
      priceDrift: prices === null ? 'catalog unreadable' : prices.drift.map(({ name }) => name),
      publish: publish ?? 'unreadable',
    };
  },
});

/** Compares the site's results with main's, the way the publish-results skill does. */
async function publishState(sandbox: Runner): Promise<PublishState> {
  const published = '/tmp/published-results.json';
  await run(sandbox, `curl -fsSL https://raw.githubusercontent.com/nuxt/nuxt.com/main/public/agent-results.json -o ${published}`);
  const { changed, added } = JSON.parse(await run(sandbox, `node scripts/results-diff.mjs ${published} agent-results.json`)) as { changed: boolean; added: string[] };
  const [pull] = changed ? await githubApi<Pull[]>('GET', '/repos/nuxt/nuxt.com/pulls?state=open&head=nuxt:agent/evals-results') : [];
  return { changed, added, pullRequest: pull?.number ?? null };
}

/**
 * The evals each model a registration adds has no result for. main's `sweep
 * plan` runs on main's evals, with only the pull request's experiment files
 * and results copied into a scratch worktree, so none of the pull request's
 * code runs. A branch behind main then counts the evals it has not run yet.
 * null when it cannot tell, like when an experiment is not a plain config.
 */
async function registrationMissing(sandbox: Runner, base: string, number: number, branch: string): Promise<Record<string, string[]> | null> {
  const dir = `/tmp/registration-${number}`;
  try {
    // The branch, not `refs/pull/<n>/head`: GitHub updates that one a moment
    // after a push, and a refresh right after a sweep read the commit before it.
    await run(sandbox, `git fetch -q origin refs/heads/${branch}`);
    const head = (await run(sandbox, 'git rev-parse FETCH_HEAD')).trim();
    const names = (await run(sandbox, `git diff --name-only --diff-filter=A ${base}...${head} -- experiments/`))
      .split('\n').filter(Boolean).map((path) => path.replace(/^experiments\/(.*)\.ts$/, '$1'));
    // A name starting with `-` would reach `sweep plan` as an option.
    if (names.length === 0 || names.some((name) => !/^\w[\w.-]*$/.test(name))) return null;
    const paths = [];
    for (const name of names) {
      paths.push(`experiments/${name}.ts`);
      if ((await sandbox.run({ command: `git cat-file -e ${head}:results/${name}` })).exitCode === 0) paths.push(`results/${name}`);
    }
    await sandbox.run({ command: `git worktree remove --force ${dir}` });
    await run(sandbox, `git worktree prune && git worktree add -q --detach ${dir} ${base} && git -C ${dir} checkout -q ${head} -- ${paths.join(' ')}`);
    const plan = JSON.parse(await run(sandbox, `root=$PWD && cd ${dir} && "$root/node_modules/.bin/tsx" "$root/scripts/sweep.ts" plan ${names.join(' ')} --registration --json`)) as
      { experiments: Array<{ name: string; missing: string[] }> };
    return Object.fromEntries(names.map((name) => [name, plan.experiments.find((experiment) => experiment.name === name)?.missing ?? []]));
  } catch {
    return null;
  } finally {
    await Promise.resolve(sandbox.run({ command: `git worktree remove --force ${dir}` })).catch(() => undefined);
  }
}
