// Online photo codes on the check page: look the code up, compare the picture
// and check the public ledger. Pictures stay in this browser; the server only
// gets a name derived from the code (see proofcode.js).
import * as pc from './proofcode.js';

const $ = (id) => document.getElementById(id);
const T = (k, en) => (window.siteT ? window.siteT(k, en) : en);
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const local = /^(localhost|127\.0\.0\.1)$/.test(location.hostname);

let api = '';
let shown = null; // result for the code field
let photoCode = ''; // code of that result, used for photos whose own code can't be read

const ready = (async () => {
  try {
    const test = local && new URLSearchParams(location.search).get('api');
    const url = test || (await (await fetch('../config/v1.json', { cache: 'no-cache' })).json()).registryUrl || '';
    if (/^https:\/\//.test(url) || (local && /^http:\/\/(localhost|127\.0\.0\.1)(:|\/|$)/.test(url))) api = url.replace(/\/+$/, '');
  } catch (_) { /* offline: the rest of the page still works */ }
  return !!api;
})();

// ---------- checking ----------
async function pixels(blob) {
  const bmp = await createImageBitmap(blob);
  try {
    const k = Math.min(1, 1280 / Math.max(bmp.width, bmp.height));
    const c = document.createElement('canvas');
    c.width = Math.round(bmp.width * k);
    c.height = Math.round(bmp.height * k);
    const g = c.getContext('2d', { willReadFrequently: true });
    g.imageSmoothingQuality = 'high';
    g.drawImage(bmp, 0, 0, c.width, c.height);
    return { canvas: c, data: g.getImageData(0, 0, c.width, c.height).data };
  } finally { bmp.close(); }
}

/** Code in the picture's QR. '' = none, or this browser has no QR reader. */
async function readQr(canvas) {
  try {
    if (!('BarcodeDetector' in window) || !(await BarcodeDetector.getSupportedFormats()).includes('qr_code')) return '';
    for (const b of await new BarcodeDetector({ formats: ['qr_code'] }).detect(canvas)) {
      const code = pc.findCode(b.rawValue);
      if (code) return code;
    }
  } catch (_) { /* the code can still be typed */ }
  return '';
}

async function find(code) {
  try {
    const hit = await pc.lookup(code, { api });
    return hit ? { status: 'found', code, hit } : { status: 'none', code };
  } catch (_) { return { status: 'offline', code }; }
}

/** For a file added to the page; null = online codes are not in use. */
async function check(item, blob) {
  if (!(await ready) || item.kind !== 'image') return null;
  let px;
  try { px = await pixels(blob); } catch (_) { return null; }
  const own = await readQr(px.canvas);
  const code = own || photoCode || pc.normalize($('code').value) || '';
  if (!code) return { status: 'nocode' };
  const r = shown?.status === 'found' && shown.code === code ? { ...shown } : await find(code);
  if (r.status !== 'found') return r;
  r.match = r.hit.record.sha && r.hit.record.sha === item.hash
    ? { verdict: 'same', exact: true }
    : pc.comparePicture(r.hit.record, px.data, px.canvas.width, px.canvas.height);
  return r;
}

// ---------- showing ----------
const two = (n) => String(n).padStart(2, '0');
/** Wall-clock time where the photo was taken, so it reads like the stamp. */
function at(ms, tz) {
  const m = Math.abs(tz);
  return `${new Date(ms + tz * 60000).toISOString().slice(0, 19).replace('T', ' ')} UTC${tz < 0 ? '-' : '+'}${two(Math.floor(m / 60))}:${two(m % 60)}`;
}

function verdict(r) {
  switch (r.status) {
    case 'nocode': return ['info', T('o.nocode', 'No online code read'), T('o.nocode2', 'If the stamp shows an 18-character code, enter it in the code field above and add the photo again.')];
    case 'none': return ['warn', T('o.none', 'No online record'), `${esc(pc.pretty(r.code))} – ${T('o.none2', 'nothing is registered under this code. It may be mistyped, deleted by its owner, or the phone has not been online yet. This alone does not mean the photo is false.')}`];
    case 'offline': return ['warn', T('o.offline', 'Could not check online'), T('o.offline2', 'Check the connection and try again.')];
  }
  switch (r.match?.verdict) {
    case 'same': return ['ok', T('o.same', 'Matches the online record'), r.match.exact
      ? T('o.same3', 'This is the original file, byte for byte.')
      : T('o.same2', 'No visible edit was found compared with the picture registered at capture. Chat apps may have made it smaller.')];
    case 'changed': return ['bad', T('o.changed', 'Picture does not match'), T('o.changed2', 'It differs from the picture registered under this code. The largest difference is marked. The photo or stamp was edited or drawn on, or the code was put on another photo.')];
    case 'shape': return ['warn', T('o.found', 'Online record found'), T('o.shape2', 'This picture was cropped, turned or is a screenshot, so it cannot be compared. Check the details against the stamp, or ask for the uncropped photo.')];
  }
  return ['info', T('o.found', 'Online record found'), T('o.found2', 'Registered by the phone that took the photo. Compare the details with the stamp, and add the photo below to check the picture too.')];
}

const ledgers = []; // for the buttons, by index

function ledgerRow(l) {
  if (l.state === 'broken') return `<span class="s bad">✕</span> ${esc(T('o.ledbad', 'The ledger proof is not valid for this record.'))}`;
  if (l.state === 'waiting') return esc(T('o.ledwait', 'Being added (usually within a day)'));
  if (l.state === 'sent') return esc(T('o.ledsent', 'Submitted, waiting for a Bitcoin block'));
  const i = ledgers.push(l) - 1;
  return `${esc(T('o.ledblock', 'Bitcoin block'))} ${l.height}
    <span class="no-print"><button class="btn small" type="button" data-confirm="${i}">${esc(T('o.confirm', 'Confirm on Bitcoin'))}</button>
    <button class="btn small" type="button" data-ots="${i}">${esc(T('o.ots', 'Download proof'))}</button></span>
    <span data-answer="${i}">${l.answer ?? ''}</span>`;
}

function html(r) {
  if (!r) return '';
  const [, , text] = verdict(r);
  let out = `<p class="muted" style="margin:8px 0 0">${text}</p>`;
  if (r.status !== 'found') return out;
  const { record: p, received, attested, ledger } = r.hit;
  const tz = p.tz ?? 0, late = received - p.taken, prompt = Math.abs(late) < 600000;
  const rows = [
    [T('o.code', 'Online code'), `<span class="mono">${esc(pc.pretty(r.code))}</span>`],
    [T('r.taken', 'Taken'), esc(at(p.taken, tz))],
  ];
  if (p.addr) rows.push([T('o.addr', 'Address'), esc(p.addr) + (p.edited ? ` (${esc(T('o.edited', 'adjusted by the person who took it'))})` : '')]);
  if (p.lat != null && p.lng != null) {
    const lat = Number(p.lat), lng = Number(p.lng);
    rows.push(['GPS', `${lat.toFixed(6)}, ${lng.toFixed(6)}${p.acc ? ' ±' + Math.round(p.acc) + ' m' : ''} · <a href="https://www.openstreetmap.org/?mlat=${lat}&mlon=${lng}#map=18/${lat}/${lng}" target="_blank" rel="noopener">${esc(T('r.map', 'map'))}</a>`]);
  } else rows.push(['GPS', esc(T('o.nogps', 'Not available'))]);
  rows.push([T('o.server', 'Server received'), esc(at(received, tz)) + (prompt
    ? ` (${Math.max(0, Math.round(late / 1000))} ${esc(T('o.after', 's after capture'))})`
    : `. ${esc(T('o.late', 'Registered later, so the capture time comes from the phone alone.'))}`)]);
  rows.push([T('o.app', 'App check'), esc(attested ? T('o.att', 'Genuine FactCam, confirmed by Google') : T('o.noatt', 'Not confirmed (normal on some phones)'))]);
  rows.push([T('o.ledger', 'Public ledger'), ledgerRow(ledger)]);
  if (p.mock) out += `<ul class="checklist"><li><span class="s warn">!</span><span>${esc(T('o.mock', 'Recorded while a mock (fake) location app was active.'))}</span></li></ul>`;
  return `${out}<table class="kv">${rows.map(([k, v]) => `<tr><th>${esc(k)}</th><td>${v}</td></tr>`).join('')}</table>`;
}

/** Picture with the changed spot marked. */
function shot(r, url) {
  const b = r?.match?.box;
  if (!b) return '';
  const w = Math.max(b.w, 0.07), h = Math.max(b.h, 0.05);
  const pct = (v) => `${(v * 100).toFixed(2)}%`;
  const left = Math.min(1 - w, Math.max(0, b.x + b.w / 2 - w / 2)), top = Math.min(1 - h, Math.max(0, b.y + b.h / 2 - h / 2));
  return `<div class="shot"><img src="${url}" alt=""><i style="left:${pct(left)};top:${pct(top)};width:${pct(w)};height:${pct(h)}"></i></div>`;
}

function draw() {
  const out = $('online-result');
  if (!shown) { out.innerHTML = ''; return; }
  if (shown.status === 'busy') {
    out.innerHTML = `<div class="res one"><div><h4>${esc(T('v.checking', 'Checking…'))}</h4></div></div>`;
    return;
  }
  const [level, title] = verdict(shown);
  out.innerHTML = `<div class="res one ${level}"><div><h4><span class="chip ${level === 'info' && shown.status === 'found' ? 'ok' : level}">${esc(title)}</span></h4>${html(shown)}</div></div>`;
}

async function search(text) {
  const code = pc.findCode(text) || pc.normalize(text);
  const bad = $('code-bad');
  bad.classList.toggle('hidden', !!code || !text.trim());
  if (!code) { shown = null; photoCode = ''; draw(); return; }
  $('code').value = pc.pretty(code);
  photoCode = code;
  const mine = shown = { status: 'busy', code };
  draw();
  const r = await find(code);
  if (shown !== mine) return; // another code was entered meanwhile
  shown = r;
  draw();
}

function save(name, bytes) {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([bytes], { type: 'application/octet-stream' }));
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 5000);
}

