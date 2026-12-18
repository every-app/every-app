import type { DictationKeyChoice, RecordedKey } from "@every-app/desktop-ui";
import { owner } from "./model";

export function preferences() {
  return {
    crm: {
      deals: true,
      currency: "USD",
      retention: "Never",
      tracking: true,
      crossDomain: true,
      limitDomains: true,
      secureCookies: true,
      subdomains: false,
      dnt: true,
      cookieLife: "90 days",
      verified: false,
      otherDomains: [] as string[],
    },
    mail: {
      sender: owner.name,
      useSignature: true,
      automatic: false,
      instructions: "",
      archived: false,
    },
    scribe: {
      detectCalls: true,
      floating: true,
      autoStop: true,
      shortcut: false,
      launchAtLogin: true,
      dictation: true,
      keyChoice: "rightCommand" as DictationKeyChoice,
      customKey: null as RecordedKey | null,
      transcriber: "openai" as "openai" | "local",
      modelReady: true,
    },
    analytics: {
      sharing: false,
      linkPath: "finch-and-fern",
      trackQueryParams: false,
      trackHash: false,
      ignoreDoNotTrack: false,
      outbound: true,
      downloads: true,
      notFound: true,
      blockBots: true,
      blockHosting: false,
      blockedPaths: ["/staff"] as string[],
      archived: false,
    },
    seo: {
      market: "United States",
      distance: "Miles",
      currency: "USD",
      embed: false,
      indexNow: false,
      crawlers: false,
      archived: false,
    },
  };
}
export type Preferences = ReturnType<typeof preferences>;

// Fixed sample rates only. Dollar amounts on actual deal records never change.
export const rates: Record<string, number> = {
  USD: 1,
  CAD: 1.35,
  EUR: 0.92,
  GBP: 0.79,
};
export const currencies = Object.keys(rates);
export function displayMoney(value: number, currency: string, digits = 0) {
  const code = Object.hasOwn(rates, currency) ? currency : "USD";
  return (value * rates[code]).toLocaleString("en-US", {
    style: "currency",
    currency: code,
    minimumFractionDigits: digits,
    maximumFractionDigits: digits,
  });
}
