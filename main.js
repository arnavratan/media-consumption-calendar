'use strict';
const { Plugin, ItemView, Modal, Menu, Notice, PluginSettingTab, Setting, FuzzySuggestModal, MarkdownRenderChild, Platform, setIcon, requestUrl, normalizePath } = require('obsidian');

const VIEW_TYPE = 'media-calendar-view';
const TYPES = ['Book', 'Movie', 'TV', 'Anime', 'Game', 'Podcast', 'Other']; // add new categories here
const LEGACY_TYPE = { Comic: 'Book', Manga: 'Book' }; // books, comics and manga are one type now; older entries are folded in when the file loads
const TYPE_LABEL = { Book: 'Books & Comics' };
const typeLabel = t => TYPE_LABEL[t] || t;
const DEFAULTS = { dataPath: 'Media/media-cache.json', tmdbKey: '', rawgKey: '', weekStartsMonday: false, maxCovers: 6, coverWidth: 44, coverShapes: true, modalWidth: 900, modalBlur: 10, stackCovers: true, dragAction: 'copy', diary: false, googleKey: '', igdbClientId: '', igdbClientSecret: '', fetchInfo: true, stills: true, frosted: true, showReview: true, showOnThisDay: true, reviewOpen: !Platform.isPhone, hiddenTypes: [], dataSeen: '', lbxUser: '', lbxAuto: true, lbxSeen: null };
const SUPPORT_URL = 'https://buymeacoffee.com/arnavratan'; // optional support link shown in settings
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
const pad = n => String(n).padStart(2, '0');
const fmt = d => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
const enc = encodeURIComponent;
const uid = () => (crypto.randomUUID ? crypto.randomUUID() : 'id-' + Date.now() + '-' + Math.random().toString(36).slice(2, 9));

