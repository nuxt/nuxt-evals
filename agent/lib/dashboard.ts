/**
 * The Evals Dashboard: one issue on nuxt/nuxt-evals, in the spirit of
 * Renovate's Dependency Dashboard. It lists what the agent can run and the
 * maintainer checks a box to run it. The agent rewrites the whole body after
 * each change, which also unchecks the boxes.
 */

export const DASHBOARD_TITLE = 'Evals Dashboard';
/** Marks the issue as the dashboard, so a title edit doesn't lose it. */
export const DASHBOARD_MARKER = '<!-- nuxt-evals:dashboard -->';

/** What a box asks for. The id lives in an HTML comment next to the box. */
export type DashboardAction =
  | { id: 'sweep-tier1' }
  | { id: 'smoke-tier1' }
  | { id: `sweep-pr-${number}`; pullRequest: number }
  | { id: 'run-model-watch' }
  | { id: 'run-publish-results' }
  | { id: 'fix-prices' }
  | { id: 'refresh' };

const BOX = /^ - \[([ xX])\] <!-- ([a-z0-9-]+) -->/gm;

function boxes(body: string): Map<string, boolean> {
  const found = new Map<string, boolean>();
  for (const match of body.matchAll(BOX)) found.set(match[2], match[1] !== ' ');
  return found;
}

export function parseAction(id: string): DashboardAction | null {
  if (id === 'sweep-tier1' || id === 'smoke-tier1' || id === 'run-model-watch' || id === 'run-publish-results' || id === 'fix-prices' || id === 'refresh') return { id };
  const pull = id.match(/^sweep-pr-(\d+)$/);
  return pull ? { id: id as `sweep-pr-${number}`, pullRequest: Number(pull[1]) } : null;
}

const ACTION_ID = /\b(sweep-tier1|smoke-tier1|sweep-pr-\d+|run-model-watch|run-publish-results|fix-prices|refresh)\b/g;

/** The actions a comment names by id, like `@nuxt-evals sweep-tier1`, in order and once each. */
export function actionsInComment(text: string): DashboardAction[] {
  return [...new Set(text.match(ACTION_ID) ?? [])].flatMap((id) => parseAction(id) ?? []);
}

/** The context a dashboard turn starts with, from a checked box or a comment. */
export function dashboardRequest(actions: readonly DashboardAction[], issueNumber: number, pullRequest: number | null): string {
  return `This turn's request: the maintainer asked for ${actions.map(({ id }) => `\`${id}\``).join(', ')} on the Evals Dashboard (#${issueNumber}). Load the dashboard skill and run exactly these. Earlier requests in this thread were handled by earlier turns. Your reply is posted on ${pullRequest === null ? 'the dashboard' : `pull request #${pullRequest}`}.`;
}

/**
 * The pull request a turn reports on: the one it sweeps, when that is all it
 * does. null for the dashboard. Only a registration the dashboard lists
 * counts: a mistyped number in a comment would post on an unrelated thread.
 */
export function reportPullRequest(actions: readonly DashboardAction[], dashboard: string): number | null {
  const [action] = actions;
  return actions.length === 1 && 'pullRequest' in action && boxes(dashboard).has(action.id) ? action.pullRequest : null;
}

/** GitHub refuses a comment longer than 65536 characters. */
export function splitComment(text: string, limit = 65_536): string[] {
  return text.match(new RegExp(`[\\s\\S]{1,${limit}}`, 'g')) ?? [];
}

/** The whole reply of a turn with nothing to report. The channel posts every other reply. */
export const NO_REPLY = 'NO_REPLY';

/** One entry of an issue's edit history, as GitHub's `userContentEdits` gives it. */
export interface BodyEdit { diff: string | null; editedAt: string }

/**
 * The dashboard body just before the edit that produced `current`, from the
 * issue's edit history, newest first. eve hands `onIssue` the issue alone,
 * without the webhook's `changes`, so the previous body comes from here. The
 * edit is matched by its time and its body, since the maintainer can edit
 * again before this reads the history, and a body can come back. undefined
 * when the edit or the one before it is past `edits` and `complete` is false,
 * so the caller reads more history. null when the history has no such edit.
 */
