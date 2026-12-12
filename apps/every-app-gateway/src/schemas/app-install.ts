/** Immutable public conversions; arbitrary hosts/redirects are not an install source. */
export const OSS_NEW_RELEASE_URL = /^https:\/\/oss\.new\/apps\/[a-f0-9]{64}$/;

// Accept only a repository or a specific release tag. Build the actual
// download URL ourselves, just as we do for the latest release.
export const GITHUB_APP_URL =
  /^https:\/\/github\.com\/([A-Za-z0-9][A-Za-z0-9-]{0,38})\/(?!\.{1,2}(?:\/|$))([A-Za-z0-9._-]{1,100}?)(?:\.git)?(?:\/releases\/tag\/([A-Za-z0-9_][A-Za-z0-9_.+-]{0,127}))?\/?$/;
export function isAppInstallUrl(value: string): boolean {
  return OSS_NEW_RELEASE_URL.test(value) || GITHUB_APP_URL.test(value);
}
