// Tiny ZIP reader. Word (.docx) and Excel (.xlsx) files are ZIP archives; this opens them
// without any extra library. Works in the browser and in Node 18+ (both have DecompressionStream).

/**
 * Opens a ZIP file.
 * @param {ArrayBuffer|Uint8Array} input  the file's bytes
 * @returns {{ names: string[], has(name): boolean, bytes(name): Promise<Uint8Array>, text(name): Promise<string> }}
 */
export function readZip(input) {
  const u8 = input instanceof Uint8Array ? input : new Uint8Array(input);
  const dv = new DataView(u8.buffer, u8.byteOffset, u8.byteLength);
  // The "end of central directory" record sits in the last 64 KB of the file.
  let eocd = -1;
  for (let i = u8.length - 22; i >= Math.max(0, u8.length - 65557); i--) {
    if (dv.getUint32(i, true) === 0x06054b50) { eocd = i; break; }
  }
  if (eocd < 0) throw new Error('This file isn’t a Word (.docx) file. In Word, use File → Save As → Word Document (.docx).');
  const count = dv.getUint16(eocd + 10, true);
  let p = dv.getUint32(eocd + 16, true);
  const entries = new Map();
  const dec = new TextDecoder();
  for (let n = 0; n < count; n++) {
    if (dv.getUint32(p, true) !== 0x02014b50) break;
    const method = dv.getUint16(p + 10, true);
    const size = dv.getUint32(p + 20, true);
    const nameLen = dv.getUint16(p + 28, true), extraLen = dv.getUint16(p + 30, true), commentLen = dv.getUint16(p + 32, true);
    const local = dv.getUint32(p + 42, true);
    const name = dec.decode(u8.subarray(p + 46, p + 46 + nameLen));
    entries.set(name.replace(/^\/+/, ''), { method, size, local });
    p += 46 + nameLen + extraLen + commentLen;
  }

  async function bytes(name) {
    const e = entries.get(name.replace(/^\/+/, ''));
    if (!e) return null;
    const start = e.local + 30 + dv.getUint16(e.local + 26, true) + dv.getUint16(e.local + 28, true);
    const raw = u8.subarray(start, start + e.size);
    if (e.method === 0) return raw.slice(); // stored, not compressed
    if (e.method !== 8) throw new Error(`Unsupported compression in ${name}`);
    const stream = new Blob([raw]).stream().pipeThrough(new DecompressionStream('deflate-raw'));
    return new Uint8Array(await new Response(stream).arrayBuffer());
  }

  return {
    names: [...entries.keys()],
    has: (name) => entries.has(name.replace(/^\/+/, '')),
    bytes,
    async text(name) { const b = await bytes(name); return b ? new TextDecoder().decode(b) : null; },
  };
}
