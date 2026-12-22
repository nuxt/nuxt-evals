/** Run with: pnpm test:agent */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { actionsInComment, bodyBefore, dashboardRequest, newlyChecked, passProgress, publishPulls, renderDashboard, reportPullRequest, runningLine, splitComment, withRunningLine } from './dashboard.ts';

const state = {
  tier1: [{ name: 'gemini-4-carbon', evals: 2, missing: ['nuxt-020-fix-nuxt-module', 'nuxt-021-custom-fetch-client'] }],
  smokeModels: 12,
  registrations: [{ number: 71, title: 'feat(experiments): add kimi-k4', missing: null }],
  prices: { drift: [], missing: [] },
  publish: { changed: false, added: [], own: null, others: [] },
  running: null,
  updatedAt: new Date('2026-11-25T11:00:00Z'),
};

const check = (body: string, id: string) => body.replace(` - [ ] <!-- ${id} -->`, ` - [x] <!-- ${id} -->`);

test('a newly checked box becomes its action', () => {
  const body = renderDashboard(state);
  assert.deepEqual(newlyChecked(body, check(body, 'sweep-tier1')), [{ id: 'sweep-tier1' }]);
  assert.deepEqual(newlyChecked(body, check(body, 'sweep-pr-71')), [{ id: 'sweep-pr-71', pullRequest: 71 }]);
  assert.deepEqual(
    newlyChecked(body, check(check(body, 'smoke-tier1'), 'run-model-watch')),
    [{ id: 'smoke-tier1' }, { id: 'run-model-watch' }],
  );
});

test('editing anything else starts nothing', () => {
  const body = renderDashboard(state);
  assert.deepEqual(newlyChecked(body, body.replace('Tier 1', 'Tier one')), []);
  // A box that was already checked, or one that appears checked out of nowhere.
  const checked = check(body, 'sweep-tier1');
  assert.deepEqual(newlyChecked(checked, checked), []);
  assert.deepEqual(newlyChecked(body, `${body}\n - [x] <!-- sweep-pr-99 -->Sweep #99`), []);
  // Unknown ids are dropped.
  assert.deepEqual(newlyChecked(' - [ ] <!-- rm-rf -->x', ' - [x] <!-- rm-rf -->x'), []);
});

test('the running line survives a refresh while it is current', () => {
  const running = renderDashboard({ ...state, running: 'Sweep of #71 started 11:00 UTC.' });
  assert.equal(runningLine(running, new Date('2026-11-25T11:15:00Z')), 'Sweep of #71 started 11:00 UTC.');
  // Left behind by a turn that ended without clearing it.
  assert.equal(runningLine(running, new Date('2026-11-25T13:00:00Z')), null);
  // Across midnight.
  const late = renderDashboard({ ...state, running: 'Sweep of #71: pass 1 of 4. Checked 23:55 UTC.' });
  assert.equal(runningLine(late, new Date('2026-11-26T00:05:00Z')), 'Sweep of #71: pass 1 of 4. Checked 23:55 UTC.');
  // No time, no way to tell: dropped.
  assert.equal(runningLine(renderDashboard({ ...state, running: 'Sweep of tier 1 started (sweep-tier1).' })), null);
  assert.equal(runningLine(renderDashboard(state)), null);
});

test('a comment names actions by id', () => {
  assert.deepEqual(actionsInComment('@nuxt-evals sweep-tier1'), [{ id: 'sweep-tier1' }]);
  assert.deepEqual(actionsInComment('@nuxt-evals sweep-pr-71 then run-publish-results, sweep-pr-71'), [
    { id: 'sweep-pr-71', pullRequest: 71 },
    { id: 'run-publish-results' },
  ]);
  assert.deepEqual(actionsInComment('@nuxt-evals refresh'), [{ id: 'refresh' }]);
  assert.deepEqual(actionsInComment('@nuxt-evals what is left?'), []);
  assert.deepEqual(actionsInComment('@nuxt-evals not-sweep-tier1x'), []);
});

test('a progress line replaces the running line and nothing else', () => {
  const body = renderDashboard(state);
  const updated = withRunningLine(body, 'Sweep of tier 1: gemini-4-carbon, pass 1/4, 3 of 8 runs finished.');
  assert.equal(updated!.includes('Sweep of tier 1: gemini-4-carbon, pass 1/4, 3 of 8 runs finished.'), true);
  assert.equal(updated!.replace(/<!-- running -->\n.*\n/, ''), body.replace(/<!-- running -->\n.*\n/, ''));
  assert.equal(withRunningLine('no dashboard here', 'x'), null);
});