const MOBILE = !!Platform.isMobile;
let APP = null; // set in onload: lets "vault:Folder/pic.png" image paths resolve to something an <img> can show
const imgUrl = u => {
  if (typeof u === 'string' && u.startsWith('vault:')) { try { return APP.vault.adapter.getResourcePath(normalizePath(u.slice(6))); } catch (e) { return ''; } }
  return u;
};
const norm = s => String(s || '').normalize('NFKD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/&/g, ' and ').replace(/[^\p{L}\p{N}]+/gu, ' ').trim().replace(/^(the|a|an) /, '');
function sim(a, b) { // 0..1 title similarity (same idea as the Media Library's matcher)
  a = norm(a); b = norm(b);
  if (!a || !b) return 0;
  if (a === b) return 1;
  const sa = new Set(a.split(' ')), sb = new Set(b.split(' '));
  let hit = 0;
  for (const t of sa) if (sb.has(t)) hit++;
  return Math.min(0.98, hit / (sa.size + sb.size - hit) + (a.includes(b) || b.includes(a) ? 0.15 : 0));
}
const uniqList = (arr, n) => [...new Set((arr || []).filter(Boolean).map(x => String(x).trim()).filter(Boolean))].slice(0, n);
function clean(o) { const r = {}; for (const [k, v] of Object.entries(o)) if (v && !(Array.isArray(v) && !v.length)) r[k] = v; return r; } // drops empty values so the JSON stays small
function plain(h) {
  return String(h || '').replace(/~!.*?!~/gs, '').replace(/<br\s*\/?>/gi, '\n').replace(/<[^>]+>/g, '')
    .replace(/&quot;/g, '"').replace(/&#0?39;|&#x27;|&rsquo;/g, '’').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&')
    .replace(/\n{3,}/g, '\n\n').trim();
}
const yearOf = s => parseInt(String(s || '').slice(0, 4), 10) || null;
const pad2 = pad;
const isoDate = d => (d && d.year ? [d.year, d.month && pad2(d.month), d.day && pad2(d.day)].filter(Boolean).join('-') : '');
const nice = s => String(s || '').toLowerCase().replace(/_/g, ' ').replace(/^./, c => c.toUpperCase());
class ApiError extends Error { constructor(msg, code) { super(msg); this.code = code; } }
const SRC_NAME = { 'tmdb-movie': 'TMDb', 'tmdb-tv': 'TMDb', 'anilist-anime': 'AniList', 'anilist-manga': 'AniList', igdb: 'IGDB', rawg: 'RAWG', gbooks: 'Google Books', openlibrary: 'Open Library', itunes: 'Apple Podcasts' };
const TYPE_HUE = { Comic: 12, Manga: 345, Book: 38, Movie: 212, TV: 262, Anime: 305, Game: 145, Podcast: 176, Other: 0 }; // only used for the little type bar in the month review
const fmtRuntime = m => (m >= 60 ? `${Math.floor(m / 60)}h ${m % 60 ? (m % 60) + 'm' : ''}`.trim() : `${m}m`);
const parseDay = s => { const [y, m, d] = s.split('-').map(Number); return new Date(y, m - 1, d); };
const fmtDay = s => parseDay(s).toLocaleDateString(undefined, { weekday: 'short', year: 'numeric', month: 'short', day: 'numeric' });
const fmtShort = (s, withYear) => parseDay(s).toLocaleDateString(undefined, withYear ? { day: 'numeric', month: 'short', year: 'numeric' } : { day: 'numeric', month: 'short' });
function fmtDate(s) { // "2021-10-22" from an online source -> "October 22, 2021"
  const t = Date.parse(s);
  if (!s || isNaN(t) || !/^\d{4}-\d{2}-\d{2}/.test(s)) return s || '';
  return new Date(t).toLocaleDateString(undefined, { year: 'numeric', month: 'long', day: 'numeric', timeZone: 'UTC' });
}
const NO_INFO = new Set(['Podcast', 'Other']); // no online source to look these up in

/* ───────────── data store (the single source of truth) ───────────── */

function normalize(r) {
  if (!r || typeof r !== 'object') return null;
  const title = typeof r.title === 'string' ? r.title.trim() : '';
  if (!title || typeof r.date !== 'string' || !DATE_RE.test(r.date)) return null;
  const y = parseInt(r.year, 10);
  const order = typeof r.order === 'number' && Number.isFinite(r.order) ? r.order : undefined; // position in that day's stack
  return {
    ...r,
    order,
    id: typeof r.id === 'string' && r.id ? r.id : uid(),
    title,
    type: TYPES.includes(LEGACY_TYPE[r.type] || r.type) ? (LEGACY_TYPE[r.type] || r.type) : 'Other',
    date: r.date,
    coverUrl: typeof r.coverUrl === 'string' ? r.coverUrl.trim() : '',
    year: Number.isFinite(y) ? y : null,
    info: typeof r.info === 'string' ? r.info : '',
    src: typeof r.src === 'string' ? r.src : '',
    pid: r.pid != null ? String(r.pid) : '',
    still: typeof r.still === 'string' ? r.still.trim() : '',
    d: r.d && typeof r.d === 'object' && !Array.isArray(r.d) ? r.d : undefined,
    platform: typeof r.platform === 'string' ? r.platform.trim() : '',
    note: typeof r.note === 'string' ? r.note.trim() : '',
    eps: normEps(r.eps),
    u: Number.isFinite(r.u) && r.u > 0 ? r.u : 0, // when it was last changed
  };
}

// Entries on one day, in stack order. Entries never reordered (no `order`) keep their insertion order, after any ordered ones.
const stackSort = (a, b) => {
  if (a.order === undefined && b.order === undefined) return 0;
  if (a.order === undefined) return 1;
  if (b.order === undefined) return -1;
  return a.order - b.order;
};

/** Seasons and episodes watched: { "2": [5, 6, 7] }. Anything else is dropped. */
function normEps(x) {
  if (!x || typeof x !== 'object' || Array.isArray(x)) return undefined;
  const out = {};
  for (const [s, list] of Object.entries(x)) {
    if (!/^\d+$/.test(s) || !Array.isArray(list)) continue;
    const n = [...new Set(list.map(Number).filter(v => Number.isInteger(v) && v > 0))].sort((a, b) => a - b);
    if (n.length) out[s] = n;
  }
  return Object.keys(out).length ? out : undefined;
}
const epsCount = eps => Object.values(eps || {}).reduce((n, l) => n + l.length, 0);
/** { 2: [5, 6, 7, 9] } -> "S2 E5–7, E9" */
function epsLabel(eps) {
  const parts = [];
  for (const [s, list] of Object.entries(eps || {}).sort((a, b) => a[0] - b[0])) {
    const n = [...new Set(list)].sort((a, b) => a - b), runs = [];
    if (!n.length) continue;
    let a = n[0], b = a;
    for (let i = 1; i <= n.length; i++) {
      if (n[i] === b + 1) { b = n[i]; continue; }
      runs.push(a === b ? `E${a}` : `E${a}–${b}`);
      a = b = n[i];
    }
    parts.push(`S${s} ${runs.join(', ')}`);
  }
  return parts.join(' · ');
}
function hash(s) { let h = 5381; for (let i = 0; i < s.length; i++) h = ((h * 33) ^ s.charCodeAt(i)) >>> 0; return h.toString(36); }
const TOMB_MS = 365 * 86400000; // how long a deletion is remembered, so a device that was offline doesn't bring the entry back

/**
 * The calendar's entries, in one JSON file.
 * Every entry carries the time it was last changed (`u`) and deletions are remembered (`deleted`), so when another device has written the file,
 * both sets of changes are combined entry by entry instead of one file replacing the other. All reading and writing goes through one queue.
 */
class Store {
  constructor(p) {
    this.p = p; this.subs = new Set(); this.q = Promise.resolve(); this.lastU = 0; this.backedUp = new Set();
    this.file = ''; this.lastText = null; this.lastBad = 0; this.copied = '';
    this.entries = []; this.unparsed = []; this.extra = {}; this.deleted = {}; this.locked = false;
  }
  on(fn) { this.subs.add(fn); return () => this.subs.delete(fn); }
  emit() { [...this.subs].forEach(f => { try { f(); } catch (e) { console.error(e); } }); }
  get path() { return normalizePath((this.p.settings.dataPath || '').trim() || DEFAULTS.dataPath); }
  get(id) { return this.entries.find(x => x.id === id); }
  io(fn) { const r = this.q.then(fn); this.q = r.catch(e => console.error('Media Calendar:', e)); return r; }

  /* ── reading ── */
  /** The file as { text, data }, or null when it isn't there. A file caught half-written by a sync service is tried again. */
  async readDisk(path) {
    const a = this.p.app.vault.adapter;
    for (let attempt = 0; ; attempt++) {
      if (!(await a.exists(path))) return null;
      const text = await a.read(path);
      try {
        let data = JSON.parse(text);
        if (Array.isArray(data)) data = { entries: data };
        if (!data || typeof data !== 'object') throw new Error('not a list of entries');
        return { text, data };
      } catch (e) {
        if (attempt < 2) { await new Promise(res => window.setTimeout(res, 400)); continue; }
        const err = new Error(e.message); err.raw = text; throw err;
      }
    }
  }
  /** The file can't be used: keep what is on screen, stop saving, and keep a copy of a broken file. */
  async fail(e, path) {
    console.error(e); this.locked = true;
    if (e.raw === undefined) { new Notice('Media Calendar: could not read the data file, so saving is off. ' + e.message, 10000); return; }
    let where = '';
    if (e.raw.trim() && this.copied !== e.raw) {
      const bak = path.replace(/\.json$/i, '') + `.corrupt-${Date.now()}.json`;
      try { await this.p.app.vault.adapter.write(bak, e.raw); this.copied = e.raw; where = ` A copy was saved to ${bak}.`; } catch (err) { console.error(err); }
    }
    new Notice(`Media Calendar: ${path} is not valid JSON.${where} Saving is off until the file is fixed; then run “Reload data from file”.`, 15000);
  }
  /** Combines the file's contents with these entries: the later change of each entry wins. Returns true when the file lacks something. */
  mergeIn(data, mem, memDel) {
    const { entries, unparsed, deleted, ...extra } = data, diskDel = deleted && typeof deleted === 'object' && !Array.isArray(deleted) ? deleted : {};
    const cutoff = Date.now() - TOMB_MS, del = {};
    let stale = false, bad = 0;
    for (const src of [diskDel, memDel]) for (const [id, u] of Object.entries(src)) if (Number(u) > cutoff && !(del[id] >= u)) del[id] = Number(u);
    for (const id of Object.keys(del)) if (diskDel[id] !== del[id]) stale = true;
    const mine = new Map(mem.map(e => [e.id, e])), used = new Set(), out = [], aside = Array.isArray(unparsed) ? [...unparsed] : [];
    for (const r of Array.isArray(entries) ? entries : []) {
      const n = normalize(r);
      if (!n) { aside.push(r); bad++; continue; }
      if (!(typeof r.id === 'string' && r.id)) n.id = 'm-' + hash([n.type, n.title, n.date, n.info].join('|')); // no id (written by hand): the same one every time it is read
      if (used.has(n.id)) { let k = 2; while (used.has(`${n.id}-${k}`)) k++; n.id = `${n.id}-${k}`; }
      used.add(n.id);
      const m = mine.get(n.id), win = m && m.u > n.u ? m : n;
      if (win === m) stale = true;
      if (del[win.id] >= win.u) { stale = true; continue; }
      delete del[win.id];
      out.push(win);
    }
    for (const m of mem) if (!used.has(m.id) && !(del[m.id] >= m.u)) { delete del[m.id]; out.push(m); stale = true; } // added here, not in the file yet
    this.entries = out; this.unparsed = aside; this.extra = extra; this.deleted = del;
    if (bad && bad !== this.lastBad) new Notice(`Media Calendar: ${bad} malformed entr${bad === 1 ? 'y was' : 'ies were'} set aside under "unparsed" in the JSON (nothing was deleted).`, 8000);
    this.lastBad = bad;
    return stale;
  }
  /** Reads the file and combines it with what is on screen. fresh: take the file exactly as it is (after editing it by hand, or for another file). */
  load(fresh) { return this.io(() => this.pull(!!fresh)); }
  async pull(fresh) {
    const t0 = Date.now(), path = this.path, s = this.p.settings;
    if (this.file && this.file !== path) fresh = true;
    let disk;
    try { disk = await this.readDisk(path); } catch (e) { await this.fail(e, path); this.emit(); return false; }
    if (disk && !fresh && !this.locked && disk.text === this.lastText) return true; // our own save
    const recent = u => !fresh || u >= t0; // what was changed while the file was being read is never dropped
    const mem = this.entries.filter(e => recent(e.u)), del = Object.fromEntries(Object.entries(this.deleted).filter(([, u]) => recent(u)));
    this.file = path; this.locked = false;
    if (!disk) { // nothing is written until there is something to save: the real file may still be on its way from another device
      this.entries = mem; this.deleted = del; this.unparsed = []; this.extra = {}; this.lastText = null;
      if (s.dataSeen === path) new Notice(`Media Calendar: ${path} isn’t on this device. If your vault is still syncing, your entries appear when it arrives.`, 10000);
      this.emit(); return true;
    }
    const stale = this.mergeIn(disk.data, mem, del);
    this.lastText = disk.text;
    this.emit();
    if (s.dataSeen !== path) { s.dataSeen = path; this.p.save().catch(console.error); }
    if (stale && !fresh) { try { await this.put(path, disk); } catch (e) { console.error(e); new Notice('Media Calendar: could not save. ' + e.message, 10000); } }
    return true;
  }

  /* ── writing ── */
  async put(path, disk) {
    const a = this.p.app.vault.adapter, out = { ...this.extra, version: 1, entries: this.entries };
    if (this.unparsed.length) out.unparsed = this.unparsed;
    if (Object.keys(this.deleted).length) out.deleted = this.deleted;
    const text = JSON.stringify(out, null, 2);
    if (disk && disk.text === text) { this.lastText = text; return; }
    const dir = path.split('/').slice(0, -1).join('/');
    if (dir && !(await a.exists(dir))) await a.mkdir(dir);
    if (disk && !this.backedUp.has(path)) { await a.write(path.replace(/\.json$/i, '') + '.bak.json', disk.text); this.backedUp.add(path); } // one safety copy per session
    await a.write(path, text);
    this.lastText = text;
  }
  save() {
    return this.io(async () => {
      if (this.locked) { new Notice('Media Calendar: saving is off because the data file could not be read.'); return false; }
      const path = this.file || this.path;
      let disk;
      try { disk = await this.readDisk(path); } catch (e) { await this.fail(e, path); return false; }
      try {
        const changed = disk && disk.text !== this.lastText; // another device or program wrote it since
        if (changed) this.mergeIn(disk.data, this.entries, this.deleted);
        await this.put(path, disk);
        if (changed) this.emit();
        return true;
      } catch (e) { console.error(e); new Notice('Media Calendar: could not save. ' + e.message, 10000); return false; }
    });
  }
  /** Every change goes through here: [[id, entry or null], ...] in one save. Put back if it can't be saved. */
  async apply(list, places) {
    if (!list.length) return true;
    if (this.locked) { new Notice('Media Calendar: saving is off because the data file could not be read.'); return false; }
    const base = (this.lastU = Math.max(Date.now(), this.lastU + 1)), at = new Map(this.entries.map((e, i) => [e.id, i])), next = this.entries.slice(), prev = new Map();
    for (const [id, e] of list) {
      const i = at.get(id), old = i === undefined ? null : next[i], gone = this.deleted[id], u = Math.max(base, ((old && old.u) || 0) + 1, (gone || 0) + 1);
      prev.set(id, { old, gone });
      const ref = old && old.lbx && old.lbx.n && 'lbx-' + old.lbx.n; // remembered by its Letterboxd number too, so the next refresh doesn't bring it back
      if (ref && ref !== id && !e) { if (!prev.has(ref)) prev.set(ref, { old: null, gone: this.deleted[ref] }); this.deleted[ref] = u; }
      const back = e && e.lbx && e.lbx.n && 'lbx-' + e.lbx.n;
      if (back && back !== id && this.deleted[back]) { if (!prev.has(back)) prev.set(back, { old: null, gone: this.deleted[back] }); delete this.deleted[back]; }
      if (e) { const n = { ...e, id, u }; if (i === undefined) next.push(n); else next[i] = n; delete this.deleted[id]; } else { if (i !== undefined) next[i] = null; this.deleted[id] = u; }
    }
    this.entries = next.filter(Boolean);
    if (places) { // undoing a deletion: back to the same place in the list, which is the day's stacking order
      const back = new Map(list.map(([id], i) => [id, places[i]])), moved = this.entries.filter(e => back.has(e.id)).sort((a, b) => back.get(a.id) - back.get(b.id));
      this.entries = this.entries.filter(e => !back.has(e.id));
      for (const e of moved) this.entries.splice(Math.min(back.get(e.id), this.entries.length), 0, e);
    }
    this.emit();
    if (await this.save()) return true;
    const back = [];
    for (const e of this.entries) { const p = prev.get(e.id); if (!p) back.push(e); else if (p.old) { back.push(p.old); p.done = true; } }
    for (const [id, p] of prev) { if (p.old && !p.done) back.push(p.old); if (p.gone) this.deleted[id] = p.gone; else delete this.deleted[id]; }
    this.entries = back; this.emit();
    return false;
  }
  async add(e) {
    const n = normalize({ ...e, id: uid(), lbx: undefined }); // a copy is not the diary entry it was copied from
    if (!n) { new Notice('Entry needs a title and a valid date.'); return null; }
    delete n.order; // new and duplicated entries start unordered, so they sit after any manually ordered ones
    return (await this.apply([[n.id, n]])) ? this.get(n.id) || n : null;
  }
  patched(id, patch) {
    const old = this.get(id); if (!old) return null;
    const n = normalize({ ...old, ...patch });
    if (n && n.date !== old.date && !('order' in patch)) delete n.order; // moved to another day: its old position doesn't apply there
    return n;
  }
  async update(id, patch) {
    if (!this.get(id)) return false;
    const n = this.patched(id, patch);
    if (!n) { new Notice('Entry needs a title and a valid date.'); return false; }
    return this.apply([[id, n]]);
  }
  /** [[id, patch], ...] with a single save. */
  patchMany(list) { return this.apply(list.map(([id, patch]) => [id, this.patched(id, patch)]).filter(x => x[1])); }
  /** Takes entries out. Returns them, so they can be put back with restore(). */
  async removeMany(ids) {
    const gone = ids.map(id => this.get(id)).filter(Boolean);
    gone.places = gone.map(e => this.entries.indexOf(e));
    return gone.length && (await this.apply(gone.map(e => [e.id, null]))) ? gone : [];
  }
  restore(list) { return this.apply(list.map(e => [e.id, e]), list.places); }
  dayList(date) { return this.entries.filter(e => e.date === date).sort(stackSort); }
  /** ids: every entry of that day, in the new order. */
  reorder(date, ids) { return this.apply(ids.map((id, i) => [id, this.get(id), i]).filter(([, e, i]) => e && e.date === date && e.order !== i).map(([id, e, i]) => [id, { ...e, order: i }])); }
  async moveToEnd(id, toFront) { // for the right-click menu (works on touch screens too)
    const e = this.get(id); if (!e) return false;
    const rest = this.dayList(e.date).filter(x => x.id !== id).map(x => x.id);
    return this.reorder(e.date, toFront ? [id, ...rest] : [...rest, id]);
  }
  /** The same title (same type, and same year when both are known) logged on other days. */
  others(e) {
    const k = norm(e.title); if (!k) return [];
    return this.entries.filter(x => x.id !== e.id && x.type === e.type && norm(x.title) === k && (!x.year || !e.year || x.year === e.year)).sort((a, b) => a.date.localeCompare(b.date));
  }
  /** Every entry of the same online title, this one included (by name when it has no match): what “Change match” changes. */
  sameTitle(e) {
    return this.entries.filter(x => x.id === e.id || (x.type === e.type && (e.src && e.pid ? x.src === e.src && x.pid === e.pid : !x.pid && norm(x.title) === norm(e.title) && x.year === e.year)));
  }
  /** Episodes of this show logged on other days. */
  epsElsewhere(e) {
    const out = {};
    for (const x of this.entries) {
      if (x.id === e.id || !x.eps || !(e.src && e.pid && x.src === e.src && x.pid === e.pid)) continue;
      for (const [s, l] of Object.entries(x.eps)) out[s] = [...new Set([...(out[s] || []), ...l])];
    }
    return out;
  }
  /** The platform this game was last logged on. */
  lastPlatform(e) {
    const k = norm(e.title), mine = this.entries.filter(x => x.type === 'Game' && x.platform && ((e.src && e.pid && x.src === e.src && x.pid === e.pid) || norm(x.title) === k)).sort((a, b) => b.date.localeCompare(a.date));
    return mine.length ? mine[0].platform : '';
  }
  byDate(shows) {
    const m = new Map();
    for (const e of this.entries) {
      if (shows && !shows(e.type)) continue;
      if (!m.has(e.date)) m.set(e.date, []);
      m.get(e.date).push(e);
    }
    m.forEach(list => list.sort(stackSort));
    return m;
  }
}

/* ───────────── metadata providers ───────────── */

const jsonCache = new Map();
async function getJson(url, opts = {}) {
  const key = url + (opts.body || ''), hit = jsonCache.get(key);
  if (hit && Date.now() - hit.t < 600000) return hit.v;
  let host = 'API'; try { host = new URL(url).hostname.replace(/^(www|api)\./, ''); } catch (e) { /* keep default */ }
  let r;
  for (let attempt = 0; attempt < 2; attempt++) {
    r = await requestUrl({ url, throw: false, ...opts });
    if (r.status !== 429) break;
    await new Promise(res => window.setTimeout(res, 1500)); // brief backoff, then one retry
  }
  if (r.status === 429) throw new Error(`${host} is rate limiting requests, wait a minute and retry`);
  if (r.status >= 400) throw new Error(`${host}: HTTP ${r.status}`);
  jsonCache.set(key, { t: Date.now(), v: r.json });
  return r.json;
}
const https = u => (u ? u.replace(/^http:/, 'https:') : '');

async function tmdb(s, q, kind, y) {
  if (!s.tmdbKey) throw new Error('TMDB key not set (Settings → Media Calendar)');
  const bearer = s.tmdbKey.length > 40;
  const url = `https://api.themoviedb.org/3/search/${kind}?query=${enc(q)}&include_adult=false${y ? `&${kind === 'movie' ? 'year' : 'first_air_date_year'}=${y}` : ''}` + (bearer ? '' : `&api_key=${s.tmdbKey}`);
  const j = await getJson(url, bearer ? { headers: { Authorization: 'Bearer ' + s.tmdbKey } } : {});
  return (j.results || []).slice(0, 12).map(x => ({
    src: 'tmdb-' + kind, pid: String(x.id), title: x.title || x.name, type: kind === 'movie' ? 'Movie' : 'TV',
    year: parseInt((x.release_date || x.first_air_date || '').slice(0, 4)) || null,
    coverUrl: x.poster_path ? 'https://image.tmdb.org/t/p/w342' + x.poster_path : '', sub: '',
  }));
}
async function tmdbPosters(s, q, kind) { // every poster TMDB has for the best match
  const bearer = s.tmdbKey.length > 40, h = bearer ? { headers: { Authorization: 'Bearer ' + s.tmdbKey } } : {}, key = bearer ? '' : `&api_key=${s.tmdbKey}`;
  const j = await getJson(`https://api.themoviedb.org/3/search/${kind}?query=${enc(q)}&include_adult=false${key}`, h);
  const top = (j.results || [])[0]; if (!top) return [];
  const im = await getJson(`https://api.themoviedb.org/3/${kind}/${top.id}/images?include_image_language=en,null${key}`, h);
  return (im.posters || []).slice(0, 30).map(x => ({ coverUrl: 'https://image.tmdb.org/t/p/w342' + x.file_path, label: `${top.title || top.name} · poster` }));
}
async function rawg(s, q) {
  if (!s.rawgKey) throw new Error('No game source set up: add IGDB credentials (portrait covers) or a RAWG key in Settings → Media Calendar');
  const j = await getJson(`https://api.rawg.io/api/games?key=${s.rawgKey}&search=${enc(q)}&page_size=12`);
  return (j.results || []).map(x => ({
    src: 'rawg', pid: String(x.id), title: x.name, type: 'Game', year: parseInt((x.released || '').slice(0, 4)) || null,
    coverUrl: x.background_image || '', sub: (x.platforms || []).slice(0, 2).map(p => p.platform.name).join(', '),
  }));
}
let igdbTok = { t: '', exp: 0 };
async function igdbToken(s) {
  if (igdbTok.t && Date.now() < igdbTok.exp) return igdbTok.t;
  const r = await requestUrl({ url: `https://id.twitch.tv/oauth2/token?client_id=${enc(s.igdbClientId)}&client_secret=${enc(s.igdbClientSecret)}&grant_type=client_credentials`, method: 'POST', throw: false });
  if (r.status >= 400) throw new Error('IGDB login failed, check Client ID/Secret');
  igdbTok = { t: r.json.access_token, exp: Date.now() + (r.json.expires_in - 300) * 1000 };
  return igdbTok.t;
}
async function igdb(s, q) {
  const token = await igdbToken(s);
  const body = `search "${q.replace(/["\\]/g, '')}"; fields name,first_release_date,cover.image_id,platforms.abbreviation; limit 12;`;
  const r = await requestUrl({ url: 'https://api.igdb.com/v4/games', method: 'POST', headers: { 'Client-ID': s.igdbClientId, Authorization: 'Bearer ' + token }, contentType: 'text/plain', body, throw: false });
  if (r.status === 429) throw new Error('IGDB rate limited, try again shortly');
  if (r.status >= 400) { if (r.status === 401) igdbTok = { t: '', exp: 0 }; throw new Error('IGDB HTTP ' + r.status); }
  return (r.json || []).map(x => ({
    src: 'igdb', pid: String(x.id), title: x.name, type: 'Game',
    year: x.first_release_date ? new Date(x.first_release_date * 1000).getUTCFullYear() : null,
    coverUrl: x.cover?.image_id ? `https://images.igdb.com/igdb/image/upload/t_cover_big/${x.cover.image_id}.jpg` : '',
    sub: (x.platforms || []).slice(0, 3).map(p => p.abbreviation).filter(Boolean).join(', '),
  }));
}
async function gameSearch(s, q) {
  if (s.igdbClientId && s.igdbClientSecret) {
    try { return await igdb(s, q); } catch (e) { if (!s.rawgKey) throw e; }
  }
  return rawg(s, q);
}
async function anilist(q, mediaType) {
  const query = 'query($s:String,$t:MediaType){Page(perPage:12){media(search:$s,type:$t,sort:SEARCH_MATCH){id title{romaji english} startDate{year} coverImage{large}}}}';
  const j = await getJson('https://graphql.anilist.co', { method: 'POST', contentType: 'application/json', body: JSON.stringify({ query, variables: { s: q, t: mediaType } }) });
  return (j.data?.Page?.media || []).map(x => ({
    src: mediaType === 'MANGA' ? 'anilist-manga' : 'anilist-anime', pid: String(x.id), title: x.title.english || x.title.romaji, type: mediaType === 'MANGA' ? 'Manga' : 'Anime',
    year: x.startDate?.year || null, coverUrl: x.coverImage?.large || '', sub: '',
  }));
}
async function googleBooks(s, q, type) {
  const query = type === 'Comic' ? `${enc(q)}+subject:comics` : enc(q);
  const j = await getJson(`https://www.googleapis.com/books/v1/volumes?q=${query}&maxResults=12&printType=books${s.googleKey ? '&key=' + s.googleKey : ''}`);
  return (j.items || []).map(x => {
    const v = x.volumeInfo || {};
    return {
      src: 'gbooks', pid: x.id, title: v.title + (v.subtitle ? ': ' + v.subtitle : ''), type,
      year: parseInt((v.publishedDate || '').slice(0, 4)) || null,
      coverUrl: https(v.imageLinks?.thumbnail || v.imageLinks?.smallThumbnail), sub: (v.authors || []).slice(0, 2).join(', '),
    };
  });
}
async function openLibrary(q) {
  const j = await getJson(`https://openlibrary.org/search.json?q=${enc(q)}&limit=12&fields=key,title,author_name,first_publish_year,cover_i`);
  return (j.docs || []).map(x => ({
    src: 'openlibrary', pid: x.key || '', seed: clean({ writers: uniqList(x.author_name, 3) }), title: x.title, type: 'Book', year: x.first_publish_year || null,
    coverUrl: x.cover_i ? `https://covers.openlibrary.org/b/id/${x.cover_i}-M.jpg` : '', sub: (x.author_name || []).slice(0, 2).join(', '),
  })).sort((a, b) => !!b.coverUrl - !!a.coverUrl);
}
async function bookSearch(s, q) {
  let r = []; try { r = await openLibrary(q); } catch (e) { /* fall through to Google */ }
  if (r.filter(x => x.coverUrl).length < 3) r = r.concat(await googleBooks(s, q, 'Book'));
  return r;
}

async function podcasts(q) { // Apple's public iTunes Search API: no key needed. Shows first, then matching episodes.
  const base = `https://itunes.apple.com/search?media=podcast&term=${enc(q)}`;
  const [shows, eps] = await Promise.allSettled([getJson(base + '&entity=podcast&limit=12'), getJson(base + '&entity=podcastEpisode&limit=8')]);
  if (shows.status === 'rejected' && eps.status === 'rejected') throw shows.reason;
  const art = x => https(x.artworkUrl600 || x.artworkUrl160 || x.artworkUrl100 || '');
  const out = [];
  if (shows.status === 'fulfilled') (shows.value.results || []).forEach(x => out.push({
    seed: clean({ creators: uniqList([x.artistName], 1), genres: uniqList([x.primaryGenreName], 1), url: x.collectionViewUrl }), title: x.collectionName || x.trackName, type: 'Podcast', year: null, coverUrl: art(x), sub: x.artistName || '',
  }));
  if (eps.status === 'fulfilled') (eps.value.results || []).forEach(x => out.push({
    seed: clean({ overview: plain(x.description || x.shortDescription), network: x.collectionName, url: x.trackViewUrl }), title: x.trackName, type: 'Podcast', year: parseInt((x.releaseDate || '').slice(0, 4)) || null, coverUrl: art(x), sub: x.collectionName || '',
  }));
  return out;
}

/* ───────────── full details + stills (the same fetchers the Media Library plugin uses) ───────────── */

const TMDB_IMG = 'https://image.tmdb.org/t/p/';

function tmdbGet(s, p, params = {}) {
  if (!s.tmdbKey) return Promise.reject(new ApiError('Add a TMDb key in settings to fetch movie and TV info.', 'nokey'));
  const bearer = s.tmdbKey.length > 40, qs = new URLSearchParams(params);
  if (!bearer) qs.set('api_key', s.tmdbKey);
  return getJson(`https://api.themoviedb.org/3/${p}?${qs}`, bearer ? { headers: { Authorization: 'Bearer ' + s.tmdbKey } } : {});
}

async function tmdbMovie(s, id) {
  const x = await tmdbGet(s, `movie/${enc(id)}`, { append_to_response: 'credits' });
  const crew = (x.credits && x.credits.crew) || [], cast = (x.credits && x.credits.cast) || [];
  const by = (jobs) => uniqList(crew.filter((c) => jobs.includes(c.job)).map((c) => c.name), 5);
  return clean({
    title: x.title, original: x.original_title !== x.title ? x.original_title : '', year: yearOf(x.release_date), date: x.release_date, tagline: x.tagline, overview: x.overview,
    genres: (x.genres || []).map((g) => g.name), directors: by(['Director']), writers: by(['Screenplay', 'Writer', 'Story', 'Novel']), cast: uniqList(cast.map((c) => c.name), 10),
    studios: uniqList((x.production_companies || []).map((c) => c.name), 3), runtime: x.runtime, rating: x.vote_count ? Math.round(x.vote_average * 10) / 10 : 0, ratingMax: 10, status: x.status,
    coverUrl: x.poster_path ? TMDB_IMG + 'w500' + x.poster_path : '', backdropUrl: x.backdrop_path ? TMDB_IMG + 'w1280' + x.backdrop_path : '', url: 'https://www.themoviedb.org/movie/' + id,
  });
}

async function tmdbTv(s, id) {
  const x = await tmdbGet(s, `tv/${enc(id)}`, { append_to_response: 'aggregate_credits' });
  const ac = x.aggregate_credits || {};
  const dirs = (ac.crew || []).filter((c) => (c.jobs || []).some((j) => j.job === 'Director')).sort((a, b) => (b.total_episode_count || 0) - (a.total_episode_count || 0));
  return clean({
    title: x.name, original: x.original_name !== x.name ? x.original_name : '', year: yearOf(x.first_air_date), date: x.first_air_date, tagline: x.tagline, overview: x.overview,
    genres: (x.genres || []).map((g) => g.name), creators: uniqList((x.created_by || []).map((c) => c.name), 5), directors: uniqList(dirs.map((c) => c.name), 4),
    cast: uniqList((ac.cast || []).map((c) => c.name), 10), network: (x.networks && x.networks[0] && x.networks[0].name) || '', studios: uniqList((x.production_companies || []).map((c) => c.name), 3),
    runtime: (x.episode_run_time && x.episode_run_time[0]) || (x.last_episode_to_air && x.last_episode_to_air.runtime) || 0, rating: x.vote_count ? Math.round(x.vote_average * 10) / 10 : 0, ratingMax: 10, status: x.status,
    coverUrl: x.poster_path ? TMDB_IMG + 'w500' + x.poster_path : '', backdropUrl: x.backdrop_path ? TMDB_IMG + 'w1280' + x.backdrop_path : '', url: 'https://www.themoviedb.org/tv/' + id,
  });
}

async function aniPost(query, variables) {
  const j = await getJson('https://graphql.anilist.co', { method: 'POST', contentType: 'application/json', body: JSON.stringify({ query, variables }) });
  if (j && j.errors && j.errors.length) throw new ApiError('anilist: ' + (j.errors[0].message || 'query failed'), 'http');
  return j;
}

async function aniDetails(s, id) {
  const j = await aniPost('query($id:Int){Media(id:$id){id type format title{romaji english native} startDate{year month day} endDate{year month day} description(asHtml:false) genres averageScore status episodes duration chapters volumes siteUrl coverImage{extraLarge large} bannerImage studios(isMain:true){nodes{name}} staff(perPage:25,sort:RELEVANCE){edges{role node{name{full}}}} characters(perPage:12,sort:[ROLE,RELEVANCE]){edges{voiceActors(language:JAPANESE){name{full}}}}}}', { id: +id });
  const m = j.data && j.data.Media;
  if (!m) throw new ApiError('anilist: title not found', 'http');
  const edges = m.staff && m.staff.edges || [];
  const by = (re) => uniqList(edges.filter((e) => re.test(e.role || '')).map((e) => e.node && e.node.name && e.node.name.full), 4);
  const manga = m.type === 'MANGA';
  const voices = [];
  for (const e of (m.characters && m.characters.edges) || []) for (const v of e.voiceActors || []) voices.push(v.name && v.name.full);
  return clean({
    title: m.title.english || m.title.romaji, original: m.title.native || m.title.romaji, year: (m.startDate && m.startDate.year) || null, date: isoDate(m.startDate), overview: plain(m.description),
    genres: m.genres, creators: manga ? [] : by(/original (creator|story)/i), directors: manga ? [] : by(/^(chief |series )?director$/i), writers: manga ? by(/story/i) : by(/series composition|script/i),
    artists: manga ? by(/art|illustrat/i) : [], cast: manga ? [] : uniqList(voices, 10), studios: manga ? [] : uniqList(((m.studios && m.studios.nodes) || []).map((n) => n.name), 3),
    rating: m.averageScore ? Math.round(m.averageScore) / 10 : 0, ratingMax: 10, status: nice(m.status), volumes: m.volumes, chapters: m.chapters, runtime: manga ? 0 : m.duration || 0,
    coverUrl: (m.coverImage && (m.coverImage.extraLarge || m.coverImage.large)) || '', backdropUrl: m.bannerImage || '', url: m.siteUrl,
  });
}

async function igdbPost(s, body) {
  const token = await igdbToken(s);
  let r;
  try { r = await requestUrl({ url: 'https://api.igdb.com/v4/games', method: 'POST', headers: { 'Client-ID': s.igdbClientId, Authorization: 'Bearer ' + token }, contentType: 'text/plain', body, throw: false }); } catch (e) { throw new ApiError('Can’t reach igdb.com', 'net'); }
  if (r.status === 429) throw new ApiError('igdb is rate limiting requests', 'limit');
  if (r.status === 401) { igdbTok = { t: '', exp: 0 }; throw new ApiError('IGDB rejected the credentials', 'auth'); }
  if (r.status >= 400) throw new ApiError('igdb: HTTP ' + r.status, 'http');
  return r.json || [];
}

const hasIgdb = (s) => !!(s.igdbClientId && s.igdbClientSecret);

async function igdbDetails(s, id) {
  const x = (await igdbPost(s, `fields name,first_release_date,summary,storyline,genres.name,platforms.name,cover.image_id,screenshots.image_id,involved_companies.developer,involved_companies.publisher,involved_companies.company.name,total_rating,total_rating_count,url; where id = ${+id};`))[0];
  if (!x) throw new ApiError('igdb: game not found', 'http');
  const co = (flag) => uniqList((x.involved_companies || []).filter((c) => c[flag]).map((c) => c.company && c.company.name), 4);
  return clean({
    title: x.name, year: x.first_release_date ? new Date(x.first_release_date * 1000).getUTCFullYear() : null, date: x.first_release_date ? new Date(x.first_release_date * 1000).toISOString().slice(0, 10) : '',
    overview: x.summary || x.storyline, genres: (x.genres || []).map((g) => g.name), developers: co('developer'), publishers: co('publisher'), platforms: uniqList((x.platforms || []).map((p) => p.name), 8),
    rating: x.total_rating_count ? Math.round(x.total_rating) : 0, ratingMax: 100,
    coverUrl: x.cover && x.cover.image_id ? `https://images.igdb.com/igdb/image/upload/t_cover_big_2x/${x.cover.image_id}.jpg` : '',
    backdropUrl: x.screenshots && x.screenshots[0] && x.screenshots[0].image_id ? `https://images.igdb.com/igdb/image/upload/t_1080p/${x.screenshots[0].image_id}.jpg` : '', url: x.url,
  });
}

async function rawgDetails(s, id) {
  if (!s.rawgKey) throw new ApiError('Add a RAWG key in settings.', 'nokey');
  const x = await getJson(`https://api.rawg.io/api/games/${enc(id)}?key=${enc(s.rawgKey)}`);
  return clean({
    title: x.name, year: yearOf(x.released), date: x.released, overview: x.description_raw, genres: (x.genres || []).map((g) => g.name), developers: uniqList((x.developers || []).map((d) => d.name), 4),
    publishers: uniqList((x.publishers || []).map((d) => d.name), 4), platforms: uniqList((x.platforms || []).map((p) => p.platform.name), 8), rating: x.metacritic || 0, ratingMax: 100,
    coverUrl: x.background_image || '', backdropUrl: x.background_image || '', url: x.website || `https://rawg.io/games/${x.slug || id}`,
  });
}

async function gbDetails(s, id) {
  const x = await getJson(`https://www.googleapis.com/books/v1/volumes/${enc(id)}${s.googleKey ? '?key=' + enc(s.googleKey) : ''}`);
  const v = x.volumeInfo || {}, im = v.imageLinks || {};
  return clean({
    title: v.title + (v.subtitle ? ': ' + v.subtitle : ''), year: yearOf(v.publishedDate), date: v.publishedDate, overview: plain(v.description),
    genres: uniqList((v.categories || []).flatMap((c) => c.split('/')).map((c) => c.trim()), 5), writers: uniqList(v.authors, 5), publishers: uniqList([v.publisher], 2),
    pages: v.pageCount, rating: v.averageRating || 0, ratingMax: 5,
    coverUrl: httpsUrl(im.extraLarge || im.large || im.medium || im.small || im.thumbnail || '').replace('&edge=curl', ''), url: v.infoLink,
  });
}

async function tmdbStillList(s, kind, id) {
  const j = await tmdbGet(s, `${kind}/${enc(id)}/images`, { include_image_language: 'en,null' });
  return (j.backdrops || []).slice(0, 40).map((x) => ({ thumb: TMDB_IMG + 'w300' + x.file_path, full: TMDB_IMG + 'w1280' + x.file_path }));
}

async function igdbStillList(s, id) {
  const x = (await igdbPost(s, `fields screenshots.image_id,artworks.image_id; where id = ${+id};`))[0] || {};
  return [...(x.artworks || []), ...(x.screenshots || [])].filter((a) => a.image_id).slice(0, 30).map((a) => ({ thumb: `https://images.igdb.com/igdb/image/upload/t_screenshot_med/${a.image_id}.jpg`, full: `https://images.igdb.com/igdb/image/upload/t_1080p/${a.image_id}.jpg` }));
}

async function rawgStillList(s, id) {
  const j = await getJson(`https://api.rawg.io/api/games/${enc(id)}/screenshots?key=${enc(s.rawgKey)}`);
  return (j.results || []).filter((x) => x.image).slice(0, 30).map((x) => ({ thumb: x.image, full: x.image }));
}

const httpsUrl = https;

async function olDetails(key) { // Open Library work: description and subjects (authors come from the search result)
  if (!/^\/works\/\w+$/.test(key || '')) return null;
  const j = await getJson(`https://openlibrary.org${key}.json`);
  const desc = typeof j.description === 'string' ? j.description : (j.description && j.description.value) || '';
  return clean({ overview: plain(desc), genres: uniqList(j.subjects, 5), url: 'https://openlibrary.org' + key });
}

/** Full info for one title from the source it was picked from. Returns null when the source has nothing more to give. */
async function fetchDetails(s, src, pid) {
  if (!src || !pid) return null;
  switch (src) {
    case 'tmdb-movie': return tmdbMovie(s, pid);
    case 'tmdb-tv': return tmdbTv(s, pid);
    case 'anilist-anime': case 'anilist-manga': return aniDetails(s, pid);
    case 'igdb': return igdbDetails(s, pid);
    case 'rawg': return rawgDetails(s, pid);
    case 'gbooks': return gbDetails(s, pid);
    case 'openlibrary': return olDetails(pid);
    default: return null;
  }
}

/** For entries that were logged without a source (older entries, manual ones): search by title and take the best convincing hit. */
async function findMatch(s, e) {
  const { results, errors } = await searchAll(s, e.title, e.type);
  if (!results.length && errors.length) throw new Error(errors[0]);
  let best = null, bestScore = 0;
  for (const r of results) {
    if (!r.src || !r.pid || r.type !== e.type) continue;
    const t = sim(r.title, e.title);
    if (t < 0.8) continue;
    if (e.year && r.year && Math.abs(e.year - r.year) > 1) continue;
    const score = t * 100 + (e.year && r.year ? (e.year === r.year ? 10 : 4) : 0) + (r.coverUrl ? 1 : 0);
    if (score > bestScore) { best = r; bestScore = score; }
  }
  return best;
}

/** raw, y: only when a year was typed. TMDb is then asked for that year, and for the whole text in case the number is part of the title. */
async function searchAll(s, q, filter, raw, y) {
  const want = t => filter === 'All' || filter === t;
  const jobs = [];
  if (want('Movie')) { jobs.push(() => tmdb(s, q, 'movie', y)); if (y) jobs.push(() => tmdb(s, raw, 'movie')); }
  if (want('TV')) { jobs.push(() => tmdb(s, q, 'tv', y)); if (y) jobs.push(() => tmdb(s, raw, 'tv')); }
  if (want('Book')) { // one search covers books, comics and manga
    const asBook = list => list.map(x => ({ ...x, type: 'Book' }));
    jobs.push(() => bookSearch(s, q));
    jobs.push(async () => asBook(await googleBooks(s, q, 'Comic')));
    jobs.push(async () => asBook(await anilist(q, 'MANGA')));
  }
  if (want('Anime')) jobs.push(() => anilist(q, 'ANIME'));
  if (want('Game')) jobs.push(() => gameSearch(s, q));
  if (want('Podcast')) jobs.push(() => podcasts(raw || q));
  const settled = await Promise.allSettled(jobs.map(j => j()));
  const results = [], errors = [], seen = new Set();
  for (const r of settled) {
    if (r.status === 'rejected') { const m = r.reason?.message || String(r.reason); if (!errors.includes(m)) errors.push(m); continue; }
    for (const x of r.value) {
      const k = `${x.type}|${(x.title || '').toLowerCase()}|${x.year}`;
      if (!x.title || seen.has(k)) continue;
      seen.add(k); results.push(x);
    }
  }
  return { results, errors };
}

/* ───────────── undo, matching and search helpers ───────────── */

/** A notice, with an Undo link when there is something to undo. */
function toast(text, onUndo, ms = 10000) {
  if (!onUndo) return new Notice(text, 6000);
  const f = document.createDocumentFragment(), a = document.createElement('a');
  f.appendChild(document.createTextNode(text + ' '));
  a.textContent = 'Undo'; a.className = 'mc-undo'; a.setAttribute('role', 'button'); a.tabIndex = 0;
  let n = null, used = false;
  const go = async ev => { ev.preventDefault(); ev.stopPropagation(); if (used) return; used = true; try { await onUndo(); } catch (err) { console.error(err); } finally { if (n) n.hide(); } };
  a.addEventListener('click', go);
  a.addEventListener('keydown', ev => { if (ev.key === 'Enter') go(ev); });
  f.appendChild(a);
  return (n = new Notice(f, ms));
}
/** Changes an entry and offers to undo just those fields. */
async function updateWithUndo(store, id, patch, text) {
  const old = store.get(id); if (!old) return false;
  const was = { order: old.order }; for (const k of Object.keys(patch)) was[k] = old[k];
  if (!(await store.update(id, patch))) return false;
  toast(text, () => store.update(id, was));
  return true;
}
async function removeWithUndo(store, ids) {
  const gone = await store.removeMany(ids); if (!gone.length) return false;
  toast(gone.length === 1 ? `Deleted “${gone[0].title}”.` : `Deleted ${gone.length} entries.`, () => store.restore(gone));
  return true;
}
/** Copies an entry to another day. The note stays with the original. */
async function copyWithUndo(store, e, date) {
  const { note, ...rest } = e, n = await store.add({ ...rest, date });
  if (n) toast(`Copied “${e.title}” to ${fmtShort(date, true)}.`, () => store.removeMany([n.id]));
  return n;
}

/** "Dune 2021" or "Dune (2021)" -> { q: "Dune", y: 2021 }. A number that can't be a release year stays in the title ("Blade Runner 2049"). */
function splitYear(raw) {
  const t = String(raw || '').trim(), m = t.match(/^(.*?)[\s(\[]+((?:19|20)\d{2})[\s)\]]*$/);
  return m && m[1].trim() && +m[2] <= new Date().getFullYear() + 2 ? { q: m[1].trim(), y: +m[2] } : { q: t, y: 0 };
}
/** Best matches first: how close the title is, then the year when one was typed, then the source's own order. */
function rankResults(list, raw, q, y) {
  const place = {};
  const score = new Map(list.map(r => {
    const i = (place[r.src || r.type] = (place[r.src || r.type] || 0) + 1), whole = sim(r.title, raw); // (“Wonder Woman 1984” is a title, not a title and a year)
    let s = Math.max(sim(r.title, q), whole) * 100 - i * 0.6 + (r.coverUrl ? 2 : 0);
    if (y && whole < 1 && r.year) { const d = Math.abs(y - r.year); s += d === 0 ? 25 : d === 1 ? 10 : d <= 5 ? -10 : -22; }
    return [r, s];
  }));
  return list.sort((a, b) => score.get(b) - score.get(a));
}

/** Searching what you logged: title, type, year, genres, people, platform, episodes, details and notes; a podcast episode also by its show. Built once per entry (a changed entry is a new object). */
const SEARCH_IX = new WeakMap();
function searchIndex(e) {
  let ix = SEARCH_IX.get(e);
  if (!ix) {
    const d = e.d || {}, people = [d.directors, d.creators, d.writers, d.artists, d.cast, d.developers, d.publishers, d.studios, d.network].flat().filter(Boolean);
    ix = {
      title: e.title.toLowerCase(),
      tags: [typeLabel(e.type), pluralType(e.type, 2), e.year, (d.genres || []).join(' '), d.network, e.platform, epsLabel(e.eps), e.info, e.note].filter(Boolean).join(' ').toLowerCase(),
      names: people.map(n => ' ' + String(n).toLowerCase()),
    };
    SEARCH_IX.set(e, ix);
  }
  return ix;
}
/** Commas separate things to look for ("nolan, sci-fi"). The words of a name must belong to one person, so halves of two names never add up to a match. */
function searchHit(e, q) {
  const ix = searchIndex(e), tag = t => ix.title.includes(t) || ix.tags.includes(t);
  return q.split(',').map(p => p.split(/\s+/).filter(Boolean)).every(terms => terms.every(tag) || ix.names.some(n => terms.every(t => n.includes(' ' + t) || tag(t))));
}

/* ── seasons and platforms ── */
const canPick = e => (e.src === 'tmdb-tv' || e.src === 'anilist-anime') && !!e.pid;
const isShow = t => t === 'TV' || t === 'Anime';
/** [[season, number of episodes], ...] */
async function fetchSeasons(s, src, pid) {
  if (src === 'tmdb-tv') return ((await tmdbGet(s, `tv/${enc(pid)}`)).seasons || []).filter(x => x.season_number > 0 && x.episode_count > 0).map(x => [x.season_number, x.episode_count]);
  const j = await aniPost('query($id:Int){Media(id:$id){episodes nextAiringEpisode{episode}}}', { id: Number(pid) });
  const m = j.data && j.data.Media, n = (m && (m.episodes || (m.nextAiringEpisode && m.nextAiringEpisode.episode - 1))) || 0;
  return n > 0 ? [[1, n]] : [];
}
const COMMON_PLATFORMS = ['PS5', 'PS4', 'PS3', 'PS2', 'PS1', 'PS Vita', 'PSP', 'Xbox Series X|S', 'Xbox One', 'Xbox 360', 'Xbox', 'Nintendo Switch 2', 'Nintendo Switch', 'Wii U', 'Wii', 'GameCube', 'Nintendo 64', 'SNES', 'NES', 'Game Boy', 'Game Boy Color', 'Game Boy Advance', 'Nintendo DS', 'Nintendo 3DS', 'Sega Genesis', 'Sega Saturn', 'Dreamcast', 'PC', 'Mac', 'iOS', 'Android'];
const platName = n => String(n || '').replace(/^PlayStation (\d)$/i, 'PS$1').replace(/^PlayStation Vita$/i, 'PS Vita').replace(/^PlayStation Portable$/i, 'PSP').replace(/^PlayStation$/i, 'PS1').replace(/^PC \(Microsoft Windows\)$/i, 'PC');

/** A platform dropdown: the current one, the game's own platforms, the usual ones, and “Other…” for anything else. */
function platformPicker(plugin, parent, o) {
  const row = parent.createDiv({ cls: 'mc-plat' }), sel = row.createEl('select', { cls: 'dropdown', attr: { 'aria-label': 'Platform' } });
  const other = row.createEl('input', { type: 'text', cls: 'is-hidden', attr: { placeholder: 'Platform' } });
  const fill = (own, cur) => {
    sel.empty();
    sel.createEl('option', { value: '', text: 'Not set' });
    [...new Set([cur, ...own.map(platName), ...COMMON_PLATFORMS].filter(Boolean))].forEach(x => sel.createEl('option', { value: x, text: x }));
    sel.createEl('option', { value: '__other', text: 'Other…' });
    sel.value = cur || '';
  };
  fill(o.platforms || [], o.current || '');
  sel.addEventListener('change', () => { other.toggleClass('is-hidden', sel.value !== '__other'); if (sel.value === '__other') other.focus(); });
  if (!(o.platforms || []).length && (o.src === 'igdb' || o.src === 'rawg') && o.pid) fetchDetails(plugin.settings, o.src, o.pid).then(d => { // never changes what you picked
    if (row.isConnected && d && d.platforms && sel.value !== '__other') fill(d.platforms, sel.value);
  }).catch(() => { /* the usual platforms are there anyway */ });
  return { get: () => (sel.value === '__other' ? other.value.trim() : sel.value) };
}

/** The seasons of a show with its episodes as buttons: pick as many as you watched, across seasons. o: { src, pid, init, have, onChange } */
function episodePicker(plugin, parent, o) {
  const box = parent.createDiv({ cls: 'mc-eps' });
  box.createDiv({ cls: 'mc-eps-h', text: 'Episodes watched (optional)' });
  const body = box.createDiv({ cls: 'mc-eps-body', text: 'Loading seasons…' }), sum = box.createDiv({ cls: 'mc-eps-sum' });
  const sel = normEps(o.init) || {};
  let seasons = [], cur = 0;
  const changed = () => { const t = epsLabel(sel); sum.setText(t ? `Selected: ${t}` : 'Nothing selected.'); o.onChange(normEps(sel)); };
  const name = ([n]) => (o.src === 'anilist-anime' && seasons.length === 1 ? 'Episodes' : `Season ${n}`) + (sel[n] && sel[n].length ? ` · ${sel[n].length} selected` : '');
  const draw = () => {
    body.empty();
    const [num, count] = seasons[cur], have = new Set((o.have && o.have[num]) || []);
    const top = body.createDiv({ cls: 'mc-eps-top' }), s = top.createEl('select', { cls: 'dropdown', attr: { 'aria-label': 'Season' } });
    seasons.forEach((x, i) => s.createEl('option', { value: String(i), text: name(x) }));
    s.value = String(cur);
    s.addEventListener('change', () => { cur = +s.value; draw(); });
    top.createEl('button', { text: 'All' }).onclick = () => { sel[num] = Array.from({ length: count }, (_, i) => i + 1); changed(); draw(); };
    top.createEl('button', { text: 'None' }).onclick = () => { delete sel[num]; changed(); draw(); };
    const grid = body.createDiv({ cls: 'mc-eps-grid' });
    for (let k = 1; k <= count; k++) {
      const on = (sel[num] || []).includes(k);
      const b = grid.createEl('button', { text: String(k), cls: 'mc-ep' + (on ? ' is-on' : '') + (have.has(k) ? ' is-have' : ''), attr: { 'aria-pressed': String(on), 'aria-label': `Episode ${k}`, title: `Episode ${k}${have.has(k) ? ' (logged on another day)' : ''}` } });
      b.onclick = () => {
        const list = new Set(sel[num] || []); if (list.has(k)) list.delete(k); else list.add(k);
        if (list.size) sel[num] = [...list].sort((a, c) => a - c); else delete sel[num];
        b.toggleClass('is-on', list.has(k)); b.setAttr('aria-pressed', String(list.has(k)));
        s.options[cur].text = name(seasons[cur]); changed();
      };
    }
  };
  fetchSeasons(plugin.settings, o.src, o.pid).then(r => {
    if (!box.isConnected) return;
    seasons = r.map(([n, c]) => [n, Math.max(c, ...(sel[n] || []))]); // an episode already picked can always be unpicked
    for (const n of Object.keys(sel)) if (!seasons.some(([x]) => String(x) === n)) seasons.push([Number(n), Math.max(...sel[n])]);
    if (!seasons.length) { body.setText('No season list is available for this title.'); return; }
    cur = Math.max(0, seasons.findIndex(([n]) => sel[n]));
    draw(); changed();
  }).catch(err => { if (box.isConnected) body.setText('Couldn’t load the seasons: ' + ((err && err.message) || err)); });
}

/* ───────────── UI helpers ───────────── */

/** One cover shape per media type: the height for a width of 1. Movies, TV, anime (and anything not listed) are ordinary 2:3 posters. */
const COVER_H = { Game: 4 / 3, Book: 1 / 0.66, Podcast: 1 };
let COVER_SHAPES = true; // kept in sync with the "Shape covers by media type" setting; off: every cover is a 2:3 poster
const coverH = type => (COVER_SHAPES && COVER_H[type]) || 1.5;
/** In a list of results, shorter covers stand on the same line as the tallest one, so the titles line up. */
const cardTop = (grid, list) => grid.style.setProperty('--mc-top', Math.max(1, ...list.map(r => coverH(r.type))).toFixed(4));

function coverEl(parent, e, cls) {
  const wrap = parent.createDiv({ cls: 'mc-cover ' + (cls || '') }), hr = coverH(e.type);
  wrap.style.setProperty('--mc-hr', hr.toFixed(4));
  wrap.dataset.type = e.type;
  const ph = () => {
    wrap.empty(); wrap.addClass('mc-nocover');
    wrap.createDiv({ cls: 'mc-ph-title', text: e.title });
    wrap.createDiv({ cls: 'mc-ph-type', text: e.type });
  };
  const src = imgUrl(e.coverUrl);
  if (!src) ph();
  else { const img = wrap.createEl('img', { attr: { src, alt: e.title, loading: 'lazy', referrerpolicy: 'no-referrer', draggable: 'false' } }); img.onerror = ph;
    img.onload = () => { // art of another shape than its frame: shown whole on a blurred backdrop instead of being cropped
      if (img.naturalHeight && Math.abs(img.naturalWidth / img.naturalHeight * hr - 1) > (COVER_SHAPES ? 0.04 : 0.025)) { wrap.addClass('mc-land'); wrap.style.setProperty('--mc-bg', `url("${src}")`); }
    };
  }
  return wrap;
}
const SAME_PLURAL = new Set(['Manga', 'TV', 'Anime', 'Other']); // read the same in the plural
const pluralType = (t, n) => (n === 1 || SAME_PLURAL.has(t) ? t : t + 's');
const metaLine = e => [e.type, e.year, e.platform, epsLabel(e.eps), splitInfo(e.info).rest || (e.eps || e.info ? '' : e.sub)].filter(Boolean).join(' · ');
const AGAIN_WORD = /^(rewatch|re-?read|replay)$/i;
/** "Rewatch · vol. 4" → whether it was a repeat, and what else the details say. */
const splitInfo = info => { const l = String(info || '').split(' · ').filter(Boolean); return { again: l.find(x => AGAIN_WORD.test(x)) || '', rest: l.filter(x => !AGAIN_WORD.test(x)).join(' · ') }; };
/** Two circling arrows for a rewatch, reread or replay. The word shows when you point at it, and screen readers say it. */
function againMark(parent, info) {
  const { again } = splitInfo(info); if (!again) return;
  setIcon(parent.createSpan({ cls: 'mc-again', attr: { title: again, role: 'img', 'aria-label': again } }), 'refresh-cw');
}

/* ───────────── modals ───────────── */

let GLASS_BLUR = DEFAULTS.modalBlur; // px; kept in sync with the "Window blur" setting
function applyGlass(modal) { // lets the stylesheet's frosted-glass blur follow the setting
  modal.containerEl.addClass('mc-window');
  modal.containerEl.style.setProperty('--mc-glass-blur', GLASS_BLUR + 'px');
}
function sizeModal(modal, plugin) {
  applyGlass(modal);
  modal.modalEl.addClass('mc-modal-el');
  modal.modalEl.style.width = Math.min(plugin.settings.modalWidth, Math.floor(window.innerWidth * 0.95)) + 'px';
}

/** Doing it again: [checkbox text, what is saved in the details]. */
const AGAIN = { Movie: ['Rewatch', 'Rewatch'], TV: ['Rewatch', 'Rewatch'], Anime: ['Rewatch', 'Rewatch'], Book: ['Re-read', 'Reread'], Game: ['Replay', 'Replay'] };
const INFO_HINT = { Movie: 'Cinema, with friends…', TV: 'Anything else…', Anime: 'Anything else…', Book: 'Vol. 3, chapters 1–5…', Game: 'How far you got…', Podcast: 'Episode…', Other: 'Details…' };

/** Add media: search for a title, pick it, then say when and how. */
class AddModal extends Modal {
  constructor(app, plugin, date) { super(app); this.plugin = plugin; this.date = date; this.type = 'All'; this.tok = 0; this.query = ''; this.results = []; this.note = 'Type a title and press Enter. Add a year to narrow it, as in “Dune 2021”.'; }
  onOpen() { sizeModal(this, this.plugin); this.contentEl.addClass('mc-modal'); this.drawSearch(); }
  onClose() { this.tok++; this.contentEl.empty(); }
  drawSearch() {
    const c = this.contentEl; c.empty(); this.titleEl.setText('Add media');
    const top = c.createDiv({ cls: 'mc-add-top' });
    this.input = top.createEl('input', { type: 'text', cls: 'mc-grow', attr: { placeholder: 'Search a title…' } });
    this.input.value = this.query;
    this.input.addEventListener('keydown', e => { if (e.key === 'Enter') this.search(); });
    top.createEl('button', { text: 'Search', cls: 'mod-cta' }).onclick = () => this.search();
    const row = c.createDiv({ cls: 'mc-chips' });
    [['All', 'All'], ...TYPES.filter(t => t !== 'Other').map(t => [t, typeLabel(t)])].forEach(([t, label]) => {
      const b = row.createEl('button', { text: label, cls: 'mc-chip' + (t === this.type ? ' on' : '') });
      b.onclick = () => { this.type = t; row.querySelectorAll('.mc-chip').forEach(x => x.toggleClass('on', x === b)); if (this.input.value.trim()) this.search(); };
    });
    this.status = c.createDiv({ cls: 'mc-status', text: this.note });
    this.grid = c.createDiv({ cls: 'mc-results' });
    this.renderResults();
    const foot = c.createDiv({ cls: 'mc-foot' });
    foot.createEl('button', { text: 'Can’t find it? Add by hand' }).onclick = () => {
      this.query = this.input.value; this.tok++;
      this.drawDetails({ title: splitYear(this.query).q, year: splitYear(this.query).y || null, type: this.type === 'All' ? 'Movie' : this.type, manual: true });
    };
    window.setTimeout(() => { if (this.input.isConnected) this.input.focus(); }, 50);
  }
  async search() {
    const raw = this.input.value.trim(); if (!raw) return;
    const tok = ++this.tok, { q, y } = splitYear(raw);
    this.query = raw; this.results = []; this.grid.empty();
    this.status.setText('Searching…');
    const { results, errors } = await searchAll(this.plugin.settings, q, this.type, y ? raw : '', y);
    if (tok !== this.tok) return;
    this.results = rankResults(results, raw, q, y);
    const err = errors.length ? ' · ' + errors.join(' · ') : '';
    this.note = results.length ? `${results.length} result${results.length === 1 ? '' : 's'}. Click the right one.${err}` : (errors.join(' · ') || 'No results. Try another spelling, or add it by hand.');
    this.status.setText(this.note);
    this.renderResults();
  }
  renderResults() {
    this.grid.empty(); cardTop(this.grid, this.results);
    this.results.forEach(r => {
      const card = this.grid.createDiv({ cls: 'mc-card', attr: { tabindex: '0', role: 'button' } });
      coverEl(card, r);
      card.createDiv({ cls: 'mc-card-title', text: r.title });
      card.createDiv({ cls: 'mc-card-meta', text: metaLine(r) });
      const go = () => { this.query = this.input.value; this.drawDetails(r); };
      card.onclick = go;
      card.addEventListener('keydown', ev => { if (ev.key === 'Enter' || ev.key === ' ') { ev.preventDefault(); go(); } });
    });
  }
  /** The second step. r: a search result, or { manual: true } for something typed by hand. */
  drawDetails(r) {
    const p = this.plugin, store = p.store, c = this.contentEl; c.empty(); c.scrollTop = 0;
    this.titleEl.setText(r.manual ? 'Add by hand' : 'Add to calendar');
    let type = r.type, eps, plat = null, again = null, title = null, year = null, cover = null;
    if (!r.manual) {
      const head = c.createDiv({ cls: 'mc-pick' });
      coverEl(head, r, 'mc-pick-cover');
      const t = head.createDiv({ cls: 'mc-grow' });
      t.createDiv({ cls: 'mc-pick-title', text: r.title });
      t.createDiv({ cls: 'mc-card-meta', text: [typeLabel(r.type), r.year, r.sub].filter(Boolean).join(' · ') });
    }
    const form = c.createDiv({ cls: 'mc-addform' });
    const field = (parent, label, build) => { const f = parent.createDiv({ cls: 'mc-efield' }); f.createEl('label', { text: label }); build(f.createDiv({ cls: 'mc-ectl' })); return f; };
    if (r.manual) {
      field(form, 'Title', f => { title = f.createEl('input', { type: 'text', attr: { 'aria-label': 'Title' } }); title.value = r.title || ''; });
      field(form, 'Type', f => { const s = f.createEl('select', { cls: 'dropdown', attr: { 'aria-label': 'Type' } }); TYPES.forEach(x => s.createEl('option', { text: typeLabel(x), value: x })); s.value = type; s.onchange = () => { type = s.value; perType(); }; });
      field(form, 'Year', f => { year = f.createEl('input', { type: 'number', attr: { placeholder: 'Optional', 'aria-label': 'Year' } }); if (r.year) year.value = String(r.year); });
    }
    let day;
    field(form, 'Day', f => {
      day = f.createEl('input', { type: 'date', attr: { 'aria-label': 'Day' } }); day.value = this.date;
      day.onchange = () => { this.date = day.value; };
      f.createEl('button', { text: 'Today' }).onclick = () => { this.date = day.value = fmt(new Date()); };
    });
    const special = form.createDiv({ cls: 'mc-addspecial' }); // the rows that depend on the type
    let info, note;
    field(form, 'Details', f => { info = f.createEl('input', { type: 'text', attr: { 'aria-label': 'Details' } }); if (type === 'Book' || type === 'Podcast') info.value = r.sub || ''; });
    field(form, 'Note', f => { note = f.createEl('textarea', { cls: 'mc-note', attr: { rows: '2', placeholder: 'Optional, in your own words', 'aria-label': 'Note' } }); });
    if (r.manual) field(form, 'Cover image URL', f => { cover = f.createEl('input', { type: 'text', attr: { placeholder: 'Optional', 'aria-label': 'Cover image URL' } }); });
    const perType = () => {
      special.empty(); eps = undefined; plat = null; again = null;
      info.setAttr('placeholder', INFO_HINT[type] || '');
      const before = r.manual ? [] : store.others({ id: '', title: r.title, type, year: r.year });
      if (AGAIN[type]) field(special, AGAIN[type][0], f => {
        const l = f.createEl('label', { cls: 'mc-check' }); again = l.createEl('input', { type: 'checkbox' });
        again.checked = type === 'Movie' && before.length > 0; // books, games and shows take several days, so an earlier day doesn't mean you started over
        l.createSpan({ text: before.length ? `Logged before, last on ${fmtShort(before[before.length - 1].date, true)}` : 'I’ve finished this before' });
      });
      if (type === 'Game') field(special, 'Platform', f => { plat = platformPicker(p, f, { current: r.manual ? '' : store.lastPlatform(r), src: r.src, pid: r.pid }); });
      if (canPick(r)) episodePicker(p, special, { src: r.src, pid: r.pid, have: store.epsElsewhere({ id: '', src: r.src, pid: r.pid }), onChange: x => { eps = x; } });
    };
    perType();
    const foot = c.createDiv({ cls: 'mc-foot' });
    foot.createEl('button', { text: 'Back' }).onclick = () => this.drawSearch();
    foot.createDiv({ cls: 'mc-grow' });
    const more = foot.createEl('button', { text: 'Add and find another' }), add = foot.createEl('button', { text: 'Add', cls: 'mod-cta' });
    const go = async another => {
      const name = title ? title.value.trim() : r.title;
      if (!name) { new Notice('Enter a title.'); return; }
      if (!DATE_RE.test(day.value)) { new Notice('Pick a valid date.'); return; }
      add.disabled = more.disabled = true;
      const url = cover ? cover.value.trim() : r.coverUrl;
      const n = await p.addEntry({
        title: name, type, date: day.value, year: year ? year.value : r.year, coverUrl: url || '', customCover: cover && url ? true : undefined,
        info: [again && again.checked ? AGAIN[type][1] : '', info.value.trim()].filter(Boolean).join(' · '),
        note: note.value, platform: plat ? plat.get() : '', eps, src: r.src || '', pid: r.pid || '', d: r.seed,
      });
      if (!n) { add.disabled = more.disabled = false; return; }
      toast(`Added “${n.title}” to ${fmtShort(n.date, true)}.${p.shows(n.type) ? '' : ` ${typeLabel(n.type)} is hidden in the calendar’s type list.`}`, () => store.removeMany([n.id]));
      if (another) { this.query = ''; this.results = []; this.note = 'Type a title and press Enter.'; this.drawSearch(); } else this.close();
    };
    add.onclick = () => go(false); more.onclick = () => go(true);
    window.setTimeout(() => { const el = title || day; if (el.isConnected && !MOBILE) el.focus(); }, 50);
  }
}

class PromptModal extends Modal {
  constructor(app, title, value, onSubmit, opts = {}) { super(app); this.t = title; this.v = value; this.cb = onSubmit; this.o = opts; }
  onOpen() {
    applyGlass(this);
    this.titleEl.setText(this.t);
    const i = this.contentEl.createEl('input', { type: 'text', cls: 'mc-prompt-input' }); i.value = this.v;
    const go = () => { const v = i.value.trim(); if (v) { this.close(); this.cb(v); } };
    i.addEventListener('keydown', e => { if (e.key === 'Enter') go(); });
    const bar = this.contentEl.createDiv({ cls: 'mc-actions' });
    bar.createDiv({ cls: 'mc-grow' });
    bar.createEl('button', { text: 'Cancel' }).onclick = () => this.close();
    bar.createEl('button', { text: 'OK', cls: 'mod-cta' }).onclick = go;
    window.setTimeout(() => { i.focus(); i.select(); }, 30);
  }
}

class ConfirmDelete extends Modal {
  constructor(app, plugin, e) { super(app); this.plugin = plugin; this.e = e; }
  onOpen() {
    applyGlass(this);
    this.titleEl.setText('Delete entry?');
    this.contentEl.createDiv({ text: `“${this.e.title}” on ${this.e.date} will be removed from the calendar.` });
    const bar = this.contentEl.createDiv({ cls: 'mc-actions' });
    bar.createDiv({ cls: 'mc-grow' });
    bar.createEl('button', { text: 'Cancel' }).onclick = () => this.close();
    bar.createEl('button', { text: 'Delete', cls: 'mod-warning' }).onclick = async () => { if (await removeWithUndo(this.plugin.store, [this.e.id])) this.close(); };
  }
}

function entryMenu(plugin, ev, entry) {
  ev.preventDefault(); ev.stopPropagation();
  const app = plugin.app, store = plugin.store, e = store.entries.find(x => x.id === entry.id) || entry, m = new Menu();
  m.addItem(i => i.setTitle('Open details').setIcon('info').onClick(() => new DetailsModal(app, plugin, e).open()));
  m.addItem(i => i.setTitle('Rename').setIcon('pencil').onClick(() => new PromptModal(app, 'Rename', e.title, v => updateWithUndo(store, e.id, { title: v }, `Renamed to “${v}”.`)).open()));
  m.addSeparator();
  m.addItem(i => i.setTitle('Change cover…').setIcon('images').onClick(() => new CoverPicker(app, plugin, e).open()));
  m.addItem(i => i.setTitle('Change still…').setIcon('image').onClick(() => new StillPicker(app, plugin, e.id).open()));
  m.addItem(i => i.setTitle('Set cover URL').setIcon('link').onClick(() => new PromptModal(app, 'Cover image URL', e.coverUrl || '', v => store.update(e.id, { coverUrl: v, customCover: true })).open()));
  if (e.customCover && e.d && e.d.coverUrl) m.addItem(i => i.setTitle('Use automatic cover').setIcon('undo-2').onClick(() => store.update(e.id, { coverUrl: e.d.coverUrl, customCover: false })));
  if (e.still) m.addItem(i => i.setTitle('Use automatic still').setIcon('undo-2').onClick(() => store.update(e.id, { still: '' })));
  if (!NO_INFO.has(e.type)) m.addItem(i => i.setTitle('Change match…').setIcon('search').onClick(() => new MatchModal(app, plugin, e.id).open()));
  m.addItem(i => i.setTitle('Refresh info').setIcon('refresh-cw').onClick(() => plugin.refreshInfo(e.id)));
  m.addSeparator();
  if (store.dayList(e.date).length > 1) {
    m.addItem(i => i.setTitle('Bring to front').setIcon('arrow-up-to-line').onClick(() => store.moveToEnd(e.id, true)));
    m.addItem(i => i.setTitle('Send to back').setIcon('arrow-down-to-line').onClick(() => store.moveToEnd(e.id, false)));
  }
  if (isShow(e.type)) m.addItem(i => i.setTitle(e.eps ? 'Edit episodes…' : 'Add episodes…').setIcon('list-checks').onClick(() => EpisodesModal.show(app, plugin, e)));
  m.addItem(i => i.setTitle('Log again…').setIcon('rotate-ccw').onClick(() => new LogAgainModal(app, plugin, e).open()));
  m.addItem(i => i.setTitle('Duplicate to today').setIcon('copy').onClick(() => copyWithUndo(store, e, fmt(new Date()))));
  m.addSeparator();
  m.addItem(i => i.setTitle('Delete').setIcon('trash').onClick(() => new ConfirmDelete(app, plugin, e).open()));
  m.showAtMouseEvent(ev);
}

class VaultImagePicker extends FuzzySuggestModal {
  constructor(app, cb) { super(app); this.cb = cb; this.setPlaceholder('Pick an image from your vault'); }
  getItems() { return this.app.vault.getFiles().filter(f => ['png', 'jpg', 'jpeg', 'webp', 'gif'].includes(f.extension.toLowerCase())); }
  getItemText(f) { return f.path; }
  onChooseItem(f) { this.cb(f); }
}

class CoverPicker extends Modal {
  constructor(app, plugin, e, onPick) { super(app); this.plugin = plugin; this.e = e; this.tok = 0; this.onPick = onPick; } // onPick: hand the URL back instead of saving it (used by the details window)
  onOpen() {
    sizeModal(this, this.plugin);
    const c = this.contentEl; c.addClass('mc-modal'); this.titleEl.setText('Change cover');
    const top = c.createDiv({ cls: 'mc-add-top' });
    this.input = top.createEl('input', { type: 'text', cls: 'mc-grow', attr: { placeholder: 'Search covers…' } });
    this.input.value = this.e.title;
    this.input.addEventListener('keydown', ev => { if (ev.key === 'Enter') this.search(); });
    top.createEl('button', { text: 'Search', cls: 'mod-cta' }).onclick = () => this.search();
    const url = c.createDiv({ cls: 'mc-add-top' });
    const u = url.createEl('input', { type: 'text', cls: 'mc-grow', attr: { placeholder: 'Or paste an image URL…' } });
    url.createEl('button', { text: 'Use URL' }).onclick = () => { if (u.value.trim()) this.pick(u.value.trim()); };
    url.createEl('button', { text: 'From the vault…' }).onclick = () => new VaultImagePicker(this.app, f => this.pick('vault:' + f.path)).open();
    this.status = c.createDiv({ cls: 'mc-status' });
    this.grid = c.createDiv({ cls: 'mc-results' });
    this.search();
  }
  async search() {
    const q = this.input.value.trim(); if (!q) return;
    const tok = ++this.tok, s = this.plugin.settings, t = this.e.type;
    this.grid.empty(); this.status.setText('Searching…');
    const items = [], seen = new Set(), msgs = [];
    const add = (url, label) => { if (url && !seen.has(url)) { seen.add(url); items.push({ coverUrl: url, label }); } };
    if ((t === 'Movie' || t === 'TV') && s.tmdbKey) {
      try { (await tmdbPosters(s, q, t === 'Movie' ? 'movie' : 'tv')).forEach(x => add(x.coverUrl, x.label)); } catch (err) { msgs.push(err.message); }
    }
    const { results, errors } = await searchAll(s, q, t === 'Other' ? 'All' : t);
    results.forEach(r => add(r.coverUrl, [r.title, r.year].filter(Boolean).join(' · ')));
    if (tok !== this.tok) return;
    this.grid.empty();
    items.forEach(it => {
      const card = this.grid.createDiv({ cls: 'mc-card' });
      coverEl(card, { ...this.e, coverUrl: it.coverUrl });
      card.createDiv({ cls: 'mc-card-meta', text: it.label });
      card.onclick = () => this.pick(it.coverUrl);
    });
    const err = [...msgs, ...errors].join(' · ');
    this.status.setText(items.length ? `${items.length} covers. Click one to use it.${err ? ' · ' + err : ''}` : (err || 'No covers found. Try a different search or paste a URL.'));
  }
  async pick(url) {
    if (this.onPick) { this.onPick(url); this.close(); return; }
    if (await this.plugin.store.update(this.e.id, { coverUrl: url, customCover: true })) { new Notice('Cover updated'); this.close(); }
  }
}

/** Label/value rows for the details card: only what the online source actually returned. */
function factRows(e) {
  const d = e.d || {}, rows = [], anime = e.type === 'Anime';
  const list = (arr, one, many) => { if (arr && arr.length) rows.push([arr.length > 1 && many ? many : one, arr.join(', ')]); };
  list(d.creators, anime ? 'Original creator' : 'Creator', anime ? 'Original creators' : 'Creators');
  list(d.directors, 'Director', 'Directors');
  list(d.writers, 'Writer', 'Writers');
  list(d.artists, 'Artist', 'Artists');
  list(d.cast, anime ? 'Voice cast' : 'Cast');
  list(d.developers, 'Developer', 'Developers');
  list(d.publishers, 'Publisher', 'Publishers');
  list(d.studios, 'Studio', 'Studios');
  list(d.platforms, 'Platform', 'Platforms');
  if (d.network) rows.push(['Network', d.network]);
  if (d.date) rows.push([e.type === 'TV' || anime ? 'First aired' : 'Released', fmtDate(d.date)]);
  if (d.status) rows.push(['Status', d.status]);
  if (d.volumes) rows.push(['Volumes', String(d.volumes)]);
  if (d.chapters) rows.push(['Chapters', String(d.chapters)]);
  if (d.issues) rows.push(['Issues', String(d.issues)]);
  if (d.pages) rows.push(['Pages', String(d.pages)]);
  if (d.original) rows.push(['Original title', d.original]);
  return rows;
}

/** The details card: still behind the header, poster, overview, facts, every day it was logged, and the edit form. */
class DetailsModal extends Modal {
  constructor(app, plugin, entry) { super(app); this.plugin = plugin; this.id = entry.id; this.editOpen = false; this.closed = false; this.sig = ''; }
  get entry() { return this.plugin.store.entries.find(x => x.id === this.id); }
  sigOf(e) { return [e.title, e.type, e.date, e.year, e.info, e.coverUrl, e.still, e.d ? (e.d.backdropUrl || 1) : 0, e.src, e.pid, e.platform, epsLabel(e.eps), this.plugin.store.others(e).map(x => x.id + x.date + x.info + epsLabel(x.eps)).join()].join('|'); }
  onOpen() {
    this.modalEl.addClass('mc-detail');
    this.containerEl.addClass('mc-detail-container');
    applyGlass(this);
    // Info arrives a moment after an entry is added: redraw only when something this card shows has changed (so typing in the edit form is never wiped).
    this.unsub = this.plugin.store.on(() => { const e = this.entry; if (!e) { this.close(); return; } if (this.sigOf(e) !== this.sig && !this.dirty) this.render(); }); // the edit form is kept while there is something typed in it
    this.render();
    this.plugin.fillInfo(this.id);
  }
  onClose() { this.saveNote(); this.closed = true; if (this.unsub) this.unsub(); this.contentEl.empty(); }

  loadStill(e, el, wrap) {
    const p = this.plugin, raw = p.stillOf(e);
    if (p.settings.stills === false || !raw) return;
    if (!raw.startsWith('vault:') && typeof navigator !== 'undefined' && navigator.onLine === false) return; // offline: the plain card
    wrap.addClass('has-still'); // the details start lower from the first moment, so nothing jumps when the still fades in
    let url = imgUrl(raw);
    if (MOBILE) url = url.replace('/w1280/', '/w780/');
    const img = new Image();
    img.onload = () => { if (this.closed || this.stillEl !== el) return; el.style.backgroundImage = `url("${url}")`; el.addClass('is-in'); };
    img.onerror = () => { if (this.stillEl === el) wrap.removeClass('has-still'); };
    img.src = url;
  }

  render() {
    if (this.closed) return;
    const e = this.entry; if (!e) { this.close(); return; }
    const oldNote = this.noteEl, typing = oldNote && oldNote.ownerDocument.activeElement === oldNote ? oldNote.selectionStart : -1;
    this.sig = this.sigOf(e);
    const p = this.plugin, d = e.d || {}, c = this.contentEl;
    c.empty(); c.addClass('mc-d');
    const wrap = c.createDiv('mc-d-wrap');
    // The still lives on the window itself (not inside the scrolling part) so it reaches the top and right edges; it follows the scrolling by hand.
    this.modalEl.querySelectorAll(':scope > .mc-d-still, :scope > .mc-d-more').forEach(n => n.remove());
    const stillEl = (this.stillEl = createDiv('mc-d-still'));
    this.modalEl.insertBefore(stillEl, this.modalEl.firstChild);
    wrap.addEventListener('scroll', () => { stillEl.style.transform = `translateY(${-wrap.scrollTop}px)`; }, { passive: true });
    this.loadStill(e, stillEl, wrap);

    const side = wrap.createDiv('mc-d-side');
    coverEl(side, e, 'mc-d-poster');

    // cover and still live behind one small three-dots menu on the window's top-left corner (mirrors the close button)
    const more = createEl('button', { cls: 'mc-d-more', attr: { 'aria-label': 'Cover and still' } });
    setIcon(more, 'more-horizontal');
    more.addEventListener('click', ev => {
      ev.preventDefault(); ev.stopPropagation();
      const cur = this.entry || e, m = new Menu();
      m.addItem(i => i.setTitle('Change cover…').setIcon('images').onClick(() => new CoverPicker(this.app, p, cur).open()));
      m.addItem(i => i.setTitle('Change still…').setIcon('image').onClick(() => new StillPicker(this.app, p, cur.id).open()));
      if (cur.customCover && cur.d && cur.d.coverUrl) m.addItem(i => i.setTitle('Use automatic cover').setIcon('undo-2').onClick(() => p.store.update(cur.id, { coverUrl: cur.d.coverUrl, customCover: false })));
      if (cur.still) m.addItem(i => i.setTitle('Use automatic still').setIcon('undo-2').onClick(() => p.store.update(cur.id, { still: '' })));
      m.addSeparator();
      if (!NO_INFO.has(cur.type)) m.addItem(i => i.setTitle('Change match…').setIcon('search').onClick(() => new MatchModal(this.app, p, cur.id).open()));
      m.addItem(i => i.setTitle('Refresh info').setIcon('refresh-cw').onClick(() => p.refreshInfo(cur.id)));
      m.showAtMouseEvent(ev);
    });
    this.modalEl.appendChild(more);

    const body = wrap.createDiv('mc-d-body'), head = body.createDiv('mc-d-head');
    head.createEl('h2', { text: e.title, cls: 'mc-d-title' });
    if (d.tagline) head.createDiv({ cls: 'mc-d-tagline', text: d.tagline });
    const meta = head.createDiv('mc-d-meta');
    if (e.year) meta.createSpan({ text: String(e.year) });
    meta.createSpan({ text: e.type });
    if (d.runtime) meta.createSpan({ text: fmtRuntime(d.runtime) + (e.type === 'TV' || e.type === 'Anime' ? ' per episode' : '') });
    if (d.rating) meta.createSpan({ text: `★ ${d.rating}/${d.ratingMax || 10}`, attr: { title: `Rating on ${SRC_NAME[e.src] || 'the online source'}` } });
    if (e.platform) meta.createSpan({ text: e.platform });
    if (e.eps) meta.createSpan({ text: epsLabel(e.eps) });
    const { rest } = splitInfo(e.info); if (rest) meta.createSpan({ text: rest });
    againMark(meta, e.info);
    const pill = meta.createSpan({ cls: 'mc-pill is-on', attr: { title: 'The day this entry is logged on' } });
    setIcon(pill.createSpan(), 'calendar-days'); pill.createSpan({ text: fmtDay(e.date) });

    const act = body.createDiv('mc-d-actions');
    const again = act.createEl('button', { cls: 'mc-log-btn' });
    setIcon(again.createSpan('mc-log-ico'), 'rotate-ccw');
    again.createSpan({ text: 'Log again…' });
    again.addEventListener('click', () => new LogAgainModal(this.app, p, this.entry || e).open());
    const side2 = (icon, text, fn) => { const b = act.createEl('button', { cls: 'mc-act-btn' }); setIcon(b.createSpan('mc-log-ico'), icon); b.createSpan({ text }); b.addEventListener('click', fn); };
    if (isShow(e.type)) side2('list-checks', e.eps ? 'Edit episodes…' : 'Add episodes…', () => EpisodesModal.show(this.app, p, this.entry || e));
    if (!NO_INFO.has(e.type)) side2('search', 'Change match…', () => new MatchModal(this.app, p, e.id).open());

    if (d.overview) {
      const ov = body.createDiv({ cls: 'mc-d-overview', text: d.overview, attr: { title: 'Click to expand' } });
      ov.addEventListener('click', () => ov.toggleClass('is-open', !ov.hasClass('is-open')));
    }
    if (d.genres && d.genres.length) { const g = body.createDiv('mc-tags'); d.genres.forEach(x => g.createSpan({ cls: 'mc-tag', text: x })); }
    this.loggedRow(body, e);
    this.noteBox(body, e, typing);
    const rows = factRows(e);
    if (rows.length || d.url) {
      const f = body.createDiv('mc-facts');
      for (const [k, v] of rows) { f.createDiv({ cls: 'mc-fact-k', text: k }); f.createDiv({ cls: 'mc-fact-v', text: v }); }
      if (d.url) { f.createDiv({ cls: 'mc-fact-k', text: 'Source' }); f.createDiv('mc-fact-v').createEl('a', { text: SRC_NAME[e.src] || 'Open', href: d.url }); }
    }
    this.editSection(body, e);
  }

  /** Your own note for this entry. Saved as you type; a redraw while you type (info arriving) keeps your text and your place. */
  noteBox(body, e, typing) {
    const row = body.createDiv({ cls: 'mc-noterow' }); row.createSpan({ cls: 'mc-logrow-k', text: 'Note' });
    const ta = (this.noteEl = row.createEl('textarea', { cls: 'mc-note', attr: { rows: '1', placeholder: 'Add a note (optional)', 'aria-label': 'Note' } }));
    ta.value = this.draft !== undefined ? this.draft : e.note || '';
    const fit = () => { ta.style.height = 'auto'; if (ta.scrollHeight) ta.style.height = ta.scrollHeight + 2 + 'px'; };
    ta.addEventListener('input', () => { fit(); this.draft = ta.value; window.clearTimeout(this.noteT); this.noteT = window.setTimeout(() => this.saveNote(), 700); });
    ta.addEventListener('blur', () => this.saveNote());
    window.setTimeout(() => { if (ta.isConnected) fit(); }, 0);
    if (typing >= 0) { ta.focus({ preventScroll: true }); ta.setSelectionRange(typing, typing); }
  }
  async saveNote() {
    window.clearTimeout(this.noteT);
    const text = this.draft, e = this.entry; if (text === undefined || !e) return;
    if (text.trim() === (e.note || '') || (await this.plugin.store.update(this.id, { note: text }))) { if (this.draft === text) this.draft = undefined; }
  }

  /** Every day this title is logged (rewatches, rereads, a show's episodes): click a date to open that entry. */
  loggedRow(body, e) {
    const p = this.plugin, all = [e, ...p.store.others(e)].sort((a, b) => a.date.localeCompare(b.date) || (a === e ? -1 : 1));
    const wrap = body.createDiv('mc-tags mc-logrow');
    wrap.createSpan({ cls: 'mc-logrow-k', text: all.length > 1 ? `Logged ${all.length}×` : 'Logged' });
    let show = all;
    if (all.length > 12) { show = all.slice(0, 11); if (!show.includes(e)) show.push(e); show.sort((a, b) => a.date.localeCompare(b.date)); }
    for (const x of show) {
      const label = fmtShort(x.date, true) + (x.eps ? ` · ${epsLabel(x.eps)}` : '') + (splitInfo(x.info).rest ? ` · ${splitInfo(x.info).rest}` : '');
      if (x === e) { againMark(wrap.createSpan({ cls: 'mc-tag is-current', text: label, attr: { title: 'This entry' } }), x.info); continue; }
      const chip = wrap.createSpan({ cls: 'mc-tag mc-tag-link', text: label, attr: { title: 'Open this entry' } }); againMark(chip, x.info);
      chip.addEventListener('click', () => { this.close(); new DetailsModal(this.app, p, x).open(); });
    }
    if (all.length > show.length) wrap.createSpan({ cls: 'mc-tag-more', text: `+${all.length - show.length} more` });
  }

  editSection(body, e) {
    const p = this.plugin, d = e.d || {}, ed = body.createEl('details', { cls: 'mc-d-edit' });
    if (this.editOpen) ed.open = true;
    ed.addEventListener('toggle', () => { this.editOpen = ed.open; });
    this.dirty = false; for (const ev of ['input', 'change']) ed.addEventListener(ev, () => { this.dirty = true; });
    ed.createEl('summary', { text: 'Edit details' });
    const field = (label, el) => { const r = ed.createDiv({ cls: 'mc-efield' }); r.createEl('label', { text: label }); r.appendChild(el); return el; };
    const title = field('Title', createEl('input', { type: 'text' })); title.value = e.title;
    const type = field('Type', createEl('select')); TYPES.forEach(t => type.createEl('option', { text: typeLabel(t), value: t })); type.value = e.type;
    const date = field('Date', createEl('input', { type: 'date' })); date.value = e.date;
    const platHost = createDiv('mc-ectl'), plat = platformPicker(p, platHost, { current: e.platform, platforms: d.platforms }); field('Platform', platHost);
    const platRow = platHost.parentElement, onType = () => platRow.toggleClass('is-hidden', type.value !== 'Game'); type.addEventListener('change', onType); onType();
    const info = field('Details', createEl('input', { type: 'text' })); info.value = e.info || '';
    const cover = field('Custom Cover URL', createEl('input', { type: 'text' })); cover.value = e.coverUrl || '';
    const bar = ed.createDiv({ cls: 'mc-actions' });
    const del = bar.createEl('button', { text: 'Delete', cls: 'mod-warning' });
    let armed = false;
    del.onclick = async () => {
      if (!armed) { armed = true; del.setText('Click again to confirm'); window.setTimeout(() => { armed = false; del.setText('Delete'); }, 3000); return; }
      await removeWithUndo(p.store, [this.id]); // the card closes itself when its entry disappears
    };
    bar.createDiv({ cls: 'mc-grow' });
    bar.createEl('button', { text: 'Save', cls: 'mod-cta' }).onclick = async () => {
      const patch = { title: title.value, type: type.value, date: date.value, info: info.value, platform: type.value === 'Game' ? plat.get() : '' };
      if (cover.value.trim() !== (e.coverUrl || '')) { patch.coverUrl = cover.value; patch.customCover = !!cover.value.trim(); } // left alone: a cover that arrived meanwhile stays
      if (await updateWithUndo(p.store, this.id, patch, 'Saved.')) { if (!this.closed) { this.sig = ''; this.render(); } }
    };
  }
}

/** Log the same title on another day (a rewatch, a reread, the next episodes). Copies the cover and info. */
class LogAgainModal extends Modal {
  constructor(app, plugin, entry) { super(app); this.plugin = plugin; this.e = plugin.store.get(entry.id) || entry; }
  onOpen() {
    sizeModal(this, this.plugin); this.modalEl.style.width = 'min(560px, 95vw)';
    this.titleEl.setText('Log again');
    const c = this.contentEl, e = this.e, p = this.plugin; c.addClass('mc-modal');
    c.createDiv({ text: `“${e.title}” on another day`, cls: 'mc-status' });
    const field = (label, build) => { const f = c.createDiv({ cls: 'mc-efield' }); f.createEl('label', { text: label }); build(f.createDiv({ cls: 'mc-ectl' })); };
    let d, info, eps, plat = null;
    field('Day', f => { d = f.createEl('input', { type: 'date', attr: { 'aria-label': 'Day' } }); d.value = fmt(new Date()); });
    if (e.type === 'Game') field('Platform', f => { plat = platformPicker(p, f, { current: e.platform || p.store.lastPlatform(e), platforms: e.d && e.d.platforms, src: e.src, pid: e.pid }); });
    if (canPick(e)) episodePicker(p, c, { src: e.src, pid: e.pid, have: p.store.epsElsewhere({ id: '', src: e.src, pid: e.pid }), onChange: x => { eps = x; } });
    field('Details', f => { info = f.createEl('input', { type: 'text', attr: { placeholder: 'Rewatch, vol. 4…', 'aria-label': 'Details' } }); });
    const bar = c.createDiv({ cls: 'mc-actions' });
    bar.createDiv({ cls: 'mc-grow' });
    bar.createEl('button', { text: 'Cancel' }).onclick = () => this.close();
    const ok = bar.createEl('button', { text: 'Log it', cls: 'mod-cta' });
    const go = async () => {
      if (ok.disabled) return;
      if (!DATE_RE.test(d.value)) { new Notice('Pick a valid date.'); return; }
      ok.disabled = true;
      const { note, ...rest } = p.store.get(e.id) || e, n = await p.store.add({ ...rest, date: d.value, info: info.value.trim(), eps, platform: plat ? plat.get() : e.platform });
      if (!n) { ok.disabled = false; return; }
      toast(`Logged “${n.title}” on ${fmtShort(n.date, true)}.`, () => p.store.removeMany([n.id])); this.close();
    };
    ok.onclick = go;
    info.addEventListener('keydown', ev => { if (ev.key === 'Enter') go(); });
    window.setTimeout(() => d.focus(), 30);
  }
  onClose() { this.contentEl.empty(); }
}

/** Change which episodes one entry is for. */
class EpisodesModal extends Modal {
  constructor(app, plugin, id) { super(app); this.plugin = plugin; this.id = id; }
  static show(app, plugin, e) {
    if (!canPick(e)) { new Notice('This entry isn’t matched to a show online, so there is no episode list. Use “Change match…” first.', 7000); return; }
    new EpisodesModal(app, plugin, e.id).open();
  }
  onOpen() {
    const p = this.plugin, e = p.store.get(this.id), c = this.contentEl; if (!e) { this.close(); return; }
    sizeModal(this, p); this.modalEl.style.width = 'min(560px, 95vw)'; c.addClass('mc-modal');
    this.titleEl.setText('Episodes');
    c.createDiv({ cls: 'mc-status', text: `“${e.title}” on ${fmtShort(e.date, true)}` });
    let eps = e.eps;
    episodePicker(p, c, { src: e.src, pid: e.pid, init: e.eps, have: p.store.epsElsewhere(e), onChange: x => { eps = x; } });
    const bar = c.createDiv({ cls: 'mc-actions' });
    bar.createDiv({ cls: 'mc-grow' });
    bar.createEl('button', { text: 'Cancel' }).onclick = () => this.close();
    bar.createEl('button', { text: 'Save', cls: 'mod-cta' }).onclick = async () => {
      if (epsLabel(eps) === epsLabel(e.eps)) { this.close(); return; }
      if (await updateWithUndo(p.store, this.id, { eps }, epsCount(eps) ? `“${e.title}” is now ${epsLabel(eps)}.` : `Cleared the episodes of “${e.title}”.`)) this.close();
    };
  }
  onClose() { this.contentEl.empty(); }
}

/** Pick the right online title. Every day the title is logged on changes with it. */
class MatchModal extends Modal {
  constructor(app, plugin, id) { super(app); this.plugin = plugin; this.id = id; this.tok = 0; }
  onOpen() {
    const p = this.plugin, e = p.store.get(this.id), c = this.contentEl; if (!e) { this.close(); return; }
    sizeModal(this, p); c.addClass('mc-modal');
    this.titleEl.setText('Change match');
    const n = p.store.sameTitle(e).length;
    c.createDiv({ cls: 'mc-status', text: `Pick the right title for “${e.title}”.` + (n > 1 ? ` All ${n} entries of it change together.` : '') });
    const top = c.createDiv({ cls: 'mc-add-top' });
    this.input = top.createEl('input', { type: 'text', cls: 'mc-grow', attr: { placeholder: 'Title (add a year to narrow it)' } });
    this.input.value = e.title;
    this.input.addEventListener('keydown', ev => { if (ev.key === 'Enter') this.search(); });
    this.type = top.createEl('select', { cls: 'dropdown', attr: { 'aria-label': 'Type' } });
    TYPES.filter(t => !NO_INFO.has(t)).forEach(t => this.type.createEl('option', { text: typeLabel(t), value: t }));
    this.type.value = NO_INFO.has(e.type) ? 'Movie' : e.type;
    this.type.onchange = () => this.search();
    top.createEl('button', { text: 'Search', cls: 'mod-cta' }).onclick = () => this.search();
    this.status = c.createDiv({ cls: 'mc-status' });
    this.grid = c.createDiv({ cls: 'mc-results' });
    this.search();
  }
  onClose() { this.tok++; this.contentEl.empty(); }
  async search() {
    const raw = this.input.value.trim(), tok = ++this.tok; if (!raw) return;
    const { q, y } = splitYear(raw), e = this.plugin.store.get(this.id);
    this.grid.empty(); this.status.setText('Searching…');
    const { results, errors } = await searchAll(this.plugin.settings, q, this.type.value, y ? raw : '', y);
    if (tok !== this.tok) return;
    const list = rankResults(results.filter(r => r.src && r.pid), raw, q, y || (e && e.year) || 0);
    this.status.setText(list.length ? `${list.length} result${list.length === 1 ? '' : 's'}. Click the right one.${errors.length ? ' · ' + errors.join(' · ') : ''}` : (errors.join(' · ') || 'No results. Try another spelling.'));
    cardTop(this.grid, list);
    list.forEach(r => {
      const now = e && r.src === e.src && r.pid === e.pid, card = this.grid.createDiv({ cls: 'mc-card' + (now ? ' sel' : ''), attr: { tabindex: '0', role: 'button' } });
      coverEl(card, r);
      card.createDiv({ cls: 'mc-card-title', text: r.title });
      card.createDiv({ cls: 'mc-card-meta', text: [now ? 'Current' : '', metaLine(r)].filter(Boolean).join(' · ') });
      const go = () => { this.close(); this.plugin.rematch(this.id, r); };
      card.onclick = go;
      card.addEventListener('keydown', ev => { if (ev.key === 'Enter' || ev.key === ' ') { ev.preventDefault(); go(); } });
    });
  }
}

class DayPickModal extends Modal {
  constructor(app, cb) { super(app); this.cb = cb; }
  onOpen() {
    applyGlass(this);
    this.titleEl.setText('Move to a day');
    const i = this.contentEl.createEl('input', { type: 'date', cls: 'mc-prompt-input', attr: { 'aria-label': 'Day' } }); i.value = fmt(new Date());
    const go = () => { if (!DATE_RE.test(i.value)) { new Notice('Pick a valid date.'); return; } this.close(); this.cb(i.value); };
    i.addEventListener('keydown', e => { if (e.key === 'Enter') go(); });
    const bar = this.contentEl.createDiv({ cls: 'mc-actions' });
    bar.createDiv({ cls: 'mc-grow' });
    bar.createEl('button', { text: 'Cancel' }).onclick = () => this.close();
    bar.createEl('button', { text: 'Move', cls: 'mod-cta' }).onclick = go;
    window.setTimeout(() => i.focus(), 30);
  }
  onClose() { this.contentEl.empty(); }
}

/** Pick the wide image behind the details card: the ones the source has, a link, or a picture from the vault. */
class StillPicker extends Modal {
  constructor(app, plugin, id) { super(app); this.plugin = plugin; this.id = id; this.tok = 0; }
  get entry() { return this.plugin.store.entries.find(x => x.id === this.id); }
  onOpen() {
    sizeModal(this, this.plugin);
    const e = this.entry; if (!e) { this.close(); return; }
    const c = this.contentEl; c.addClass('mc-modal'); this.titleEl.setText('Change still');
    const url = c.createDiv({ cls: 'mc-add-top' });
    const u = url.createEl('input', { type: 'text', cls: 'mc-grow', attr: { placeholder: 'Paste an image URL…' } });
    const use = () => { if (u.value.trim()) this.pick(u.value.trim()); };
    u.addEventListener('keydown', ev => { if (ev.key === 'Enter') use(); });
    url.createEl('button', { text: 'Use URL' }).onclick = use;
    url.createEl('button', { text: 'From the vault…' }).onclick = () => new VaultImagePicker(this.app, f => this.pick('vault:' + f.path)).open();
    this.status = c.createDiv({ cls: 'mc-status' });
    this.grid = c.createDiv({ cls: 'mc-results is-wide' });
    const foot = c.createDiv({ cls: 'mc-foot' });
    foot.createDiv({ cls: 'mc-grow' });
    if (e.still) foot.createEl('button', { text: 'Use automatic still' }).onclick = async () => { if (await this.plugin.store.update(this.id, { still: '' })) { new Notice('Back to the automatic still.'); this.close(); } };
    foot.createEl('button', { text: 'Cancel' }).onclick = () => this.close();
    this.load();
  }
  onClose() { this.tok++; this.contentEl.empty(); }
  async load() {
    const tok = ++this.tok, s = this.plugin.settings, e = this.entry; if (!e) return;
    this.status.setText('Looking for stills…');
    const items = [], seen = new Set(), errs = [];
    const add = (thumb, full, label) => { if (full && !seen.has(full)) { seen.add(full); items.push({ thumb: thumb || full, full, label }); } };
    if (e.d && e.d.backdropUrl) add(e.d.backdropUrl, e.d.backdropUrl, 'Automatic');
    const jobs = [], kind = e.src === 'tmdb-movie' ? 'movie' : e.src === 'tmdb-tv' ? 'tv' : !e.src ? (e.type === 'Movie' ? 'movie' : e.type === 'TV' || e.type === 'Anime' ? 'tv' : null) : null;
    if (kind && s.tmdbKey) jobs.push((async () => {
      let pid = e.src && e.src.startsWith('tmdb-') ? e.pid : null;
      if (!pid) { const top = (await tmdb(s, e.title, kind))[0]; if (top) pid = top.pid; }
      return pid ? (await tmdbStillList(s, kind, pid)).map(x => ({ ...x, label: 'TMDb' })) : [];
    })());
    if (e.src === 'igdb' && hasIgdb(s)) jobs.push(igdbStillList(s, e.pid).then(l => l.map(x => ({ ...x, label: 'IGDB' }))));
    if (e.src === 'rawg' && s.rawgKey) jobs.push(rawgStillList(s, e.pid).then(l => l.map(x => ({ ...x, label: 'RAWG' }))));
    for (const r of await Promise.allSettled(jobs)) {
      if (r.status === 'rejected') { const msg = (r.reason && r.reason.message) || String(r.reason); if (!errs.includes(msg)) errs.push(msg); continue; }
      r.value.forEach(x => add(x.thumb, x.full, x.label));
    }
    if (tok !== this.tok) return;
    this.grid.empty();
    for (const x of items) {
      const card = this.grid.createDiv({ cls: 'mc-card' });
      const box = card.createDiv({ cls: 'mc-still-thumb' });
      box.createEl('img', { attr: { src: imgUrl(x.thumb), alt: '', loading: 'lazy', referrerpolicy: 'no-referrer' } }).addEventListener('error', () => card.remove());
      card.createDiv({ cls: 'mc-card-meta', text: x.label });
      card.onclick = () => this.pick(x.full);
    }
    const err = errs.length ? ' · ' + errs.join(' · ') : '';
    this.status.setText(items.length ? `${items.length} stills. Click one to use it.${err}` : (errs.join(' · ') || 'No stills found online for this title. Paste a link or choose an image from your vault.'));
  }
  async pick(url) {
    try { await new Promise((res, rej) => { const i = new Image(); i.onload = res; i.onerror = rej; i.src = imgUrl(url); }); } catch (err) { new Notice('Could not load that image.'); return; }
    if (await this.plugin.store.update(this.id, { still: url })) { new Notice('Still updated.'); this.close(); }
  }
}

class DayModal extends Modal {
  constructor(app, plugin, date) { super(app); this.plugin = plugin; this.date = date; }
  onOpen() { sizeModal(this, this.plugin); this.contentEl.addClass('mc-modal'); this.unsub = this.plugin.store.on(() => this.draw()); this.draw(); }
  onClose() { this.unsub && this.unsub(); }
  draw() {
    const c = this.contentEl; c.empty();
    const [y, m, d] = this.date.split('-').map(Number);
    this.titleEl.setText(new Date(y, m - 1, d).toLocaleDateString(undefined, { weekday: 'long', year: 'numeric', month: 'long', day: 'numeric' }));
    const list = this.plugin.store.dayList(this.date);
    c.createEl('button', { text: '+ Add media', cls: 'mod-cta' }).onclick = () => new AddModal(this.app, this.plugin, this.date).open();
    if (!list.length) { c.createDiv({ cls: 'mc-empty', text: 'Nothing logged on this day yet.' }); return; }
    dayRows(this.plugin, c, list);
  }
}

/* ───────────── ```media-calendar``` in a note: what was logged that day ───────────── */

/** The day comes from the block ("2026-12-26" or "today"), or else from the note's file name. It redraws when the calendar changes. */
class DayBlock extends MarkdownRenderChild {
  constructor(el, plugin, src, path) {
    super(el); this.plugin = plugin;
    const name = String(path || '').split('/').pop(), m = /\d{4}-\d{2}-\d{2}/.exec(src) || (/^\s*today\s*$/i.test(src) ? [fmt(new Date())] : /\d{4}-\d{2}-\d{2}/.exec(name));
    this.date = m ? m[0] : '';
  }
  onload() { this.register(this.plugin.store.on(() => this.draw())); this.draw(); }
  draw() {
    const el = this.containerEl, p = this.plugin; el.empty(); el.addClass('mc-block');
    if (!this.date) { el.createDiv({ cls: 'mc-card-meta', text: 'Write a day in this block, such as 2026-12-26 or today. It isn’t needed when the note’s name contains the date like that.' }); return; }
    el.createDiv({ cls: 'mc-block-h', text: fmtDay(this.date) });
    const list = p.store.dayList(this.date);
    if (!list.length) { el.createDiv({ cls: 'mc-card-meta', text: 'Nothing logged on this day.' }); return; }
    dayRows(p, el, list);
  }
}
/** Entries as rows: cover, title, details and note. */
function dayRows(plugin, parent, list) {
  const box = parent.createDiv({ cls: 'mc-daylist' });
  list.forEach(e => {
    const row = box.createDiv({ cls: 'mc-row' });
    coverEl(row, e, 'mc-thumb');
    const t = row.createDiv({ cls: 'mc-grow' });
    t.createDiv({ cls: 'mc-card-title', text: e.title }); t.createDiv({ cls: 'mc-card-meta', text: metaLine(e) }); againMark(t.lastElementChild, e.info);
    if (e.note) t.createDiv({ cls: 'mc-card-meta mc-row-note', text: e.note });
    row.onclick = () => new DetailsModal(plugin.app, plugin, e).open();
    row.addEventListener('contextmenu', ev => entryMenu(plugin, ev, e));
  });
}

/* ───────────── calendar view ───────────── */

class CalView extends ItemView {
  constructor(leaf, plugin) {
    super(leaf); this.plugin = plugin;
    const n = new Date(); this.year = n.getFullYear(); this.month = n.getMonth(); this.selecting = false; this.sel = new Set();
    this.yearOn = false; this.picked = ''; this.dy = null;
  }
  getViewType() { return VIEW_TYPE; }
  getDisplayText() { return 'Media Calendar'; }
  getIcon() { return 'calendar-days'; }
  async onOpen() {
    const c = this.contentEl; c.empty(); c.addClass('mc-root');
    this.headEl = c.createDiv({ cls: 'mc-top' });
    this.bar = c.createDiv({ cls: 'mc-bar' });
    this.found = c.createDiv({ cls: 'mc-found' });
    this.selBar = c.createDiv({ cls: 'mc-selbar is-hidden' });
    this.noneEl = c.createDiv({ cls: 'mc-none is-hidden', attr: { role: 'status' } });
    this.ins = c.createDiv({ cls: 'mc-insights' });
    this.mainEl = c.createDiv({ cls: 'mc-main' }); // scrolls in the month view; the diary and the year scroll inside the calendar
    this.gridEl = this.mainEl.createDiv({ cls: 'mc-cal' });
    this.sizeRow = this.mainEl.createDiv({ cls: 'mc-sizerow' });
    this.otd = this.mainEl.createDiv({ cls: 'mc-otd-wrap' });
    this.buildTop(); this.buildBar(); this.buildSearch();
    this.gridEl.addEventListener('scroll', () => { if (this.diary && !this.dyT) this.dyT = window.requestAnimationFrame(() => { this.dyT = 0; this.diarySync(); }); }, { passive: true });
    this.unsub = this.plugin.store.on(() => this.refresh());
    this.refresh(true);
  }
  async onClose() { window.clearTimeout(this.sbT); window.clearTimeout(this.runT); if (this.pickOff) this.pickOff(); this.openMonths(false); this.dropDiary(); this.unsub && this.unsub(); }
  /** Previous or next: a month, or a year in the year view. */
  go(dm) {
    this.picked = '';
    if (this.yearOn) { this.year += dm; this.refresh(true); return; }
    if (this.diary) { this.diaryGo(dm); return; }
    const d = new Date(this.year, this.month + dm, 1); this.toMonth(d.getFullYear(), d.getMonth());
  }
  toMonth(y, m) { this.picked = ''; this.year = y; this.month = m; this.refresh(true); }
  /** A round button with an icon. */
  iconBtn(parent, icon, label, fn) {
    const b = parent.createEl('button', { cls: 'mc-icon-btn', attr: { 'aria-label': label, title: label } });
    setIcon(b, icon);
    b.onclick = fn;
    return b;
  }
  /** The first row: the title, then search, add, more and settings. */
  buildTop() {
    const h = this.headEl;
    h.createEl('h1', { cls: 'mc-h1', text: 'Calendar' });
    h.createDiv({ cls: 'mc-grow' });
    this.searchBtn = this.iconBtn(h, 'search', 'Search (or just start typing)', () => {
      if (!this.searchPop.hasClass('is-open')) this.openSearch(); else if (this.search.value) this.search.focus(); else this.closeSearch();
    });
    this.searchBtn.addClass('mc-search-btn');
    const acts = h.createDiv({ cls: 'mc-acts' });
    this.addBtn = this.iconBtn(acts, 'plus', 'Add for today', () => new AddModal(this.app, this.plugin, fmt(new Date())).open());
    this.moreBtn = this.iconBtn(acts, 'more-horizontal', 'More', () => this.moreMenu());
    this.iconBtn(acts, 'settings', 'Media Calendar settings', () => this.plugin.openSettings());
  }
  moreMenu() {
    const p = this.plugin, s = p.settings, m = new Menu(), add = (t, icon, fn) => m.addItem(i => i.setTitle(t).setIcon(icon).onClick(fn));
    if (!this.diary && !this.yearOn) {
      if (s.showReview !== false) add(s.reviewOpen !== false ? 'Hide month in review' : 'Show month in review', 'bar-chart-2', async () => { s.reviewOpen = s.reviewOpen === false; await p.save(); this.renderInsights(); });
      add(s.showOnThisDay !== false ? 'Hide on this day' : 'Show on this day', 'history', async () => { s.showOnThisDay = s.showOnThisDay === false; await p.save(); this.renderInsights(); });
      m.addSeparator();
    }
    add('Import from Letterboxd…', 'download', () => new LetterboxdModal(this.app, p).open());
    if (p.lbx.user) add('Refresh from Letterboxd', 'refresh-cw', () => p.lbx.sync(false));
    const r = this.moreBtn.getBoundingClientRect();
    m.showAtPosition({ x: r.left, y: r.bottom + 4 }, this.moreBtn.ownerDocument);
  }
  paintLbx() { if (this.moreBtn) this.moreBtn.toggleClass('is-busy', this.plugin.lbx.busy); }
  /* ── search: a bar that floats at the bottom. It opens from its button, or when you start typing, and goes away when it is emptied ── */
  buildSearch() {
    const c = this.contentEl, doc = c.ownerDocument, pop = (this.searchPop = c.createDiv({ cls: 'mc-searchpop is-hidden' }));
    setIcon(pop.createSpan({ cls: 'mc-sb-ico' }), 'search');
    const inp = (this.search = pop.createEl('input', { type: 'text', cls: 'mc-sb-input', attr: { placeholder: 'Search titles, genres, people, podcasts, platforms', 'aria-label': 'Search the calendar', title: 'Commas combine: nolan, sci-fi', spellcheck: 'false', autocomplete: 'off' } }));
    if (!MOBILE) pop.createEl('kbd', { cls: 'mc-sb-kbd', text: 'esc' });
    else { const x = pop.createEl('button', { cls: 'mc-sb-x', attr: { 'aria-label': 'Clear search' } }); setIcon(x, 'x'); x.onclick = () => this.closeSearch(); }
    inp.addEventListener('input', () => {
      window.clearTimeout(this.runT);
      if (!inp.value) this.closeSearch(); else this.runT = window.setTimeout(() => this.runSearch(), 120);
    });
    inp.addEventListener('keydown', ev => {
      if (ev.isComposing) return;
      if (ev.key === 'Escape') { ev.preventDefault(); ev.stopPropagation(); this.closeSearch(); }
      else if (ev.key === 'Enter') { ev.preventDefault(); this.runSearch(); inp.blur(); }
      else if (ev.key === 'Backspace' && !inp.value) { ev.preventDefault(); this.closeSearch(); }
    });
    inp.addEventListener('blur', () => window.setTimeout(() => { if (!inp.value && doc.activeElement !== inp) this.closeSearch(); }, 150));
    this.registerDomEvent(doc, 'keydown', ev => this.typeToSearch(ev));
    if (Platform.isPhone) { // Obsidian's navigation bar goes away while the keyboard is up, so the bar can sit right on the keyboard
      const win = doc.defaultView || window, kb = on => () => c.toggleClass('is-kb', on);
      for (const n of ['keyboardWillShow', 'keyboardDidShow']) this.registerDomEvent(win, n, kb(true));
      for (const n of ['keyboardWillHide', 'keyboardDidHide']) this.registerDomEvent(win, n, kb(false));
    }
  }
  openSearch(seed) {
    const pop = this.searchPop, inp = this.search;
    window.clearTimeout(this.sbT);
    pop.removeClass('is-hidden', 'is-leaving'); void pop.offsetWidth; // so that it slides in
    pop.addClass('is-open'); this.contentEl.addClass('is-searching');
    if (seed) { inp.value += seed; this.runSearch(); }
    inp.focus(); inp.setSelectionRange(inp.value.length, inp.value.length);
  }
  /** Clears the search and slides the bar away. */
  closeSearch() {
    const pop = this.searchPop, inp = this.search;
    if (!pop.hasClass('is-open')) return;
    window.clearTimeout(this.runT);
    inp.value = '';
    pop.removeClass('is-open'); pop.addClass('is-leaving'); this.contentEl.removeClass('is-searching');
    this.sbT = window.setTimeout(() => { pop.removeClass('is-leaving'); pop.addClass('is-hidden'); }, 200);
    if (inp.ownerDocument.activeElement === inp) inp.blur();
    this.runSearch();
  }
  /** Show what the search box asks for (nothing happens when that is already on screen). */
  runSearch() {
    window.clearTimeout(this.runT);
    const q = this.search.value.trim().toLowerCase();
    if (q === (this.shownQ || '')) return;
    this.shownQ = q; this.searchBtn.toggleClass('is-on', !!q);
    if (this.diary || this.yearOn) this.renderBody(true); else this.renderFound();
  }
  /** Start typing anywhere in the calendar and the search bar opens with what you typed. */
  typeToSearch(ev) {
    if (ev.defaultPrevented || ev.isComposing || ev.ctrlKey || ev.metaKey || ev.altKey) return;
    if (this.app.workspace.getActiveViewOfType(CalView) !== this) return;
    if (this.contentEl.ownerDocument.querySelector('.modal-container, .menu') || this.monPop) return;
    const t = ev.target, inp = this.search;
    if (t && t.closest && t.closest('input, textarea, select, [contenteditable="true"]')) return;
    if (this.searchPop.hasClass('is-open')) {
      if (ev.key === 'Escape') { ev.preventDefault(); this.closeSearch(); return; }
      if (ev.key === 'Backspace') {
        ev.preventDefault(); inp.value = inp.value.slice(0, -1);
        if (inp.value) { this.runSearch(); this.openSearch(); } else this.closeSearch();
        return;
      }
    }
    if (ev.key.length !== 1 || ev.key === ' ') return;
    ev.preventDefault(); this.openSearch(ev.key);
  }
  /** The second row: the month, then which types to show, the views and selecting. The cover size sits under the calendar. */
  buildBar() {
    const b = this.bar, nav = b.createDiv({ cls: 'mc-nav' });
    this.prevBtn = this.iconBtn(nav, 'chevron-left', 'Previous month', () => this.go(-1));
    this.monWrap = nav.createDiv({ cls: 'mc-mon' });
    this.monBtn = this.monWrap.createEl('button', { cls: 'mc-monbtn', attr: { title: 'Choose month', 'aria-haspopup': 'true', 'aria-expanded': 'false' } });
    this.monText = this.monBtn.createSpan(); setIcon(this.monBtn.createSpan({ cls: 'mc-monico' }), 'chevron-down');
    this.monBtn.onclick = () => this.openMonths(!this.monPop);
    this.nextBtn = this.iconBtn(nav, 'chevron-right', 'Next month', () => this.go(1));
    nav.createEl('button', { cls: 'mc-btn', text: 'Today' }).onclick = () => { const n = new Date(); this.toMonth(n.getFullYear(), n.getMonth()); };
    b.createDiv({ cls: 'mc-grow' });
    const w = this.pickWrap = b.createDiv({ cls: 'mc-typepick' });
    this.pickBtn = w.createEl('button', { cls: 'mc-btn', attr: { title: 'Choose which types to show', 'aria-haspopup': 'true', 'aria-expanded': 'false' } });
    this.pickList = w.createDiv({ cls: 'mc-typelist is-hidden' }); this.pickBoxes = new Map();
    TYPES.forEach(t => {
      const l = this.pickList.createEl('label', { cls: 'mc-check' }), box = l.createEl('input', { type: 'checkbox' }); l.createSpan({ text: typeLabel(t) });
      box.onchange = () => this.setHidden(TYPES.filter(x => (x === t ? !box.checked : !this.plugin.shows(x))));
      this.pickBoxes.set(t, box);
    });
    this.allBtn = this.pickList.createEl('button', { cls: 'mc-btn', text: 'Unselect all' });
    this.allBtn.onclick = () => this.setHidden(TYPES.every(t => this.plugin.shows(t)) ? [...TYPES] : []);
    this.pickBtn.onclick = () => this.openPick(this.pickList.hasClass('is-hidden'));
    this.diaryBtn = this.iconBtn(b, 'list', 'Diary view', () => this.setView(this.diary ? 'month' : 'diary'));
    this.yearBtn = this.iconBtn(b, 'calendar-range', 'Year view', () => this.setView(this.yearOn ? 'month' : 'year'));
    this.selBtn = this.iconBtn(b, 'check-square', 'Select entries', () => this.setSelecting(!this.selecting));
    this.selBtn.setAttr('aria-pressed', 'false');
    setIcon(this.sizeRow.createSpan({ cls: 'mc-sizeico' }), 'image');
    const sz = this.sizeRow.createEl('input', { type: 'range', cls: 'mc-size', attr: { min: '24', max: '120', step: '2', title: 'Cover size', 'aria-label': 'Cover size' } });
    sz.value = String(this.plugin.settings.coverWidth);
    sz.oninput = () => { this.plugin.settings.coverWidth = +sz.value; this.refresh(); };
    sz.onchange = () => this.plugin.saveData(this.plugin.settings);
  }
  /* ── which types are shown ── */
  paintPick() {
    const p = this.plugin, on = TYPES.filter(t => p.shows(t));
    this.pickBtn.setText((on.length === TYPES.length ? 'All types' : on.length === 1 ? typeLabel(on[0]) : on.length ? `${on.length} of ${TYPES.length} types` : 'No types') + ' ▾');
    for (const [t, box] of this.pickBoxes) box.checked = p.shows(t);
    this.allBtn.setText(on.length === TYPES.length ? 'Unselect all' : 'Select all');
    this.pickBtn.toggleClass('is-on', on.length < TYPES.length);
    // with every type off the calendar looks empty: say why, so it is never mistaken for lost entries
    const n = p.store.entries.length, x = this.noneEl; x.empty(); x.toggleClass('is-hidden', !!on.length);
    if (on.length) return;
    x.createSpan({ cls: 'mc-grow', text: 'Every type is hidden.' + (n ? ` Your ${n === 1 ? 'entry is' : `${n.toLocaleString()} entries are`} still saved.` : '') });
    x.createEl('button', { cls: 'mc-btn', text: 'Show all types' }).onclick = () => this.setHidden([]);
  }
  setHidden(list) { this.plugin.settings.hiddenTypes = list; this.plugin.save(); this.refresh(true); }
  openPick(on) {
    if (this.pickOff) { this.pickOff(); this.pickOff = null; }
    this.pickList.toggleClass('is-hidden', !on); this.pickBtn.setAttr('aria-expanded', String(on));
    this.pickList.style.right = '';
    if (!on) return;
    const cut = this.contentEl.getBoundingClientRect().left + 6 - this.pickList.getBoundingClientRect().left; // it lines up with the button's right edge; keep it inside the calendar
    if (cut > 0) this.pickList.style.right = `${-cut}px`;
    const doc = this.pickList.ownerDocument, out = ev => { if (ev.type === 'keydown' ? ev.key === 'Escape' : !this.pickWrap.contains(ev.target)) this.openPick(false); };
    doc.addEventListener('pointerdown', out, true); doc.addEventListener('keydown', out, true);
    this.pickOff = () => { doc.removeEventListener('pointerdown', out, true); doc.removeEventListener('keydown', out, true); };
  }
  /* ── select several entries: move, change the type or delete them together ── */
  setSelecting(on) {
    this.selecting = on; this.sel = new Set();
    this.contentEl.toggleClass('is-selecting', on); this.selBtn.toggleClass('is-on', on); this.selBtn.setAttr('aria-pressed', String(on));
    this.contentEl.querySelectorAll('.is-sel').forEach(x => x.classList.remove('is-sel'));
    this.paintSel();
  }
  toggleSel(id) {
    if (this.sel.has(id)) this.sel.delete(id); else this.sel.add(id);
    this.gridEl.querySelectorAll('[data-id]').forEach(x => { if (x.dataset.id === id) x.classList.toggle('is-sel', this.sel.has(id)); });
    this.paintSel();
  }
  paintSel() {
    const b = this.selBar, store = this.plugin.store; b.empty(); b.toggleClass('is-hidden', !this.selecting);
    if (!this.selecting) return;
    for (const id of [...this.sel]) if (!store.get(id)) this.sel.delete(id); // deleted meanwhile, perhaps on another device
    const n = this.sel.size, many = n === 1 ? '1 entry' : `${n} entries`;
    b.createSpan({ cls: 'mc-grow', text: n ? `${many} selected` : 'Click covers to select them' });
    const act = (text, cls, fn) => { const x = b.createEl('button', { text, cls: 'mc-btn ' + cls }); x.disabled = !n; x.onclick = fn; };
    const change = async (patch, text) => {
      const ids = [...this.sel], was = ids.map(id => store.get(id)).filter(Boolean).map(e => [e.id, { ...Object.fromEntries(Object.keys(patch).map(k => [k, e[k]])), order: e.order }]);
      if (await store.patchMany(ids.map(id => [id, patch]))) { toast(text, () => store.patchMany(was)); this.setSelecting(false); }
    };
    act('Move to a day…', '', () => new DayPickModal(this.app, d => change({ date: d }, `Moved ${many} to ${fmtShort(d, true)}.`)).open());
    act('Change type…', '', ev => { const m = new Menu(); TYPES.forEach(t => m.addItem(i => i.setTitle(typeLabel(t)).onClick(() => change({ type: t }, `Changed ${many} to ${typeLabel(t)}.`)))); m.showAtMouseEvent(ev); });
    act('Delete', 'mod-warning', async () => { if (await removeWithUndo(store, [...this.sel])) this.setSelecting(false); });
    b.createEl('button', { cls: 'mc-btn', text: 'Done' }).onclick = () => this.setSelecting(false);
  }
  refresh(anim) { // anim: covers and panels arrive with a short cascade (only for a freshly shown month, never for edits)
    this.anim = !!anim;
    this.paintView(); this.paintPick(); this.paintSel();
    this.renderBody(this.anim); this.renderFound(); this.renderInsights();
    this.anim = false;
  }
  /* ── three views: the month, the diary (one line per entry) and the year ── */
  get diary() { return !!this.plugin.settings.diary && !this.yearOn; }
  async setView(view) {
    const s = this.plugin.settings, diary = view === 'diary', save = !!s.diary !== diary;
    this.yearOn = view === 'year'; this.picked = ''; s.diary = diary;
    if (this.yearOn && this.selecting) this.setSelecting(false); // nothing to select in the year
    this.gridEl.scrollTop = this.mainEl.scrollTop = 0; this.refresh(true);
    if (save) await this.plugin.save();
  }
  paintView() {
    const unit = this.yearOn ? 'year' : 'month', c = this.contentEl;
    c.toggleClass('is-diary', this.diary); c.toggleClass('is-year', this.yearOn);
    for (const [b, w] of [[this.prevBtn, 'Previous'], [this.nextBtn, 'Next']]) { b.setAttr('aria-label', `${w} ${unit}`); b.setAttr('title', `${w} ${unit}`); }
    for (const [b, on, name] of [[this.diaryBtn, this.diary, 'Diary view'], [this.yearBtn, this.yearOn, 'Year view']]) {
      b.toggleClass('is-on', on); b.setAttr('aria-pressed', String(on)); b.setAttr('aria-label', name); b.setAttr('title', on ? 'Back to the month' : name);
    }
    this.selBtn.disabled = this.yearOn;
    this.paintTitle();
  }
  paintTitle() { this.monText.setText(this.yearOn ? String(this.year) : `${MONTHS[this.month]} ${this.year}`); }
  renderBody(jump) {
    if (this.diary) { this.renderDiary(jump); return; }
    this.dropDiary();
    if (this.yearOn) this.renderYear(); else this.renderGrid();
  }
  /** The month picker: a year of months, the ones with something in them stand out. */
  openMonths(on) {
    if (this.monOff) { this.monOff(); this.monOff = null; }
    if (this.monPop) { this.monPop.remove(); this.monPop = null; }
    this.monBtn.setAttr('aria-expanded', String(!!on));
    if (!on) return;
    const pop = (this.monPop = this.monWrap.createDiv({ cls: 'mc-monpop' })), doc = pop.ownerDocument, now = new Date(), key = (y, m) => `${y}-${pad(m + 1)}`, cur = key(now.getFullYear(), now.getMonth());
    const have = new Set(this.plugin.store.entries.filter(e => this.plugin.shows(e.type)).map(e => e.date.slice(0, 7)));
    let year = this.year;
    const pick = (y, m) => { this.openMonths(false); this.yearOn = false; this.toMonth(y, m); };
    const draw = () => {
      pop.empty();
      const h = pop.createDiv({ cls: 'mc-monhead' });
      const arrow = (text, label, d) => { const b = h.createEl('button', { cls: 'mc-monarrow', text, attr: { 'aria-label': label, title: label } }); b.onclick = () => { year += d; draw(); pop.querySelectorAll('.mc-monarrow')[d < 0 ? 0 : 1].focus({ preventScroll: true }); }; };
      arrow('‹', 'Previous year', -1); h.createSpan({ cls: 'mc-monyear', text: String(year) }); arrow('›', 'Next year', 1);
      const g = pop.createDiv({ cls: 'mc-mongrid' });
      MONTHS.forEach((name, m) => {
        const ym = key(year, m), sel = !this.yearOn && year === this.year && m === this.month;
        g.createEl('button', { cls: 'mc-monm' + (have.has(ym) ? ' has-data' : '') + (ym === cur ? ' is-current' : '') + (sel ? ' is-selected' : ''), text: name.slice(0, 3), attr: { 'aria-label': `${name} ${year}` } }).onclick = () => pick(year, m);
      });
      if (this.yearOn || cur !== key(this.year, this.month)) pop.createEl('button', { cls: 'mc-montoday', text: 'Jump to this month' }).onclick = () => pick(now.getFullYear(), now.getMonth());
    };
    draw();
    const over = pop.getBoundingClientRect().right - this.contentEl.getBoundingClientRect().right + 6; // keep it inside the calendar
    if (over > 0) pop.style.left = `${-over}px`;
    const out = ev => {
      if (ev.type !== 'keydown') { if (!this.monWrap.contains(ev.target)) this.openMonths(false); return; }
      if (ev.key === 'Escape') { ev.stopPropagation(); ev.preventDefault(); this.openMonths(false); this.monBtn.focus({ preventScroll: true }); }
    };
    doc.addEventListener('pointerdown', out, true); doc.addEventListener('keydown', out, true);
    this.monOff = () => { doc.removeEventListener('pointerdown', out, true); doc.removeEventListener('keydown', out, true); };
  }
  /** The entries a view shows: the chosen types, narrowed by the search. */
  viewList() {
    const q = this.search.value.trim().toLowerCase();
    return this.plugin.store.entries.filter(e => this.plugin.shows(e.type) && (!q || searchHit(e, q)));
  }
  /* ── the year: twelve small months, the days with something in them stand out ── */
  /** From the year to a month, with the day you chose marked. */
  openDay(y, m, ds) {
    this.yearOn = false; this.year = y; this.month = m; this.picked = ds; this.gridEl.scrollTop = this.mainEl.scrollTop = 0; this.refresh(true);
    const cell = ds && [...this.gridEl.querySelectorAll('.mc-day')].find(x => x.dataset.date === ds);
    if (cell) { cell.addClass('is-fresh'); cell.scrollIntoView({ block: 'nearest' }); }
  }
  renderYear() {
    const g = this.gridEl, y = this.year, mon = !!this.plugin.settings.weekStartsMonday, today = fmt(new Date()), days = new Map();
    let n = 0;
    g.empty();
    for (const e of this.viewList()) if (+e.date.slice(0, 4) === y) { n++; if (days.has(e.date)) days.get(e.date).push(e); else days.set(e.date, [e]); }
    const wrap = g.createDiv({ cls: 'mc-yr' }), q = !!this.search.value.trim();
    wrap.createDiv({ cls: 'mc-yr-n', text: `${n.toLocaleString()} ${q ? (n === 1 ? 'match' : 'matches') : n === 1 ? 'entry' : 'entries'}` });
    const grid = wrap.createDiv({ cls: 'mc-yr-grid' });
    for (let m = 0; m < 12; m++) {
      const dim = new Date(y, m + 1, 0).getDate(), off = (new Date(y, m, 1).getDay() - (mon ? 1 : 0) + 7) % 7;
      const card = grid.createDiv({ cls: 'mc-yr-m' }), name = card.createEl('button', { cls: 'mc-yr-h', text: MONTHS[m], attr: { title: `Open ${MONTHS[m]} ${y}` } }), box = card.createDiv({ cls: 'mc-yr-days' });
      name.onclick = () => this.openDay(y, m, '');
      for (let d = 1; d <= dim; d++) {
        const ds = `${y}-${pad(m + 1)}-${pad(d)}`, list = days.get(ds), cls = 'mc-yr-d' + (ds === today ? ' is-today' : '');
        const cell = list ? box.createEl('button', { cls: cls + ' has-data', text: String(d) }) : box.createDiv({ cls, text: String(d) });
        if (d === 1) cell.style.gridColumnStart = String(off + 1);
        if (!list) continue;
        name.addClass('has-data');
        const names = [...new Set(list.map(e => e.title))], tip = names.slice(0, 4).join(', ') + (names.length > 4 ? ` +${names.length - 4} more` : '');
        cell.setAttr('title', tip); cell.setAttr('aria-label', `${d} ${MONTHS[m]} ${y}: ${tip}`);
        cell.onclick = () => this.openDay(y, m, ds);
      }
    }
  }
  /* ── the diary: every entry on its own line, newest first ── */
  dropDiary() { if (this.dyIO) { this.dyIO.disconnect(); this.dyIO = null; } this.dy = null; }
  setMonth(ym) { const [y, m] = ym.split('-').map(Number); this.year = y; this.month = m - 1; this.paintTitle(); }
  renderDiary(jump) {
    const g = this.gridEl, keep = g.scrollTop, had = jump || !this.dy ? 0 : this.dy.n, q = this.search.value.trim();
    this.dropDiary(); g.empty();
    const list = this.viewList().sort((a, b) => b.date.localeCompare(a.date) || stackSort(a, b)), box = g.createDiv({ cls: 'mc-dy' });
    if (!list.length) { box.createDiv({ cls: 'mc-empty', text: q ? 'Nothing in your calendar matches.' : 'Nothing logged yet.' }); return; }
    const head = box.createDiv({ cls: 'mc-dy-row mc-dy-head' });
    for (const [k, t] of [['m', 'Month'], ['d', 'Day'], ['t', 'Title'], ['y', 'Released'], ['r', 'Rewatch'], ['e', '']]) head.createDiv({ cls: 'mc-dy-' + k, text: t });
    const body = box.createDiv({ cls: 'mc-dy-body' }), end = box.createDiv({ cls: 'mc-dy-end' });
    this.dy = { list, head, body, n: 0 };
    this.diaryMore(Math.max(had, 80));
    this.dyIO = new IntersectionObserver(es => { if (this.dy && es.some(x => x.isIntersecting)) this.diaryMore(this.dy.n + 80); }, { root: g, rootMargin: '1500px 0px' });
    this.dyIO.observe(end);
    if (!jump) g.scrollTop = keep;
    else if (q) { g.scrollTop = 0; this.dyAt = 0; this.setMonth(list[0].date.slice(0, 7)); } else this.diaryJump();
  }
  /** Draw the rows up to number n (a long diary is drawn as you scroll). */
  diaryMore(n) {
    const dy = this.dy, p = this.plugin, to = Math.min(n, dy.list.length);
    for (; dy.n < to; dy.n++) {
      const e = dy.list[dy.n], prev = dy.list[dy.n - 1], [y, m, d] = e.date.split('-'), newM = !prev || prev.date.slice(0, 7) !== e.date.slice(0, 7), { again, rest } = splitInfo(e.info);
      const row = dy.body.createDiv({ cls: 'mc-dy-row' + (newM ? ' is-first' : '') + (this.selecting && this.sel.has(e.id) ? ' is-sel' : ''), attr: { tabindex: '0', 'data-id': e.id } });
      const mo = row.createDiv({ cls: 'mc-dy-m' });
      if (newM) {
        mo.createDiv({ text: MONTHS[+m - 1].slice(0, 3), attr: { title: `${MONTHS[+m - 1]} ${y}` } });
        if (!prev || prev.date.slice(0, 4) !== y) mo.createDiv({ cls: 'mc-dy-yr', text: y }); // only where a year begins in the list
      }
      row.createDiv({ cls: 'mc-dy-d', text: d });
      const t = row.createDiv({ cls: 'mc-dy-t' });
      coverEl(t, e, 'mc-mini');
      const tt = t.createDiv({ cls: 'mc-dy-tt' });
      tt.createDiv({ cls: 'mc-dy-n', text: e.title, attr: { title: e.title } });
      const sub = tt.createDiv({ cls: 'mc-card-meta mc-dy-s', text: [e.type, epsLabel(e.eps), e.platform, rest].filter(Boolean).join(' · ') });
      if (e.year) sub.createSpan({ cls: 'mc-dy-sy', text: ` · ${e.year}` }); // where there is no room for the Released column
      row.createDiv({ cls: 'mc-dy-y', text: String(e.year || '') });
      const r = row.createDiv({ cls: 'mc-dy-r' });
      if (again) { r.setAttr('title', again); r.setAttr('aria-label', again); setIcon(r, 'refresh-cw'); }
      const ed = row.createDiv({ cls: 'mc-dy-e' });
      const btn = (icon, label, cls, fn) => { const b = ed.createEl('button', { cls: 'mc-dy-b ' + cls, attr: { 'aria-label': label, title: label } }); setIcon(b, icon); b.onclick = ev => { ev.stopPropagation(); if (this.selecting) this.toggleSel(e.id); else fn(ev); }; };
      btn('pencil', 'Edit this entry', 'is-pen', () => { const w = new DetailsModal(this.app, p, e); w.editOpen = true; w.open(); window.setTimeout(() => { const f = w.contentEl.querySelector('.mc-d-edit'); if (f) f.scrollIntoView({ block: 'nearest' }); }, 60); });
      btn('more-horizontal', 'More', '', ev => entryMenu(p, ev, e));
      const open = () => { if (this.selecting) this.toggleSel(e.id); else new DetailsModal(this.app, p, e).open(); };
      row.onclick = open;
      row.addEventListener('keydown', ev => { if (ev.target === row && ev.key === 'Enter') { ev.preventDefault(); open(); } });
      row.addEventListener('contextmenu', ev => entryMenu(p, ev, e));
    }
  }
  diaryEdge() { return this.gridEl.getBoundingClientRect().top + this.dy.head.offsetHeight + 1; } // below the headings, which stay in view
  /** Scroll to the chosen month, or the nearest one with something in it (earlier first). */
  diaryJump() {
    const dy = this.dy, g = this.gridEl, want = `${this.year}-${pad(this.month + 1)}`, was = g.scrollTop; if (!dy) return null;
    let i = dy.list.findIndex(e => e.date.slice(0, 7) <= want);
    if (i < 0) { const last = dy.list[dy.list.length - 1].date.slice(0, 7); i = dy.list.findIndex(e => e.date.slice(0, 7) === last); }
    if (i === 0) g.scrollTop = 0;
    else { this.diaryMore(i + 60); g.scrollTop += dy.body.children[i].getBoundingClientRect().top - this.diaryEdge(); }
    this.setMonth(dy.list[i].date.slice(0, 7));
    this.dyAt = g.scrollTop;
    return { row: dy.body.children[i], moved: Math.abs(g.scrollTop - was) > 2 };
  }
  /** Nothing to scroll (the newest or oldest month, or a short list): the month's first row lights up, so a step is never silent. */
  diaryBlink(row) { if (row && row.animate) row.animate([{ backgroundColor: 'color-mix(in srgb, var(--interactive-accent) 32%, transparent)' }, { backgroundColor: 'transparent' }], { duration: 700, easing: 'ease-out' }); }
  /** The month in the toolbar follows what you have scrolled to. */
  diarySync() {
    const dy = this.dy, g = this.gridEl;
    if (!this.diary || !dy || !dy.n || Math.abs(g.scrollTop - this.dyAt) < 3) return;
    this.dyAt = -9;
    const r = dy.body.firstElementChild.getBoundingClientRect(); if (!r.height) return;
    const i = Math.max(0, Math.min(dy.n - 1, Math.floor((this.diaryEdge() - r.top) / r.height + 0.3))), ym = dy.list[i].date.slice(0, 7);
    if (ym !== `${this.year}-${pad(this.month + 1)}`) this.setMonth(ym);
  }
  /** Previous or next month that has something in it. */
  diaryGo(dm) {
    if (!this.dy) return;
    const cur = `${this.year}-${pad(this.month + 1)}`, all = [...new Set(this.dy.list.map(e => e.date.slice(0, 7)))]; // newest first
    const to = dm < 0 ? all.find(m => m < cur) : all.filter(m => m > cur).pop();
    if (to) this.setMonth(to);
    const at = this.diaryJump();
    if (at && !at.moved) this.diaryBlink(at.row);
  }
  renderFound() {
    const q = this.search.value.trim().toLowerCase(); this.found.empty();
    if (!q || this.diary || this.yearOn) { // those views narrow themselves
      this.found.hide(); return; }
    this.found.show();
    const groups = new Map(); // one row per title, however many days it was logged
    for (const e of this.plugin.store.entries) {
      if (!searchHit(e, q)) continue;
      const k = e.type + '|' + norm(e.title), g = groups.get(k);
      if (g) g.push(e); else groups.set(k, [e]);
    }
    const rows = [...groups.values()].map(l => l.sort((a, b) => a.date.localeCompare(b.date)))
      .sort((a, b) => b[b.length - 1].date.localeCompare(a[a.length - 1].date)).slice(0, 24);
    if (!rows.length) { this.found.createDiv({ cls: 'mc-empty', text: 'Nothing in your calendar matches.' }); return; }
    this.found.createDiv({ cls: 'mc-found-h', text: `${rows.length}${rows.length === 24 ? '+' : ''} ${rows.length === 1 ? 'title' : 'titles'} in your calendar, with the days you logged them` });
    for (const list of rows) {
      const latest = list[list.length - 1], days = [...new Set(list.map(e => e.date))];
      const r = this.found.createDiv({ cls: 'mc-hit' });
      coverEl(r, latest, 'mc-mini');
      const t = r.createDiv({ cls: 'mc-hit-text' }), top = t.createDiv({ cls: 'mc-hit-top' });
      top.createSpan({ text: latest.title, cls: 'mc-hit-title' });
      top.createSpan({ cls: 'mc-card-meta', text: [latest.type, latest.year, days.length > 1 ? `${days.length} days` : ''].filter(Boolean).join(' · ') });
      this.dateLine(t, days);
      r.onclick = () => { const [y, m] = latest.date.split('-').map(Number); this.year = y; this.month = m - 1; this.refresh(true); new DetailsModal(this.app, this.plugin, latest).open(); };
      r.addEventListener('contextmenu', ev => entryMenu(this.plugin, ev, latest));
    }
  }
  /** "Nov 29, 30 · Dec 1, 2": days grouped by month (with the year when it isn't this year); each day jumps the calendar there. */
  dateLine(parent, days) {
    const line = parent.createDiv({ cls: 'mc-hit-dates' }), CAP = 14, thisYear = new Date().getFullYear();
    const shown = days.length > CAP ? days.slice(-CAP) : days, segs = [];
    for (const d of shown) {
      const [y, m, dd] = d.split('-').map(Number), last = segs[segs.length - 1];
      if (last && last.y === y && last.m === m) last.d.push(dd); else segs.push({ y, m, d: [dd] });
    }
    const showYear = new Set(segs.map(s => s.y)).size > 1 || segs[0].y !== thisYear;
    if (days.length > shown.length) line.createSpan({ cls: 'mc-hit-sep', text: `${days.length - shown.length} earlier · ` });
    segs.forEach((s, i) => {
      if (i) line.createSpan({ cls: 'mc-hit-sep', text: ' · ' });
      if (showYear && (i === 0 || segs[i - 1].y !== s.y)) line.createSpan({ cls: 'mc-hit-year', text: String(s.y) });
      line.createSpan({ cls: 'mc-hit-month', text: MONTHS[s.m - 1].slice(0, 3) + ' ' });
      s.d.forEach((dd, j) => {
        if (j) line.createSpan({ cls: 'mc-hit-sep', text: ', ' });
        const day = line.createSpan({ cls: 'mc-hit-day', text: String(dd), attr: { title: 'Show this day on the calendar' } });
        day.onclick = ev => { ev.stopPropagation(); this.year = s.y; this.month = s.m - 1; this.refresh(true); };
      });
    });
  }
  /* ── insights: "month in review" above the month on screen, "on this day" (today in earlier years) under the calendar ── */
  renderInsights() {
    const s = this.plugin.settings, box = this.ins; box.empty();
    const month = !this.diary && !this.yearOn, showRev = month && s.showReview !== false && s.reviewOpen !== false, showOtd = month && s.showOnThisDay !== false, otd = this.otd; otd.empty();
    box.toggleClass('is-hidden', !showRev); box.toggleClass('mc-arrive', !!this.anim && showRev);
    otd.toggleClass('is-hidden', !showOtd);
    if (showRev) this.reviewCard(box);
    if (showOtd) this.otdCard(otd);
  }
  panelHead(card, icon, title, sub) {
    const h = card.createDiv({ cls: 'mc-panel-h' });
    setIcon(h.createSpan({ cls: 'mc-panel-ico' }), icon);
    h.createSpan({ cls: 'mc-panel-t', text: title });
    if (sub) h.createSpan({ cls: 'mc-panel-sub', text: sub });
  }
  reviewCard(box) {
    const store = this.plugin.store, pre = `${this.year}-${pad(this.month + 1)}-`, dim = new Date(this.year, this.month + 1, 0).getDate();
    const list = store.entries.filter(e => e.date.startsWith(pre) && this.plugin.shows(e.type));
    const card = box.createDiv({ cls: 'mc-panel mc-review' });
    this.panelHead(card, 'sparkles', `${MONTHS[this.month]} ${this.year} in review`, TYPES.every(t => this.plugin.shows(t)) ? '' : TYPES.filter(t => this.plugin.shows(t)).map(typeLabel).join(', '));
    if (!list.length) { card.createDiv({ cls: 'mc-panel-empty', text: 'Nothing logged this month yet.' }); return; }

    const titles = new Map(); // one row per title, however many days it was logged
    for (const e of list) {
      const k = e.type + '|' + norm(e.title), t = titles.get(k);
      if (t) { t.n++; if (e.date > t.last.date) t.last = e; if (!t.d && e.d) t.d = e.d; } else titles.set(k, { n: 1, last: e, d: e.d });
    }
    const dayTitles = {}; // distinct titles per day (the same title twice on one day is still one)
    list.forEach(e => { (dayTitles[e.date] = dayTitles[e.date] || new Set()).add(e.type + '|' + norm(e.title)); });
    const perDay = {}; Object.entries(dayTitles).forEach(([d, set]) => { perDay[d] = set.size; });
    const [busyDate, busyN] = Object.entries(perDay).sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))[0];
    const REVISIT = new Set(['Movie', 'Game', 'Book']); // a show you keep watching isn't a rewatch, a film you've already seen is
    let revisits = 0;
    for (const t of titles.values()) {
      if (!REVISIT.has(t.last.type)) continue;
      const k = norm(t.last.title);
      if (store.entries.some(x => x.type === t.last.type && x.date < pre + '01' && norm(x.title) === k)) revisits++;
    }

    const stats = card.createDiv({ cls: 'mc-stats' });
    const stat = (v, k, tip) => { const s = stats.createDiv({ cls: 'mc-stat' }); s.createDiv({ cls: 'mc-stat-v', text: v }); s.createDiv({ cls: 'mc-stat-k', text: k }); if (tip) s.setAttr('title', tip); };
    stat(String(titles.size), titles.size === 1 ? 'title' : 'titles', 'Different titles: one logged on several days still counts once');
    stat(`${Object.keys(perDay).length}/${dim}`, 'days with something');
    stat(String(busyN), `on ${fmtShort(busyDate)}`, 'Your busiest day this month');
    if (revisits) stat(String(revisits), revisits === 1 ? 'revisit' : 'revisits', 'Movies, games and books you had already logged on an earlier day');

    const by = {}; for (const t of titles.values()) by[t.last.type] = (by[t.last.type] || 0) + 1; // per distinct title
    const types = Object.entries(by).sort((a, b) => b[1] - a[1]);
    const bar = card.createDiv({ cls: 'mc-typebar' });
    for (const [t, n] of types) bar.createDiv({ cls: 'mc-typeseg', attr: { title: `${n} ${pluralType(t, n)}`, style: `flex:${n};background:hsl(${TYPE_HUE[t] || 0} 55% 52%)` } });
    const shown = TYPES.filter(t => this.plugin.shows(t)), only = shown.length === 1 ? shown[0] : '';
    const legend = card.createDiv({ cls: 'mc-legend' });
    for (const [t, n] of types) {
      const l = legend.createSpan({ cls: 'mc-legend-i' + (only === t ? ' on' : ''), attr: { title: 'Click to show only this type, and again to show all' } });
      l.createSpan({ cls: 'mc-dot', attr: { style: `background:hsl(${TYPE_HUE[t] || 0} 55% 52%)` } });
      l.createSpan({ text: `${n} ${pluralType(t, n)}` });
      l.onclick = () => this.setHidden(only === t ? [] : TYPES.filter(x => x !== t));
    }

    const gc = {}; // genres count once per title
    for (const t of titles.values()) for (const g of (t.d && t.d.genres) || []) gc[g] = (gc[g] || 0) + 1;
    const genres = Object.entries(gc).sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).slice(0, 5);
    if (genres.length) {
      const row = card.createDiv({ cls: 'mc-tags mc-rv-genres' });
      row.createSpan({ cls: 'mc-logrow-k', text: 'Top genres' });
      genres.forEach(([g, n]) => row.createSpan({ cls: 'mc-tag', text: `${g} · ${n}` }));
    }

  }
  otdCard(box) {
    const store = this.plugin.store, now = new Date(), md = `${pad(now.getMonth() + 1)}-${pad(now.getDate())}`, y0 = now.getFullYear();
    const hits = store.entries.filter(e => e.date.slice(5) === md && +e.date.slice(0, 4) < y0 && this.plugin.shows(e.type));
    const card = box.createDiv({ cls: 'mc-panel mc-otd' });
    const h = card.createDiv({ cls: 'mc-otd-h' });
    setIcon(h.createSpan({ cls: 'mc-otd-ico' }), 'history');
    const tt = h.createDiv();
    tt.createDiv({ cls: 'mc-otd-t', text: 'On this day' });
    tt.createDiv({ cls: 'mc-otd-sub', text: now.toLocaleDateString(undefined, { day: 'numeric', month: 'long' }) });
    if (!hits.length) { card.createDiv({ cls: 'mc-panel-empty', text: 'Nothing logged on this date in earlier years.' }); return; }
    const years = new Map();
    hits.sort((a, b) => b.date.localeCompare(a.date) || stackSort(a, b)).forEach(e => { const y = +e.date.slice(0, 4); if (!years.has(y)) years.set(y, []); years.get(y).push(e); });
    for (const [y, items] of years) {
      const row = card.createDiv({ cls: 'mc-otd-row' });
      const lab = row.createDiv({ cls: 'mc-otd-y', attr: { title: 'Show this day on the calendar' } });
      lab.createDiv({ text: String(y) }); lab.createEl('small', { text: y0 - y === 1 ? '1 year ago' : `${y0 - y} years ago` });
      lab.onclick = () => { this.mainEl.scrollTop = 0; this.openDay(y, now.getMonth(), items[0].date); };
      const list = row.createDiv({ cls: 'mc-otd-items' });
      for (const e of items) {
        const it = list.createDiv({ cls: 'mc-otd-item' });
        coverEl(it, e, 'mc-rv-cover');
        const t = it.createDiv({ cls: 'mc-otd-text' });
        t.createDiv({ cls: 'mc-otd-title', text: e.title });
        t.createDiv({ cls: 'mc-card-meta', text: [e.type, epsLabel(e.eps), splitInfo(e.info).rest].filter(Boolean).join(' · ') }); againMark(t.lastElementChild, e.info);
        it.onclick = () => new DetailsModal(this.app, this.plugin, e).open();
        it.addEventListener('contextmenu', ev => entryMenu(this.plugin, ev, e));
      }
    }
  }
  clearDrop() { this.contentEl.querySelectorAll('.mc-drop-before, .mc-drop-after, .mc-day.drop').forEach(x => x.classList.remove('mc-drop-before', 'mc-drop-after', 'drop')); }
  /** Dragging a cover with the mouse or a pen: onto another day copies or moves it (see settings), onto a cover of the same day puts it before or after that one. */
  dragDown(ev, hit, e) {
    if (ev.button !== 0 || ev.pointerType === 'touch' || this.selecting) return;
    ev.preventDefault(); // no text selection and no native picture drag
    const doc = hit.ownerDocument, win = doc.defaultView || window, sx = ev.clientX, sy = ev.clientY, st = { hit, e, on: false, ghost: null, target: null, dx: 0, dy: 0 };
    const move = m => {
      if (!st.on) {
        if (Math.hypot(m.clientX - sx, m.clientY - sy) < 6) return;
        st.on = true;
        const r = hit.getBoundingClientRect(), g = (st.ghost = hit.cloneNode(true));
        g.classList.add('mc-ghost'); g.style.width = r.width + 'px'; g.style.height = r.height + 'px';
        st.dx = sx - r.left; st.dy = sy - r.top;
        doc.body.appendChild(g);
        hit.classList.add('dragging'); this.contentEl.classList.add('is-dragging');
      }
      m.preventDefault();
      this.dragMove(st, m);
    };
    const swallow = c => { c.stopPropagation(); c.preventDefault(); };
    const stop = async drop => {
      doc.removeEventListener('pointermove', move, true); doc.removeEventListener('pointerup', up, true); doc.removeEventListener('pointercancel', cancel, true); doc.removeEventListener('keydown', key, true);
      if (!st.on) return;
      doc.addEventListener('click', swallow, true); // the click that ends a drag must not open the entry
      win.setTimeout(() => doc.removeEventListener('click', swallow, true), 80);
      st.ghost.remove(); hit.classList.remove('dragging'); this.contentEl.classList.remove('is-dragging'); this.clearDrop();
      if (drop && st.target) await this.dragEnd(st);
    };
    const up = () => stop(true), cancel = () => stop(false), key = k => { if (k.key === 'Escape' && st.on) { k.preventDefault(); k.stopPropagation(); stop(false); } };
    doc.addEventListener('pointermove', move, true); doc.addEventListener('pointerup', up, true); doc.addEventListener('pointercancel', cancel, true); doc.addEventListener('keydown', key, true);
  }
  dragMove(st, m) {
    const x = m.clientX, y = m.clientY, box = this.diary ? this.gridEl : this.mainEl, b = box.getBoundingClientRect();
    st.ghost.style.left = Math.round(x - st.dx) + 'px'; st.ghost.style.top = Math.round(y - st.dy) + 'px';
    if (y < b.top + 50) box.scrollTop -= 14; else if (y > b.bottom - 50) box.scrollTop += 14; // near the edge: scroll
    this.clearDrop(); st.target = null;
    const inside = el => { const r = el.getBoundingClientRect(); return x >= r.left && x < r.right && y >= r.top && y < r.bottom; };
    const cell = inside(box) && [...box.querySelectorAll('.mc-day')].find(inside);
    if (!cell) return;
    if (cell.dataset.date !== st.e.date) { st.target = { date: cell.dataset.date }; cell.classList.add('drop'); return; }
    const over = [...cell.querySelectorAll('[data-id]')].filter(c => c.dataset.id !== st.e.id && inside(c)).sort((p, q) => (parseInt(q.style.getPropertyValue('--mc-z'), 10) || 0) - (parseInt(p.style.getPropertyValue('--mc-z'), 10) || 0))[0]; // the frontmost of overlapping covers
    if (!over) return;
    const r = over.getBoundingClientRect(), after = x > r.left + r.width / 2;
    st.target = { id: over.dataset.id, after }; over.classList.add(after ? 'mc-drop-after' : 'mc-drop-before');
  }
  async dragEnd(st) {
    const p = this.plugin, store = p.store, t = st.target, e = store.get(st.e.id);
    if (!e) return;
    if (t.id) { await this.reorderStack(e.date, store.byDate(x => p.shows(x)).get(e.date) || [], e.id, t.id, t.after); return; }
    if (p.settings.dragAction === 'move') await updateWithUndo(store, e.id, { date: t.date }, `Moved “${e.title}” to ${fmtShort(t.date, true)}.`);
    else await copyWithUndo(store, e, t.date);
  }
  async reorderStack(ds, items, srcId, targetId, after) {
    const src = items.find(x => x.id === srcId); if (!src) return;
    const rest = items.filter(x => x.id !== srcId), at = rest.findIndex(x => x.id === targetId); if (at < 0) return;
    rest.splice(at + (after ? 1 : 0), 0, src); // new order of the entries on screen
    const store = this.plugin.store, full = store.dayList(ds), vis = new Set(items.map(x => x.id));
    let k = 0; // with a type filter on, hidden entries keep their slots; only the visible ones are reordered among theirs
    await store.reorder(ds, full.map(x => (vis.has(x.id) ? rest[k++].id : x.id)));
  }
  renderGrid() {
    const g = this.gridEl; g.empty();
    const cw = this.plugin.settings.coverWidth || 44;
    this.contentEl.style.setProperty('--mc-cover-w', cw + 'px');
    const mon = this.plugin.settings.weekStartsMonday, max = Math.max(1, this.plugin.settings.maxCovers | 0);
    const stacked = this.plugin.settings.stackCovers !== false;
    const names = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat']; if (mon) names.push(names.shift());
    const head = g.createDiv({ cls: 'mc-grid mc-head' }); names.forEach(n => head.createDiv({ text: n }));
    const first = new Date(this.year, this.month, 1);
    const off = (first.getDay() - (mon ? 1 : 0) + 7) % 7;
    const dim = new Date(this.year, this.month + 1, 0).getDate();
    const weeks = Math.ceil((off + dim) / 7);
    const grid = g.createDiv({ cls: 'mc-grid mc-body' }); if (this.anim) grid.addClass('mc-arrive'); const tallest = COVER_SHAPES ? Math.max(1.5, ...Object.values(COVER_H)) : 1.5, rowH = stacked ? [tallest, 52] : [tallest * 2, 34]; grid.style.gridTemplateRows = `repeat(${weeks}, minmax(calc(min(${cw}px, 100cqw / 7) * ${rowH[0]} + ${rowH[1]}px), 1fr))`; // covers never get wider than a day, so rows needn't be taller than that
    const map = this.plugin.store.byDate(t => this.plugin.shows(t)), today = fmt(new Date());
    for (let i = 0; i < weeks * 7; i++) {
      const d = new Date(this.year, this.month, 1 - off + i), ds = fmt(d), items = map.get(ds) || [];
      const cell = grid.createDiv({ attr: { 'data-date': ds }, cls: 'mc-day' + (d.getMonth() !== this.month ? ' other' : '') + (ds === today ? ' today' : '') + (ds === this.picked && d.getMonth() === this.month ? ' is-picked' : '') });
      if (this.anim) cell.style.setProperty('--mc-d', String(i));
      const h = cell.createDiv({ cls: 'mc-day-h' });
      h.createSpan({ cls: 'mc-num', text: String(d.getDate()) });
      h.createEl('button', { cls: 'mc-plus clickable-icon', text: '+', attr: { 'aria-label': 'Add media' } }).onclick = ev => { ev.stopPropagation(); new AddModal(this.app, this.plugin, ds).open(); };
      const covers = cell.createDiv({ cls: 'mc-covers' + (stacked ? ' mc-stacked' : '') });
      let shown, hidden;
      if (stacked) { // a deck: the first card is in front, the rest peek out behind it
        shown = items.slice(0, max); hidden = items.length - shown.length;
        covers.style.setProperty('--mc-gaps', String(Math.max(shown.length - 1, 1)));
      } else { const over = items.length > max; shown = over ? items.slice(0, max - 1) : items; hidden = items.length - shown.length; }
      if (stacked) covers.style.setProperty('--mc-tall', Math.max(1, ...shown.map(e => coverH(e.type))).toFixed(4)); // different shapes stand on one line, like books on a shelf
      shown.forEach((e, idx) => {
        const host = stacked ? covers.createDiv({ cls: 'mc-slot' }) : covers; // the slot stays put while its card lifts, so hovering doesn't flicker
        const el = coverEl(host, e), hit = stacked ? host : el;
        if (stacked) { host.style.setProperty('--mc-z', String(shown.length - idx)); host.style.setProperty('--mc-hr', coverH(e.type).toFixed(4)); }
        hit.setAttr('title', `${e.title} (${[e.type, epsLabel(e.eps)].filter(Boolean).join(', ')})`);
        hit.dataset.id = e.id; if (this.sel.has(e.id)) hit.addClass('is-sel');
        hit.onclick = ev => { ev.stopPropagation(); if (this.selecting) { this.toggleSel(e.id); return; } new DetailsModal(this.app, this.plugin, e).open(); };
        hit.addEventListener('contextmenu', ev => entryMenu(this.plugin, ev, e));
        hit.addEventListener('pointerdown', ev => this.dragDown(ev, hit, e));
      });
      if (hidden > 0) covers.createDiv({ cls: 'mc-more', text: `+${hidden}` });
      cell.onclick = () => { if (!this.selecting) new DayModal(this.app, this.plugin, ds).open(); };
    }
  }
}

