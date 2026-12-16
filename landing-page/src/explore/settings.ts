export type ExploreSettings = {
  EXPLORE_ACCESS_TEAM?: string;
  EXPLORE_ACCESS_AUD?: string;
  EXPLORE_SLACK_WEBHOOK?: string;
  EXPLORE_GITHUB_TOKEN?: string;
};

export const teamName = /^[a-z0-9-]+$/;
export const slackWebhook =
  /^https:\/\/hooks\.slack\.com\/services\/[a-zA-Z0-9_/-]+$/;

// Never collect submissions unless reviewers can sign in and get alerts.
// Public GitHub reads also work without a token at lower rate limits.
export function submissionsEnabled(env: ExploreSettings) {
  return Boolean(
    teamName.test(env.EXPLORE_ACCESS_TEAM ?? "") &&
    env.EXPLORE_ACCESS_AUD?.trim() &&
    slackWebhook.test(env.EXPLORE_SLACK_WEBHOOK ?? ""),
  );
}
