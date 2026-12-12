// The team's shift board on a computer. The manager's phone hands this page
// its own key through a QR code; everything is unlocked here, the server only
// ever passes sealed boxes along. Read only: jobs are changed on the phone.
import * as rb from './roombox.js';
import { addDays, boardDay, csv, dayKey, fileName, localTime, wallNow, zip } from './crewboard.js';
import { qrSvg } from './qr.js';
import { Pictures, showPhoto } from './photos.js';

const app = document.getElementById('app');
const { esc } = rb;
const T = (k, en, v = {}) => Object.entries(v).reduce((s, [a, b]) => s.replaceAll(`{${a}}`, b), window.siteT?.(k, en) ?? en);
const lang = () => window.siteLang?.() || 'en';
const fmt = (d, o) => new Intl.DateTimeFormat(lang(), { timeZone: 'UTC', ...o }).format(d);
const hm = (d) => fmt(d, { hour: '2-digit', minute: '2-digit' });

let api = '';
let me = null;        // { room, token, member, team, private, keys: {epoch: CryptoKey} }
let seq = 0;
// A big room shows the last five weeks first, then reads the rest.
const RECENT = 35;
let everything = false;
let busy = false;     // a download runs: its button must not be redrawn
const PAGE = 240;
let shown = PAGE;
let timer = 0;
let synced = null, offline = false;
const older = new Map(), peers = new Map(), photos = new Map();
let plan = { jobs: [] }, planRev = 0;
let view = 'day', day = dayKey(wallNow());
const filter = { who: '', job: '', days: '1', text: '' };
const chosen = new Set();

// ---- This browser's access: keys are stored unreadable (IndexedDB) ---------

const db = () => new Promise((ok, no) => {
  const r = indexedDB.open('factcam-board', 1);
  r.onupgradeneeded = () => r.result.createObjectStore('me');
  r.onsuccess = () => ok(r.result);
  r.onerror = () => no(r.error);
});
async function store(mode, work) {
  const d = await db();
  try {
    return await new Promise((ok, no) => {
      const t = d.transaction('me', mode), r = work(t.objectStore('me'));
      t.oncomplete = () => ok(r.result);
      t.onerror = t.onabort = () => no(t.error);
    });
  } finally { d.close(); }
}
const save = () => store('readwrite', (s) => s.put(me, 'me')).catch(() => {}); // private window: until the tab closes
const load = () => store('readonly', (s) => s.get('me')).catch(() => null);

async function forget() {
  clearTimeout(timer);
  await store('readwrite', (s) => s.delete('me')).catch(() => {});
  me = null; seq = planRev = 0; everything = false; shown = PAGE; plan = { jobs: [] };
  for (const m of [older, peers, photos, chosen]) m.clear();
  pictures.clear();
}

// ---- Linking ----------------------------------------------------------------

