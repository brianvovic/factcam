// The code printed on a FactCam photo ("7F3A29C1-K7QMP-X42TD") opens the
// record registered when the photo was taken. The code never leaves this page:
// the server only gets a value derived from it, and the record it returns is
// decrypted here. Same format as lib/core/registry/proof_code.dart.
import * as ots from './ots.js';

export const API = 'https://api.factcam.pro';
const B32 = '0123456789ABCDEFGHJKMNPQRSTVWXYZ'; // no I, L, O, U
const SALT = new TextEncoder().encode('factcam.registry.v1');
const ROUNDS = 20000;

/** Any way of writing the code -> "7F3A29C1K7QMPX42TD", or null. */
export function normalize(text) {
  const s = String(text).toUpperCase().replace(/^\s*ID\b/, '').replace(/[\s\-–—·:]/g, '')
    .replace(/O/g, '0').replace(/[IL]/g, '1');
  return /^[0-9A-F]{8}[0-9A-HJKMNP-TV-Z]{10}$/.test(s) ? s : null;
}
export const pretty = (c) => `${c.slice(0, 8)}-${c.slice(8, 13)}-${c.slice(13)}`;

/** Code inside free text or a scanned QR ("https://factcam.pro/v#…"). */
export function findCode(text) {
  const url = String(text).match(/factcam\.pro\/v(?:erify)?\/?#(?:c=)?([0-9A-Za-z-]{18,24})/i);
  if (url) return normalize(url[1]);
  const m = String(text).match(/\b([0-9A-Fa-f]{8})\s*[-–—]\s*([0-9A-Za-z]{5})\s*[-–—]\s*([0-9A-Za-z]{5})\b/);
  return m ? normalize(m[1] + m[2] + m[3]) : null;
}

export async function keys(code) {
  const base = await crypto.subtle.importKey('raw', new TextEncoder().encode(code), 'PBKDF2', false, ['deriveBits']);
  const bits = new Uint8Array(await crypto.subtle.deriveBits({ name: 'PBKDF2', hash: 'SHA-256', salt: SALT, iterations: ROUNDS }, base, 512));
  return { lookup: ots.hex(bits.slice(0, 32)), key: bits.slice(32) };
}

async function inflate(b) {
  const out = new Uint8Array(await new Response(new Blob([b]).stream().pipeThrough(new DecompressionStream('deflate'))).arrayBuffer());
  if (out.length > 400000) throw new Error('Record too large');
  return out;
}

/** blob = version 1, 12-byte IV, AES-256-GCM of zlib(length, JSON, scene, band). */
export async function open(blob, key) {
  if (blob[0] !== 1) throw new Error('Unknown record version');
  const k = await crypto.subtle.importKey('raw', key, 'AES-GCM', false, ['decrypt']);
  const plain = await inflate(new Uint8Array(await crypto.subtle.decrypt({ name: 'AES-GCM', iv: blob.slice(1, 13) }, k, blob.slice(13))));
  const n = new DataView(plain.buffer).getUint32(0);
  const rec = JSON.parse(new TextDecoder().decode(plain.slice(4, 4 + n)));
  let at = 4 + n;
  for (const p of rec.fp || []) { p.q = plain.slice(at, at + p.w * p.h); at += p.w * p.h; }
  return rec;
}

// ---------- fingerprint ----------
const luma = (d, i) => (77 * d[i] + 150 * d[i + 1] + 29 * d[i + 2]) / 256;

/** Average brightness of w×h cells of the picture between rows top..bottom (0–1). */
export function cells(rgba, W, H, part) {
  const { w, h, top, bottom } = part;
  const spans = (from, to, n) => Array.from({ length: n }, (_, i) => {
    const a = from + (to - from) * i / n, b = from + (to - from) * (i + 1) / n, lo = Math.floor(a), out = [];
    let sum = 0;
    for (let k = lo; k < b - 1e-9; k++) { const v = Math.min(b, k + 1) - Math.max(a, k); out.push(v); sum += v; }
    return { lo, ws: out.map((v) => v / sum) };
  });
  const xs = spans(0, W, w), ys = spans(top * H, bottom * H, h), out = new Float64Array(w * h);
  ys.forEach((sy, y) => sy.ws.forEach((wy, dy) => {
    const row = Math.min(H - 1, sy.lo + dy) * W;
    xs.forEach((sx, x) => {
      let s = 0;
      for (let k = 0; k < sx.ws.length; k++) s += luma(rgba, (row + Math.min(W - 1, sx.lo + k)) * 4) * sx.ws[k];
      out[y * w + x] += s * wy;
    });
  }));
  return out;
}

/** Biggest local difference after evening out overall brightness/contrast. */
export function difference(part, now) {
  const n = part.w * part.h, levels = 2 ** part.bits, ref = new Float64Array(n);
  for (let y = 0; y < part.h; y++) {
    let v = 0;
    for (let x = 0; x < part.w; x++) {
      v = (v + part.q[y * part.w + x]) % levels;
      ref[y * part.w + x] = v * 255 / (levels - 1);
    }
  }
  let sx = 0, sy = 0, sxx = 0, sxy = 0;
  for (let i = 0; i < n; i++) { sx += now[i]; sy += ref[i]; sxx += now[i] * now[i]; sxy += now[i] * ref[i]; }
  const den = n * sxx - sx * sx;
  const a = den > 1e-6 ? Math.min(1.5, Math.max(0.67, (n * sxy - sx * sy) / den)) : 1, b = (sy - a * sx) / n;
  let worst = 0, at = 0;
  for (let i = 0; i < n; i++) { const d = Math.abs(ref[i] - a * now[i] - b); if (d > worst) { worst = d; at = i; } }
  const x = at % part.w, y = Math.floor(at / part.w), tall = part.bottom - part.top;
  return { worst, box: { x: x / part.w, y: part.top + tall * y / part.h, w: 1 / part.w, h: tall / part.h } };
}

/** 'same' | 'changed' | 'shape' (cropped, turned or a screenshot: can't compare). */
export function comparePicture(rec, rgba, W, H) {
  if (!rec.fp?.length) return { verdict: 'none' };
  if (Math.abs((W / H) / (rec.w / rec.h) - 1) > 0.012) return { verdict: 'shape' };
  let worst = null;
  for (const p of rec.fp) {
    const d = difference(p, cells(rgba, W, H, p));
    if (d.worst > p.max && (!worst || d.worst / p.max > worst.ratio)) worst = { ratio: d.worst / p.max, box: d.box };
  }
  return worst ? { verdict: 'changed', box: worst.box } : { verdict: 'same' };
}

// ---------- lookup ----------
const unb64 = (s) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));

