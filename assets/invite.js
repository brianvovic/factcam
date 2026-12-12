// Landing page of a team invite. Everything after the # stays in this browser.
import { qrSvg } from './qr.js';
import { esc } from './roombox.js';

const app = document.getElementById('app');
const T = (k, en, v = {}) => Object.entries(v).reduce((s, [a, b]) => s.replaceAll(`{${a}}`, b), window.siteT?.(k, en) ?? en);
const STORE = 'https://play.google.com/store/apps/details?id=app.factcam.proof';
const hash = location.hash.slice(1);
// Invites made before online rooms used the query.
const raw = hash.includes('n=') ? hash : location.search.slice(1);
const p = new URLSearchParams(raw);
const clean = (s) => [...String(s || '').replace(/[\x00-\x1f\x7f]/g, ' ').trim()].slice(0, 60).join('');
const team = clean(p.get('n')), by = clean(p.get('m'));
const android = /Android/i.test(navigator.userAgent), ios = /iPhone|iPad|iPod/i.test(navigator.userAgent);

// A recovery code must not stay in the address bar or the history.
const recovery = hash.startsWith('s=');
if (recovery) history.replaceState(null, '', location.pathname);

function paint() {
  if (recovery) {
    app.innerHTML = `<h1>${T('t.rec', 'This is a recovery code')}</h1><p class="muted">${T('t.rec2', 'Keep it private. Scan it inside FactCam on your new phone: Team, then Join a team.')}</p>`;
    return;
  }
  if (!team) {
    app.innerHTML = `<h1>${T('t.none', 'Join a team')}</h1><p class="muted">${T('t.none2', 'Open FactCam, choose Team, then Join a team, and scan the code your manager shows you.')}</p><p><a class="btn primary" href="${STORE}">Google Play</a></p>`;
    return;
  }
  // Read by Android on this phone only; the package keeps other apps out.
  const open = android ? `intent://team?${raw}#Intent;scheme=factcam;package=app.factcam.proof;end` : `factcam://team?${raw}`;
  app.innerHTML = `<h1>${T('t.title', 'Join {team}', { team: esc(team) })}</h1>
    <p class="muted">${by ? T('t.by', '{by} invites you. No email or password needed.', { by: esc(by) }) : T('t.noacc', 'No email or password needed.')}</p>
    ${android || ios ? `<p><a class="btn primary" style="width:100%" href="${esc(open)}">${T('t.open', 'Open in FactCam')}</a></p>
      <p class="muted">${T('t.get', 'No FactCam on this phone yet? Install it first, then come back and tap the button above.')}</p>
      ${android ? `<p><a class="btn small" href="${STORE}">Google Play</a></p>` : ''}`
    : `<ol><li>${T('t.s1', 'Open FactCam on your phone')}</li><li>${T('t.s2', 'Team, then Join a team')}</li><li>${T('t.s3', 'Scan this code')}</li></ol>
      <div class="box" style="max-width:300px;padding:16px">${qrSvg(`https://factcam.pro/team/#${raw}`, 'QR')}</div>`}
    <p class="hint2">${T('t.private', 'This invite is meant for you. Please do not post it publicly.')}</p>`;
}
document.addEventListener('langchange', paint);
paint();