/* ───────────── Letterboxd ─────────────
 * Two ways in, both reading the diary only (never the watched list, watchlist or ratings):
 *   the ZIP from Letterboxd's settings, for everything so far, and letterboxd.com/<you>/rss/, for the most recent entries.
 * An entry that belongs to a diary entry carries `lbx`: { n: its number in the feed, c: its link code in the ZIP, d and r: the day and rewatch mark
 * Letterboxd last gave }. Comparing with d and r means only a change made on Letterboxd moves an entry; what you change here stays.
 * Nothing is ever sent to Letterboxd, and nothing is removed because it is missing there. */

const LBX_EVERY = 30 * 60 * 1000, LBX_GAP = 15 * 60 * 1000;
const lbxUserName = s => String(s || '').trim().replace(/^.*letterboxd\.com\//i, '').replace(/^@/, '').split(/[/?#\s]/)[0];
const lbxTitle = t => norm(t) || String(t || '').trim().toLowerCase();
/** Is this calendar entry the film f? (TV counts too: a mini-series in the diary can't be told from a film in the ZIP.) */
const lbxSameFilm = (e, f) => (e.type === 'Movie' || e.type === 'TV') && ((!!f.pid && e.src === f.src && e.pid === f.pid) || (lbxTitle(e.title) === lbxTitle(f.title) && (!e.year || !f.year || Math.abs(e.year - f.year) <= 1)));
/** "Rewatch" at the front of the details, keeping whatever else is written there. */
const lbxInfo = (info, again) => [again ? 'Rewatch' : '', ...String(info || '').split(' · ').filter(x => x && x !== 'Rewatch')].filter(Boolean).join(' · ');
const lbxCount = (n, one, many) => `${n.toLocaleString()} ${n === 1 ? one : many || one + 's'}`;

/** A CSV file as rows of text (quoted fields may hold commas and line breaks). */
function parseCsv(text) {
  const rows = []; let row = [], f = '', q = false;
  const end = () => { row.push(f); f = ''; if (row.some(x => x !== '')) rows.push(row); row = []; };
  text = String(text || '').replace(/^\uFEFF/, '');
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (q) { if (ch !== '"') f += ch; else if (text[i + 1] === '"') { f += '"'; i++; } else q = false; }
    else if (ch === '"') q = true;
    else if (ch === ',') { row.push(f); f = ''; }
    else if (ch === '\n' || ch === '\r') { if (ch === '\r' && text[i + 1] === '\n') i++; end(); }
    else f += ch;
  }
  end();
  return rows;
}
/** The files in a zip that `want` accepts, as { name: text }. */
async function unzipText(buf, want) {
  const dv = new DataView(buf.buffer, buf.byteOffset, buf.byteLength), dec = new TextDecoder(), out = {};
  let e = buf.length - 22;
  while (e >= 0 && dv.getUint32(e, true) !== 0x06054b50) e--;
  if (e < 0) throw new Error('That is not a ZIP file.');
  let p = dv.getUint32(e + 16, true);
  for (let i = 0, n = dv.getUint16(e + 10, true); i < n && p + 46 <= buf.length && dv.getUint32(p, true) === 0x02014b50; i++) {
    const method = dv.getUint16(p + 10, true), size = dv.getUint32(p + 20, true), nl = dv.getUint16(p + 28, true), at = dv.getUint32(p + 42, true);
    const name = dec.decode(buf.subarray(p + 46, p + 46 + nl));
    p += 46 + nl + dv.getUint16(p + 30, true) + dv.getUint16(p + 32, true);
    if (!want(name)) continue;
    const start = at + 30 + dv.getUint16(at + 26, true) + dv.getUint16(at + 28, true), raw = buf.subarray(start, start + size);
    if (method !== 0 && method !== 8) throw new Error('This ZIP uses a kind of compression that can’t be read here.');
    if (method === 8 && typeof DecompressionStream === 'undefined') throw new Error('This device can’t open ZIP files. Unpack it and choose diary.csv instead.');
    out[name] = dec.decode(method === 0 ? raw : await new Response(new Blob([raw]).stream().pipeThrough(new DecompressionStream('deflate-raw'))).arrayBuffer());
  }
  return out;
}
/** diary.csv -> { rows: [{ title, year, date, again, code }], noDate }. Only "Watched Date" is used; "Date" is the day it was typed in. */
function readDiary(text) {
  const rows = parseCsv(text), head = (rows.shift() || []).map(h => h.trim().toLowerCase()), col = n => head.indexOf(n);
  const iN = col('name'), iY = col('year'), iW = col('watched date'), iR = col('rewatch'), iU = col('letterboxd uri'), out = [], times = {};
  if (iN < 0 || iW < 0) throw new Error('This is not a Letterboxd diary: it has no “Name” and “Watched Date” columns.');
  let noDate = 0;
  for (const r of rows) {
    const title = (r[iN] || '').trim(), date = (r[iW] || '').trim().slice(0, 10), year = parseInt(r[iY], 10) || null;
    if (!title) continue;
    if (!DATE_RE.test(date)) { noDate++; continue; }
    const k = [title, year, date].join('|'), nth = (times[k] = (times[k] || 0) + 1);
    const code = (String(r[iU] || '').trim().match(/([^/]+)\/?$/) || [])[1] || 'h' + hash(`${k}|${nth}`);
    out.push({ title, year, date, again: iR >= 0 && /^yes$/i.test((r[iR] || '').trim()), code });
  }
  return { rows: out, noDate };
}
/** The public feed -> diary entries, oldest first. Lists, and reviews without a day, are left out. */
function readFeed(xml) {
  const doc = new DOMParser().parseFromString(String(xml || ''), 'text/xml');
  if (doc.getElementsByTagName('parsererror').length || !doc.getElementsByTagName('channel').length) throw new Error('Letterboxd did not send a diary feed.');
  const out = [];
  for (const it of Array.from(doc.getElementsByTagName('item'))) {
    const get = tag => { const n = it.getElementsByTagName(tag)[0]; return n ? (n.textContent || '').trim() : ''; };
    const title = get('letterboxd:filmTitle'), date = get('letterboxd:watchedDate'), num = (get('guid').match(/(\d+)\s*$/) || [])[1]; // the number stays the same when the entry is edited
    if (!title || !num || !DATE_RE.test(date)) continue;
    const movie = get('tmdb:movieId'), tv = get('tmdb:tvId'), img = get('description').match(/<img[^>]+src="(https:[^"]+)"/i);
    out.push({ num, title, date, year: parseInt(get('letterboxd:filmYear'), 10) || null, again: /^yes$/i.test(get('letterboxd:rewatch')), type: !movie && tv ? 'TV' : 'Movie', src: movie ? 'tmdb-movie' : tv ? 'tmdb-tv' : '', pid: movie || tv || '', coverUrl: img ? img[1].replace(/&amp;/g, '&') : '' });
  }
  return out.sort((a, b) => a.date.localeCompare(b.date) || Number(a.num) - Number(b.num));
}
/** An entry not yet tied to a diary entry (key: 'n' for the feed, 'c' for the ZIP) that is this viewing: from the other route, or added by hand. */
function lbxFind(store, f, key, taken) {
  return store.entries.find(e => !taken.has(e.id) && !(e.lbx && e.lbx[key]) && (e.date === f.date || (e.lbx && e.lbx.d === f.date)) && lbxSameFilm(e, f));
}

