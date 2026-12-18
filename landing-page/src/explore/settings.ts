export type ExploreSettings = {
  EXPLORE_REVIEW_KEY?: string;
  EXPLORE_SUBMISSIONS?: string;
  EXPLORE_SLACK_WEBHOOK?: string;
  EXPLORE_GITHUB_TOKEN?: string;
};

export const slackWebhook =
  /^https:\/\/hooks\.slack\.com\/services\/[a-zA-Z0-9_/-]+$/;

// Connect and test the staff app before opening the public form.
export function reviewKey(env: ExploreSettings) {
  const key = env.EXPLORE_REVIEW_KEY;
  return key && /^[a-f0-9]{64}$/.test(key) ? key : undefined;
}
export function submissionsEnabled(env: ExploreSettings) {
  // Manual review is supported. A broken alert configuration must not
  // silently switch a team that expects notifications to manual review.
  return Boolean(
    reviewKey(env) &&
    env.EXPLORE_SUBMISSIONS === "open" &&
    (env.EXPLORE_SLACK_WEBHOOK === undefined ||
      slackWebhook.test(env.EXPLORE_SLACK_WEBHOOK)),
  );
}
