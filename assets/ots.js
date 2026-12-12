// OpenTimestamps proofs (https://opentimestamps.org): just enough to keep,
// complete and check a timestamp. Shared by the server and the verify page.
const MAGIC = new Uint8Array([0, ...[...'OpenTimestamps'].map((c) => c.charCodeAt(0)), 0, 0,
  ...[...'Proof'].map((c) => c.charCodeAt(0)), 0, 0xbf, 0x89, 0xe2, 0xe8, 0x84, 0xe8, 0x92, 0x94]);
const PENDING = '83dfe30d2ef90c8e';
const BITCOIN = '0588960d73d71901';

export const hex = (b) => [...b].map((x) => x.toString(16).padStart(2, '0')).join('');
export const unhex = (s) => new Uint8Array((s.match(/../g) || []).map((x) => parseInt(x, 16)));
export const concat = (...parts) => {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let at = 0;
  for (const p of parts) { out.set(p, at); at += p.length; }
  return out;
};
export const sha256 = async (b) => new Uint8Array(await crypto.subtle.digest('SHA-256', b));

const varuint = (n) => {
  const out = [];
  do { const b = n % 128; n = Math.floor(n / 128); out.push(n ? b | 0x80 : b); } while (n);
  return new Uint8Array(out);
};
const varbytes = (b) => concat(varuint(b.length), b);

class Reader {
  constructor(b) { this.b = b; this.at = 0; }
  byte() { if (this.at >= this.b.length) throw new Error('Truncated proof'); return this.b[this.at++]; }
  take(n) { if (this.at + n > this.b.length) throw new Error('Truncated proof'); const r = this.b.slice(this.at, this.at + n); this.at += n; return r; }
  uint() { let n = 0, m = 1, b; do { b = this.byte(); n += (b & 0x7f) * m; m *= 128; if (m > 2 ** 50) throw new Error('Bad number'); } while (b & 0x80); return n; }
  bytes(max = 4096) { const n = this.uint(); if (n > max) throw new Error('Field too long'); return this.take(n); }
}

// A node is { msg, atts: [{tag, payload}], ops: [{op, arg, next}] }.
async function parseNode(r, msg, depth = 0) {
  if (depth > 256) throw new Error('Proof too deep');
  const node = { msg, atts: [], ops: [] };
  const one = async (tag) => {
    if (tag === 0) { node.atts.push({ tag: hex(r.take(8)), payload: r.bytes(8192) }); return; }
    let arg = null, out;
    if (tag === 0xf0) { arg = r.bytes(); out = concat(msg, arg); }
    else if (tag === 0xf1) { arg = r.bytes(); out = concat(arg, msg); }
    else if (tag === 0x08) out = await sha256(msg);
    else throw new Error('Unsupported step 0x' + tag.toString(16));
    node.ops.push({ op: tag, arg, next: await parseNode(r, out, depth + 1) });
  };
  let tag = r.byte();
  while (tag === 0xff) { await one(r.byte()); tag = r.byte(); }
  await one(tag);
  return node;
}

function writeNode(node) {
  const items = [
    ...node.atts.map((a) => concat(new Uint8Array([0]), unhex(a.tag), varbytes(a.payload))),
    ...node.ops.map((o) => concat(new Uint8Array([o.op]), o.arg ? varbytes(o.arg) : new Uint8Array(0), writeNode(o.next))),
  ];
  if (!items.length) throw new Error('Empty proof');
  return concat(...items.map((it, i) => (i < items.length - 1 ? concat(new Uint8Array([0xff]), it) : it)));
}

/** Parses the answer of a calendar for [msg]. */
export async function parseTimestamp(bytes, msg) {
  const r = new Reader(bytes);
  const node = await parseNode(r, msg);
  if (r.at !== bytes.length) throw new Error('Extra bytes');
  return node;
}

/** Standard .ots file for a SHA-256 [digest]; opens in any OpenTimestamps tool. */
export const writeFile = (digest, node) => concat(MAGIC, new Uint8Array([1, 0x08]), digest, writeNode(node));

export async function readFile(bytes) {
  if (hex(bytes.slice(0, MAGIC.length)) !== hex(MAGIC)) throw new Error('Not an .ots file');
  const r = new Reader(bytes);
  r.take(MAGIC.length);
  if (r.uint() !== 1 || r.byte() !== 0x08) throw new Error('Unsupported .ots file');
  const digest = r.take(32);
  return { digest, node: await parseNode(r, digest) };
}

export const merge = (a, b) => ({ msg: a.msg, atts: [...a.atts, ...b.atts], ops: [...a.ops, ...b.ops] });

function* walk(node) { yield node; for (const o of node.ops) yield* walk(o.next); }

export function pendings(node) {
  const out = [];
  for (const n of walk(node)) {
    for (const a of n.atts) {
      if (a.tag === PENDING) out.push({ node: n, att: a, uri: new TextDecoder().decode(new Reader(a.payload).bytes()) });
    }
  }
  return out;
}

/** Bitcoin blocks the proof ends in: { height, merkleRoot } as explorers print it. */
export function bitcoinBlocks(node) {
  const out = [];
  for (const n of walk(node)) {
    for (const a of n.atts) {
      if (a.tag === BITCOIN) out.push({ height: new Reader(a.payload).uint(), merkleRoot: hex(n.msg.slice().reverse()) });
    }
  }
  return out.sort((x, y) => x.height - y.height);
}

// ---------- Merkle tree of one batch ----------
const LEAF = new Uint8Array([0]), NODE = new Uint8Array([1]);

/** A leaf binds what was registered to the moment the server received it. */
export function leafOf(commit, receivedMs) {
  const t = new Uint8Array(8);
  new DataView(t.buffer).setBigUint64(0, BigInt(receivedMs));
  return sha256(concat(LEAF, commit, t));
}

/** Root and, for every leaf, its path: bytes of (side, 32-byte sibling)*. */
export async function merkle(leaves) {
  let level = leaves.map((h, i) => ({ h, members: [i] }));
  const paths = leaves.map(() => []);
  while (level.length > 1) {
    const next = [];
    for (let i = 0; i < level.length; i += 2) {
      const l = level[i], r = level[i + 1];
      if (!r) { next.push(l); continue; }
      l.members.forEach((m) => paths[m].push(1, ...r.h));
      r.members.forEach((m) => paths[m].push(0, ...l.h));
      next.push({ h: await sha256(concat(NODE, l.h, r.h)), members: [...l.members, ...r.members] });
    }
    level = next;
  }
  return { root: level[0].h, paths: paths.map((p) => new Uint8Array(p)) };
}

export async function climb(leaf, path) {
  if (path.length % 33) throw new Error('Bad path');
  let h = leaf;
  for (let i = 0; i < path.length; i += 33) {
    const s = path.slice(i + 1, i + 33);
    h = await sha256(path[i] ? concat(NODE, h, s) : concat(NODE, s, h));
  }
  return h;
}