class LetterboxdFeed {
  constructor(p) { this.p = p; this.busy = false; this.last = 0; }
  get user() { return lbxUserName(this.p.settings.lbxUser); }
  /** At start, every half hour and when you come back to Obsidian; silent unless something changed. */
  auto() {
    if (!this.user || this.p.settings.lbxAuto === false || Date.now() - this.last < LBX_GAP) return;
    this.sync(true).catch(console.error);
  }
  async sync(quiet) {
    const p = this.p, s = p.settings, store = p.store, user = this.user, say = t => { if (!quiet) new Notice(t, 8000); };
    if (!user) return say('Add your Letterboxd username in the settings first (Letterboxd tab).');
    if (this.busy) return say('Already checking Letterboxd…');
    if (!store.file || store.locked) return say('The calendar’s data file isn’t available, so Letterboxd wasn’t checked.');
    if (store.lastText === null && s.dataSeen === store.file) return say('Your calendar file isn’t on this device yet, so Letterboxd wasn’t checked.'); // still syncing: don't start a new one
    this.busy = true; this.last = Date.now(); p.paintLbx();
    try {
      const r = await requestUrl({ url: `https://letterboxd.com/${enc(user)}/rss/`, throw: false });
      if (r.status !== 200) throw new Error(r.status === 404 ? `there is no public diary for “${user}”.` : r.status === 403 || r.status === 429 ? 'Letterboxd is refusing requests right now. Try again later.' : `Letterboxd answered ${r.status}.`);
      const feed = readFeed(r.text), was = s.lbxSeen && s.lbxSeen.user === user && s.lbxSeen.path === store.file ? s.lbxSeen.nums || [] : [], seen = new Set(was);
      const list = [], taken = new Set(), fresh = []; let added = 0, changed = 0;
      for (const f of feed) {
        const id = 'lbx-' + f.num, lbx = { n: f.num, d: f.date, r: f.again };
        let e = store.entries.find(x => x.lbx && x.lbx.n === f.num) || store.get(id);
        if (e) {
          taken.add(e.id);
          const old = e.lbx || {}, patch = {};
          if (old.d === f.date && !!old.r === f.again) continue;
          if (old.d !== f.date) patch.date = f.date;
          if (!!old.r !== f.again) patch.info = lbxInfo(e.info, f.again);
          list.push([e.id, store.patched(e.id, { ...patch, lbx: { ...old, ...lbx } })]); changed++;
          continue;
        }
        if ((e = lbxFind(store, f, 'n', taken))) { // came with the ZIP, or was added by hand: tie them together
          taken.add(e.id);
          const patch = { lbx: { ...(e.lbx || {}), ...lbx } };
          if (f.again) patch.info = lbxInfo(e.info, true);
          if (!e.coverUrl && f.coverUrl) patch.coverUrl = f.coverUrl;
          if (!e.pid && f.pid) { Object.assign(patch, { src: f.src, pid: f.pid, type: f.type, noMatch: undefined }); if (!e.d) fresh.push(e.id); }
          list.push([e.id, store.patched(e.id, patch)]);
          continue;
        }
        if (seen.has(f.num) || store.deleted[id]) continue; // you deleted it here
        list.push([id, normalize({ id, title: f.title, type: f.type, date: f.date, year: f.year, src: f.src, pid: f.pid, coverUrl: f.coverUrl, info: lbxInfo('', f.again), lbx })]);
        taken.add(id); added++; if (f.pid) fresh.push(id);
      }
      if (!(await store.apply(list.filter(x => x[1])))) return;
      const nums = feed.map(f => f.num);
      if (nums.join() !== was.join()) { s.lbxSeen = { user, path: store.file, nums }; await p.save(); }
      if (added || changed) new Notice(`Letterboxd: ${[added ? `${added} added` : '', changed ? `${changed} updated` : ''].filter(Boolean).join(', ')}.`, 6000);
      else say('Letterboxd: nothing new.');
      if (fresh.length && s.fetchInfo !== false && s.tmdbKey) for (const id of fresh) await p.enrich(id, true);
    } catch (e) {
      console.warn('Media Calendar, Letterboxd:', e);
      say('Couldn’t check Letterboxd: ' + e.message);
    } finally { this.busy = false; p.paintLbx(); }
  }
}