test('pass progress comes from the agent-eval log', () => {
  const log = [
    'Starting 8 eval attempts concurrently (2 evals × 4 runs)',
    'Running gemini-4-carbon/nuxt-020-fix-nuxt-module [1/4] [vercel-ai-gateway/opencode]...',
    '✗ gemini-4-carbon/nuxt-020-fix-nuxt-module [1/4] (vercel-ai-gateway/opencode) (996.1s) - fetch failed',
    '✓ gemini-4-carbon/nuxt-021-custom-fetch-client [2/4] (vercel-ai-gateway/opencode) (412.0s)',
    '✗ nuxt-020-fix-nuxt-module: 0/1 passed (0%)',
  ].join('\n');
  assert.deepEqual(passProgress(log), { started: 8, finished: 2, passed: 1 });
  assert.deepEqual(passProgress(''), { started: 0, finished: 0, passed: 0 });
});

test('an empty tier 1 has no sweep box', () => {
  const body = renderDashboard({ ...state, tier1: [], registrations: [] });
  assert.equal(body.includes('<!-- sweep-tier1 -->'), false);
  assert.match(body, /Every tier-1 model has a current result/);
});

test('prices that differ from the catalog get a row and a fix-prices box', () => {
  const body = renderDashboard({
    ...state,
    prices: {
      drift: [{ name: 'gemini-4-argon', model: 'google/gemini-4-argon', fields: [{ field: 'input', ours: 2, catalog: 4 }, { field: 'output', ours: 10, catalog: 20 }] }],
      missing: ['minimax-m4'],
    },
  });
  assert.match(body, /\| `gemini-4-argon` \| input 2, output 10 \| input 4, output 20 \|/);
  assert.match(body, /Tier-1 models not in the catalog any more: `minimax-m4`\./);
  assert.match(body, / - \[ \] <!-- fix-prices -->Check this row against billing/);
  assert.deepEqual(newlyChecked(body, check(body, 'fix-prices')), [{ id: 'fix-prices' }]);
  assert.deepEqual(actionsInComment('@nuxt-evals fix-prices'), [{ id: 'fix-prices' }]);
  // Nothing to fix, nothing to check.
  assert.match(renderDashboard(state), /^No unchecked difference from the AI Gateway catalog\.$/m);
  assert.equal(renderDashboard(state).includes('MODEL_PRICING'), false);
  assert.equal(renderDashboard(state).includes('<!-- fix-prices -->'), false);
  assert.match(renderDashboard({ ...state, prices: null }), /could not be read/);
});

