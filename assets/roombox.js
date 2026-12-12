// Opens what a team room stores, in this browser only. Same formats as
// lib/core/team/room/room_crypto.dart; never change them for existing rooms.
//
// Box: version(1) | epoch(u32) | IV(12) | AES-256-GCM. The additional data
// names the room, item and part, so the server cannot swap boxes around.
const te = new TextEncoder(), td = new TextDecoder();
const MAX_JSON = 4000000;

export const hex = (b) => Array.from(b, (x) => x.toString(16).padStart(2, '0')).join('');
export const random = (n) => crypto.getRandomValues(new Uint8Array(n));
export const unb64 = (s) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));
export function b64(b) {
  let s = '';
  for (let i = 0; i < b.length; i += 8192) s += String.fromCharCode(...b.subarray(i, i + 8192));
  return btoa(s);
}
export const b64u = (b) => b64(b).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
export const unb64u = (s) => unb64(s.replace(/-/g, '+').replace(/_/g, '/'));

/** Raw bytes -> a key this page can use but not read back. */
export const aesKey = (raw) => crypto.subtle.importKey('raw', raw, 'AES-GCM', false, ['encrypt', 'decrypt']);

export function epochOf(box) {
  if (box.length < 33 || box[0] !== 1) throw new Error('Unknown box version');
  return new DataView(box.buffer, box.byteOffset).getUint32(1);
}

/** Throws when the key is wrong or anything was changed. */
export async function open(key, about, box) {
  epochOf(box);
  return new Uint8Array(await crypto.subtle.decrypt(
    { name: 'AES-GCM', iv: box.slice(5, 17), additionalData: te.encode(about) }, key, box.slice(17)));
}

export async function seal(key, epoch, about, plain) {
  const iv = random(12);
  const sealed = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv, additionalData: te.encode(about) }, key, plain));
  const out = new Uint8Array(17 + sealed.length);
  out[0] = 1;
  new DataView(out.buffer).setUint32(1, epoch);
  out.set(iv, 5);
  out.set(sealed, 17);
  return out;
}

async function inflate(bytes) {
  const reader = new Blob([bytes]).stream().pipeThrough(new DecompressionStream('deflate')).getReader();
  const parts = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.length;
    if (size > MAX_JSON) throw new Error('Too large');
    parts.push(value);
  }
  return new Uint8Array(await new Blob(parts).arrayBuffer());
}
const deflate = async (bytes) =>
  new Uint8Array(await new Response(new Blob([bytes]).stream().pipeThrough(new CompressionStream('deflate'))).arrayBuffer());

export const openJson = async (key, about, box) => JSON.parse(td.decode(await inflate(await open(key, about, box))));
export const sealJson = async (key, epoch, about, json) => seal(key, epoch, about, await deflate(te.encode(JSON.stringify(json))));

// ---- Boxes for one device (P-256) ------------------------------------------

const EC = { name: 'ECDH', namedCurve: 'P-256' };

/** The private half stays inside the browser (not extractable). */
export async function newPair() {
  const pair = await crypto.subtle.generateKey(EC, false, ['deriveBits']);
  return { private: pair.privateKey, public: new Uint8Array(await crypto.subtle.exportKey('raw', pair.publicKey)) };
}

async function shared(privateKey, publicRaw, about) {
  const pub = await crypto.subtle.importKey('raw', publicRaw, EC, false, []);
  const z = await crypto.subtle.deriveBits({ name: 'ECDH', public: pub }, privateKey, 256);
  const base = await crypto.subtle.importKey('raw', z, 'HKDF', false, ['deriveBits']);
  return aesKey(await crypto.subtle.deriveBits({ name: 'HKDF', hash: 'SHA-256', salt: new Uint8Array(32), info: te.encode(about) }, base, 256));
}
export const unwrap = async (privateKey, about, box) => open(await shared(privateKey, box.slice(0, 65), about), about, box.slice(65));
export async function wrap(publicRaw, about, plain) {
  const one = await newPair();
  const box = await seal(await shared(one.private, publicRaw, about), 0, about, plain);
  const out = new Uint8Array(65 + box.length);
  out.set(one.public);
  out.set(box, 65);
  return out;
}

// ---- Server ----------------------------------------------------------------

const local = /^(localhost|127\.0\.0\.1)$/.test(globalThis.location?.hostname ?? '');

/** Address of the room server; '' = rooms are not open yet. */
export async function findApi() {
  const test = local && new URLSearchParams(location.search).get('api');
  const url = test || (await (await fetch('../config/v1.json', { cache: 'no-cache' })).json()).roomsUrl || '';
  const ok = /^https:\/\//.test(url) || (local && /^http:\/\/(localhost|127\.0\.0\.1)(:|\/|$)/.test(url));
  return ok ? url.replace(/\/+$/, '') : '';
}

export class ApiError extends Error {
  constructor(status, code) { super(`${status} ${code}`); this.status = status; this.code = code; }
}

export async function call(api, path, { method = 'GET', token = '', json, raw = false } = {}) {
  const r = await fetch(`${api}/v1/${path}`, {
    method,
    cache: 'no-store',
    referrerPolicy: 'no-referrer',
    headers: { ...(token && { Authorization: `Bearer ${token}` }), ...(json && { 'Content-Type': 'application/json' }) },
    body: json ? JSON.stringify(json) : undefined,
  });
  if (!r.ok) throw new ApiError(r.status, (await r.json().catch(() => ({}))).error || '');
  return raw ? new Uint8Array(await r.arrayBuffer()) : r.json();
}

/** Text from a phone, safe inside HTML. */
export const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