/** Import a Letterboxd export: choose the ZIP, films are looked up on TMDb, unclear ones are shown, then the diary goes on the calendar. */
class LetterboxdModal extends Modal {
  constructor(app, plugin) { super(app); this.plugin = plugin; this.tok = 0; }
  onOpen() { sizeModal(this, this.plugin); this.modalEl.style.width = 'min(640px, 95vw)'; this.titleEl.setText('Import from Letterboxd'); this.contentEl.addClass('mc-modal', 'mc-lbx'); this.drawPick(); }
  onClose() { this.tok++; this.contentEl.empty(); }
  foot() { return this.contentEl.createDiv({ cls: 'mc-foot' }); }
  drawPick() {
    const c = this.contentEl; c.empty();
    const ol = c.createEl('ol');
    ol.createEl('li', { text: 'On letterboxd.com, open Settings → Data and choose Export your data.' });
    ol.createEl('li', { text: 'Choose the ZIP it gives you here.' });
    c.createEl('p', { text: 'Only films in your diary are added, on the days you watched them. Your watched list, watchlist, ratings and reviews are left out.' });
    const input = c.createEl('input', { type: 'file', attr: { accept: '.zip,.csv' } }); input.style.display = 'none';
    input.onchange = () => { if (input.files && input.files[0]) this.read(input.files[0]); };
    this.status = c.createDiv({ cls: 'mc-status' });
    const foot = this.foot(); foot.createDiv({ cls: 'mc-grow' });
    foot.createEl('button', { text: 'Cancel' }).onclick = () => this.close();
    foot.createEl('button', { text: 'Choose file…', cls: 'mod-cta' }).onclick = () => input.click();
  }
  async read(file) {
    const tok = this.tok; this.status.setText('Reading…');
    try {
      const buf = new Uint8Array(await file.arrayBuffer()), isZip = buf[0] === 0x50 && buf[1] === 0x4b;
      let diary, profile = '';
      if (isZip) {
        const base = n => n.split('/').pop().toLowerCase(), files = await unzipText(buf, n => /^(diary|profile)\.csv$/.test(base(n)) && !/(^|\/)(deleted|orphaned|likes|lists)\//i.test(n)); // the export repeats diary.csv in those folders
        for (const [n, t] of Object.entries(files)) if (base(n) === 'diary.csv') diary = t; else profile = t;
        if (diary === undefined) throw new Error('There is no diary.csv in this ZIP. Choose the one you exported from Letterboxd.');
      } else diary = new TextDecoder().decode(buf);
      const d = readDiary(diary);
      if (tok !== this.tok) return;
      if (!d.rows.length) throw new Error('This diary has no films with a watched date.');
      this.noDate = d.noDate; this.name = '';
      const pr = parseCsv(profile), iu = (pr[0] || []).findIndex(h => h.trim().toLowerCase() === 'username'); // only the username is read
      if (iu >= 0 && pr[1]) this.name = lbxUserName(pr[1][iu]);
      this.plan(d.rows); this.drawSummary();
    } catch (e) { if (tok === this.tok) this.status.setText((e && e.message) || 'That file could not be read.'); }
  }
  /** Sorts the diary into what is new, what the calendar has, and what was deleted here. */
  plan(rows) {
    const store = this.plugin.store, byCode = new Map(store.entries.filter(e => e.lbx && e.lbx.c).map(e => [e.lbx.c, e])), taken = new Set([...byCode.values()].map(e => e.id));
    this.fresh = []; this.binned = []; this.links = []; this.edits = []; this.have = 0;
    for (const r of rows) {
      let e = byCode.get(r.code);
      if (e) {
        this.have++;
        if (!e.lbx.n && (e.lbx.d !== r.date || !!e.lbx.r !== r.again)) this.edits.push([e.id, r]); // edited on Letterboxd since the last import (the feed knows better when it follows this entry)
      } else if ((e = lbxFind(store, r, 'c', taken))) { taken.add(e.id); this.have++; this.links.push([e.id, r]); }
      else (store.deleted['lbx-' + r.code] ? this.binned : this.fresh).push(r);
    }
  }
  drawSummary() {
    const c = this.contentEl, s = this.plugin.settings, n = this.fresh.length; c.empty();
    c.createEl('p', { text: n ? `${lbxCount(n, 'diary entry', 'diary entries')} to add${this.have ? `; ${this.have.toLocaleString()} already on your calendar` : ''}.` : `Nothing new: ${lbxCount(this.have, 'diary entry is', 'diary entries are')} already on your calendar.` });
    if (this.edits.length) c.createEl('p', { text: `${lbxCount(this.edits.length, 'entry', 'entries')} changed on Letterboxd will be updated.` });
    if (this.noDate) c.createEl('p', { text: `${lbxCount(this.noDate, 'row has', 'rows have')} no watched date and will be left out.` });
    const tick = (text, on, fn) => { const l = c.createEl('label', { cls: 'mc-check' }), b = l.createEl('input', { type: 'checkbox' }); b.checked = on; b.onchange = () => fn(b.checked); l.createSpan({ text }); };
    this.back = false; this.follow = false;
    let go; const paint = () => { const k = n + (this.back ? this.binned.length : 0); go.setText(k ? 'Find films' : 'Done'); };
    if (this.binned.length) tick(`Also bring back ${lbxCount(this.binned.length, 'entry', 'entries')} you deleted here`, false, v => { this.back = v; paint(); });
    if (this.name && !lbxUserName(s.lbxUser)) { this.follow = true; tick(`Keep the calendar up to date from letterboxd.com/${this.name}`, true, v => { this.follow = v; }); }
    if (!s.tmdbKey && n) c.createEl('p', { cls: 'mc-lbx-warn', text: 'There is no TMDb key in the settings, so films are added without covers. You can add a key first, or fetch the info afterwards.' });
    const foot = this.foot(); foot.createDiv({ cls: 'mc-grow' });
    foot.createEl('button', { text: 'Back' }).onclick = () => this.drawPick();
    go = foot.createEl('button', { cls: 'mod-cta' }); paint();
    go.onclick = () => this.match();
  }
  /** Looks each film up once. The same title and year is taken as it is; anything else is shown. */
  async match() {
    const s = this.plugin.settings, store = this.plugin.store, c = this.contentEl, tok = ++this.tok, films = new Map();
    this.rows = this.back ? this.fresh.concat(this.binned) : this.fresh;
    for (const r of this.rows) {
      const k = lbxTitle(r.title) + '|' + (r.year || '');
      if (!films.has(k)) films.set(k, { title: r.title, year: r.year, pick: null, cands: [], state: 'none' });
      r.film = films.get(k);
    }
    this.films = [...films.values()];
    const todo = [];
    for (const f of this.films) { // already on the calendar on another day: the same match
      const e = store.entries.find(x => x.type === 'Movie' && x.pid && x.year === f.year && lbxTitle(x.title) === lbxTitle(f.title));
      if (e) { f.pick = { src: e.src, pid: e.pid, title: e.title, year: e.year, type: e.type, coverUrl: e.customCover ? '' : e.coverUrl, d: e.d }; f.state = 'ok'; } else todo.push(f);
    }
    if (!s.tmdbKey || !todo.length) return this.films.some(f => f.state === 'review') ? this.drawReview() : this.finish();
    c.empty();
    const total = todo.length, label = c.createDiv({ cls: 'mc-status', text: `Looking up films… 0 of ${total.toLocaleString()}` }), bar = c.createDiv({ cls: 'mc-lbx-bar' }).createDiv();
    const foot = this.foot(); foot.createDiv({ cls: 'mc-grow' }); foot.createEl('button', { text: 'Cancel' }).onclick = () => this.close();
    let done = 0, errs = 0, why = '';
    const one = async f => {
      let list = await tmdb(s, f.title, 'movie', f.year || 0);
      if (!list.length && f.year) list = await tmdb(s, f.title, 'movie', 0);
      const near = r => (!f.year || !r.year ? 1 : Math.abs(r.year - f.year));
      list = list.map(r => [r, sim(r.title, f.title) * 100 - Math.min(near(r), 10) * 5]).sort((a, b) => b[1] - a[1]).map(x => x[0]);
      const top = list[0]; if (!top) return;
      f.cands = list.slice(0, 4);
      const same = lbxTitle(top.title) === lbxTitle(f.title);
      f.state = same && (!f.year || top.year === f.year) ? 'ok' : 'review';
      if (f.state === 'ok' || (same && near(top) <= 1)) f.pick = top; // a year apart: picked for you, but shown
    };
    const queue = todo.slice(), worker = async () => {
      while (queue.length && tok === this.tok) {
        const f = queue.shift();
        try { await one(f); } catch (e) { errs++; why = why || e.message; }
        done++; label.setText(`Looking up films… ${done.toLocaleString()} of ${total.toLocaleString()}`); bar.style.width = `${Math.round((done / total) * 100)}%`;
      }
    };
    await Promise.all([worker(), worker(), worker(), worker()]);
    if (tok !== this.tok) return;
    if (errs > total / 2) { new Notice(`Couldn’t look films up: ${why}`, 9000); this.drawSummary(); return; }
    if (this.films.some(f => f.state !== 'ok')) this.drawReview(); else this.finish();
  }
  drawReview() {
    const c = this.contentEl, rev = this.films.filter(f => f.state === 'review'), none = this.films.filter(f => f.state === 'none'), nm = f => (f.year ? `${f.title} (${f.year})` : f.title); c.empty();
    if (rev.length) {
      c.createEl('p', { text: `${lbxCount(rev.length, 'film needs', 'films need')} a quick look. Click the right one. A film with nothing chosen is added without a cover, and you can use Change match on it later.` });
      const list = c.createDiv({ cls: 'mc-lbx-list' });
      for (const f of rev) {
        const row = list.createDiv({ cls: 'mc-lbx-row' }); row.createDiv({ text: nm(f) });
        const opts = row.createDiv({ cls: 'mc-lbx-opts' }), btns = f.cands.map(r => { const b = opts.createEl('button', { text: nm(r) }); b.onclick = () => { f.pick = f.pick === r ? null : r; paint(); }; return [b, r]; });
        const paint = () => btns.forEach(([b, r]) => { b.toggleClass('is-on', f.pick === r); b.setAttr('aria-pressed', String(f.pick === r)); });
        paint();
      }
    }
    if (none.length) { const d = c.createEl('details'); d.createEl('summary', { text: `Not found: ${none.length.toLocaleString()} (added without a cover)` }); d.createEl('p', { text: none.map(nm).join(' · ') }); }
    const foot = this.foot(); foot.createDiv({ cls: 'mc-grow' });
    foot.createEl('button', { text: 'Cancel' }).onclick = () => this.close();
    foot.createEl('button', { text: `Add ${lbxCount(this.rows.length, 'entry', 'entries')}`, cls: 'mod-cta' }).onclick = () => this.finish();
  }
  async finish() {
    if (this.saving) return; this.saving = true;
    const p = this.plugin, store = p.store, s = p.settings, list = [], olds = [], ids = [];
    const old = id => { const e = store.get(id); if (e) olds.push([id, e]); return e; };
    for (const [id, r] of this.links) { const e = old(id); if (e) list.push([id, store.patched(id, { lbx: { d: r.date, r: r.again, ...(e.lbx || {}), c: r.code }, ...(r.again ? { info: lbxInfo(e.info, true) } : {}) })]); }
    for (const [id, r] of this.edits) { const e = old(id); if (e) list.push([id, store.patched(id, { ...(e.lbx.d !== r.date ? { date: r.date } : {}), ...(!!e.lbx.r !== r.again ? { info: lbxInfo(e.info, r.again) } : {}), lbx: { ...e.lbx, d: r.date, r: r.again } })]); }
    for (const r of this.rows || []) {
      const m = r.film.pick || {}, id = 'lbx-' + r.code; if (store.get(id)) continue;
      const n = normalize({ id, title: m.title || r.title, type: 'Movie', date: r.date, year: m.year || r.year, src: m.src, pid: m.pid, coverUrl: m.coverUrl, d: m.d, info: lbxInfo('', r.again), lbx: { c: r.code, d: r.date, r: r.again } });
      if (n) { list.push([id, n]); ids.push(id); }
    }
    if (!(await store.apply(list))) { this.saving = false; return; }
    const text = [ids.length ? `${lbxCount(ids.length, 'diary entry', 'diary entries')} added` : '', this.edits.length ? `${this.edits.length} updated` : ''].filter(Boolean).join(', ');
    if (text) toast(`Letterboxd: ${text}.`, () => store.apply(ids.map(id => [id, null]).concat(olds)), 30000); else new Notice('Letterboxd: nothing new.');
    if (this.follow) { s.lbxUser = this.name; s.lbxAuto = true; await p.save(); p.paintLbx(); }
    this.close();
    if (ids.length && s.tmdbKey && s.fetchInfo !== false) await p.enrichAll(false, new Set(ids)); // before the feed, which looks up what is left
    if (this.follow) await p.lbx.sync(true);
  }
}

/* ───────────── settings + plugin ───────────── */

const SETTING_TABS = [
  ['look', 'Calendar', 'calendar-days'],
  ['online', 'Online info', 'globe'],
  ['letterboxd', 'Letterboxd', 'film'],
  ['windows', 'Windows', 'app-window'],
  ['data', 'Data', 'database'],
];

class SettingsTab extends PluginSettingTab {
  constructor(app, plugin) { super(app, plugin); this.plugin = plugin; this.tab = 'look'; }
  display() {
    const c = this.containerEl; c.empty(); c.addClass('mc-settings');
    this.strip = c.createDiv({ cls: 'mc-set-tabs', attr: { role: 'tablist' } });
    const keys = SETTING_TABS.map(t => t[0]);
    for (const [k, label, icon] of SETTING_TABS) {
      const b = this.strip.createEl('button', { cls: 'mc-set-tab', attr: { role: 'tab' } });
      setIcon(b.createSpan('mc-set-tab-ico'), icon);
      b.createSpan({ text: label });
      b._k = k;
      b.addEventListener('click', () => { this.tab = k; this.paint(); });
      b.addEventListener('keydown', ev => { // arrow keys, Home and End move between the tabs
        let i = keys.indexOf(k);
        if (ev.key === 'ArrowRight' || ev.key === 'ArrowDown') i = (i + 1) % keys.length;
        else if (ev.key === 'ArrowLeft' || ev.key === 'ArrowUp') i = (i + keys.length - 1) % keys.length;
        else if (ev.key === 'Home') i = 0;
        else if (ev.key === 'End') i = keys.length - 1;
        else return;
        ev.preventDefault();
        this.tab = keys[i]; this.paint();
        const nb = Array.from(this.strip.querySelectorAll('.mc-set-tab')).find(x => x._k === this.tab);
        if (nb) nb.focus();
      });
    }
    this.bodyEl = c.createDiv('mc-set-body');
    this.paint();
  }
  paint() {
    this.strip.querySelectorAll('.mc-set-tab').forEach(b => { const on = b._k === this.tab; b.toggleClass('is-active', on); b.setAttr('aria-selected', String(on)); b.setAttr('tabindex', on ? '0' : '-1'); });
    this.bodyEl.empty();
    const draw = { look: this.tabLook, online: this.tabOnline, letterboxd: this.tabLetterboxd, windows: this.tabWindows, data: this.tabData }[this.tab] || this.tabLook;
    try { draw.call(this, this.bodyEl); } catch (err) { // one tab failing never leaves the page dead
      console.error('Media Calendar settings:', err);
      this.bodyEl.empty();
      this.bodyEl.createEl('p', { cls: 'setting-item-description', text: 'This tab could not be drawn (' + ((err && err.message) || err) + '). The other tabs still work.' });
    }
  }
  head(c, name, lead) {
    new Setting(c).setName(name).setHeading();
    if (lead) c.createEl('p', { cls: 'setting-item-description mc-set-lead', text: lead });
  }
  key(c, name, desc, field) {
    const p = this.plugin;
    return new Setting(c).setName(name).setDesc(desc).addText(t => { t.inputEl.type = 'password'; t.setValue(p.settings[field] || '').onChange(async v => { p.settings[field] = v.trim(); await p.save(); this.status && this.status.setDesc(this.sourceLine()); }); });
  }
  sourceLine() {
    const s = this.plugin.settings;
    return [`Movies & TV: ${s.tmdbKey ? '✓ TMDb' : '— add a TMDb key'}`, `Games: ${hasIgdb(s) ? '✓ IGDB' : s.rawgKey ? '✓ RAWG' : '— add IGDB or RAWG'}`, 'Anime & manga: ✓ AniList', 'Books & comics: ✓ Open Library / Google Books', 'Podcasts: ✓ Apple'].join('  ·  ');
  }

