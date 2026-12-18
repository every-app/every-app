import type {
  Attendee,
  Folder,
  Segment,
  Template,
} from "@every-app/desktop-ui";
import { daysFrom, owner, type Contact, type Meeting } from "./model";

export const folders: Folder[] = [
  {
    id: "outreach",
    name: "Editorial calls",
    space: "private",
    defaultTemplateId: "sales",
  },
  {
    id: "community",
    name: "Community",
    space: "private",
    defaultTemplateId: "general",
  },
  {
    id: "operations",
    name: "Product",
    space: "team",
    defaultTemplateId: "general",
  },
];
export const templates: Template[] = [
  {
    id: "general",
    name: "General meeting",
    instructions: "Summarize the conversation, decisions and next steps.",
    builtIn: true,
    visibility: "private",
    mine: false,
  },
  {
    id: "sales",
    name: "Outreach call",
    instructions:
      "Capture the editor’s audience, deadline, requested link and next steps.",
    builtIn: true,
    visibility: "private",
    mine: false,
  },
  {
    id: "actions",
    name: "Action items",
    instructions: "List the decisions and who will follow up.",
    builtIn: true,
    visibility: "private",
    mine: false,
  },
];
export function guests(contact?: Contact): Attendee[] {
  return [
    { ...owner, self: true },
    contact
      ? { name: contact.name, email: contact.email, self: false }
      : { name: "Rae Park", email: "rae@openseo.example", self: false },
  ];
}

export function segments(lines: string[], duration: number): Segment[] {
  const step = duration / lines.length;
  return lines.map((text, i) => ({
    text,
    seq: i,
    startedMs: Math.floor(step * i),
    endedMs: Math.floor(step * (i + 0.9)),
    speaker: i % 2 === 0 ? "me" : "them",
  }));
}

export function meeting(
  id: string,
  title: string,
  at: number,
  contact?: Contact,
): Meeting {
  const start = new Date(at).toISOString();
  return {
    id,
    title,
    startsAt: start,
    endsAt: null,
    status: "recording",
    visibility: "private",
    ownerUserId: "owner",
    ownerEmail: owner.email,
    attendeeCount: 2,
    mine: true,
    attendees: guests(contact),
    folders: [],
    template: { ...templates[0], chosen: false },
    segments: [],
    speakers: { me: "Me", them: contact?.name ?? "Rae Park", guests: null },
    notes: null,
    jottings: null,
    shareLinks: [],
    contactId: contact?.id,
  };
}
type Call = [string, string, string, string, string, string[], string];
const calls: Call[] = [
  [
    "mara",
    "Stack Weekly · free SEO tools",
    "outreach",
    "Mara is updating Tuesday’s roundup. Readers want to see which sites link to their own domain.",
    "Link straight to the **backlink checker**. The article goes live on Tuesday. Check the published link on Wednesday.",
    [
      "What are readers trying to do when they open the article?",
      "They want to know who links to their site. Most have never done a backlink check.",
      "Then I’d send them to our backlink checker. They can start with their own domain.",
      "That’s better than sending them to a list of tools. When can you send the URL?",
      "I’ll reply with the exact link today. Is Tuesday still the publication date?",
      "Yes. Give us until Wednesday morning to update the archive too.",
    ],
    "Send Mara the direct link and check the roundup on Wednesday.",
  ],
  [
    "leo",
    "North Pier · keyword research",
    "outreach",
    "Leo is comparing keyword tools for founders.",
    "Use the same phrase for every tool. Show volume and difficulty side by side.",
    [
      "Which phrase did you pick?",
      "Open source SEO. It’s broad enough for a few interesting results.",
      "I can send a screenshot of the keyword generator.",
      "Please do. We’re publishing next week.",
    ],
    "Send Leo a screenshot and the keyword generator link.",
  ],
  [
    "nia",
    "Hearthline · founder toolkit",
    "community",
    "Nia is collecting tools that founders can run themselves.",
    "The directory needs a license, setup guide and project URL.",
    [
      "What makes a useful entry?",
      "A short description and a link to the source.",
      "I’ll include the setup guide too.",
      "Perfect, I’ll add that to the next digest.",
    ],
    "Review the OpenSEO entry before Friday.",
  ],
  [
    "owen",
    "Cloudbank · self-hosting workshop",
    "community",
    "Owen wants a short hands-on session.",
    "Use the self-hosted OpenSEO instance and a sample project.",
    [
      "What should we show first?",
      "Start with the first site audit.",
      "I can also show a tracked search.",
      "Let’s keep ten minutes for questions.",
    ],
    "Agree on a date and share the agenda.",
  ],
  [
    "eli",
    "Weekly product review",
    "operations",
    "The report export contains duplicate referring domains.",
    "Normalize domains before grouping backlinks.",
    [
      "Can we reproduce the duplicates?",
      "Yes, the hostnames differ in casing.",
      "Let’s lowercase them before grouping.",
      "I’ll add a test with both versions.",
    ],
    "Review the export with Eli.",
  ],
  [
    "remy",
    "Blue Hour · backlink walkthrough",
    "outreach",
    "The handbook now links to the checker.",
    "Compare referral traffic with visits from search.",
    [
      "How does the article look?",
      "The link sits next to the example domain.",
      "I’ll check the visits from your site.",
      "Great, let me know what people try.",
    ],
    "Save a referral report for Blue Hour Dev.",
  ],
  [
    "kit",
    "Design review · site audit PDF",
    "operations",
    "The summary should fit on the first page.",
    "Use a narrow layout to test the charts.",
    [
      "Where does the page break?",
      "In the middle of the score.",
      "Can we move the summary higher?",
      "Yes, I’ll shorten the header.",
    ],
    "Check the next export on mobile.",
  ],
  [
    "esme",
    "Index Journal · rank tracking",
    "outreach",
    "Esme is comparing rank trackers.",
    "Show one keyword over the last month.",
    [
      "Which metric should we show?",
      "Position over time.",
      "Can we use one domain?",
      "Yes, keep the comparison simple.",
    ],
    "Send a rank history example.",
  ],
];
export function recordings(now: number, contacts: Contact[]): Meeting[] {
  return calls.map(([id, title, folder, summary, detail, lines, action], i) => {
    const start = new Date(daysFrom(now, -(i + 1))).setHours(
      9 + (i % 7),
      [30, 0, 15, 45][i % 4],
      0,
      0,
    );
    const duration = lines.length * 17000;
    const event = meeting(
      id,
      title,
      start,
      contacts.find((c) => c.id === id),
    );
    const end = new Date(start + duration).toISOString();
    const group = folders.find((f) => f.id === folder)!;
    const template = templates.find((t) => t.id === group.defaultTemplateId)!;
    return {
      ...event,
      endsAt: end,
      status: "done",
      visibility: group.space,
      folders: [group],
      template: { id: template.id, name: template.name, chosen: false },
      segments: segments(lines, duration),
      action,
      jottings: {
        markdown:
          i === 0
            ? "Stack Weekly goes live Tuesday. Check the link Wednesday."
            : detail.replaceAll("**", ""),
        updatedAt: end,
      },
      notes: {
        markdown:
          "## Summary\n" +
          summary +
          "\n\n## Key details\n" +
          detail +
          "\n\n## Next steps\n- " +
          action,
        model: "Demo",
        generatedAt: end,
        editedAt: null,
      },
    };
  });
}
