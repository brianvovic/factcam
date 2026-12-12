// Loads, unlocks and shows pictures for the shift board and the client page.
import { esc } from './roombox.js';

export class Pictures {
  /** [fetcher] returns the unlocked JPEG bytes of one picture. */
  constructor(fetcher) {
    this.fetcher = fetcher;
    this.urls = new Map();
    this.jobs = new Map();
    this.blobs = new Map();
    this.waiting = [];
    this.running = 0;
  }

  /** Four at a time; one download per picture. */
  async bytes(id) {
    if (this.blobs.has(id)) return new Uint8Array(await this.blobs.get(id).arrayBuffer());
    if (!this.jobs.has(id)) {
      const job = new Promise((ok, no) => this.waiting.push({ id, ok, no }));
      this.jobs.set(id, job);
      // Kept only while loading: shown pictures live in their blob.
      const over = () => this.jobs.delete(id);
      job.then(over, over);
      this._next();
    }
    return this.jobs.get(id);
  }

  async _next() {
    if (this.running >= 4 || !this.waiting.length) return;
    const { id, ok, no } = this.waiting.pop(); // newest request first: it is on screen
    this.running++;
    try { ok(await this.fetcher(id)); } catch (e) { no(e); }
    this.running--;
    this._next();
  }

  async url(id) {
    const bytes = await this.bytes(id);
    if (!this.urls.has(id)) {
      this.blobs.set(id, new Blob([bytes], { type: 'image/jpeg' }));
      this.urls.set(id, URL.createObjectURL(this.blobs.get(id)));
    }
    return this.urls.get(id);
  }

  async _fill(img, gone) {
    try {
      img.src = await this.url(img.dataset.pic);
    } catch (e) {
      console.warn('Picture not shown', e);
      img.parentElement.dataset.bad = gone;
      img.parentElement.classList.add('bad');
      img.hidden = true;
    }
  }

  /** Fills the pictures in [root] once they come near the screen. */
  watch(root, gone) {
    this.eye?.disconnect();
    this.eye = new IntersectionObserver((seen) => {
      for (const s of seen) if (s.isIntersecting) { this.eye.unobserve(s.target); this._fill(s.target, gone); }
    }, { rootMargin: '300px' });
    for (const img of root.querySelectorAll('img[data-pic]')) {
      const ready = this.urls.get(img.dataset.pic);
      if (ready) img.src = ready; else this.eye.observe(img);
    }
  }

  /** Before printing: everything, also what is far down the page. */
  async showAll(root, only = '') {
    const all = [...root.querySelectorAll(`${only}img[data-pic]`)];
    await Promise.all(all.map(async (img) => { if (!img.src) await this._fill(img, ''); await img.decode?.().catch(() => {}); }));
  }

  drop(id) {
    if (this.urls.has(id)) URL.revokeObjectURL(this.urls.get(id));
    this.urls.delete(id);
    this.blobs.delete(id);
  }
  clear() { for (const id of [...this.urls.keys()]) this.drop(id); }
}

/** One photo large, with arrows. [details] = {title, rows, lat, lng, warn, note, file}. */
export function showPhoto(ids, at, details, pictures, T) {
  const box = document.getElementById('viewer');
  const step = (n) => { at = (at + n + ids.length) % ids.length; draw(); };
  function draw() {
    const id = ids[at], d = details(id), map = Number.isFinite(d.lat) && Number.isFinite(d.lng);
    box.innerHTML = `<button class="btn small square close" data-x aria-label="${T('p.close', 'Close')}">×</button>
      <div class="stagebox"><img alt="${esc(d.title)}">
      ${ids.length > 1 ? `<button class="turn prev" data-s="-1" aria-label="${T('p.prev', 'Previous photo')}">‹</button><button class="turn next" data-s="1" aria-label="${T('p.next', 'Next photo')}">›</button>` : ''}</div>
      <aside><h3>${esc(d.title)}</h3>${(d.warn || []).map((w) => `<p class="chip warn">${esc(w)}</p>`).join('')}
      <table class="kv">${d.rows.filter(([, v]) => v).map(([k, v]) => `<tr><th>${esc(k)}</th><td>${esc(v)}</td></tr>`).join('')}</table>
      <p class="hint2">${esc(d.note || '')}</p>
      <div class="bar" style="margin-top:14px"><a class="btn small" data-save download="${esc(d.file)}">${T('p.save', 'Download')}</a>
      ${map ? `<a class="btn small" target="_blank" rel="noopener noreferrer" href="https://maps.google.com/?q=${d.lat},${d.lng}">${T('p.map', 'Open map')}</a>` : ''}</div></aside>`;
    pictures.url(id).then((u) => {
      if (ids[at] !== id) return;
      box.querySelector('.stagebox img').src = u;
      box.querySelector('[data-save]').href = u;
    }).catch(() => { box.querySelector('.stagebox').insertAdjacentHTML('beforeend', `<p style="color:#fff">${T('p.gone', 'No longer online')}</p>`); });
  }
  box.onclick = (e) => {
    if (e.target === box || e.target.closest('[data-x]')) return box.close();
    const s = e.target.closest('[data-s]');
    if (s) step(Number(s.dataset.s));
  };
  box.onkeydown = (e) => {
    if (e.key === 'ArrowLeft') step(-1);
    if (e.key === 'ArrowRight') step(1);
  };
  draw();
  if (!box.open) box.showModal();
}
