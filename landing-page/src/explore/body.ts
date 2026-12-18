// Bound the bytes we buffer even if the declared size is wrong.
export async function readBody(req: Request, limit: number) {
  const length = req.headers.get("content-length");
  if (!length || !/^\d+$/.test(length) || !req.body) return null;
  const size = Number(length);
  if (size < 1 || size > limit) return null;

  const bytes = new Uint8Array(size);
  const reader = req.body.getReader();
  let offset = 0;
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    if (offset + value.byteLength > size) {
      await reader.cancel();
      return null;
    }
    bytes.set(value, offset);
    offset += value.byteLength;
  }
  return offset === size ? new TextDecoder().decode(bytes) : null;
}
