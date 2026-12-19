import { ArrowRight } from "lucide-react";
import { intercept, type Open } from "./layout";

const examples = [
  {
    id: "build",
    headline: "Build powerful tools unique to you",
    description:
      "Turn EveryApp into the operating system for your business. Ask one question across all your apps and automate the reports you need every week.",
    title: "Your mission control dashboard",
    action: "See the mission control prompt",
    brief:
      "Ask the user about all the different data sources that they check across each app. Which questions do they wish they could have answered in one place? Propose a plan for creating one central mission control for them to view data across these apps and ask them if there are any common tasks that you could help automate.",
  },
  {
    id: "alternative",
    headline: "Replace a subscription",
    description:
      "Pick a tool you pay for or one you’ve always wanted to try. Use AI to create an alternative with just the features your team needs.",
    title: "Replace a subscription",
    action: "See the replacement prompt",
    brief:
      "Ask the user to list apps they'd like to replace and evaluate whether you can build a replacement for them. Narrow down which features they actually need rather than try to get full parity. Make sure you research the websites before proposing a full plan, but you can ask the user about which features they use first",
  },
];

export function BuildExamples({ open }: { open: Open }) {
  return (
    <div className="build frame">
      {examples.map(({ id, headline, description, title, brief, action }) => (
        <section
          id={id}
          className="build-text"
          key={id}
          aria-labelledby={id + "-title"}
        >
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
                  source: id === "build" ? "mission_control" : "replacement",
                });
            }}
          >
            {action}
            <ArrowRight size={16} aria-hidden="true" />
          </a>
        </section>
      ))}
    </div>
  );
}
