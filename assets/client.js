// Page for a client: https://factcam.pro/p/#<id>.<key>. The key stays behind
// the # and never reaches a server; the photos are unlocked in this browser.
import * as rb from './roombox.js';
import { dayKey, fileName } from './crewboard.js';
import { Pictures, showPhoto } from './photos.js';

const app = document.getElementById('app');
app.classList.add('client');
const { esc } = rb;
const T = (k, en, v = {}) => Object.entries(v).reduce((s, [a, b]) => s.replaceAll(`{${a}}`, b), window.siteT?.(k, en) ?? en);
const fmt = (d, o) => new Intl.DateTimeFormat(window.siteLang?.() || 'en', o).format(d);
const wall = (p) => new Date(p.at + (Number(p.tz) || 0) * 60000);
const when = (p) => fmt(wall(p), { timeZone: 'UTC', dateStyle: 'medium', timeStyle: 'short' });

let api = '', id = '', key = null, index = null, share = null, sending = false;
const draft = { name: '', note: '' };
const pictures = new Pictures(async (page) => rb.open(key, `share|${id}|${page}`, await rb.call(api, `shares/${id}/${page}`, { raw: true })));

const message = (title, body) => () => {
  app.innerHTML = `<div class="empty"><h1>${title()}</h1><p>${body()}</p></div>`;
};
let paint = () => {};

function groups() {
  const out = new Map();
  for (const p of index.photos) {
    const k = p.job || '';
    if (!out.has(k)) out.set(k, []);
    out.get(k).push(p);
  }
  return [...out];
}

function draw() {
  const days = [...new Set(index.photos.map((p) => dayKey(wall(p))))].sort();
  const date = (k) => fmt(new Date(`${k}T00:00:00Z`), { timeZone: 'UTC', dateStyle: 'long' });
  const name = document.activeElement?.name, at = document.activeElement?.selectionStart;
  app.innerHTML = `<div class="bar"><div class="grow"><h1>${esc(index.title)}</h1>
      <p class="muted" style="margin:0">${esc(index.team)} · ${T('b.n', '{n} photos', { n: index.photos.length })}${days.length ? ` · ${date(days[0])}${days.length > 1 ? ` – ${date(days.at(-1))}` : ''}` : ''}</p></div>
      <button class="btn small no-print" id="print">${T('c.print', 'Print or save as PDF')}</button></div>
    ${groups().map(([job, list]) => `${job && job !== index.title ? `<h2>${esc(job)}</h2>` : '<div style="height:22px"></div>'}<div class="photos">${list.map((p) => `<div class="cell">
      <button class="pic" data-open="${esc(p.i)}" aria-label="${esc(p.label)}"><img data-pic="${esc(p.i)}" alt=""></button>
      <div class="cap"><b>${esc(p.label)}</b><span>${when(p)}</span>${p.by ? `<span>${esc(p.by)}</span>` : ''}</div></div>`).join('')}</div>`).join('')}
    ${confirmBox()}
    <p class="hint2" style="margin-top:30px">${T('c.foot', 'Time and place were recorded by the phones that took the photos. Only people with this link can see this page. It closes on {d}.', { d: fmt(new Date(share.until), { dateStyle: 'long' }) })}
      <a class="no-print" href="mailto:contact@factcam.pro?subject=${encodeURIComponent(`Report page ${id}`)}">${T('c.report', 'Report this page')}</a></p>`;
  pictures.watch(app, T('p.gone', 'No longer online'));
  if (name) { const el = app.querySelector(`[name="${name}"]`); el?.focus(); el?.setSelectionRange?.(at, at); }
}

