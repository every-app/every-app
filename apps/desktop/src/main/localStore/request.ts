// The shape of a "store:persist" request, checked before it reaches the store (ipcValidation.ts).
// The package checks the rest of its own protocol. Apart from the store, so the check needs no SQLite.

export interface StoreRequest {
  v: number;
  requestId: string;
  method: string;
  collectionId: string;
}

export function looksLikeStoreRequest(v: unknown): v is StoreRequest {
  if (!v || typeof v !== "object" || Array.isArray(v)) return false;
  const o = v as Record<string, unknown>;
  const short = (s: unknown) => typeof s === "string" && s.length > 0 && s.length <= 256;
  return typeof o.v === "number" && short(o.requestId) && short(o.method) && short(o.collectionId);
}