  tabLook(c) {
    const p = this.plugin, redraw = () => p.store.emit();
    this.head(c, 'Calendar');
    new Setting(c).setName('Week starts on Monday').addToggle(t => t.setValue(p.settings.weekStartsMonday).onChange(async v => { p.settings.weekStartsMonday = v; await p.save(); redraw(); }));
    new Setting(c).setName('Cover size').setDesc('Width of each cover in the calendar, in pixels (there is also a slider under the calendar).')
      .addSlider(s => s.setLimits(24, 120, 2).setValue(p.settings.coverWidth).setDynamicTooltip().onChange(async v => { p.settings.coverWidth = v; await p.save(); redraw(); }));
    new Setting(c).setName('Shape covers by media type').setDesc('Podcasts are square, games are 3:4, and books, movies and shows are posters. Turn off to give every cover the same poster shape.')
      .addToggle(t => t.setValue(p.settings.coverShapes !== false).onChange(async v => { p.settings.coverShapes = COVER_SHAPES = v; await p.save(); redraw(); }));
    new Setting(c).setName('Covers shown per day').setDesc('Extra entries collapse into a “+N” tile.')
      .addSlider(s => s.setLimits(2, 12, 1).setValue(p.settings.maxCovers).setDynamicTooltip().onChange(async v => { p.settings.maxCovers = v; await p.save(); redraw(); }));
    new Setting(c).setName('Stack covers like a deck').setDesc('Overlap each day’s covers like a deck of cards: hover to lift one, drag a card onto another to reorder. Turn off for a plain grid.')
      .addToggle(t => t.setValue(p.settings.stackCovers !== false).onChange(async v => { p.settings.stackCovers = v; await p.save(); redraw(); }));
    new Setting(c).setName('Dragging a cover to another day').setDesc('What happens when you drag an entry onto a different day. (Dragging onto a card on the same day always reorders.)')
      .addDropdown(d => d.addOption('copy', 'Duplicate it').addOption('move', 'Move it').setValue(p.settings.dragAction === 'move' ? 'move' : 'copy')
        .onChange(async v => { p.settings.dragAction = v === 'move' ? 'move' : 'copy'; await p.save(); }));
    this.head(c, 'Insights', 'The strip above the calendar.');
    new Setting(c).setName('Month in review').setDesc('Distinct titles, days with something, busiest day, revisits, a type breakdown and top genres for the month on screen.')
      .addToggle(t => t.setValue(p.settings.showReview !== false).onChange(async v => { p.settings.showReview = v; await p.save(); redraw(); }));
    new Setting(c).setName('On this day').setDesc('What you logged on today’s date in earlier years, under the calendar. Also in the ⋯ menu.')
      .addToggle(t => t.setValue(p.settings.showOnThisDay !== false).onChange(async v => { p.settings.showOnThisDay = v; await p.save(); redraw(); }));
    new Setting(c).setName('Show month in review when the calendar opens').setDesc('The ⋯ menu in the calendar shows or hides it any time. Starts hidden on phones by default.')
      .addToggle(t => t.setValue(p.settings.reviewOpen !== false).onChange(async v => { p.settings.reviewOpen = v; await p.save(); redraw(); }));
  }

