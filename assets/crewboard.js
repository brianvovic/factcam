// Rules of the shift board without any page code, so they can be tested.
// Same meaning as lib/core/team/board.dart and job_plan.dart.

const MIN = 60000;

/** Local wall-clock time of a photo, kept in the UTC fields of a Date. */
export const localTime = (r) => new Date(Date.parse(r.at) + (Number(r.tzOff) || 0) * MIN);
export const dayKey = (d) => d.toISOString().slice(0, 10);
/** This computer's wall clock in the same form. */
export const wallNow = (now = new Date()) => new Date(now.getTime() - now.getTimezoneOffset() * MIN);
export const addDays = (key, n) => dayKey(new Date(Date.parse(`${key}T00:00:00Z`) + n * 86400000));

const STARTS = ['builtin:clockIn', 'builtin:visitStart', 'builtin:tripStart'];
const ENDS = ['builtin:clockOut', 'builtin:visitEnd', 'builtin:tripFinish'];

/** Which photos fill one job on [day]; null = the job is not on that day. */
export function progress(job, day, photos) {
  const slots = new Map(), ids = new Set(job.s.map((s) => s.i));
  for (const p of photos) {
    if (p.r.jobId !== job.i || !ids.has(p.r.slot) || (job.e && dayKey(p.time) !== day)) continue;
    if (!slots.has(p.r.slot)) slots.set(p.r.slot, []);
    slots.get(p.r.slot).push(p);
  }
  for (const l of slots.values()) l.sort((a, b) => a.time - b.time);
  const filled = slots.size, total = job.s.length, complete = filled >= total;
  if ((job.c && !complete) || (!job.e && job.d && day < job.d)) return null;
  const done = complete ? new Date(Math.max(...[...slots.values()].map((l) => l[0].time))) : null;
  // Finished jobs of earlier days drop off the list; unfinished ones stay.
  if (done && dayKey(done) < day) return null;
  return { job, slots, filled, total, complete };
}

/** Deadline as a wall-clock Date, or null. */
export function dueOn(job, day) {
  const dated = !job.e && job.d;
  if (job.u == null && !dated) return null;
  return new Date(Date.parse(`${dated ? job.d : day}T00:00:00Z`) + (job.u == null ? 23 * 60 + 59 : job.u) * MIN);
}

export function boardDay(plan, people, photos, day, now = wallNow()) {
  const today = photos.filter((p) => dayKey(p.time) === day).sort((a, b) => a.time - b.time);
  const lanes = new Map(people.map((p) => [p.code, { code: p.code, name: p.name, photos: [] }]));
  for (const p of today) {
    if (!lanes.has(p.code)) lanes.set(p.code, { code: p.code, name: p.name, photos: [] });
    const lane = lanes.get(p.code);
    lane.photos.push(p);
    if (STARTS.includes(p.r.statusKey) && !lane.clocked) Object.assign(lane, { clocked: true, start: p.time, end: null });
    if (ENDS.includes(p.r.statusKey)) lane.end = p.time;
  }
  for (const l of lanes.values()) {
    if (!l.photos.length) continue;
    l.start ??= l.photos[0].time;
    l.end ??= l.photos.at(-1).time;
  }
  const jobs = plan.jobs.map((j) => progress(j, day, photos)).filter(Boolean).map((p) => {
    const due = dueOn(p.job, day);
    return { ...p, due, state: p.complete ? 'done' : due && now > due ? 'late' : 'open' };
  }).sort((a, b) => ['late', 'open', 'done'].indexOf(a.state) - ['late', 'open', 'done'].indexOf(b.state));
  return {
    day, photos: today, jobs,
    lanes: [...lanes.values()].sort((a, b) => !a.photos.length - !b.photos.length || a.name.localeCompare(b.name)),
    missing: jobs.reduce((n, j) => n + j.total - j.filled, 0),
    late: jobs.filter((j) => j.state === 'late').length,
    done: jobs.filter((j) => j.state === 'done').length,
  };
}

/** A cell that starts like a formula is written as text. */
const cell = (v) => {
  if (typeof v === 'number') return String(v);
  let s = String(v ?? '');
  if (/^[=+\-@\t\r]/.test(s)) s = `'${s}`;
  return /[",\n\r;]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
};
export const csv = (rows) => `﻿${rows.map((r) => r.map(cell).join(',')).join('\r\n')}\r\n`;

const CRC = Uint32Array.from({ length: 256 }, (_, n) => {
  for (let k = 0; k < 8; k++) n = n & 1 ? (n >>> 1) ^ 0xedb88320 : n >>> 1;
  return n >>> 0;
});
const crc32 = (b) => { let c = ~0; for (const x of b) c = CRC[(c ^ x) & 255] ^ (c >>> 8); return ~c >>> 0; };

/** Plain ZIP without compression (photos are compressed already). */
export function zip(files) {
  const te = new TextEncoder(), parts = [], dir = [];
  let at = 0, dirSize = 0;
  for (const { name, bytes, time } of files) {
    const n = te.encode(name), crc = crc32(bytes);
    const date = ((time.getUTCFullYear() - 1980) << 9) | ((time.getUTCMonth() + 1) << 5) | time.getUTCDate();
    const clock = (time.getUTCHours() << 11) | (time.getUTCMinutes() << 5) | (time.getUTCSeconds() >> 1);
    const write = (central) => {
      const b = new DataView(new ArrayBuffer(central ? 46 : 30)), o = central ? 2 : 0;
      b.setUint32(0, central ? 0x02014b50 : 0x04034b50, true);
      if (central) b.setUint16(4, 20, true);
      b.setUint16(4 + o, 20, true);
      b.setUint16(6 + o, 0x800, true); // UTF-8 names
      b.setUint16(10 + o, clock, true);
      b.setUint16(12 + o, date, true);
      b.setUint32(14 + o, crc, true);
      b.setUint32(18 + o, bytes.length, true);
      b.setUint32(22 + o, bytes.length, true);
      b.setUint16(26 + o, n.length, true);
      if (central) b.setUint32(42, at, true);
      return new Uint8Array(b.buffer);
    };
    dir.push(write(true), n);
    dirSize += 46 + n.length;
    parts.push(write(false), n, bytes);
    at += 30 + n.length + bytes.length;
  }
  const end = new DataView(new ArrayBuffer(22));
  end.setUint32(0, 0x06054b50, true);
  end.setUint16(8, files.length, true);
  end.setUint16(10, files.length, true);
  end.setUint32(12, dirSize, true);
  end.setUint32(16, at, true);
  return new Blob([...parts, ...dir, new Uint8Array(end.buffer)], { type: 'application/zip' });
}
/** Safe file name part in any language. */
export const fileName = (s) => String(s).replace(/[\\/:*?"<>|\x00-\x1f]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 60);
