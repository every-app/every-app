import {
  type Contact,
  type Draft,
  type MailFolder,
  type Thread,
} from "./model";

export function mailbox(now: number, contacts: Contact[]) {
  // Each row is a conversation, oldest message first. The owner and senders
  // are shared with CRM and Scribe. All addresses use the reserved .example.
  const rows: {
    id: string;
    minutes: number;
    subject: string;
    label: string;
    lines: string[];
    unread?: boolean;
    starred?: boolean;
    folder?: MailFolder;
    reply?: string;
  }[] = [
    {
      id: "mara",
      subject: "Which link for our free SEO tools roundup?",
      minutes: 8,
      label: "Outreach",
      lines: [
        "Hi Mara,\n\nI saw your list of free tools. Would you consider including OpenSEO’s backlink checker in the next update?\n\nEllis",
        "Yes, let’s talk through what readers can do with it.\n\nMara",
        "Great, I’ll bring a sample domain to the call.\n\nEllis",
        "Thanks for the call! We’re adding OpenSEO to Tuesday’s roundup. Should I link to your homepage or straight to the free tool? Readers want to check who links to their site.\n\nMara",
      ],
      unread: true,
      starred: true,
      reply:
        "Please link directly to https://openseo.so/backlink-checker so readers can check a domain right away. Thanks for including OpenSEO in Tuesday’s roundup!",
    },
    {
      id: "leo",
      subject: "Keyword generator screenshots",
      minutes: 38,
      label: "Outreach",
      lines: [
        "Can I include the keyword table in my guide? I’ll credit OpenSEO and link to the tool.",
      ],
      unread: true,
      reply:
        "Yes, feel free to include the table. The direct link is https://openseo.so/keyword-generator.",
    },
    {
      id: "nia",
      subject: "Founder toolkit is ready to review",
      minutes: 109,
      label: "Community",
      lines: [
        "Can you check the open-source section before I feature it in Friday’s digest?",
      ],
      unread: true,
    },
    {
      id: "kit",
      subject: "PDF layout on small screens",
      minutes: 714,
      label: "Product",
      lines: [
        "I moved the summary above the chart so you can read it on a phone. Can you check the new version?",
      ],
      unread: true,
    },
    {
      id: "jules",
      subject: "Directory submission",
      minutes: 952,
      label: "Outreach",
      lines: [
        "Is there a page that explains which parts of OpenSEO I can host myself?",
      ],
      unread: true,
    },
    {
      id: "owen",
      subject: "Self-hosting workshop",
      minutes: 1190,
      label: "Partners",
      lines: [
        "Would your team be available to walk through the setup next Thursday?",
      ],
    },
    {
      id: "lina",
      subject: "Example SEO report",
      minutes: 1428,
      label: "Outreach",
      lines: [
        "Could you send me an example that shows what changed over a month?",
      ],
    },
    {
      id: "remy",
      subject: "Your link is live",
      minutes: 1666,
      label: "Outreach",
      lines: [
        "We added the backlink checker to our handbook. It’s under the free tools heading.",
      ],
    },
    {
      id: "eli",
      subject: "Duplicate domains in the export",
      minutes: 1904,
      label: "Product",
      lines: [
        "I reproduced it with two variations of the same hostname. I’ll test the fix today.",
      ],
    },
    {
      id: "esme",
      subject: "Rank tracking comparison",
      minutes: 2142,
      label: "Outreach",
      lines: ["Can you confirm the update frequency before we go to print?"],
    },
    {
      id: "haru",
      subject: "Running your own SEO tools",
      minutes: 2380,
      label: "Partners",
      lines: [
        "I’m writing about small teams who run their own software. Could we talk this week?",
      ],
    },
    {
      id: "sasha",
      subject: "Show notes for review",
      minutes: 2618,
      label: "Partners",
      lines: [
        "I’ve added the project link under the episode. Please check the spelling.",
      ],
    },
    {
      id: "finn",
      subject: "Search Console integration",
      minutes: 2856,
      label: "Outreach",
      lines: [
        "Is there a guide for connecting Search Console to a coding agent?",
      ],
    },
    {
      id: "lara",
      subject: "Resources page updated",
      minutes: 3094,
      label: "Community",
      lines: [
        "The OpenSEO entry is up. Can you confirm it links to the right place?",
      ],
    },
    {
      id: "ada",
      subject: "Site audit recording",
      minutes: 3332,
      label: "Partners",
      lines: [
        "Would you be up for recording a walkthrough of the first audit?",
      ],
    },
    {
      id: "may",
      subject: "Updated architecture diagram",
      minutes: 3570,
      label: "Product",
      lines: ["I’ve included the new labels. Does this match your setup?"],
    },
    {
      id: "max",
      subject: "Replacing a broken link",
      minutes: 3808,
      label: "Outreach",
      lines: [
        "We found a broken link in our competitor guide. Do you have a tool we can try instead?",
      ],
    },
    {
      id: "aviva",
      subject: "Workshop resources",
      minutes: 4046,
      label: "Partners",
      lines: [
        "Thanks for including our keyword generator. The workshop notes look great.",
      ],
      folder: "sent",
    },
    {
      id: "sofia",
      subject: "Traffic estimates",
      minutes: 4284,
      label: "Outreach",
      lines: ["We’ll finish the traffic checker review next week."],
      folder: "archive",
    },
    {
      id: "ash",
      subject: "Roundup fact check",
      minutes: 4522,
      label: "Outreach",
      lines: ["Mara will check the final URL with you before Tuesday."],
      folder: "archive",
    },
    {
      id: "jo",
      subject: "Old article outline",
      minutes: 4760,
      label: "Outreach",
      lines: [
        "Please ignore the older outline. Leo will send the final draft.",
      ],
      folder: "trash",
    },
  ];
  const recent = new Date(now);
  if (recent.getHours() < 8) recent.setDate(recent.getDate() - 1);
  if (recent.getHours() < 8 || recent.getHours() > 18) recent.setHours(17, 38);
  const threads: Thread[] = rows.map((r) => {
    const contact = contacts.find((c) => c.id === r.id)!;
    const at = recent.getTime() - r.minutes * 60000;
    contact.last = Math.max(at, ...contact.notes.map((n) => n.at));
    return {
      id: r.id,
      contactId: contact.id,
      address: contact.email,
      sender: contact.name,
      subject: r.subject,
      messages: r.lines.map((body, i) => ({
        fromMe: (r.lines.length - 1 - i) % 2 === (r.folder === "sent" ? 0 : 1),
        body,
        at: at - (r.lines.length - 1 - i) * (86400000 + 4140000 + i * 1140000),
      })),
      unread: !!r.unread,
      starred: !!r.starred,
      label: r.label,
      folder: r.folder ?? "inbox",
      suggestion: r.reply,
    };
  });
  const drafts: Draft[] = [
    {
      id: "press",
      to: contacts.find((c) => c.id === "haru")!.email,
      subject: "Re: Running your own SEO tools",
      threadId: "haru",
      at: now - 900_000,
      body: "Hi Haru,\n\nHow about Thursday at ten? I can show you our self-hosted copy of OpenSEO.\n\nEllis",
    },
    {
      id: "diagram",
      to: contacts.find((c) => c.id === "may")!.email,
      subject: "Re: Updated architecture diagram",
      at: now - 91_000_000,
      body: "Hi May,\n\nThe labels look good. Could we include one example search in the diagram?\n\nEllis",
    },
  ];
  return {
    threads,
    drafts,
    signature: "Ellis",
    labels: ["Outreach", "Community", "Partners", "Product"],
  };
}

export function replyText(
  thread: Thread,
  options: { short: boolean; friendly: boolean; signature: string },
) {
  const first = thread.sender.split(" ")[0];
  const suggestion =
    thread.suggestion ??
    "Thanks for the note about " +
      thread.subject.toLowerCase() +
      ". I’ll go over the details with our team this afternoon and get back to you tomorrow morning. Is there a deadline we should plan around?";
  const message = options.short
    ? (suggestion.match(/^[\s\S]*?[.!?](?:\s|$)/)?.[0].trim() ?? suggestion)
    : suggestion;
  return [
    (options.friendly ? "Hey " : "Hi ") + first + ",",
    message,
    options.signature,
  ]
    .filter(Boolean)
    .join("\n\n");
}