let linking = 0;
async function showLink(note = '') {
  const run = ++linking;
  const id = rb.hex(rb.random(16)), pair = await rb.newPair();
  const code = `https://factcam.pro/link/#${id}.${rb.b64u(pair.public)}`;
  const paint = () => {
    app.innerHTML = `<div class="link"><div>
      ${note ? `<p class="chip warn">${esc(note)}</p>` : ''}
      <h1>${T('b.link', 'The shift board on this computer')}</h1>
      <p class="muted">${T('b.link2', 'No account and no password. The manager’s phone unlocks this page.')}</p>
      <ol><li>${T('b.s1', 'Open FactCam on the manager’s phone')}</li>
      <li>${T('b.s2', 'Team, then Online room')}</li>
      <li>${T('b.s3', 'Open on a computer, then scan this code')}</li></ol>
      <p class="hint2">${T('b.trust', 'Only do this on a computer you trust. You can remove it at any time on the phone.')}</p>
      </div><div class="qrbox">${qrSvg(code, 'QR')}<p class="hint2">${T('b.ten', 'New code every 10 minutes')}</p></div></div>`;
  };
  repaint = paint;
  paint();
  try {
    await rb.call(api, 'links', { method: 'POST', json: { id } });
    const until = Date.now() + 9.5 * 60000;
    while (run === linking) {
      await new Promise((r) => setTimeout(r, document.hidden ? 6000 : 2500));
      if (run !== linking) return;
      if (Date.now() > until) return showLink();
      let got;
      try { got = await rb.call(api, `links/${id}`); } catch (e) {
        if (e.status === 404) return showLink();
        continue; // connection hiccup
      }
      if (!got.box) continue;
      const j = JSON.parse(new TextDecoder().decode(await rb.unwrap(pair.private, `link|${id}`, rb.unb64(got.box))));
      const s = await rb.call(api, `rooms/${j.room}`, { token: j.token });
      me = { room: j.room, token: j.token, member: s.member, team: j.team, private: pair.private, keys: { [j.epoch]: await rb.aesKey(rb.unb64u(j.key)) } };
      await save();
      linking++;
      return start();
    }
  } catch (e) {
    console.warn('Linking failed', e);
    app.innerHTML = `<div class="empty"><p>${T('b.nolink', 'No connection to the server.')}</p><button class="btn small" id="again">${T('b.again', 'Try again')}</button></div>`;
    document.getElementById('again').onclick = () => showLink();
  }
}

// ---- Reading the room -------------------------------------------------------

const about = (id, part) => `room|${me.room}|${id}|${part}`;
const keyOf = (box) => me.keys[rb.epochOf(box)] ?? (() => { throw new Error('No key for this epoch'); })();
const openHead = async (i) => { const box = rb.unb64(i.head); return rb.openJson(keyOf(box), about(i.id, i.kind), box); };

async function takeKey(i) {
  const j = JSON.parse(new TextDecoder().decode(rb.unb64(i.head)));
  const mine = j.w?.[me.member];
  if (!me.keys[i.epoch] && mine) me.keys[i.epoch] = await rb.aesKey(await rb.unwrap(me.private, about(i.id, 'key'), rb.unb64(mine)));
  older.set(i.epoch, { about: about(i.id, 'key'), box: rb.unb64(j.prev) });
  // The newest key opens the one before it, and so on.
  for (const e of [...older.keys()].sort((a, b) => b - a)) {
    if (me.keys[e] && !me.keys[e - 1]) me.keys[e - 1] = await rb.aesKey(await rb.open(me.keys[e], older.get(e).about, older.get(e).box));
  }
  await save();
}

const list = (v, n) => (Array.isArray(v) ? v.slice(0, n) : []);
const ID = /^[0-9a-f]{32}$/;
async function take(i) {
  if (!ID.test(i.id) || (i.member && !ID.test(i.member))) throw new Error('Bad item');
  if (i.kind === 'key') return takeKey(i);
  if (i.kind === 'gone') { photos.delete(i.id); chosen.delete(i.id); pictures.drop(i.id); return; }
  if (i.kind === 'card') {
    const j = await openHead(i);
    peers.set(i.member, { id: i.member, code: String(j.c || ''), name: String(j.n || ''), role: j.r });
  }
  if (i.kind === 'plan') {
    const j = await openHead(i);
    if ((j.plan?.rev ?? 0) < planRev) return;
    planRev = j.plan.rev;
    me.team = String(j.team || '');
    plan = { jobs: list(j.plan.jobs, 300).filter((x) => x?.i && x.n && Array.isArray(x.s) && x.s.length) };
  }
  if (i.kind === 'photo') {
    const j = await openHead(i);
    const time = j.r?.id ? localTime(j.r) : null;
    if (!time || !(Math.abs(time - i.received) < 3 * 366 * 86400000)) return; // no such day
    photos.set(i.id, { id: i.id, r: j.r, time, member: i.member, own: String(j.c || ''), as: String(j.n || ''), received: i.received });
  }
}