export function bodyBefore(edits: ReadonlyArray<BodyEdit | null>, current: { body: string; editedAt: string }, complete: boolean): string | null | undefined {
  const normalize = (text: string) => text.replace(/\r\n/g, '\n');
  const at = Date.parse(current.editedAt);
  const index = edits.findIndex((edit) => edit?.diff != null && Date.parse(edit.editedAt) === at && normalize(edit.diff) === normalize(current.body));
  if (index === -1 || index === edits.length - 1) return complete ? null : undefined;
  return edits[index + 1]?.diff ?? null;
}

/** The boxes checked in `after` that were unchecked in `before`, in the order they appear. */
export function newlyChecked(before: string, after: string): DashboardAction[] {
  const previous = boxes(before);
  return [...boxes(after)]
    .filter(([id, checked]) => checked && previous.get(id) === false)
    .flatMap(([id]) => parseAction(id) ?? []);
}

/** The output of `pnpm run prices --json`. */
export interface PriceCheck {
  drift: Array<{ name: string; model: string; fields: Array<{ field: string; ours: number; catalog: number }> }>;
  /** Gateway experiments the catalog no longer lists. */
  missing: string[];
}

function renderPrices(prices: PriceCheck | null, box: (id: string, label: string) => string): string {
  if (prices === null) return '_The AI Gateway catalog could not be read at this refresh._';
  const lines = prices.drift.length === 0
    ? ['No unchecked price differences were found. Fields the catalog does not price, and the differences billing confirmed in `CATALOG_MISMATCHES`, are not listed.']
    : [
        '| Experiment | Ours | Catalog |',
        '|---|---|---|',
        ...prices.drift.map(({ name, fields }) =>
          `| \`${name}\` | ${fields.map(({ field, ours }) => `${field} ${ours}`).join(', ')} | ${fields.map(({ field, catalog }) => `${field} ${catalog}`).join(', ')} |`),
        '',
        box('fix-prices', `Check ${prices.drift.length === 1 ? 'this row' : `these ${prices.drift.length} rows`} against billing, from a few cents to about $0.50 each depending on the model, and open a pull request with the prices billing confirms`),
      ];
  if (prices.missing.length > 0) lines.push('', `Not in the catalog any more: ${prices.missing.map((name) => `\`${name}\``).join(', ')}.`);
  return lines.join('\n');
}

export interface DashboardState {
  /** Tier-1 experiments with evals to run, from `sweep plan --json`. */
  tier1: Array<{ name: string; evals: number; missing: string[] }>;
  /** How many models a tier-1 smoke run covers. */
  smokeModels: number;
  /**
   * Open registration pull requests, with the evals each model they add has
   * no result for. `missing` is null when the refresh could not tell.
   */
  registrations: Array<{ number: number; title: string; missing: Record<string, string[]> | null }>;
  /** `pnpm run prices --json`: rows that differ from the gateway catalog. null when the catalog could not be read. */
  prices: PriceCheck | null;
  /** What is running right now, or null. */
  running: string | null;
  updatedAt: Date;
}

const RUNNING = /<!-- running -->\n(.*)\n<!-- \/running -->/;

/** A running line older than this is from a turn that ended without clearing it. */
const STALE_AFTER_MINUTES = 20;

/**
 * The running line of a dashboard body, kept across refreshes while it is
 * current. Every line carries a UTC time, and a sweep rewrites it every few
 * minutes, so one older than 20 minutes belongs to a turn that ended without
 * clearing it and is dropped.
 */
export function runningLine(body: string, now = new Date()): string | null {
  const line = body.match(RUNNING)?.[1]?.trim();
  if (!line || line === '_Nothing._') return null;
  const times = [...line.matchAll(/(\d{1,2}):(\d{2}) UTC/g)];
  const last = times.at(-1);
  if (!last) return null;
  const minutes = (now.getUTCHours() * 60 + now.getUTCMinutes() - (Number(last[1]) * 60 + Number(last[2])) + 24 * 60) % (24 * 60);
  return minutes <= STALE_AFTER_MINUTES ? line : null;
}

/** `body` with its running line replaced, or null when the body has no running block. */
export function withRunningLine(body: string, line: string): string | null {
  if (!RUNNING.test(body)) return null;
  return body.replace(RUNNING, `<!-- running -->\n${line.replace(/\n/g, ' ')}\n<!-- /running -->`);
}

/**
 * How far one `agent-eval run` pass got, from its log: the attempts it
 * started, and the ones that finished with a ✓ or ✗. Early exit stops the
 * remaining attempts of an eval once one passes, so `finished` can stay below
 * `started`.
 */
export function passProgress(log: string): { started: number; finished: number; passed: number } {
  const started = Number(log.match(/Starting (\d+) eval attempts/)?.[1] ?? 0);
  const results = log.match(/^[✓✗] \S+\/\S+ \[\d+\/\d+\]/gm) ?? [];
  return { started, finished: results.length, passed: results.filter((line) => line.startsWith('✓')).length };
}

/** What a registration still lacks, after its box label. Nothing when the refresh could not tell. */
function registrationProgress(missing: Record<string, string[]> | null, plural: (count: number, word: string) => string): string {
  if (missing === null) return '';
  const left = Object.entries(missing).filter(([, evals]) => evals.length > 0);
  if (left.length === 0) return ', every eval has a result';
  const several = Object.keys(missing).length > 1;
  return `, ${left.map(([name, evals]) =>
    `${several ? `\`${name}\` ` : ''}${plural(evals.length, 'eval')} without a result${evals.length <= 4 ? `: ${evals.join(', ')}` : ''}`).join('; ')}`;
}