document.addEventListener('click', async (e) => {
  const b = e.target.closest?.('[data-confirm],[data-ots]');
  if (!b) return;
  if (b.dataset.ots) {
    // Standard OpenTimestamps pair: anyone can check it without FactCam.
    const l = ledgers[b.dataset.ots];
    save('factcam-ledger.bin', l.root);
    save('factcam-ledger.bin.ots', l.file);
    return;
  }
  const i = b.dataset.confirm, l = ledgers[i];
  b.disabled = true;
  try {
    const r = await pc.confirmBlock(l);
    l.answer = r.ok
      ? `<br><span class="s ok">✓</span> ${esc(T('o.confirmed', 'Confirmed by blockstream.info. The record existed before'))} ${esc(at(r.time, 0))}.`
      : `<br><span class="s bad">✕</span> ${esc(T('o.ledbad', 'The ledger proof is not valid for this record.'))}`;
  } catch (_) {
    l.answer = `<br>${esc(T('o.noexplorer', 'blockstream.info did not answer. Try again later.'))}`;
  }
  b.disabled = false;
  document.querySelectorAll(`[data-answer="${i}"]`).forEach((x) => { x.innerHTML = l.answer; });
});

document.addEventListener('DOMContentLoaded', async () => {
  if (!(await ready)) return;
  document.querySelectorAll('[data-online]').forEach((x) => x.classList.remove('hidden'));
  $('code-form').addEventListener('submit', (e) => { e.preventDefault(); search($('code').value); });
  document.addEventListener('langchange', draw);
  const fromLink = () => { if (location.hash.length > 1) search(decodeURIComponent(location.hash.slice(1)).replace(/^c=/, '')); };
  window.addEventListener('hashchange', fromLink);
  fromLink();
});

window.siteOnline = { check, html, shot, verdict };