/** Name and code come from the sender's card; a photo's own words only count
    for people who already left. */
function people() {
  const all = [...photos.values()];
  for (const p of all) {
    const card = peers.get(p.member);
    p.code = card?.code || p.own || p.member;
    p.name = card?.name || p.as || p.code;
  }
  return all;
}

async function pull() {
  if (!seq) {
    // Keys come after the photos they unlock, so fetch them first.
    for (let at = 0, more = true; more;) {
      const f = await rb.call(api, `rooms/${me.room}/feed?after=${at}&kind=key`, { token: me.token });
      for (const i of f.items) if (i.kind === 'key') await take(i).catch((e) => console.warn('Key skipped', e));
      more = f.more; at = f.seq;
    }
  }
  let changed = false;
  const since = everything || seq ? '' : `&since=${Date.now() - RECENT * 86400000}`;
  for (let more = true; more;) {
    const f = await rb.call(api, `rooms/${me.room}/feed?after=${seq}${since}`, { token: me.token });
    for (const i of f.items) {
      await take(i).catch((e) => console.warn(`${i.kind} skipped`, e));
      changed = true;
    }
    more = f.more; seq = f.seq;
  }
  return changed;
}

async function sync() {
  clearTimeout(timer);
  const mine = me;
  let changed = false;
  try {
    const first = !synced;
    changed = await pull() || first || offline;
    if (me !== mine) return;
    offline = false;
    if (!everything) {
      render();
      everything = true;
      seq = 0;
      await pull();
    }
    synced = new Date();
  } catch (e) {
    if (me !== mine) return;
    if (e.status === 403 || e.status === 401) {
      await forget();
      return showLink(T('b.removed', 'This computer was removed from the room.'));
    }
    console.warn('Board waits', e);
    changed = !offline; offline = true;
  }
  if (me !== mine || !me) return;
  if (changed && !busy) render(); else stamp();
  timer = setTimeout(sync, document.hidden ? 60000 : offline ? 30000 : 15000);
}
document.addEventListener('visibilitychange', () => { if (!document.hidden && me) sync(); });

// ---- Pictures ---------------------------------------------------------------

const pictures = new Pictures(async (id) => {
  const box = await rb.call(api, `rooms/${me.room}/items/${id}`, { token: me.token, raw: true });
  return rb.open(keyOf(box), about(id, 'photo/body'), box);
});

// ---- Drawing ----------------------------------------------------------------

let repaint = () => {};
const color = (code) => {
  let h = 0;
  for (const c of code) h = (h * 31 + c.charCodeAt(0)) >>> 0;
  return `hsl(${h % 360} 48% 38%)`;
};
const dot = (code, name) => `<span class="dot" style="background:${color(code)}" aria-hidden="true">${esc([...name.trim()][0]?.toUpperCase() || '?')}</span>`;
const jobOf = (p) => plan.jobs.find((j) => j.i === p.r.jobId);
const slotOf = (p) => jobOf(p)?.s.find((s) => s.i === p.r.slot)?.n || '';
const label = (p) => slotOf(p) || String(p.r.status || '');
const kind = (p) => (p.r.pages > 0 ? 'PDF' : p.r.video ? 'Video' : '');

function ring(p) {
  const n = p.total, gap = n > 1 ? 10 : 0, r = 23;
  const at = (deg) => { const a = (deg - 90) * Math.PI / 180; return `${27 + r * Math.cos(a)} ${27 + r * Math.sin(a)}`; };
  const arcs = p.job.s.map((s, i) => {
    const from = i * 360 / n + gap / 2, to = Math.min((i + 1) * 360 / n - gap / 2, from + 359.9);
    const stroke = p.slots.has(s.i) ? 'var(--brand-deep)' : p.state === 'late' ? 'var(--bad)' : 'var(--line)';
    return `<path d="M${at(from)}A${r} ${r} 0 ${to - from > 180 ? 1 : 0} 1 ${at(to)}" fill="none" stroke="${stroke}" stroke-width="5" stroke-linecap="round"/>`;
  });
  return `<svg class="ring" viewBox="0 0 54 54" aria-hidden="true">${arcs.join('')}<text x="27" y="27">${p.filled}/${n}</text></svg>`;
}