export function renderDashboard(state: DashboardState): string {
  const box = (id: string, label: string) => ` - [ ] <!-- ${id} -->${label} \`${id}\``;
  const total = state.tier1.reduce((sum, { evals }) => sum + evals, 0);
  const plural = (count: number, word: string) => `${count} ${word}${count === 1 ? '' : 's'}`;

  const tier1 = state.tier1.length === 0
    ? 'Every tier-1 model has a current result for every eval.'
    : [
        '| Experiment | Evals to run |',
        '|---|---|',
        ...state.tier1.map(({ name, evals, missing }) => `| \`${name}\` | ${evals}${missing.length <= 4 ? `: ${missing.join(', ')}` : ''} |`),
        '',
        box('sweep-tier1', `Run the missing evals (${plural(total, 'eval')})`),
      ].join('\n');

  const registrations = state.registrations.length === 0
    ? 'No registration pull request is open.'
    // GitHub renders `#<n>` with the pull request's title, so the label doesn't repeat it.
    : state.registrations.map(({ number, missing }) => box(`sweep-pr-${number}`, `Sweep #${number}${registrationProgress(missing, plural)}`)).join('\n');

  return [
    DASHBOARD_MARKER,
    'The nuxt-evals agent keeps this issue current. Check a box to run it, or comment `@nuxt-evals` with the box\'s id, like `@nuxt-evals sweep-tier1`. Only the maintainer counts, and every eval run costs money. The agent unchecks the box when it starts, says what is running below, and reports when it is done: on the pull request for the sweep of a registration, here for the rest.',
    '',
    '## Running',
    '',
    '<!-- running -->',
    state.running ?? '_Nothing._',
    '<!-- /running -->',
    '',
    '## Tier 1',
    '',
    'Evals that tier-1 models have not run at their current version, usually after an eval change.',
    '',
    tier1,
    '',
    '## Registrations',
    '',
    'New models the agent registered. A sweep runs every eval for the model and commits the results to its pull request.',
    '',
    registrations,
    '',
    '## Prices',
    '',
    'Rows of `MODEL_PRICING` in `scripts/cost.ts` that differ from the AI Gateway catalog, per 1M tokens. The catalog can differ from billing, so check a row against `usage.cost` from a real call before changing it. A difference billing confirms goes in `CATALOG_MISMATCHES`.',
    '',
    renderPrices(state.prices, box),
    '',
    '## Other',
    '',
    box('smoke-tier1', `Smoke test: one eval per tier-1 model (${plural(state.smokeModels, 'model')}), nothing is committed`),
    box('run-model-watch', 'Check the AI Gateway catalog for new models now'),
    box('run-publish-results', 'Publish the results to nuxt.com now'),
    '',
    '---',
    '',
    // Like Renovate's Dependency Dashboard: the board is only rewritten daily or after a box runs.
    box('refresh', 'Check this box to refresh the dashboard now'),
    '',
    `Updated ${state.updatedAt.toISOString().slice(0, 16).replace('T', ' ')} UTC.`,
    '',
  ].join('\n');
}
