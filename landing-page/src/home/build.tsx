import { useState } from "react";
import { ArrowLeft, ArrowRight } from "lucide-react";
import { intercept, type Open } from "./layout";
import { Print } from "./print";

const sourceIcons = {
  Billing: "billing",
  Usage: "analytics",
  Support: "support",
  Surveys: "survey",
  CRM: "crm",
  Meetings: "scribe",
  Email: "mail",
  Store: "store",
  Ads: "analytics",
  Hiring: "crm",
  Interviews: "scribe",
  Scorecards: "form",
  Shipping: "store",
  Analytics: "analytics",
} as const;

const questions = [
  {
    question: "How much renewal revenue is at risk?",
    value: "$24,000",
    detail: "3 renewals with low usage and open tickets",
    sources: ["Billing", "Usage", "Support"],
  },
  {
    question: "What do our biggest customers want?",
    value: "Bulk editing",
    detail: "7 of our top 10 accounts asked for it",
    sources: ["Billing", "CRM", "Surveys"],
  },
  {
    question: "How many leads need a follow-up?",
    value: "8 leads",
    detail: "No email since last week’s demo",
    sources: ["CRM", "Meetings", "Email"],
  },
  {
    question: "What did our launch earn after ads?",
    value: "$15,620",
    detail: "$18,420 in sales − $2,800 in ads",
    sources: ["Billing", "Store", "Ads"],
  },
  {
    question: "Where is hiring getting stuck?",
    value: "Feedback",
    detail: "4 of 12 interviews are missing scores",
    sources: ["Hiring", "Interviews", "Scorecards"],
  },
  {
    question: "Why are we issuing refunds?",
    value: "Late delivery",
    detail: "18 of 25 refunds were for late orders",
    sources: ["Shipping", "Support", "Billing"],
  },
  {
    question: "Where do paying customers come from?",
    value: "Search",
    detail: "42 of 60 new paying customers",
    sources: ["Analytics", "CRM", "Billing"],
  },
] as const;

function Orbit() {
  const [index, setIndex] = useState(0);
  const { question, value, detail, sources } = questions[index];
  function move(by: number) {
    setIndex((i) => (i + by + questions.length) % questions.length);
  }
  return (
    <div
      className="build-sample"
      role="group"
      aria-label="Mission control demo"
    >
      <div className="orbit">
        <svg
          className="orbit-rings"
          viewBox="0 0 520 284"
          fill="none"
          stroke="currentColor"
          aria-hidden="true"
        >
          {Array.from({ length: 10 }, (_, i) => (
            <ellipse
              key={i}
              cx="260"
              cy="142"
              rx={226 - i * 2}
              ry={88 + i * 4}
              transform={`rotate(${i * 2.4 - 15} 260 142)`}
              opacity={0.23 + i * 0.042}
            />
          ))}
        </svg>
        {sources.map((source) => (
          <div className="orbit-source" key={source} aria-hidden="true">
            <Print id={sourceIcons[source]} />
            {source}
          </div>
        ))}
        <div className="orbit-value" aria-hidden="true">
          <strong>{value}</strong>
          <small>{detail}</small>
        </div>
      </div>
      <div className="orbit-question">
        <button
          type="button"
          aria-label="Previous question"
          onClick={() => move(-1)}
        >
          <ArrowLeft size={18} aria-hidden="true" />
        </button>
        <h3 aria-live="polite" aria-atomic="true">
          {question}
          <span className="sr-only">
            {" "}
            {value}. {detail}. Sources include {sources.join(", ")}.
          </span>
        </h3>
        <button
          type="button"
          aria-label="Next question"
          onClick={() => move(1)}
        >
          <ArrowRight size={18} aria-hidden="true" />
        </button>
      </div>
    </div>
  );
}

const replacements = [
  {
    name: "Form builder",
    icon: "form",
    example: "Check each lead’s budget before offering a call.",
  },
  {
    name: "Applicant tracker",
    icon: "crm",
    example: "Collect interview notes and compare candidates side by side.",
  },
  {
    name: "Survey",
    icon: "survey",
    example: "Learn from your customers. Ask what they’d change first.",
  },
] as const;

function ReplacementExamples() {
  return (
    <ul
      className="build-sample replacements"
      aria-label="Subscriptions you could replace"
    >
      {replacements.map(({ name, icon, example }) => (
        <li key={icon}>
          <Print id={icon} />
          <div>
            <h3>{name}</h3>
            <p>{example}</p>
          </div>
        </li>
      ))}
    </ul>
  );
}

const examples = [
  {
    id: "build",
    headline: "Build powerful tools unique to you",
    description:
      "Turn EveryApp into mission control for your business. Ask one question across all your apps and automate the reports you need every week.",
    title: "Your mission control dashboard",
    action: "See the mission control prompt",
    brief:
      "Ask the user about all the different data sources that they check across each app. Which questions do they wish they could have answered in one place? Propose a plan for creating one central mission control for them to view data across these apps and ask them if there are any common tasks that you could help automate.",
    Sample: Orbit,
  },
  {
    id: "alternative",
    headline: "Replace a subscription",
    description:
      "Pick a tool you pay for or one you’ve always wanted to try. Use AI to create an open source alternative with just the features your team needs.",
    title: "Replace a subscription",
    action: "See the replacement prompt",
    brief:
      "Ask the user to list apps they'd like to replace and evaluate whether you can build a replacement for them. Narrow down which features they actually need rather than try to get full parity. Make sure you research the websites before proposing a full plan, but you can ask the user about which features they use first",
    Sample: ReplacementExamples,
  },
];

export function BuildExamples({ open }: { open: Open }) {
  return (
    <>
      {examples.map(
        ({ id, headline, description, title, brief, action, Sample }) => (
          <section
            id={id}
            className="build frame"
            key={id}
            aria-labelledby={id + "-title"}
          >
            <div className="build-text">
              <h2 id={id + "-title"}>{headline}</h2>
              <p>{description}</p>
              <a
                className="text-link"
                href="/docs/create-an-app"
                onClick={(e) => {
                  if (intercept(e))
                    open({
                      screen: "build",
                      title,
                      brief,
                      source:
                        id === "build" ? "mission_control" : "replacement",
                    });
                }}
              >
                {action}
                <ArrowRight size={16} aria-hidden="true" />
              </a>
            </div>
            <Sample />
          </section>
        ),
      )}
    </>
  );
}
