import { defaultGitHubAuth, githubChannel } from 'eve/channels/github';
import { actionsInComment, bodyBefore, DASHBOARD_MARKER, dashboardRequest, newlyChecked } from '../lib/dashboard';
import { BOT_NAME, credentials, githubApi, MAINTAINER_GITHUB_ID, REPOSITORY } from '../lib/github';

const EDITS_QUERY = 'query($owner: String!, $name: String!, $number: Int!) { repository(owner: $owner, name: $name) { issue(number: $number) { userContentEdits(first: 10) { nodes { diff } } } } }';

const MENTION = new RegExp(`(^|\\s)@${BOT_NAME}\\b`, 'i');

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
    const body = (issue.raw as { body?: unknown }).body;
    if (typeof body !== 'string' || !body.includes(DASHBOARD_MARKER)) return null;
    const [owner, name] = REPOSITORY.split('/');
    const history = await githubApi<{ data?: { repository?: { issue?: { userContentEdits?: { nodes?: Array<{ diff: string | null } | null> } } } } }>(
      'POST', '/graphql', { query: EDITS_QUERY, variables: { owner, name, number: issue.issueNumber } });
    const before = bodyBefore((history.data?.repository?.issue?.userContentEdits?.nodes ?? []).map((edit) => edit?.diff ?? null), body);
    if (before === null) {
      console.warn(`Dashboard edit on #${issue.issueNumber} is not in its edit history, so no box was read.`);
      return null;
    }
    const actions = newlyChecked(before, body);
    if (actions.length === 0) return null;
    return {
      auth: defaultGitHubAuth(ctx),
      title: `Dashboard: ${actions.map(({ id }) => id).join(', ')}`,
      context: [dashboardRequest(actions, issue.issueNumber)],
    };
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
      if (issue.body?.includes(DASHBOARD_MARKER)) {
        return {
          auth: defaultGitHubAuth(ctx),
          title: `Dashboard: ${actions.map(({ id }) => id).join(', ')}`,
          context: [dashboardRequest(actions, issueNumber)],
        };
      }
    }
    return { auth: defaultGitHubAuth(ctx) };
  },
});
