import { track } from "../usage";
import { useEffect, useRef, useState } from "react";
import { ArrowUpRightIcon, CheckIcon, CopyIcon } from "@phosphor-icons/react";
import { Btn, btnClass, GlassDialog } from "@/client/components/optic";
import setupPrompt from "../../../../landing-page/content/docs/setup-prompt.txt?raw";
import tree from "../../../../landing-page/public/transparent-logo-256.png";
import everyApp from "../../../../LICENSE?raw";
import analytics from "../../licenses/OpenAnalytics.txt?raw";
import crm from "../../licenses/OpenCRM.txt?raw";
import mail from "../../licenses/OpenMail.txt?raw";
import seo from "../../licenses/OpenSEO.txt?raw";

export function QuickStartLink({ intro = false }: { intro?: boolean }) {
  return (
    <a
      className={intro ? btnClass("quiet") + " intro-setup" : undefined}
      href="https://everyapp.com/docs/quickstart"
      onClick={() =>
        track("setup_interest", { source: intro ? "intro" : "guide" })
      }
      target="_blank"
      rel="noopener noreferrer"
    >
      {intro ? "Set up EveryApp" : "Quick start guide"}
      <ArrowUpRightIcon aria-hidden size={13} />
    </a>
  );
}

export function SetupPrompt() {
  const [manual, setManual] = useState(false);
  const [copied, setCopied] = useState(false);
  const [selected, setSelected] = useState(false);
  const source = useRef<HTMLPreElement>(null);
  const timer = useRef<number | undefined>(undefined);
  useEffect(() => () => window.clearTimeout(timer.current), []);
  function selectPrompt() {
    const selection = window.getSelection();
    if (!source.current || !selection) return;
    selection.selectAllChildren(source.current);
    // Chromium drops the final newline from the rendered selection string.
    setSelected(
      selection.rangeCount > 0 &&
        selection.getRangeAt(0).toString() === setupPrompt,
    );
  }

  async function copy() {
    window.clearTimeout(timer.current);
    try {
      await navigator.clipboard.writeText(setupPrompt);
      track("setup_interest", { source: "copy" });
      setCopied(true);
      timer.current = window.setTimeout(() => setCopied(false), 4000);
    } catch {
      setCopied(false);
      setSelected(false);
      setManual(true);
    }
  }
  return (
    <>
      <aside className="demo-setup" aria-label="Set up EveryApp">
        <img src={tree} alt="" />
        <div>
          <strong>
            {copied ? "Paste into your agent" : "Set up EveryApp"}
          </strong>
          <QuickStartLink />
        </div>
        <Btn
          variant="quiet"
          onClick={copy}
          icon={copied ? <CheckIcon /> : <CopyIcon />}
          aria-live="polite"
        >
          {copied ? "Copied" : "Copy prompt"}
        </Btn>
      </aside>
      {manual && (
        <GlassDialog
          size="lg"
          className="setup-reader"
          title="Copy the setup prompt"
          description={
            <span role="status">
              {selected
                ? "Prompt selected. Use your device’s Copy command."
                : "Your browser blocked copying. Select the prompt and copy it manually."}
            </span>
          }
          onClose={() => setManual(false)}
          actions={
            <>
              <Btn variant="quiet" onClick={() => setManual(false)}>
                Done
              </Btn>
              <Btn variant="primary" onClick={selectPrompt}>
                Select all
              </Btn>
            </>
          }
        >
          <pre
            className="setup-document"
            aria-label="Setup prompt"
            tabIndex={0}
            ref={source}
          >
            {setupPrompt}
          </pre>
        </GlassDialog>
      )}
    </>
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
