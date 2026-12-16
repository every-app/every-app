import {
  type Entry,
  type Listing,
  type Published,
  type Source,
  key,
  seeds,
} from "./catalog";
import { Problem } from "./github";

type Store = Pick<
  DurableObjectStorage["kv"],
  "get" | "put" | "list" | "delete"
>;
type Submission = Entry & { receipt: string };
type Publication = Published & { listed: boolean; reviewer: string };
const liveId = (s: Source) => "live:" + key(s);
const entryId = (receipt: string) => "entry:" + receipt;
const activeId = (s: Source) => "pending:" + key(s);

export class Catalog {
  constructor(private db: Store) {}
  published() {
    const live = new Map<string, Published>(
      seeds.map((item) => [key(item), { item, revision: "seed" }]),
    );
    for (const [, row] of this.db.list<Publication>({ prefix: "live:" })) {
      if (row.listed)
        live.set(key(row.item), { item: row.item, revision: row.revision });
      else live.delete(key(row.item));
    }
    return Array.from(live.values()).sort(
      (a, b) => b.item.published - a.item.published,
    );
  }
  publicItems() {
    return this.published().map((row) => row.item);
  }
  submissions(): Entry[] {
    return Array.from(
      this.db.list<Submission>({ prefix: "entry:" }),
      ([, { receipt: _, ...entry }]) => entry,
    ).sort((a, b) => b.submitted - a.submitted);
  }
  status(receipt: string) {
    const row = this.db.get<Submission>(entryId(receipt));
    if (!row) throw new Problem("This private link has expired or is invalid.");
    const { item, status, note } = row;
    return { item: { ...item, image: undefined }, status, note };
  }
  submit(receipt: string, entry: Entry, revisionOf?: string) {
    const { item } = entry;
    if (this.db.get(activeId(item)))
      throw new Problem("This listing is already awaiting review.");
    if (revisionOf) {
      const old = this.db.get<Submission>(entryId(revisionOf));
      if (!old || old.status !== "changes" || key(old.item) !== key(item))
        throw new Problem("Only a returned submission can be revised.");
    }
    this.db.put(entryId(receipt), { ...entry, receipt });
    this.db.put(activeId(item), receipt);
  }
  pending(item: Source, revision: string) {
    const receipt = this.db.get<string>(activeId(item));
    const entry = receipt && this.db.get<Submission>(entryId(receipt));
    if (!entry || entry.revision !== revision || entry.status !== "pending")
      throw new Problem("This submission changed. Reload and try again.");
    return entry;
  }
  change(
    reviewer: string,
    source: Source,
    revision: string,
    action: "approve" | "reject" | "changes" | "unlist",
    note: string,
  ) {
    const current = this.published().find(
      (row) => key(row.item) === key(source),
    );
    if (action === "unlist") {
      if (!current || current.revision !== revision)
        throw new Problem("This listing changed. Reload and try again.");
      this.db.put(liveId(source), { ...current, listed: false, reviewer });
      if (current.item.image) this.db.delete("image:" + current.item.image);
      this.retire(current.revision);
      return;
    }
    const row = this.pending(source, revision);
    if (action === "approve") {
      if (current) {
        this.retire(current.revision);
        if (current.item.image) this.db.delete("image:" + current.item.image);
      }
      this.db.put(liveId(source), {
        item: { ...row.item, published: Date.now() },
        listed: true,
        revision,
        reviewer,
      });
      row.status = "listed";
    } else {
      if (!note.trim())
        throw new Problem("Add feedback for the person who submitted this.");
      row.status = action === "changes" ? "changes" : "rejected";
      if (row.item.image) this.db.delete("image:" + row.item.image);
      delete row.item.image;
    }
    this.db.delete(activeId(source));
    this.db.delete("alert:" + revision);
    row.note = action === "approve" ? "" : note;
    row.reviewedBy = reviewer;
    row.reviewedAt = Date.now();
    delete row.contact;
    this.db.put(entryId(row.receipt), row);
  }
  private retire(revision: string) {
    if (revision === "seed") return;
    for (const [id, row] of this.db.list<Submission>({ prefix: "entry:" })) {
      if (row.revision === revision) {
        row.status = "unlisted";
        delete row.item.image;
        this.db.put(id, row);
        break;
      }
    }
  }
  cleanup() {
    const cutoff = Date.now() - 30 * 86400000;
    for (const [id, row] of this.db.list<Submission>({ prefix: "entry:" })) {
      if (row.reviewedAt && row.reviewedAt < cutoff) this.db.delete(id);
    }
  }
}
