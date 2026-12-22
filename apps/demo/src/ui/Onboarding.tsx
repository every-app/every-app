import { track } from "../usage";
import { ArrowUpRightIcon } from "@phosphor-icons/react";
import { btnClass } from "@/client/components/optic";
import everyApp from "../../../../LICENSE?raw";
import analytics from "../../licenses/OpenAnalytics.txt?raw";
import crm from "../../licenses/OpenCRM.txt?raw";
import mail from "../../licenses/OpenMail.txt?raw";
import seo from "../../licenses/OpenSEO.txt?raw";

export function QuickStartLink() {
  return (
    <a
      className={btnClass("quiet") + " intro-setup"}
      href="https://everyapp.com/docs/quickstart"
      onClick={() => track("setup_interest", { source: "intro" })}
      target="_blank"
      rel="noopener noreferrer"
    >
      Set up EveryApp
      <ArrowUpRightIcon aria-hidden size={13} />
    </a>
  );
}

export function Notices() {
  return (
    <details className="demo-notices">
      <summary>Software licenses</summary>
      <pre tabIndex={0}>
        {[
          "EveryApp Gateway and OpenScribe’s Mac interface\n" + everyApp,
          "OpenCRM\n" + crm,
          "OpenAnalytics\n" + analytics,
          "OpenSEO\n" + seo,
          "OpenMail search parser\nCopyright (c) 2026 Cloudflare, Inc.\nAdapted for this demo.\n" +
            mail,
        ].join("\n\n")}
      </pre>
    </details>
  );
}