function confirmBox() {
  if (share.confirmed) {
    return `<div class="box confirm"><h3>${T('c.done', 'Confirmed')}</h3><p class="muted" style="margin:6px 0 0">${T('c.done2', 'The team was told on {d}.', { d: fmt(new Date(share.confirmed), { dateStyle: 'medium', timeStyle: 'short' }) })}</p></div>`;
  }
  if (!index.confirm) return '';
  return `<form class="box confirm no-print" id="confirm"><h3>${T('c.title', 'Is the work done?')}</h3>
    <p class="muted" style="margin:6px 0 0">${T('c.body', 'Your name and note go only to the team that sent this page.')}</p>
    <label class="field">${T('c.name', 'Your name')}<input name="name" maxlength="60" autocomplete="name" required value="${esc(draft.name)}"></label>
    <label class="field">${T('c.note', 'Note (optional)')}<textarea name="note" maxlength="500">${esc(draft.note)}</textarea></label>
    <p class="hint2 hidden" id="bad" role="alert"></p>
    <button class="btn primary" type="submit" ${sending ? 'disabled' : ''}>${T('c.ok', 'Confirm')}</button></form>`;
}

app.addEventListener('input', (e) => { if (e.target.name in draft) draft[e.target.name] = e.target.value; });
app.addEventListener('submit', async (e) => {
  e.preventDefault();
  const name = draft.name.trim();
  if (!name || sending) return;
  sending = true;
  e.target.querySelector('button').disabled = true;
  try {
    const box = await rb.sealJson(key, 0, `share|${id}|confirm`, { name, note: draft.note.trim() });
    share.confirmed = (await rb.call(api, `shares/${id}`, { method: 'POST', json: { blob: rb.b64(box) } })).received;
  } catch (err) {
    if (err.status === 409) share.confirmed = (await rb.call(api, `shares/${id}`).catch(() => ({}))).confirmed || Date.now();
    else {
      const bad = document.getElementById('bad');
      bad.textContent = T('c.fail', 'Not sent. Check your connection and try again.');
      bad.classList.remove('hidden');
      e.target.querySelector('button').disabled = false;
      sending = false;
      return;
    }
  }
  sending = false;
  draw();
});
app.addEventListener('click', async (e) => {
  const b = e.target.closest('button');
  if (b?.id === 'print') {
    b.disabled = true;
    await pictures.showAll(app);
    b.disabled = false;
    window.print();
  }
  if (b?.dataset.open) {
    const list = index.photos;
    showPhoto(list.map((p) => p.i), list.findIndex((p) => p.i === b.dataset.open), (i) => {
      const p = list.find((x) => x.i === i);
      return {
        title: p.label, lat: p.lat, lng: p.lng, file: `${fileName(`${dayKey(wall(p))} ${p.label}`)} ${fileName(p.id)}.jpg`,
        rows: [[T('b.time', 'Time'), when(p)], [T('b.job', 'Job'), p.job], [T('b.person', 'Person'), p.by], [T('b.place', 'Place'), p.addr], ['ID', p.id]],
      };
    }, pictures, T);
  }
});
document.addEventListener('langchange', () => paint());
window.addEventListener('hashchange', () => location.reload());

(async () => {
  const m = location.hash.match(/^#([0-9a-f]{32})\.([A-Za-z0-9_-]{43})$/);
  const show = (f) => { paint = f; f(); };
  if (!m) return show(message(() => T('c.bad', 'This link is incomplete'), () => T('c.bad2', 'Ask for the link again and open it as a whole.')));
  id = m[1];
  show(message(() => T('c.load', 'Opening the photos…'), () => ''));
  try {
    api = await rb.findApi();
    share = await rb.call(api, `shares/${id}`);
  } catch (e) {
    return show(e.status === 404
      ? message(() => T('c.gone', 'This page is closed'), () => T('c.gone2', 'The link has expired or the team removed it. Ask them for a new one.'))
      : message(() => T('b.nolink', 'No connection to the server.'), () => T('c.retry', 'Check your connection and reload the page.')));
  }
  try {
    key = await rb.aesKey(rb.unb64u(m[2]));
    index = await rb.openJson(key, `share|${id}|index`, rb.unb64(share.index));
  } catch (_) {
    return show(message(() => T('c.bad', 'This link is incomplete'), () => T('c.bad2', 'Ask for the link again and open it as a whole.')));
  }
  document.title = `${index.title} – FactCam`;
  show(draw);
})();