  tabOnline(c) {
    const p = this.plugin;
    this.head(c, 'Sources', 'Search results come from these. Keys are stored in this plugin’s data.json, not in the media file.');
    this.status = new Setting(c).setName('Ready for').setDesc(this.sourceLine());
    this.key(c, 'TMDB API key or read token', 'Movies and TV. Free at themoviedb.org/settings/api.', 'tmdbKey');
    this.key(c, 'IGDB Client ID', 'Games, with portrait covers (preferred). Free: create an app at dev.twitch.tv/console (needs 2FA on your Twitch account).', 'igdbClientId');
    this.key(c, 'IGDB Client Secret', '', 'igdbClientSecret');
    this.key(c, 'RAWG API key (fallback)', 'Only used if IGDB isn’t set. RAWG has landscape images only. Free at rawg.io/apidocs.', 'rawgKey');
    this.key(c, 'Google Books API key (optional)', 'Fixes “rate limited” errors for books and comics. Free: console.cloud.google.com → enable “Books API” → create an API key.', 'googleKey');
    this.head(c, 'Details', 'Overview, genres, cast, director or developer, runtime and a wide still for the details card.');
    new Setting(c).setName('Fetch info when adding').setDesc('After you pick a title, its details are fetched in the background and saved with the entry.')
      .addToggle(t => t.setValue(p.settings.fetchInfo !== false).onChange(async v => { p.settings.fetchInfo = v; await p.save(); }));
    const todo = p.store.entries.filter(e => !e.d && !NO_INFO.has(e.type)).length;
    new Setting(c).setName('Fetch info for existing entries').setDesc(`${todo} ${todo === 1 ? 'entry has' : 'entries have'} no details yet. Titles are matched by name (and year) and each title is looked up once, however many days it is logged. Unmatched ones are remembered, so a second run skips them.`)
      .addButton(b => b.setButtonText('Fetch').setCta().onClick(async () => { await p.enrichAll(false); this.paint(); }));
    new Setting(c).setName('Retry unmatched titles').setDesc('Try again for titles that had no match last time, for example after adding an API key.')
      .addButton(b => b.setButtonText('Retry').onClick(async () => { await p.enrichAll(true); this.paint(); }));
  }