function dayView(all) {
  const b = boardDay(plan, [...peers.values()].filter((p) => p.role === 'member'), all, day);
  const hours = b.photos.map((p) => p.time.getUTCHours());
  const from = Math.min(7, ...hours), to = Math.max(19, ...hours.map((h) => h + 1));
  const x = (d) => Math.max(0, Math.min(100, ((d.getUTCHours() + d.getUTCMinutes() / 60 - from) / (to - from)) * 100));
  const now = wallNow(), today = dayKey(now) === day;
  const step = to - from > 14 ? 3 : 2;
  const ticks = [];
  for (let h = from; h <= to; h += step) ticks.push(`<span>${h}:00</span>`);
  const lanes = b.lanes.map((l) => {
    const mins = l.start && l.end > l.start ? Math.round((l.end - l.start) / 60000) : 0;
    const sub = !l.photos.length ? T('b.none', 'No photos yet')
      : `${T('b.n', '{n} photos', { n: l.photos.length })}${mins ? ` · ${Math.floor(mins / 60)}h ${String(mins % 60).padStart(2, '0')}m` : ''}`;
    return `<div class="lane"><div class="who">${dot(l.code, l.name)}<span><b>${esc(l.name)}</b><small>${sub}</small></span></div>
      <div class="track">${l.start ? `<span class="span" style="left:${x(l.start)}%;width:${Math.max(1, x(l.end) - x(l.start))}%"></span>` : ''}
      ${today && now.getUTCHours() >= from && now.getUTCHours() < to ? `<span class="now" style="left:${x(now)}%"></span>` : ''}
      ${l.photos.map((p) => `<button data-open="${p.id}" class="${p.r.mocked ? 'warn' : ''}" style="left:clamp(24px, ${x(p.time)}%, calc(100% - 24px))" title="${esc(`${hm(p.time)} ${label(p)}`)}" aria-label="${esc(`${hm(p.time)} ${l.name} ${label(p)}`)}"><img data-pic="${p.id}" alt=""></button>`).join('')}
      </div></div>`;
  }).join('');
  const jobs = b.jobs.map((p) => {
    const missing = p.job.s.filter((s) => !p.slots.has(s.i)).map((s) => s.n);
    const when = p.due ? T('b.due', 'by {t}', { t: p.job.e || dayKey(p.due) === day ? hm(p.due) : fmt(p.due, { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' }) }) : '';
    return `<button class="box job" data-job="${esc(p.job.i)}">${ring(p)}<span><h3>${esc(p.job.n)}</h3>
      <small>${esc([when, p.job.p].filter(Boolean).join(' · '))}</small>
      ${missing.length ? `<small class="${p.state === 'late' ? 'left' : ''}">${T('b.miss', 'Missing: {list}', { list: esc(missing.slice(0, 4).join(', ')) + (missing.length > 4 ? '…' : '') })}</small>` : `<small>${T('b.done', 'Done')}</small>`}</span></button>`;
  }).join('');
  return `<div class="bar daybar">
      <button class="btn small square" data-day="-1" aria-label="${T('b.prev', 'Previous day')}">‹</button>
      <strong>${today ? T('b.today', 'Today') : fmt(new Date(`${day}T00:00:00Z`), { weekday: 'long', day: 'numeric', month: 'long' })}</strong>
      <button class="btn small square" data-day="1" aria-label="${T('b.next', 'Next day')}" ${today ? 'disabled' : ''}>›</button>
      <span class="grow"></span>
      ${b.jobs.length ? `<span class="chip ok">${T('b.jobs', '{a}/{b} jobs done', { a: b.done, b: b.jobs.length })}</span>` : ''}
      ${b.missing ? `<span class="chip warn">${T('b.left', '{n} photos missing', { n: b.missing })}</span>` : ''}
      ${b.late ? `<span class="chip bad">${T('b.late', '{n} late', { n: b.late })}</span>` : ''}
    </div>
    <div class="cols"><section style="padding:0">
      ${lanes ? `<div class="hours" aria-hidden="true">${ticks.join('')}</div><div class="box">${lanes}</div>` : `<div class="box empty">${T('b.nobody', 'Nobody has joined yet. Show the invite code on the phone.')}</div>`}
    </section><section style="padding:0" class="jobs">${jobs || `<div class="box empty">${T('b.nojobs', 'No jobs on this day.')}</div>`}</section></div>`;
}

function filtered(all) {
  const today = dayKey(wallNow()), first = filter.days === '0' ? '' : addDays(today, 1 - Number(filter.days));
  const words = filter.text.toLowerCase().split(/\s+/).filter(Boolean);
  return all.filter((p) => (!filter.who || p.code === filter.who) && (!filter.job || p.r.jobId === filter.job) && dayKey(p.time) >= first
    && words.every((w) => [p.name, label(p), jobOf(p)?.n, p.r.job, p.r.a1, p.r.a2, p.r.note, p.r.id, ...Object.values(p.r.fields || {})].join(' ').toLowerCase().includes(w)))
    .sort((a, b) => b.time - a.time);
}

function photoView(all) {
  const hits = filtered(all);
  const option = (v, t, now) => `<option value="${esc(v)}" ${v === now ? 'selected' : ''}>${esc(t)}</option>`;
  const names = [...new Map(all.map((p) => [p.code, p.name]))].sort((a, b) => a[1].localeCompare(b[1]));
  const picked = hits.filter((p) => chosen.has(p.id)).length;
  return `<div class="bar filters no-print">
      <select data-f="days" aria-label="${T('b.period', 'Period')}">${option('1', T('b.today', 'Today'), filter.days)}${option('7', T('b.week', 'Last 7 days'), filter.days)}${option('0', T('b.all', 'Everything online'), filter.days)}</select>
      <select data-f="who" aria-label="${T('b.person', 'Person')}">${option('', T('b.everyone', 'Everyone'), filter.who)}${names.map(([c, n]) => option(c, n, filter.who)).join('')}</select>
      <select data-f="job" aria-label="${T('b.job', 'Job')}">${option('', T('b.alljobs', 'All jobs'), filter.job)}${plan.jobs.map((j) => option(j.i, j.n, filter.job)).join('')}</select>
      <input data-f="text" type="search" placeholder="${T('b.search', 'Search')}" aria-label="${T('b.search', 'Search')}" value="${esc(filter.text)}">
      <span class="grow"></span>
      <span class="muted" id="count">${picked ? T('b.picked', '{n} selected', { n: picked }) : T('b.n', '{n} photos', { n: hits.length })}</span>
      <button class="btn small" data-do="csv" ${hits.length ? '' : 'disabled'}>CSV</button>
      <button class="btn small" data-do="zip" ${hits.length ? '' : 'disabled'}>${T('b.zip', 'Download photos')}</button>
      <button class="btn small" data-do="print" ${hits.length ? '' : 'disabled'}>${T('b.print', 'Print')}</button>
    </div>
    ${hits.length ? `<div class="photos">${hits.slice(0, shown).map((p) => `<div class="cell ${picked && !chosen.has(p.id) ? 'no-print' : ''}"><button class="pic" data-open="${p.id}" aria-label="${esc(`${p.name} ${label(p)}`)}"><img data-pic="${p.id}" alt=""></button>
      <label><input type="checkbox" data-pick="${p.id}" ${chosen.has(p.id) ? 'checked' : ''} aria-label="${T('b.pick', 'Select')}"></label>
      <div class="cap"><b>${esc(label(p))}${kind(p) ? ` (${kind(p)})` : ''}</b><span>${esc(p.name)} · ${fmt(p.time, { day: 'numeric', month: 'short' })} ${hm(p.time)}</span></div></div>`).join('')}</div>${hits.length > shown ? `<p class="no-print" style="text-align:center;margin-top:18px"><button class="btn small" data-do="more">${T('b.more', 'Show more')}</button></p>` : ''}`
    : `<div class="box empty">${T('b.nohits', 'No photos match.')}</div>`}`;
}

function stamp() {
  const el = document.getElementById('state');
  if (el) el.textContent = offline ? T('b.offline', 'No connection, showing what has arrived') : synced ? T('b.fresh', 'Up to date at {t}', { t: hm(wallNow(synced)) }) : T('b.opening', 'Unlocking…');
}

function render() {
  if (!me) return;
  const all = people();
  const focus = document.activeElement?.dataset?.f, caret = document.activeElement?.selectionStart;
  const scroll = window.scrollY;
  app.innerHTML = `<div class="bar no-print"><div class="grow"><h1>${esc(me.team || 'FactCam')}</h1><span class="muted" id="state"></span></div>
      <button class="btn small ${view === 'day' ? 'on' : ''}" data-view="day" aria-pressed="${view === 'day'}">${T('b.board', 'Board')}</button>
      <button class="btn small ${view === 'photos' ? 'on' : ''}" data-view="photos" aria-pressed="${view === 'photos'}">${T('b.photos', 'Photos')}</button>
      <button class="btn small" data-do="out">${T('b.out', 'Lock and leave')}</button></div>
    <div class="body" style="margin-top:14px">${view === 'day' ? dayView(all) : photoView(all)}</div>`;
  stamp();
  pictures.watch(app, T('p.gone', 'No longer online'));
  if (focus) {
    const el = app.querySelector(`[data-f="${focus}"]`);
    el?.focus();
    if (focus === 'text') el?.setSelectionRange(caret, caret);
  }
  window.scrollTo(0, scroll);
}

const toast = (text) => {
  const el = document.getElementById('toast');
  el.textContent = text;
  el.classList.remove('hidden');
  clearTimeout(toast.t);
  toast.t = setTimeout(() => el.classList.add('hidden'), 4000);
};

const saveFile = (blob, name) => {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 60000);
};
const base = () => fileName(`${me.team} ${dayKey(wallNow())}`);

function details(p) {
  const r = p.r, rows = [
    [T('b.person', 'Person'), p.name],
    [T('b.time', 'Time'), `${fmt(p.time, { dateStyle: 'medium' })} ${hm(p.time)}`],
    [T('b.job', 'Job'), jobOf(p)?.n || r.job],
    [T('b.place', 'Place'), [r.a1, r.a2].filter(Boolean).join(', ')],
    ...Object.entries(r.fields || {}),
    [T('b.note', 'Note'), r.note],
    ['ID', r.id],
  ];
  return {
    title: label(p) + (kind(p) ? ` (${kind(p)})` : ''), rows, lat: r.lat, lng: r.lng,
    warn: [r.mocked && T('b.mock', 'A fake-location app was on'), r.timeOk === false && T('b.clock', 'Time from the phone’s own clock, not checked')].filter(Boolean),
    note: kind(p) ? T('b.still', 'Still picture. The full file is on the phone that made it.') : T('b.light', 'Light copy. The original is on the phone that took it.'),
    file: `${fileName(`${dayKey(p.time)} ${hm(p.time).replace(':', '')} ${p.name} ${label(p)}`)} ${r.id}.jpg`,
  };
}

async function act(what, button) {
  if (what === 'more') { shown += PAGE; return render(); }
  if (what === 'out') {
    button.disabled = true;
    try { await rb.call(api, `rooms/${me.room}/members/${me.member}`, { method: 'DELETE', token: me.token }); } catch (e) {
      if (e.status !== 403 && e.status !== 404) { button.disabled = false; return toast(T('b.nolink', 'No connection to the server.')); }
    }
    await forget();
    return showLink();
  }
  const hits = filtered(people()), some = hits.filter((p) => chosen.has(p.id)), out = some.length ? some : hits;
  if (what === 'csv') {
    const fields = [...new Set(out.flatMap((p) => Object.keys(p.r.fields || {})))];
    saveFile(new Blob([csv([
      ['Date', 'Time', 'Person', 'Job', 'Photo', 'Address', 'Latitude', 'Longitude', ...fields, 'Note', 'Fake location', 'Clock checked', 'ID', 'SHA-256'],
      ...out.map((p) => [dayKey(p.time), p.time.toISOString().slice(11, 19), p.name, jobOf(p)?.n || p.r.job, label(p), [p.r.a1, p.r.a2].filter(Boolean).join(', '),
        p.r.lat ?? '', p.r.lng ?? '', ...fields.map((f) => p.r.fields?.[f] ?? ''), p.r.note, p.r.mocked ? 'yes' : '', p.r.timeOk ? 'yes' : 'no', p.r.id, p.r.sha256]),
    ])], { type: 'text/csv' }), `${base()}.csv`);
  }
  if (what === 'zip' || what === 'print') {
    busy = button.disabled = true;
    if (what === 'print') {
      if (shown < hits.length) { shown = hits.length; render(); }
      await pictures.showAll(app, some.length ? '.cell:not(.no-print) ' : '');
      window.print();
      busy = false;
      return render();
    }
    let files = [], failed = 0, part = 0;
    const parts = Math.ceil(out.length / 400); // a long list in several files, not all in memory
    for (const [n, p] of out.entries()) {
      button.textContent = `${n + 1}/${out.length}`;
      try {
        files.push({ name: details(p).file, bytes: await pictures.bytes(p.id), time: p.time });
      } catch (_) { failed++; }
      if (files.length && (files.length === 400 || n === out.length - 1)) {
        part++;
        saveFile(zip(files), `${base()}${parts > 1 ? ` (${part})` : ''}.zip`);
        files = [];
      }
    }
    busy = false;
    render();
    if (failed) toast(T('b.failed', '{n} photos could not be loaded.', { n: failed }));
  }
}

app.addEventListener('click', (e) => {
  const b = e.target.closest('button');
  if (!b || !me) return;
  const d = b.dataset;
  if (d.view) { view = d.view; shown = PAGE; render(); }
  if (d.day) { day = addDays(day, Number(d.day)); render(); }
  if (d.job) { Object.assign(filter, { job: d.job, who: '', text: '', days: '0' }); view = 'photos'; shown = PAGE; render(); }
  if (d.do) act(d.do, b);
  if (d.open) {
    const ids = [...new Set([...app.querySelectorAll('[data-open]')].map((x) => x.dataset.open))];
    showPhoto(ids, ids.indexOf(d.open), (id) => details(photos.get(id)), pictures, T);
  }
});
app.addEventListener('input', (e) => {
  const d = e.target.dataset;
  if (d.f) { filter[d.f] = e.target.value; shown = PAGE; render(); }
  if (d.pick) { chosen[e.target.checked ? 'add' : 'delete'](d.pick); render(); app.querySelector(`[data-pick="${d.pick}"]`)?.focus(); }
});
document.addEventListener('langchange', () => (me ? render() : repaint()));

async function start() {
  synced = null;
  render();
  await sync();
}

(async () => {
  try { api = await rb.findApi(); } catch (_) { /* offline */ }
  if (!api) {
    repaint = () => { app.innerHTML = `<div class="empty"><h1>${T('b.soon', 'Not open yet')}</h1><p>${T('b.soon2', 'Online rooms are being prepared.')}</p></div>`; };
    return repaint();
  }
  me = await load() ?? null;
  return me ? start() : showLink();
})();