/** Checks that record + arrival time really are in the proof that went public. */
export async function checkLedger(blob, received, ledger) {
  if (!ledger) return { state: 'waiting' };
  const root = await ots.climb(await ots.leafOf(await ots.sha256(blob), received), ots.unhex(ledger.path));
  if (ots.hex(root) !== ledger.root) return { state: 'broken' };
  const file = unb64(ledger.ots);
  const { digest, node } = await ots.readFile(file);
  if (ots.hex(digest) !== ots.hex(await ots.sha256(root))) return { state: 'broken' };
  const blocks = ots.bitcoinBlocks(node);
  return blocks.length ? { state: 'block', ...blocks[0], file, root } : { state: 'sent', file, root };
}

/** Asks a public Bitcoin explorer for the block, so FactCam is not trusted for it. */
export async function confirmBlock({ height, merkleRoot }, fetcher = fetch) {
  const base = 'https://blockstream.info/api';
  const id = await (await fetcher(`${base}/block-height/${height}`)).text();
  if (!/^[0-9a-f]{64}$/.test(id)) throw new Error('No such block');
  const block = await (await fetcher(`${base}/block/${id}`)).json();
  return { ok: block.merkle_root === merkleRoot, time: block.timestamp * 1000, id };
}

/** null = no such code. */
export async function lookup(code, { api = API, fetcher = fetch } = {}) {
  const k = await keys(code);
  const res = await fetcher(`${api}/v1/proofs/${k.lookup}`);
  if (res.status === 404) return null;
  if (!res.ok) throw new Error('Registry ' + res.status);
  const r = await res.json(), blob = unb64(r.blob);
  const record = await open(blob, k.key);
  if (record.id !== code.slice(0, 8)) throw new Error('Record does not belong to this code');
  return { code, record, received: r.received, attested: r.attested, ledger: await checkLedger(blob, r.received, r.ledger) };
}