  tabLetterboxd(c) {
    const p = this.plugin;
    this.head(c, 'Import your diary', 'Adds the films in your Letterboxd diary on the days you watched them. The watched list, watchlist, ratings and reviews are left out. Importing again adds only what is new.');
    new Setting(c).setName('Import a Letterboxd export').setDesc('On letterboxd.com, open Settings → Data → Export your data, then choose the ZIP here.')
      .addButton(b => b.setButtonText('Choose file…').setCta().onClick(() => new LetterboxdModal(p.app, p).open()));
    this.head(c, 'Keep it up to date', 'Reads your public Letterboxd feed, which holds your most recent diary entries. New ones are added, and a changed day or rewatch mark follows. Entries you delete here stay deleted, and deleting on Letterboxd removes nothing here.');
    new Setting(c).setName('Letterboxd username').setDesc('Your diary has to be public.')
      .addText(t => t.setPlaceholder('username').setValue(p.settings.lbxUser || '').onChange(async v => { p.settings.lbxUser = lbxUserName(v); await p.save(); p.paintLbx(); }));
    new Setting(c).setName('Refresh automatically').setDesc('When Obsidian starts, when you come back to it, and every half hour.')
      .addToggle(t => t.setValue(p.settings.lbxAuto !== false).onChange(async v => { p.settings.lbxAuto = v; await p.save(); }));
    new Setting(c).setName('Refresh now').setDesc('Also in the calendar’s ⋯ menu, and a command.')
      .addButton(b => b.setButtonText('Refresh').onClick(() => p.lbx.sync(false)));
  }

  tabWindows(c) {
    const p = this.plugin;
    this.head(c, 'Details card');
    new Setting(c).setName('Stills behind titles').setDesc('Show a wide frame from the title at the top of the details card while you are online. Titles without one look plain.')
      .addToggle(t => t.setValue(p.settings.stills !== false).onChange(async v => { p.settings.stills = v; await p.save(); }));
    this.head(c, 'Windows');
    new Setting(c).setName('Frosted windows').setDesc('Off: solid panels in your theme’s colours, with no blur or transparency.')
      .addToggle(t => t.setValue(p.settings.frosted !== false).onChange(async v => { p.settings.frosted = v; await p.save(); p.applyLook(); }));
    new Setting(c).setName('Window blur').setDesc('Blur behind the add and edit windows, in pixels. 0 turns it off. Takes effect the next time a window opens.')
      .addSlider(s => s.setLimits(0, 30, 1).setValue(p.settings.modalBlur).setDynamicTooltip().onChange(async v => { p.settings.modalBlur = v; GLASS_BLUR = v; await p.save(); }));
    new Setting(c).setName('Add window width').setDesc('Width in pixels. You can also drag the window’s bottom-right corner.')
      .addSlider(s => s.setLimits(600, 1400, 20).setValue(p.settings.modalWidth).setDynamicTooltip().onChange(async v => { p.settings.modalWidth = v; await p.save(); }));
  }

  tabData(c) {
    const p = this.plugin;
    this.head(c, 'Data file', 'Your whole calendar is one JSON file in the vault, so it syncs with the vault and stays when you uninstall the plugin. A safety copy (.bak.json) is made once per session. Changes made on another device while the calendar is open are combined with yours.');
    new Setting(c).setName('Data file').setDesc('Vault path of the JSON database. Changing it loads (or creates) that file; the old one is left untouched.')
      .addText(t => { // applied on blur/Enter, not per keystroke, so partial paths never create stray files
        t.setPlaceholder(DEFAULTS.dataPath).setValue(p.settings.dataPath);
        t.inputEl.addEventListener('change', async () => { p.settings.dataPath = t.getValue().trim() || DEFAULTS.dataPath; await p.save(); await p.store.load(); this.paint(); });
      });
    new Setting(c).setName('Reload data from file').setDesc(`${p.store.entries.length} entries loaded from ${p.store.path}. Use this after editing the file by hand.`)
      .addButton(b => b.setButtonText('Reload').onClick(async () => { await p.store.load(true); this.paint(); }));
    this.head(c, 'Support');
    new Setting(c).setName('Buy me a coffee').setDesc('Optional. If this plugin is useful to you, you can buy me a coffee. Nothing is locked behind it.')
      .addButton(b => b.setButtonText('Buy me a coffee').onClick(() => { window.open(SUPPORT_URL, '_blank'); }));
  }
}

module.exports = class MediaCalendarPlugin extends Plugin {
  async onload() {
    APP = this.app;
    this.settings = Object.assign({}, DEFAULTS, await this.loadData());
    if (TYPES.every(t => !this.shows(t))) this.settings.hiddenTypes = []; // never open on an empty-looking calendar
    COVER_SHAPES = this.settings.coverShapes !== false;
    GLASS_BLUR = Number.isFinite(+this.settings.modalBlur) ? +this.settings.modalBlur : DEFAULTS.modalBlur;
    this.store = new Store(this);
    this.lbx = new LetterboxdFeed(this);
    this.registerView(VIEW_TYPE, leaf => new CalView(leaf, this));
    this.addRibbonIcon('calendar-days', 'Open Media Calendar', () => this.openView());
    this.addCommand({ id: 'open', name: 'Open calendar', callback: () => this.openView() });
    this.addCommand({ id: 'quick-add', name: 'Quick add media for today', callback: () => new AddModal(this.app, this, fmt(new Date())).open() });
    this.addCommand({ id: 'reload', name: 'Reload data from file', callback: () => this.store.load(true) });
    this.addCommand({ id: 'fetch-info', name: 'Fetch info for entries that have none', callback: () => this.enrichAll(false) });
    this.addCommand({ id: 'letterboxd-refresh', name: 'Refresh from Letterboxd', callback: () => this.lbx.sync(false) });
    this.addCommand({ id: 'letterboxd-import', name: 'Import a Letterboxd export', callback: () => new LetterboxdModal(this.app, this).open() });
    this.addSettingTab(new SettingsTab(this.app, this));
    for (const ev of ['modify', 'create']) this.registerEvent(this.app.vault.on(ev, f => { if (this.store.file && f.path === this.store.file) this.store.load(); })); // our own saves are recognised and skipped
    try { this.registerMarkdownCodeBlockProcessor('media-calendar', (src, el, ctx) => { ctx.addChild(new DayBlock(el, this, src, ctx.sourcePath)); }); } catch (e) { console.error('Media Calendar: the media-calendar block is not available.', e); }
    this.applyLook();
    this.app.workspace.onLayoutReady(async () => {
      await this.store.load(); this.lbx.auto();
      this.registerInterval(window.setInterval(() => this.lbx.auto(), LBX_EVERY));
      this.registerDomEvent(window, 'focus', () => this.lbx.auto());
    });
  }
  paintLbx() { for (const l of this.app.workspace.getLeavesOfType(VIEW_TYPE)) if (l.view && l.view.paintLbx) l.view.paintLbx(); }
  onunload() { document.body.classList.remove('mc-no-frost'); }
  applyLook() { document.body.classList.toggle('mc-no-frost', this.settings.frosted === false); }
  save() { return this.saveData(this.settings); }
  /** Is this type ticked in the calendar's type list? */
  shows(type) { return !(this.settings.hiddenTypes || []).includes(type); }
  openSettings() { try { this.app.setting.open(); this.app.setting.openTabById(this.manifest.id); } catch (e) { new Notice('Open Settings → Media Calendar'); } }
  async openView() {
    let leaf = this.app.workspace.getLeavesOfType(VIEW_TYPE)[0];
    if (!leaf) { leaf = this.app.workspace.getLeaf('tab'); await leaf.setViewState({ type: VIEW_TYPE, active: true }); }
    this.app.workspace.revealLeaf(leaf);
  }

  /* ── online info ── */
  stillOf(e) { return e.still || (e.d && e.d.backdropUrl) || ''; }
  /** Adds an entry, then fetches its details in the background (the calendar shows it straight away). */
  async addEntry(e) {
    const n = await this.store.add(e);
    if (n && n.src && n.pid && this.settings.fetchInfo !== false) this.enrich(n.id, true);
    return n;
  }
  /** also: other entries of the same title that get the same details. */
  async enrich(id, quiet, also) {
    const e = this.store.entries.find(x => x.id === id); if (!e || !e.src || !e.pid) return false;
    try {
      const d = await fetchDetails(this.settings, e.src, e.pid), list = [];
      if (!d) return false;
      for (const i of [id, ...(also || [])]) {
        const x = this.store.get(i); if (!x || x.src !== e.src || x.pid !== e.pid) continue; // deleted, or matched to something else meanwhile
        const patch = { d: { ...(x.d || {}), ...d } };
        if (!x.coverUrl && d.coverUrl) patch.coverUrl = d.coverUrl;
        if (!x.year && d.year) patch.year = d.year;
        list.push([i, patch]);
      }
      return await this.store.patchMany(list);
    } catch (err) {
      console.warn('Media Calendar: could not fetch info for', e.title, err);
      if (!quiet) new Notice(`Couldn’t fetch info: ${err.message}`);
      return false;
    }
  }
  /** Opening a card looks up what is missing, quietly, for every day the title is logged on. */
  async fillInfo(id) {
    const e = this.store.get(id), s = this.settings, busy = (this.filling = this.filling || new Set());
    if (!e || e.d || e.noMatch || NO_INFO.has(e.type) || s.fetchInfo === false || this.store.locked || (typeof navigator !== 'undefined' && navigator.onLine === false)) return;
    const k = [e.type, norm(e.title), e.year].join('|'); if (busy.has(k)) return;
    busy.add(k);
    try {
      const ids = this.store.sameTitle(e).filter(x => !x.d).map(x => x.id), same = x => x && !x.d && x.type === e.type && x.title === e.title && x.src === e.src && x.pid === e.pid;
      const m = e.src && e.pid ? e : await findMatch(s, e), d = m && (await fetchDetails(s, m.src, m.pid));
      const list = ids.map(i => this.store.get(i)).filter(same).map(x => { // not the ones deleted, renamed or matched meanwhile
        if (!d) return [x.id, { noMatch: true }];
        const cover = (m !== e && m.coverUrl) || d.coverUrl;
        return [x.id, { src: m.src, pid: m.pid, d, noMatch: false, ...(!x.coverUrl && cover ? { coverUrl: cover } : {}), ...(!x.year && d.year ? { year: d.year } : {}) }];
      });
      await this.store.patchMany(list);
    } catch (err) { console.warn('Media Calendar: could not fetch info for', e.title, err); } finally { busy.delete(k); } // tried again the next time it is opened
  }
  /** Matches an entry, and every other day of the same title, to another online title. Covers and stills you chose yourself stay. */
  async rematch(id, r) {
    const e = this.store.get(id); if (!e) return;
    const list = this.store.sameTitle(e), ids = list.map(x => x.id), keys = ['src', 'pid', 'title', 'year', 'type', 'coverUrl', 'd', 'noMatch'];
    const patch = x => ({ src: r.src, pid: r.pid, title: r.title, year: r.year || null, type: r.type, coverUrl: x.customCover ? x.coverUrl : r.coverUrl || '', d: r.seed, noMatch: undefined });
    if (!(await this.store.patchMany(list.map(x => [x.id, patch(x)])))) return;
    toast(`Matched to “${r.title}”${r.year ? ` (${r.year})` : ''}${ids.length > 1 ? ` on ${ids.length} entries` : ''}.`, () => this.store.patchMany(list.map(x => [x.id, Object.fromEntries(keys.map(k => [k, x[k]]))])));
    if (this.settings.fetchInfo !== false) await this.enrich(id, true, ids.filter(x => x !== id));
  }
  /** One title's info, again: uses the source it was picked from, or finds one by name. */
  async refreshInfo(id) {
    const e = this.store.entries.find(x => x.id === id); if (!e) return;
    const note = new Notice('Looking it up…', 0);
    try {
      if (!e.src || !e.pid) {
        if (NO_INFO.has(e.type)) { new Notice('There is no online source for this kind of entry.'); return; }
        const m = await findMatch(this.settings, e);
        if (!m) { new Notice('No online match found for that title.'); return; }
        await this.store.update(id, { src: m.src, pid: m.pid, noMatch: false, ...(!e.coverUrl && m.coverUrl ? { coverUrl: m.coverUrl } : {}) });
      }
      if (await this.enrich(id, false)) new Notice('Info updated.');
    } catch (err) { new Notice('Couldn’t fetch info: ' + err.message); } finally { note.hide(); }
  }
  /** Fills in info for every entry that has none. Each distinct title is looked up once and shared by all the days it is logged on. */
  async enrichAll(force, only) { // only: a Set of entry ids
    if (this.bulk) { new Notice('Already fetching info…'); return; }
    const s = this.settings, groups = new Map();
    for (const e of this.store.entries) {
      if ((only && !only.has(e.id)) || e.d || NO_INFO.has(e.type) || (e.noMatch && !force)) continue;
      const k = e.src && e.pid ? `${e.src}|${e.pid}` : `${e.type}|${norm(e.title)}|${e.year || ''}`;
      if (!groups.has(k)) groups.set(k, []);
      groups.get(k).push(e);
    }
    const queue = [...groups.values()], total = queue.length;
    if (!total) { if (!only) new Notice('Every entry already has its info.'); return; }
    this.bulk = true;
    const note = new Notice(`Fetching info… 0/${total}`, 0);
    let done = 0, ok = 0, miss = 0, failMsg = '';
    const patches = [];
    const flush = async () => { const list = patches.splice(0); if (list.length) await this.store.patchMany(list); };
    const worker = async () => {
      while (queue.length) {
        const grp = queue.shift(), rep = grp[0];
        try {
          let src = rep.src, pid = rep.pid, cover = '';
          if (!src || !pid) {
            const m = await findMatch(s, rep);
            if (!m) { miss++; grp.forEach(e => patches.push([e.id, { noMatch: true }])); continue; }
            src = m.src; pid = m.pid; cover = m.coverUrl || '';
          }
          const d = await fetchDetails(s, src, pid);
          if (!d) { miss++; grp.forEach(e => patches.push([e.id, { noMatch: true }])); continue; }
          ok++;
          grp.forEach(e => {
            const patch = { src, pid, d, noMatch: false };
            if (!e.coverUrl && (cover || d.coverUrl)) patch.coverUrl = cover || d.coverUrl;
            if (!e.year && d.year) patch.year = d.year;
            patches.push([e.id, patch]);
          });
        } catch (err) { failMsg = failMsg || err.message; } finally {
          done++; note.setMessage(`Fetching info… ${done}/${total}`);
          if (patches.length >= 25) await flush();
        }
      }
    };
    try { await Promise.all([worker(), worker()]); await flush(); } finally { this.bulk = false; note.hide(); }
    new Notice(`Info added for ${ok} title${ok === 1 ? '' : 's'}${miss ? ` · ${miss} not found` : ''}${failMsg ? ` · stopped on: ${failMsg}` : ''}`, 9000);
  }
};
/* nosourcemap */
/* nosourcemap */