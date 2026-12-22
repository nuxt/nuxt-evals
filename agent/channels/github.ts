import { defaultGitHubAuth, githubChannel, type GitHubInboundContext } from 'eve/channels/github';
import { actionsInComment, bodyBefore, type BodyEdit, DASHBOARD_MARKER, type DashboardAction, dashboardRequest, newlyChecked, NO_REPLY, reportPullRequest, splitComment } from '../lib/dashboard';
import { BOT_NAME, credentials, githubApi, MAINTAINER_GITHUB_ID, REPOSITORY } from '../lib/github';

const EDITS_QUERY = 'query($owner: String!, $name: String!, $number: Int!, $after: String) { repository(owner: $owner, name: $name) { issue(number: $number) { userContentEdits(first: 20, after: $after) { nodes { diff editedAt } pageInfo { hasNextPage endCursor } } } } }';
/** How far back to look for the edit, 100 edits at most. */
const EDIT_PAGES = 5;

type EditsPage = { data?: { repository?: { issue?: { userContentEdits?: { nodes?: Array<BodyEdit | null>; pageInfo?: { hasNextPage?: boolean; endCursor?: string | null } } } } } };

const MENTION = new RegExp(`(^|\\s)@${BOT_NAME}\\b`, 'i');

/** The auth attribute that carries where a turn reports, so the channel decides it and not the model. */
const REPORT_ON = 'report_pull_request';

/** A turn that runs dashboard actions, from a checked box or a comment. */
function dashboardTurn(ctx: GitHubInboundContext, actions: readonly DashboardAction[], issueNumber: number, dashboard: string) {
  const auth = defaultGitHubAuth(ctx);
  const pullRequest = reportPullRequest(actions, dashboard);
  return {
    auth: pullRequest === null ? auth : { ...auth, attributes: { ...auth.attributes, [REPORT_ON]: String(pullRequest) } },
    title: `Dashboard: ${actions.map(({ id }) => id).join(', ')}`,
    context: [dashboardRequest(actions, issueNumber, pullRequest)],
  };
}

/**
 * The maintainer runs the agent from the Evals Dashboard issue: checking a box
 * is the approval that starts a paid sweep. Comments that mention the bot
 * start a turn too, to ask it something. Nobody else's edit or comment starts
 * a turn, so a public thread can't spend money or put text in front of the
 * model.
 */
export default githubChannel({
  botName: BOT_NAME,
  credentials,
  // The dashboard is one thread, so its turns queue: two checked boxes never
  // run two sweeps at once, which would be rate limited on sandbox creation.
  turnPolicy: 'queue',
  onIssue: async (ctx, issue) => {
    if (issue.action !== 'edited' || ctx.repository.fullName.toLowerCase() !== REPOSITORY) return null;
    if (ctx.sender.id !== MAINTAINER_GITHUB_ID) return null;
    // `issue.raw` is the webhook's issue object, not the whole payload, so the
    // body before the edit (`changes.body.from`) is not there. It comes from
    // the issue's edit history instead.
    const { body, updated_at: editedAt } = issue.raw as { body?: unknown; updated_at?: unknown };
    if (typeof body !== 'string' || typeof editedAt !== 'string' || !body.includes(DASHBOARD_MARKER)) return null;
    const [owner, name] = REPOSITORY.split('/');
    const edits: Array<BodyEdit | null> = [];
    let before: string | null | undefined;
    let after: string | null = null;
    for (let page = 0; page < EDIT_PAGES && before === undefined; page++) {
      const result: EditsPage = await githubApi<EditsPage>('POST', '/graphql', { query: EDITS_QUERY, variables: { owner, name, number: issue.issueNumber, after } });
      const history = result.data?.repository?.issue?.userContentEdits;
      edits.push(...(history?.nodes ?? []));
      const more = history?.pageInfo?.hasNextPage === true && page < EDIT_PAGES - 1;
      before = bodyBefore(edits, { body, editedAt }, !more);
      after = history?.pageInfo?.endCursor ?? null;
    }
    if (typeof before !== 'string') {
      console.warn(`Dashboard edit on #${issue.issueNumber} is not in its edit history, so no box was read.`);
      return null;
    }
    const actions = newlyChecked(before, body);
    if (actions.length === 0) return null;
    return dashboardTurn(ctx, actions, issue.issueNumber, body);
  },
  onComment: async (ctx, comment) => {
    if (ctx.repository.fullName.toLowerCase() !== REPOSITORY) return null;
    if (comment.author?.id !== MAINTAINER_GITHUB_ID || ctx.sender.id !== MAINTAINER_GITHUB_ID) return null;
    if (!MENTION.test(comment.body)) return null;
    // `@nuxt-evals sweep-tier1` on the dashboard does what checking that box
    // does. Only on the dashboard: its thread queues turns, another doesn't.
    const actions = actionsInComment(comment.body);
    const issueNumber = ctx.conversation.issueNumber;
    if (actions.length > 0 && ctx.conversation.kind === 'issue' && issueNumber !== null) {
      const issue = await githubApi<{ body: string | null }>('GET', `/repos/${REPOSITORY}/issues/${issueNumber}`);
      if (issue.body?.includes(DASHBOARD_MARKER)) return dashboardTurn(ctx, actions, issueNumber, issue.body);
    }
    return { auth: defaultGitHubAuth(ctx) };
  },
  events: {
    // Replaces eve's handler, which posts every reply in the thread that
    // started the turn. The sweep of a registration reports on its pull
    // request instead, where the results are reviewed.
    'content.completed': async ({ data }, { channel, session }) => {
      if (data.kind !== 'text' || data.phase !== 'reply' || typeof data.value !== 'string') return;
      const reply = data.value.trim();
      if (reply === NO_REPLY) return;
      const comments = splitComment(reply);
      const pullRequest = session.auth.current?.attributes[REPORT_ON];
      if (typeof pullRequest === 'string') {
        try {
          while (comments.length > 0) {
            await channel.github.request({ method: 'POST', path: `/repos/${REPOSITORY}/issues/${pullRequest}/comments`, body: { body: comments[0] } });
            comments.shift();
          }
        } catch (error) {
          // The report of a paid sweep is never lost: it goes on the dashboard.
          console.warn(`Could not report on #${pullRequest}: ${error instanceof Error ? error.message : error}`);
        }
      }
      for (const comment of comments) await channel.thread.post(comment);
    },
  },
});
