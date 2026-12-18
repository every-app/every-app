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
      minutes: 8,
      subject: "Samples for our second café",
      label: "Wholesale",
      unread: true,
      starred: true,
      lines: [
        "Hi Ellis,\n\nWe’re opening a second Larkspur in six weeks. We’ll have the same crew at both cafés, and I’d love to run one espresso recipe across the two bars. Are you taking on new wholesale partners?\n\nMara",
        "Hi Mara,\n\nYes, we are. Let’s talk through volume and the milk drinks on your menu. I can put together a pair of samples for the team to taste.\n\nEllis",
        "Thanks for the call! Could you send the Riverbend espresso and the decaf to our original shop? Ash and I can taste both on Tuesday.\n\nWe expect to go through about 30 pounds a week between the two cafés. A price for that volume would be great too.\n\nMara",
      ],
      reply:
        "I’ll pack Riverbend and the decaf for your original shop, along with a recipe card. At 30 lb a week, Riverbend comes to $12 per pound. Would Wednesday morning work to compare notes after your tasting?",
    },
    {
      id: "leo",
      minutes: 38,
      subject: "Can we move the tasting to 10?",
      label: "Wholesale",
      unread: true,
      lines: [
        "Hi Leo,\n\nI’ve got a slot on Tuesday morning to bring the samples over. Will nine work for the bakery?\n\nEllis",
        "Could we do 10 instead? That gives us time to get the pastry case ready. Jo’s testing the orange loaf that morning and saved us a few slices.\n\nLeo",
      ],
      reply:
        "Ten on Tuesday works. I’ll bring two espresso options and the brew cards. Please thank Jo for saving us some orange loaf.",
    },
    {
      id: "nia",
      minutes: 109,
      subject: "Case pricing for the shelf trial",
      label: "Retail",
      starred: true,
      lines: [
        "The shelf space is confirmed at both markets. Is the price you quoted per bag or per case?",
        "That’s per case of six 12 oz bags. We can mix the two roasts on the first delivery. I’ve added that to the agreement.",
        "Perfect. I’ll have our buyer look it over this afternoon. Can you hold 12 cases for the first week?\n\nNia",
      ],
      reply:
        "I’ve put 12 cases aside for week one, split evenly between Riverbend and Meadow. Let me know when your buyer has had a chance to review the agreement.",
    },
    {
      id: "kit",
      minutes: 160,
      subject: "Brew cards · second proof",
      label: "Production",
      unread: true,
      lines: [
        "I made the grind size easier to read and left a blank line for each barista’s dose. Are we good to print 250?\n\nKit",
      ],
      reply:
        "The new grind label reads well. Go ahead with 250 cards, and please keep the blank dose line.",
    },
    {
      id: "jules",
      minutes: 208,
      subject: "Milk tasting at the roastery",
      label: "Wholesale",
      lines: [
        "The window opens at seven next week. Could we come by after lunch and try Riverbend with oat milk first? It’s about half our orders.",
      ],
      reply:
        "Come by at 2 on Thursday. We’ll dial in Riverbend on the same grinder you use and have oat milk ready.",
    },
    {
      id: "owen",
      minutes: 252,
      subject: "Lobby bar and rooms",
      label: "Wholesale",
      unread: true,
      lines: [
        "Our lobby will have a full espresso setup but I’m unsure about the rooms. What do you normally recommend?",
        "Let’s use whole beans for the bar and single-serve filters for the rooms. Do you have final room numbers?",
        "We’re at 84 rooms now. Can you price one filter per room per night at 70% occupancy? Ida will handle the paperwork.\n\nOwen",
      ],
      reply:
        "That works out to about 59 filters a night. I’ll prepare a quote for the rooms separately from the lobby beans and send it over for Ida to review.",
    },
    {
      id: "lina",
      minutes: 385,
      subject: "A coffee for the reading series",
      label: "Wholesale",
      lines: [
        "We’re hosting three authors in May and I’d love a different pour-over for each night. Do you still have the bright, peachy lot from our last tasting?",
      ],
    },
    {
      id: "remy",
      minutes: 490,
      subject: "Tuesday standing order",
      label: "Wholesale",
      lines: [
        "The renewal looks good. Let’s add two more pounds of Riverbend every Tuesday starting next week.\n\nThanks again for training the new starters.",
      ],
    },
    {
      id: "eli",
      minutes: 720,
      subject: "Serra lot is reserved",
      label: "Production",
      starred: true,
      lines: [
        "I set aside four bags from the Serra lot for you. The moisture report is in and the samples left Oakland this morning. Let me know how it tastes on your production roaster.",
      ],
    },
    {
      id: "esme",
      minutes: 1260,
      subject: "Coffee with the pear tart",
      label: "Wholesale",
      lines: [
        "We tried the first pairing and the citrus got a little lost. Could we taste a washed coffee with a bit more sweetness next?",
      ],
    },
    {
      id: "haru",
      minutes: 1510,
      subject: "Neighborhood roasters guide",
      label: "",
      unread: true,
      lines: [
        "I’m putting together a short piece on neighborhood roasters. Could I stop by on a production day and talk about how you pick coffee for local cafés?",
      ],
    },
    {
      id: "sasha",
      minutes: 1580,
      subject: "Counter depth for the brewer",
      label: "",
      lines: [
        "The new counter is 26 inches deep and has an outlet on the left. Is that enough room to fill the brewer without moving it?",
      ],
    },
    {
      id: "finn",
      minutes: 1900,
      subject: "Decaf for dinner service",
      label: "Wholesale",
      lines: [
        "The bar team picked the decaf unanimously. What’s the smallest weekly order you can deliver to Eugene?",
      ],
    },
    {
      id: "lara",
      minutes: 2040,
      subject: "Restock before the weekend",
      label: "Retail",
      lines: [
        "Just counted the shelf and we’re down to twelve bags. Another four cases would be perfect. Thanks for the new price sheet!",
      ],
    },
    {
      id: "ada",
      minutes: 2450,
      subject: "Filter stations in the lobby",
      label: "",
      lines: [
        "I’m deciding between one big station and two smaller ones. Would you have time to walk through the layout next week?",
      ],
    },
    {
      id: "may",
      minutes: 3000,
      subject: "Kraft bags ready for pickup",
      label: "Production",
      lines: [
        "The new bags passed the seal test. We’ve boxed them by size and can hold them here until Friday afternoon.",
      ],
    },
    {
      id: "max",
      minutes: 3420,
      subject: "Cold brew on tap",
      label: "Wholesale",
      lines: [
        "We’re adding two taps by the lunch counter. Could we taste the concentrate before we order the second keg?",
      ],
    },
    {
      id: "aviva",
      minutes: 4210,
      subject: "Opening night headcount",
      label: "",
      lines: [
        "We’re at 120 RSVPs now. Would you mind adding a second carafe of decaf?",
        "Of course. We’ll bring two decaf carafes and arrive an hour before doors open.\n\nEllis",
      ],
      folder: "sent",
    },
    {
      id: "sofia",
      minutes: 5000,
      subject: "Coast route this week",
      label: "Wholesale",
      lines: [
        "How late can I change my order for the coast route?",
        "Thursday at noon works. We’ll pack it on Friday and bring it by Saturday morning.",
      ],
      folder: "archive",
    },
    {
      id: "ash",
      minutes: 6000,
      subject: "New machine specs",
      label: "Wholesale",
      lines: [
        "The new machine has two group heads. Mara will follow up about the espresso blend once the opening date is set.",
      ],
      folder: "archive",
    },
    {
      id: "jo",
      minutes: 8600,
      subject: "Old tasting schedule",
      label: "",
      lines: ["Please ignore my last schedule. Leo will confirm the new time."],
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
      subject: "Re: Neighborhood roasters guide",
      threadId: "haru",
      at: now - 900_000,
      body: "Hi Haru,\n\nWe roast on Mondays and Thursdays. Could you come by around ten next Thursday? We’ll be tasting the morning batch with our wholesale team.\n\nEllis",
    },
    {
      id: "bags",
      to: contacts.find((c) => c.id === "may")!.email,
      subject: "Next print run",
      at: now - 91_000_000,
      body: "Hi May,\n\nCan you hold a slot for another 500 bags next month? I’m checking our final numbers this week.\n\nEllis",
    },
  ];
  return {
    threads,
    drafts,
    signature: "Ellis",
    labels: ["Wholesale", "Retail", "Production"],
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