test('the publish box only shows when the agent can publish something', () => {
  const publish = (next: object) => renderDashboard({ ...state, publish: { ...state.publish, changed: true, ...next } });
  const hasBox = (body: string) => body.includes('<!-- run-publish-results -->');
  assert.equal(hasBox(renderDashboard(state)), false);
  assert.match(renderDashboard(state), /The site has the current results\./);
  assert.match(renderDashboard({ ...state, publish: null }), /could not be compared/);

  const behind = publish({ added: ['`MiniMax M4`', '`Claude Opus 5.6`'] });
  assert.match(behind, /^Not on the site yet: `MiniMax M4` and `Claude Opus 5\.6`\.$/m);
  assert.deepEqual(newlyChecked(behind, check(behind, 'run-publish-results')), [{ id: 'run-publish-results' }]);
  assert.match(publish({}), /The site has older results than `main`\./);
  assert.match(publish({ own: 2800 }), /<!-- run-publish-results -->Update nuxt\.com#2800/);

  const blocked = publish({ added: ['`MiniMax M4`'], others: [2779] });
  assert.equal(hasBox(blocked), false);
  assert.match(blocked, /can't publish while \[nuxt\.com#2779\]\(https:\/\/redirect\.github\.com\/nuxt\/nuxt\.com\/pull\/2779\) changes/);
});

test('only the pull requests that change the published file count', () => {
  const pull = (number: number, headRefName: string, path: string, nameWithOwner = 'nuxt/nuxt.com') =>
    ({ number, headRefName, headRepository: { nameWithOwner }, files: { nodes: [{ path }] } });
  assert.deepEqual(publishPulls([
    pull(1, 'docs/typo', 'README.md'),
    pull(2, 'agent/evals-results', 'public/agent-results.json'),
    pull(3, 'feat/agents-page', 'public/agent-results.json'),
    // The agent's branch name on a fork is someone else's.
    pull(4, 'agent/evals-results', 'public/agent-results.json', 'someone/nuxt.com'),
  ]), { own: 2, others: [3, 4] });
  assert.deepEqual(publishPulls([]), { own: null, others: [] });
});

test('a registration box names its pull request once', () => {
  const body = renderDashboard(state);
  assert.match(body, /^ - \[ \] <!-- sweep-pr-71 -->Sweep #71 `sweep-pr-71`$/m);
  assert.equal(body.includes('add kimi-k4'), false);
});

test('a registration box says which evals its model has no result for', () => {
  const registration = (missing: Record<string, string[]>) =>
    renderDashboard({ ...state, registrations: [{ number: 88, title: 'feat(experiments): add glm-5.4', missing }] });
  assert.match(registration({ 'glm-5.4': ['nuxt-004-error-handling', 'nuxt-021-custom-fetch-client'] }),
    /^ - \[ \] <!-- sweep-pr-88 -->Sweep #88, 2 evals without a result: nuxt-004-error-handling, nuxt-021-custom-fetch-client `sweep-pr-88`$/m);
  assert.match(registration({ 'glm-5.4': [] }), /^ - \[ \] <!-- sweep-pr-88 -->#88 has a result for every eval and can be reviewed\. .* `sweep-pr-88`$/m);
  const many = Array.from({ length: 32 }, (_, index) => `nuxt-${index}`);
  assert.match(registration({ 'glm-5.4': many }), /Sweep #88, 32 evals without a result `sweep-pr-88`/);
  // A pull request that adds two models names the one that is missing evals.
  assert.match(registration({ 'glm-5.4': [], 'glm-5.4-air': ['nuxt-004-error-handling'] }),
    /Sweep #88, `glm-5.4-air` 1 eval without a result: nuxt-004-error-handling `sweep-pr-88`/);
});

test('only the sweep of one registration reports on its pull request', () => {
  const registrations = [120, 121].map((number) => ({ number, title: 'feat(experiments): add kimi-k4', missing: null }));
  const body = renderDashboard({ ...state, registrations });
  const target = (text: string) => reportPullRequest(actionsInComment(text), body);
  assert.equal(target('sweep-pr-120'), 120);
  // A number the dashboard doesn't list can be any issue.
  assert.equal(target('sweep-pr-12'), null);
  assert.equal(target('sweep-tier1'), null);
  assert.equal(target('refresh'), null);
  // Several boxes get one reply, so it stays on the dashboard.
  assert.equal(target('sweep-pr-120 sweep-pr-121'), null);
  assert.equal(target('sweep-pr-120 refresh'), null);
  assert.equal(reportPullRequest([], body), null);
  assert.match(dashboardRequest(actionsInComment('sweep-pr-120'), 72, 120), /posted on pull request #120\.$/);
  assert.match(dashboardRequest(actionsInComment('sweep-tier1'), 72, null), /posted on the dashboard\.$/);
});

test('a long report is split, and nothing of it is lost', () => {
  assert.deepEqual(splitComment(''), []);
  assert.deepEqual(splitComment('one\ntwo'), ['one\ntwo']);
  const long = 'a line\n'.repeat(20_000);
  const parts = splitComment(long);
  assert.equal(parts.length, 3);
  assert.ok(parts.every((part) => part.length <= 65_536));
  assert.equal(parts.join(''), long);
});

test('the refresh box rewrites the board and nothing else', () => {
  const body = renderDashboard(state);
  assert.match(body, /^ - \[ \] <!-- refresh -->Check this box to refresh the dashboard now `refresh`$/m);
  assert.deepEqual(newlyChecked(body, check(body, 'refresh')), [{ id: 'refresh' }]);
});

test('the body before an edit comes from the edit history', () => {
  const unchecked = renderDashboard(state);
  const tier1 = check(unchecked, 'sweep-tier1');
  const both = check(tier1, 'refresh');
  const at = (minute: number) => `2026-12-10T09:${String(minute).padStart(2, '0')}:00Z`;
  const edit = (diff: string, minute: number) => ({ diff, editedAt: at(minute) });
  // Newest first, like GitHub's userContentEdits: the maintainer's check, then the agent's rewrite.
  const history = [edit(tier1, 31), edit(unchecked, 30), edit('older', 29)];
  assert.equal(bodyBefore(history, { body: tier1, editedAt: at(31) }, true), unchecked);
  assert.deepEqual(newlyChecked(bodyBefore(history, { body: tier1, editedAt: at(31) }, true)!, tier1), [{ id: 'sweep-tier1' }]);
  // GitHub can store the body with CRLF line endings.
  assert.equal(bodyBefore([edit(tier1.replace(/\n/g, '\r\n'), 31), edit(unchecked, 30)], { body: tier1, editedAt: at(31) }, true), unchecked);
  // Edits made before the history is read: U, A, AB, A. The first webhook still pairs A with U.
  const later = [edit(tier1, 34), edit(both, 33), edit(tier1, 31), edit(unchecked, 30)];
  assert.equal(bodyBefore(later, { body: tier1, editedAt: at(31) }, true), unchecked);
  // The edit, or the one before it, past this page: read the next one.
  assert.equal(bodyBefore([edit(both, 33)], { body: tier1, editedAt: at(31) }, false), undefined);
  assert.equal(bodyBefore([edit(both, 33), edit(tier1, 31)], { body: tier1, editedAt: at(31) }, false), undefined);
  // Not in the whole history, or the issue's first body.
  assert.equal(bodyBefore([edit(both, 33)], { body: tier1, editedAt: at(31) }, true), null);
  assert.equal(bodyBefore([edit(tier1, 31)], { body: tier1, editedAt: at(31) }, true), null);
});
