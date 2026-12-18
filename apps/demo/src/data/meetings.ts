import type {
  Attendee,
  Folder,
  Segment,
  Template,
} from "@every-app/desktop-ui";
import { daysFrom, owner, type Contact, type Meeting } from "./model";

export const folders: Folder[] = [
  {
    id: "wholesale",
    name: "Wholesale calls",
    space: "private",
    defaultTemplateId: "sales",
  },
  {
    id: "tastings",
    name: "Tastings",
    space: "private",
    defaultTemplateId: "general",
  },
  {
    id: "operations",
    name: "Roastery",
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
    name: "Sales call",
    instructions:
      "Capture the customer’s needs, timing, order size and next steps.",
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
      : { name: "Rae Park", email: "rae@finchandfern.example", self: false },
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
    "Larkspur Café · second location",
    "wholesale",
    "Mara is opening a second Larkspur on Alder Street in six weeks. Both cafés will use the same espresso so baristas can move between them.",
    "Plan for **30 lb a week** across the two locations. The team wants a chocolatey espresso for milk drinks and a decaf they can serve all day.",
    [
      "How close are you to opening the new café on Alder Street?",
      "We have six weeks. The crew is going to rotate between the two shops, so we want the same espresso at both bars.",
      "What are you pouring now, and how much do you expect to go through?",
      "Mostly flat whites. Between the two cafés we’re budgeting for about thirty pounds a week. We need something that tastes like chocolate even with oat milk.",
      "I’d start with Riverbend. We roast it a little longer for sweetness and it’s forgiving when you’re moving fast.",
      "That sounds right. Do you have a decaf we can leave on the second grinder all day?",
      "Yes. I’ll put the decaf in the box with Riverbend and include both recipes. Where should it go?",
      "Send everything to the original café. Ash and I will taste on Tuesday. Can you include pricing for that volume?",
      "Absolutely. I’ll follow up after you taste and we can book a training day for both teams.",
      "Great. If we decide next week we’ll have plenty of time to train before we open.",
    ],
    "Send Riverbend, decaf and pricing to Mara before Tuesday’s tasting.",
  ],
  [
    "leo",
    "North Pier · espresso tasting",
    "tastings",
    "Leo wants a sweet espresso that works with the bakery’s new citrus pastries.",
    "Compare Riverbend and Meadow side by side using the bakery’s grinder. Jo will bring orange loaf.",
    [
      "What do you want to learn from the tasting?",
      "How well the coffee sits with the new orange loaf. Our current espresso goes sharp with citrus.",
      "Let’s taste it black first, then add a little milk.",
      "Perfect. Jo can set aside a few slices. Could you come by Tuesday morning?",
      "I’ll send a time and bring both coffees with brew cards.",
      "That works. I’ll clear the side counter so we can use our own grinder.",
    ],
    "Confirm Tuesday’s time with Leo and pack two espresso samples.",
  ],
  [
    "nia",
    "Hearthline · shelf trial",
    "wholesale",
    "Hearthline will test Finch & Fern in two markets for four weeks.",
    "Each case has six 12 oz bags. Start with two roasts and split deliveries between the stores.",
    [
      "Which stores do you want to try first?",
      "Both markets in Salem. We can give you four weeks on the coffee shelf.",
      "We can split cases between two roasts to see which moves faster.",
      "Perfect. How many bags to a case?",
      "Six bags, twelve ounces each. I’ll send the agreement with the price per case.",
      "Could you add a reorder point too? We don’t want to run out over the weekend.",
    ],
    "Send the agreement with case pricing and a reorder point.",
  ],
  [
    "owen",
    "Cloudbank Hotel · guest room service",
    "wholesale",
    "The lobby and guest rooms need different coffee formats.",
    "Use whole beans in the lobby. Individually packed filters will work with the kettles in the rooms.",
    [
      "Do the guest rooms have brewers?",
      "Just a kettle. Our staff would rather avoid cleaning another machine.",
      "Have you tried a single-serve filter that sits on the mug?",
      "That sounds easier. The lobby bar still needs whole beans.",
      "I’ll price those separately. Do you have the final room count?",
      "I’m waiting on facilities. I’ll confirm that this week.",
    ],
    "Prepare separate lobby and guest room estimates.",
  ],
  [
    "eli",
    "Green coffee · Serra lot",
    "operations",
    "Eli has four bags of washed Serra available for the next seasonal release.",
    "The new crop is sweeter than the last one. Test one filter roast and one espresso before committing.",
    [
      "Did the Serra sample land?",
      "Yesterday. I get red apple and a long caramel finish.",
      "Could you reserve four bags while we test it here?",
      "Absolutely. The moisture result is right in range.",
      "Send a sample to the roastery and we’ll try it two ways.",
      "I’ll get that out today. Let me know which profile you prefer.",
    ],
    "Cup the Serra sample with Rae and share tasting notes with Eli.",
  ],
  [
    "remy",
    "Blue Hour · renewal",
    "wholesale",
    "Remy wants another six months of the house blend.",
    "Keep Tuesday deliveries. The team is testing a larger order to cover the breakfast rush.",
    [
      "How’s the new team settling in?",
      "Much better after the training. They’re all using the recipe card.",
      "Should we keep the current delivery schedule?",
      "Yes, Tuesday is perfect. We do need another two pounds most weeks.",
      "Let’s renew for six months and adjust as you go.",
      "Please send the agreement and I’ll sign this afternoon.",
    ],
    "Confirm the new Tuesday quantity.",
  ],
  [
    "kit",
    "Brew card proofs",
    "operations",
    "The printed recipe needs more space for baristas to write their own dose.",
    "Increase the grind label and leave a blank line under the recipe. Print 250 after approval.",
    [
      "What did the baristas say?",
      "The grind label is too small in low light. They also want to write in their dose.",
      "Can we drop the second illustration to make room?",
      "Yes. I’ll send a proof with a larger label and a blank line.",
      "Good. Let’s start with 250 this time.",
      "I’ll wait for your approval before sending to print.",
    ],
    "Review Kit’s revised proof.",
  ],
  [
    "esme",
    "Oat & Ember · dessert pairing",
    "tastings",
    "The kitchen is looking for a sweeter pairing for a pear tart.",
    "Try a washed coffee next. Serve it just below the usual temperature to bring out the fruit.",
    [
      "How did the first pairing come out?",
      "The tart was sweeter than we expected and we lost the citrus in the coffee.",
      "A washed coffee could give us a cleaner finish.",
      "Something sweeter would be ideal. Do you have a lot in mind?",
      "We have a sample of Serra on the way.",
      "Let’s taste it with the whole kitchen team.",
    ],
    "Arrange a Serra tasting with the kitchen.",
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
            ? "Two grinders. Price at 30 lb/week. Ash signs off on equipment."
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
