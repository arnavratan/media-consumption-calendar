'use strict';
const { Plugin, ItemView, Modal, Menu, Notice, PluginSettingTab, Setting, FuzzySuggestModal, Platform, setIcon, requestUrl, normalizePath } = require('obsidian');

const VIEW_TYPE = 'media-calendar-view';
const TYPES = ['Book', 'Movie', 'TV', 'Anime', 'Game', 'Podcast', 'Other']; // add new categories here
const LEGACY_TYPE = { Comic: 'Book', Manga: 'Book' }; // books, comics and manga are one type now; older entries are folded in when the file loads
const TYPE_LABEL = { Book: 'Books & Comics' };
const typeLabel = t => TYPE_LABEL[t] || t;
const DEFAULTS = { dataPath: 'Media/media-cache.json', tmdbKey: '', rawgKey: '', weekStartsMonday: false, maxCovers: 6, coverWidth: 44, modalWidth: 900, modalBlur: 10, stackCovers: true, dragAction: 'copy', googleKey: '', igdbClientId: '', igdbClientSecret: '', fetchInfo: true, stills: true, frosted: true, showReview: true, showOnThisDay: true, reviewOpen: !Platform.isPhone };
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
  };
}

// Entries on one day, in stack order. Entries never reordered (no `order`) keep their insertion order, after any ordered ones.
const stackSort = (a, b) => {
  if (a.order === undefined && b.order === undefined) return 0;
  if (a.order === undefined) return 1;
  if (b.order === undefined) return -1;
  return a.order - b.order;
};

class Store {
  constructor(p) { this.p = p; this.subs = new Set(); this.selfWrite = false; this.backedUp = false; this.reset(); }
  reset() { this.entries = []; this.unparsed = []; this.extra = {}; this.locked = false; }
  on(fn) { this.subs.add(fn); return () => this.subs.delete(fn); }
  emit() { this.subs.forEach(f => { try { f(); } catch (e) { console.error(e); } }); }
  get path() { return normalizePath((this.p.settings.dataPath || '').trim() || DEFAULTS.dataPath); }

  async load() {
    const a = this.p.app.vault.adapter;
    this.reset();
    try {
      if (!(await a.exists(this.path))) {
        await this.save(); // first run: create an empty database
      } else {
        const raw = await a.read(this.path);
        let data;
        try { data = JSON.parse(raw); } catch (e) {
          const bak = this.path.replace(/\.json$/i, '') + `.corrupt-${Date.now()}.json`;
          await a.write(bak, raw);
          this.locked = true;
          new Notice(`Media Calendar: ${this.path} is not valid JSON. A copy was saved to ${bak}. Saving is disabled until the file is fixed; then run "Media Calendar: Reload data".`, 15000);
          this.emit(); return;
        }
        if (Array.isArray(data)) data = { entries: data };
        const { entries, unparsed, ...extra } = data || {};
        this.extra = extra;
        this.unparsed = Array.isArray(unparsed) ? unparsed : [];
        let bad = 0;
        for (const r of (Array.isArray(entries) ? entries : [])) {
          const n = normalize(r);
          if (n) this.entries.push(n); else { this.unparsed.push(r); bad++; }
        }
        if (bad) new Notice(`Media Calendar: ${bad} malformed entr${bad === 1 ? 'y was' : 'ies were'} set aside under "unparsed" in the JSON (nothing was deleted).`, 8000);
      }
    } catch (e) {
      console.error(e); this.locked = true;
      new Notice('Media Calendar: could not read the data file — ' + e.message, 10000);
    }
    this.emit();
  }

  async save() {
    if (this.locked) { new Notice('Media Calendar: saving is disabled because the data file could not be read.'); return false; }
    const a = this.p.app.vault.adapter;
    try {
      const dir = this.path.split('/').slice(0, -1).join('/');
      if (dir && !(await a.exists(dir))) await a.mkdir(dir);
      if (!this.backedUp && await a.exists(this.path)) { // one safety copy per session
        await a.write(this.path.replace(/\.json$/i, '') + '.bak.json', await a.read(this.path));
        this.backedUp = true;
      }
      const out = { ...this.extra, version: 1, entries: this.entries };
      if (this.unparsed.length) out.unparsed = this.unparsed;
      this.selfWrite = true;
      await a.write(this.path, JSON.stringify(out, null, 2));
      window.setTimeout(() => { this.selfWrite = false; }, 800);
      return true;
    } catch (e) {
      this.selfWrite = false; console.error(e);
      new Notice('Media Calendar: could not save — ' + e.message, 10000);
      return false;
    }
  }

  async add(e) {
    const n = normalize({ ...e, id: uid() });
    if (!n) { new Notice('Entry needs a title and a valid date.'); return null; }
    delete n.order; // new and duplicated entries start unordered, so they sit after any manually ordered ones
    this.entries.push(n); this.emit();
    if (!(await this.save())) { this.entries.pop(); this.emit(); return null; }
    return n;
  }
  async update(id, patch) {
    const i = this.entries.findIndex(x => x.id === id); if (i < 0) return false;
    const old = this.entries[i], n = normalize({ ...old, ...patch });
    if (!n) { new Notice('Entry needs a title and a valid date.'); return false; }
    if (n.date !== old.date) delete n.order; // moved to another day: its old position doesn't apply there
    this.entries[i] = n; this.emit();
    if (!(await this.save())) { this.entries[i] = old; this.emit(); return false; }
    return true;
  }
  async remove(id) {
    const i = this.entries.findIndex(x => x.id === id); if (i < 0) return false;
    const [old] = this.entries.splice(i, 1); this.emit();
    if (!(await this.save())) { this.entries.splice(i, 0, old); this.emit(); return false; }
    return true;
  }
  dayList(date) { return this.entries.filter(e => e.date === date).sort(stackSort); }
  async reorder(date, ids) { // ids: every entry of that day, in the new order
    const prev = new Map(this.entries.filter(e => e.date === date).map(e => [e, e.order]));
    ids.forEach((id, i) => { const e = this.entries.find(x => x.id === id); if (e && e.date === date) e.order = i; });
    this.emit();
    if (!(await this.save())) { prev.forEach((o, e) => { if (o === undefined) delete e.order; else e.order = o; }); this.emit(); return false; }
    return true;
  }
  async moveToEnd(id, toFront) { // for the right-click menu (works on touch screens too)
    const e = this.entries.find(x => x.id === id); if (!e) return false;
    const rest = this.dayList(e.date).filter(x => x.id !== id).map(x => x.id);
    return this.reorder(e.date, toFront ? [id, ...rest] : [...rest, id]);
  }
  /** The same title (same type, and same year when both are known) logged on other days. */
  others(e) {
    const k = norm(e.title); if (!k) return [];
    return this.entries.filter(x => x.id !== e.id && x.type === e.type && norm(x.title) === k && (!x.year || !e.year || x.year === e.year)).sort((a, b) => a.date.localeCompare(b.date));
  }
  async patchMany(list) { // [[id, patch], ...] with a single save (used when filling in info for many entries)
    const olds = [];
    for (const [id, patch] of list) {
      const i = this.entries.findIndex(x => x.id === id); if (i < 0) continue;
      const old = this.entries[i], n = normalize({ ...old, ...patch }); if (!n) continue;
      if (n.date !== old.date) delete n.order;
      olds.push([i, old]); this.entries[i] = n;
    }
    if (!olds.length) return true;
    this.emit();
    if (!(await this.save())) { olds.forEach(([i, o]) => { this.entries[i] = o; }); this.emit(); return false; }
    return true;
  }
  byDate(filter) {
    const m = new Map();
    for (const e of this.entries) {
      if (filter && filter !== 'All' && e.type !== filter) continue;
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

async function tmdb(s, q, kind) {
  if (!s.tmdbKey) throw new Error('TMDB key not set (Settings → Media Calendar)');
  const bearer = s.tmdbKey.length > 40;
  const url = `https://api.themoviedb.org/3/search/${kind}?query=${enc(q)}&include_adult=false` + (bearer ? '' : `&api_key=${s.tmdbKey}`);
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

async function searchAll(s, q, filter) {
  const want = t => filter === 'All' || filter === t;
  const jobs = [];
  if (want('Movie')) jobs.push(() => tmdb(s, q, 'movie'));
  if (want('TV')) jobs.push(() => tmdb(s, q, 'tv'));
  if (want('Book')) { // one search covers books, comics and manga
    const asBook = list => list.map(x => ({ ...x, type: 'Book' }));
    jobs.push(() => bookSearch(s, q));
    jobs.push(async () => asBook(await googleBooks(s, q, 'Comic')));
    jobs.push(async () => asBook(await anilist(q, 'MANGA')));
  }
  if (want('Anime')) jobs.push(() => anilist(q, 'ANIME'));
  if (want('Game')) jobs.push(() => gameSearch(s, q));
  if (want('Podcast')) jobs.push(() => podcasts(q));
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

/* ───────────── UI helpers ───────────── */

function coverEl(parent, e, cls) {
  const wrap = parent.createDiv({ cls: 'mc-cover ' + (cls || '') });
  wrap.dataset.type = e.type;
  const ph = () => {
    wrap.empty(); wrap.addClass('mc-nocover');
    wrap.createDiv({ cls: 'mc-ph-title', text: e.title });
    wrap.createDiv({ cls: 'mc-ph-type', text: e.type });
  };
  const src = imgUrl(e.coverUrl);
  if (!src) ph();
  else { const img = wrap.createEl('img', { attr: { src, alt: e.title, loading: 'lazy', referrerpolicy: 'no-referrer', draggable: 'false' } }); img.onerror = ph;
    img.onload = () => { // landscape art (e.g. RAWG): fit it instead of cropping, on a blurred backdrop
      if (img.naturalWidth > img.naturalHeight * 1.1) { wrap.addClass('mc-land'); wrap.style.setProperty('--mc-bg', `url("${src}")`); }
    };
  }
  return wrap;
}
const SAME_PLURAL = new Set(['Manga', 'TV', 'Anime', 'Other']); // read the same in the plural
const pluralType = (t, n) => (n === 1 || SAME_PLURAL.has(t) ? t : t + 's');
const metaLine = e => [e.type, e.year, e.info || e.sub].filter(Boolean).join(' · ');

/* ───────────── modals ───────────── */

let GLASS_BLUR = DEFAULTS.modalBlur; // px; kept in sync with the "Window blur" setting
function applyGlass(modal) { // lets the stylesheet's frosted-glass blur follow the setting
  modal.containerEl.style.setProperty('--mc-glass-blur', GLASS_BLUR + 'px');
}
function sizeModal(modal, plugin) {
  applyGlass(modal);
  modal.modalEl.addClass('mc-modal-el');
  modal.modalEl.style.width = Math.min(plugin.settings.modalWidth, Math.floor(window.innerWidth * 0.95)) + 'px';
}

class AddModal extends Modal {
  constructor(app, plugin, date) { super(app); this.plugin = plugin; this.date = date; this.type = 'All'; this.sel = null; this.tok = 0; }
  onOpen() {
    sizeModal(this, this.plugin);
    const c = this.contentEl; c.addClass('mc-modal'); this.titleEl.setText('Add media');
    const top = c.createDiv({ cls: 'mc-add-top' });
    this.input = top.createEl('input', { type: 'text', cls: 'mc-grow', attr: { placeholder: 'Search a title…' } });
    this.input.addEventListener('keydown', e => { if (e.key === 'Enter') this.search(); });
    top.createEl('button', { text: 'Search', cls: 'mod-cta' }).onclick = () => this.search();
    const d = top.createEl('input', { type: 'date' }); d.value = this.date; d.onchange = () => { this.date = d.value; };
    const row = c.createDiv({ cls: 'mc-chips' });
    [['All', 'All'], ...TYPES.filter(t => t !== 'Other').map(t => [t, typeLabel(t)])].forEach(([t, label]) => {
      const b = row.createEl('button', { text: label, cls: 'mc-chip' + (t === this.type ? ' on' : '') });
      b.onclick = () => { this.type = t; row.querySelectorAll('.mc-chip').forEach(x => x.toggleClass('on', x === b)); if (this.input.value.trim()) this.search(); };
    });
    this.status = c.createDiv({ cls: 'mc-status', text: 'Type a title and press Enter.' });
    this.grid = c.createDiv({ cls: 'mc-results' });
    this.foot = c.createDiv({ cls: 'mc-foot' });
    this.selLabel = this.foot.createDiv({ cls: 'mc-grow mc-sel', text: 'Nothing selected' });
    this.info = this.foot.createEl('input', { type: 'text', attr: { placeholder: 'Details (vol. 3, S02E05, episode, platform…)' } });
    this.addBtn = this.foot.createEl('button', { text: 'Add to calendar', cls: 'mod-cta' });
    this.addBtn.disabled = true; this.addBtn.onclick = () => this.confirm();

    const det = c.createEl('details', { cls: 'mc-manual' });
    det.createEl('summary', { text: "Can't find it? Add manually" });
    const f = det.createDiv({ cls: 'mc-form' });
    const t = f.createEl('input', { type: 'text', attr: { placeholder: 'Title' } });
    const ty = f.createEl('select'); TYPES.forEach(x => ty.createEl('option', { text: typeLabel(x), value: x }));
    const yr = f.createEl('input', { type: 'number', attr: { placeholder: 'Year' } });
    const inf = f.createEl('input', { type: 'text', attr: { placeholder: 'Details' } });
    const cu = f.createEl('input', { type: 'text', cls: 'mc-wide', attr: { placeholder: 'Cover image URL (optional)' } });
    f.createEl('button', { text: 'Add manually' }).onclick = async () => {
      if (!t.value.trim()) return new Notice('Enter a title.');
      if (!DATE_RE.test(this.date)) return new Notice('Pick a valid date.');
      const ok = await this.plugin.store.add({ title: t.value, type: ty.value, date: this.date, year: yr.value, info: inf.value, coverUrl: cu.value });
      if (ok) { new Notice(`Added “${ok.title}” to ${ok.date}`); t.value = yr.value = inf.value = cu.value = ''; }
    };
    window.setTimeout(() => this.input.focus(), 50);
  }
  async search() {
    const q = this.input.value.trim(); if (!q) return;
    const tok = ++this.tok; this.sel = null; this.updateFoot(); this.grid.empty();
    this.status.setText('Searching…');
    const { results, errors } = await searchAll(this.plugin.settings, q, this.type);
    if (tok !== this.tok) return;
    this.grid.empty();
    results.forEach(r => {
      const card = this.grid.createDiv({ cls: 'mc-card' });
      coverEl(card, r);
      card.createDiv({ cls: 'mc-card-title', text: r.title });
      card.createDiv({ cls: 'mc-card-meta', text: metaLine(r) });
      card.onclick = () => { this.grid.querySelectorAll('.mc-card').forEach(x => x.removeClass('sel')); card.addClass('sel'); this.sel = r; this.updateFoot(); };
    });
    const err = errors.length ? ' · ' + errors.join(' · ') : '';
    this.status.setText(results.length ? `${results.length} results${err}` : (errors.join(' · ') || 'No results. Try another spelling or add it manually below.'));
  }
  updateFoot() {
    this.selLabel.setText(this.sel ? `${this.sel.title}${this.sel.year ? ' (' + this.sel.year + ')' : ''}` : 'Nothing selected');
    this.addBtn.disabled = !this.sel;
  }
  async confirm() {
    if (!this.sel) return;
    if (!DATE_RE.test(this.date)) return new Notice('Pick a valid date.');
    const r = this.sel;
    const ok = await this.plugin.addEntry({ title: r.title, type: r.type, date: this.date, coverUrl: r.coverUrl, year: r.year, info: this.info.value.trim() || r.sub || '', src: r.src || '', pid: r.pid || '', d: r.seed });
    if (ok) {
      new Notice(`Added “${r.title}” to ${this.date}`);
      this.sel = null; this.info.value = ''; this.grid.querySelectorAll('.mc-card').forEach(x => x.removeClass('sel')); this.updateFoot();
    }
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
    bar.createEl('button', { text: 'Delete', cls: 'mod-warning' }).onclick = async () => { if (await this.plugin.store.remove(this.e.id)) this.close(); };
  }
}

function entryMenu(plugin, ev, entry) {
  ev.preventDefault(); ev.stopPropagation();
  const app = plugin.app, store = plugin.store, e = store.entries.find(x => x.id === entry.id) || entry, m = new Menu();
  m.addItem(i => i.setTitle('Open details').setIcon('info').onClick(() => new DetailsModal(app, plugin, e).open()));
  m.addItem(i => i.setTitle('Rename').setIcon('pencil').onClick(() => new PromptModal(app, 'Rename', e.title, v => store.update(e.id, { title: v })).open()));
  m.addSeparator();
  m.addItem(i => i.setTitle('Change cover…').setIcon('images').onClick(() => new CoverPicker(app, plugin, e).open()));
  m.addItem(i => i.setTitle('Change still…').setIcon('image').onClick(() => new StillPicker(app, plugin, e.id).open()));
  m.addItem(i => i.setTitle('Set cover URL').setIcon('link').onClick(() => new PromptModal(app, 'Cover image URL', e.coverUrl || '', v => store.update(e.id, { coverUrl: v, customCover: true })).open()));
  if (e.customCover && e.d && e.d.coverUrl) m.addItem(i => i.setTitle('Use automatic cover').setIcon('undo-2').onClick(() => store.update(e.id, { coverUrl: e.d.coverUrl, customCover: false })));
  if (e.still) m.addItem(i => i.setTitle('Use automatic still').setIcon('undo-2').onClick(() => store.update(e.id, { still: '' })));
  m.addItem(i => i.setTitle('Refresh info').setIcon('refresh-cw').onClick(() => plugin.refreshInfo(e.id)));
  m.addSeparator();
  if (store.dayList(e.date).length > 1) {
    m.addItem(i => i.setTitle('Bring to front').setIcon('arrow-up-to-line').onClick(() => store.moveToEnd(e.id, true)));
    m.addItem(i => i.setTitle('Send to back').setIcon('arrow-down-to-line').onClick(() => store.moveToEnd(e.id, false)));
  }
  m.addItem(i => i.setTitle('Log again…').setIcon('rotate-ccw').onClick(() => new LogAgainModal(app, plugin, e).open()));
  m.addItem(i => i.setTitle('Duplicate to today').setIcon('copy').onClick(async () => { if (await store.add({ ...e, date: fmt(new Date()) })) new Notice('Duplicated to today'); }));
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
  sigOf(e) { return [e.title, e.type, e.date, e.year, e.info, e.coverUrl, e.still, e.d ? (e.d.backdropUrl || 1) : 0, this.plugin.store.others(e).map(x => x.id + x.date + x.info).join()].join('|'); }
  onOpen() {
    this.modalEl.addClass('mc-detail');
    this.containerEl.addClass('mc-detail-container');
    applyGlass(this);
    // Info arrives a moment after an entry is added: redraw only when something this card shows has changed (so typing in the edit form is never wiped).
    this.unsub = this.plugin.store.on(() => { const e = this.entry; if (!e) { this.close(); return; } if (this.sigOf(e) !== this.sig) this.render(); });
    this.render();
  }
  onClose() { this.closed = true; if (this.unsub) this.unsub(); this.contentEl.empty(); }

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
    if (e.info) meta.createSpan({ text: e.info });
    const pill = meta.createSpan({ cls: 'mc-pill is-on', attr: { title: 'The day this entry is logged on' } });
    setIcon(pill.createSpan(), 'calendar-days'); pill.createSpan({ text: fmtDay(e.date) });

    const act = body.createDiv('mc-d-actions');
    const again = act.createEl('button', { cls: 'mc-log-btn' });
    setIcon(again.createSpan('mc-log-ico'), 'rotate-ccw');
    again.createSpan({ text: 'Log again…' });
    again.addEventListener('click', () => new LogAgainModal(this.app, p, this.entry || e).open());
    if (e.src && !e.d) act.createSpan({ cls: 'mc-d-note', text: p.settings.fetchInfo === false ? 'Info lookup is off in settings.' : 'Info not fetched yet. Use ⋯ → Refresh info.' });

    if (d.overview) {
      const ov = body.createDiv({ cls: 'mc-d-overview', text: d.overview, attr: { title: 'Click to expand' } });
      ov.addEventListener('click', () => ov.toggleClass('is-open', !ov.hasClass('is-open')));
    }
    if (d.genres && d.genres.length) { const g = body.createDiv('mc-tags'); d.genres.forEach(x => g.createSpan({ cls: 'mc-tag', text: x })); }
    this.loggedRow(body, e);
    const rows = factRows(e);
    if (rows.length || d.url) {
      const f = body.createDiv('mc-facts');
      for (const [k, v] of rows) { f.createDiv({ cls: 'mc-fact-k', text: k }); f.createDiv({ cls: 'mc-fact-v', text: v }); }
      if (d.url) { f.createDiv({ cls: 'mc-fact-k', text: 'Source' }); f.createDiv('mc-fact-v').createEl('a', { text: SRC_NAME[e.src] || 'Open', href: d.url }); }
    }
    this.editSection(body, e);
  }

  /** Every day this title is logged (rewatches, rereads, a show's episodes): click a date to open that entry. */
  loggedRow(body, e) {
    const p = this.plugin, all = [e, ...p.store.others(e)].sort((a, b) => a.date.localeCompare(b.date) || (a === e ? -1 : 1));
    const wrap = body.createDiv('mc-tags mc-logrow');
    wrap.createSpan({ cls: 'mc-logrow-k', text: all.length > 1 ? `Logged ${all.length}×` : 'Logged' });
    let show = all;
    if (all.length > 12) { show = all.slice(0, 11); if (!show.includes(e)) show.push(e); show.sort((a, b) => a.date.localeCompare(b.date)); }
    for (const x of show) {
      const label = fmtShort(x.date, true) + (x.info ? ` · ${x.info}` : '');
      if (x === e) { wrap.createSpan({ cls: 'mc-tag is-current', text: label, attr: { title: 'This entry' } }); continue; }
      const chip = wrap.createSpan({ cls: 'mc-tag mc-tag-link', text: label, attr: { title: 'Open this entry' } });
      chip.addEventListener('click', () => { this.close(); new DetailsModal(this.app, p, x).open(); });
    }
    if (all.length > show.length) wrap.createSpan({ cls: 'mc-tag-more', text: `+${all.length - show.length} more` });
  }

  editSection(body, e) {
    const p = this.plugin, ed = body.createEl('details', { cls: 'mc-d-edit' });
    if (this.editOpen) ed.open = true;
    ed.addEventListener('toggle', () => { this.editOpen = ed.open; });
    ed.createEl('summary', { text: 'Edit details' });
    const field = (label, el) => { const r = ed.createDiv({ cls: 'mc-efield' }); r.createEl('label', { text: label }); r.appendChild(el); return el; };
    const title = field('Title', createEl('input', { type: 'text' })); title.value = e.title;
    const type = field('Type', createEl('select')); TYPES.forEach(t => type.createEl('option', { text: typeLabel(t), value: t })); type.value = e.type;
    const date = field('Date', createEl('input', { type: 'date' })); date.value = e.date;
    const info = field('Details', createEl('input', { type: 'text' })); info.value = e.info || '';
    const cover = field('Custom Cover URL', createEl('input', { type: 'text' })); cover.value = e.coverUrl || '';
    const bar = ed.createDiv({ cls: 'mc-actions' });
    const del = bar.createEl('button', { text: 'Delete', cls: 'mod-warning' });
    let armed = false;
    del.onclick = async () => {
      if (!armed) { armed = true; del.setText('Click again to confirm'); window.setTimeout(() => { armed = false; del.setText('Delete'); }, 3000); return; }
      await p.store.remove(this.id); // the card closes itself when its entry disappears
    };
    bar.createDiv({ cls: 'mc-grow' });
    bar.createEl('button', { text: 'Save', cls: 'mod-cta' }).onclick = async () => {
      const patch = { title: title.value, type: type.value, date: date.value, info: info.value, coverUrl: cover.value };
      if (cover.value.trim() !== (e.coverUrl || '')) patch.customCover = !!cover.value.trim();
      if (await p.store.update(this.id, patch)) { new Notice('Saved'); if (!this.closed) { this.sig = ''; this.render(); } }
    };
  }
}

/** Log the same title on another day (a rewatch, a reread, the next episode). Copies the cover and info. */
class LogAgainModal extends Modal {
  constructor(app, plugin, entry) { super(app); this.plugin = plugin; this.e = entry; }
  onOpen() {
    applyGlass(this);
    this.titleEl.setText('Log again');
    const c = this.contentEl, e = this.e;
    c.createDiv({ text: `“${e.title}”`, cls: 'mc-card-title' });
    const f = c.createDiv({ cls: 'mc-form' });
    const d = f.createEl('input', { type: 'date' }); d.value = fmt(new Date());
    const info = f.createEl('input', { type: 'text', attr: { placeholder: 'Details (S02E06, vol. 4, rewatch…)' } });
    const go = async () => {
      if (!DATE_RE.test(d.value)) return new Notice('Pick a valid date.');
      const n = await this.plugin.store.add({ ...e, date: d.value, info: info.value.trim() });
      if (n) { new Notice(`Logged “${n.title}” on ${n.date}`); this.close(); }
    };
    info.addEventListener('keydown', ev => { if (ev.key === 'Enter') go(); });
    const bar = c.createDiv({ cls: 'mc-actions' });
    bar.createDiv({ cls: 'mc-grow' });
    bar.createEl('button', { text: 'Cancel' }).onclick = () => this.close();
    bar.createEl('button', { text: 'Log it', cls: 'mod-cta' }).onclick = go;
    window.setTimeout(() => d.focus(), 30);
  }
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
  constructor(app, plugin, date, filter) { super(app); this.plugin = plugin; this.date = date; this.filter = filter; }
  onOpen() { sizeModal(this, this.plugin); this.contentEl.addClass('mc-modal'); this.unsub = this.plugin.store.on(() => this.draw()); this.draw(); }
  onClose() { this.unsub && this.unsub(); }
  draw() {
    const c = this.contentEl; c.empty();
    const [y, m, d] = this.date.split('-').map(Number);
    this.titleEl.setText(new Date(y, m - 1, d).toLocaleDateString(undefined, { weekday: 'long', year: 'numeric', month: 'long', day: 'numeric' }));
    const list = this.plugin.store.dayList(this.date);
    c.createEl('button', { text: '+ Add media', cls: 'mod-cta' }).onclick = () => new AddModal(this.app, this.plugin, this.date).open();
    if (!list.length) { c.createDiv({ cls: 'mc-empty', text: 'Nothing logged on this day yet.' }); return; }
    const box = c.createDiv({ cls: 'mc-daylist' });
    list.forEach(e => {
      const row = box.createDiv({ cls: 'mc-row' });
      coverEl(row, e, 'mc-thumb');
      const t = row.createDiv({ cls: 'mc-grow' });
      t.createDiv({ cls: 'mc-card-title', text: e.title }); t.createDiv({ cls: 'mc-card-meta', text: metaLine(e) });
      row.onclick = () => new DetailsModal(this.app, this.plugin, e).open();
      row.addEventListener('contextmenu', ev => entryMenu(this.plugin, ev, e));
    });
  }
}

/* ───────────── calendar view ───────────── */

class CalView extends ItemView {
  constructor(leaf, plugin) {
    super(leaf); this.plugin = plugin;
    const n = new Date(); this.year = n.getFullYear(); this.month = n.getMonth(); this.filter = 'All';
  }
  getViewType() { return VIEW_TYPE; }
  getDisplayText() { return 'Media Calendar'; }
  getIcon() { return 'calendar-days'; }
  async onOpen() {
    const c = this.contentEl; c.empty(); c.addClass('mc-root');
    this.bar = c.createDiv({ cls: 'mc-bar' });
    this.found = c.createDiv({ cls: 'mc-found' });
    this.ins = c.createDiv({ cls: 'mc-insights' });
    this.gridEl = c.createDiv({ cls: 'mc-cal' });
    this.buildBar();
    this.unsub = this.plugin.store.on(() => this.refresh());
    this.refresh(true);
  }
  async onClose() { this.unsub && this.unsub(); }
  go(dm) { const d = new Date(this.year, this.month + dm, 1); this.year = d.getFullYear(); this.month = d.getMonth(); this.refresh(true); }
  buildBar() {
    const b = this.bar;
    const nav = b.createDiv({ cls: 'mc-nav' });
    nav.createEl('button', { text: '‹', attr: { 'aria-label': 'Previous month' } }).onclick = () => this.go(-1);
    nav.createEl('button', { text: 'Today' }).onclick = () => { const n = new Date(); this.year = n.getFullYear(); this.month = n.getMonth(); this.refresh(true); };
    nav.createEl('button', { text: '›', attr: { 'aria-label': 'Next month' } }).onclick = () => this.go(1);
    this.monthSel = nav.createEl('select'); MONTHS.forEach((m, i) => this.monthSel.createEl('option', { text: m, value: String(i) }));
    this.monthSel.onchange = () => { this.month = +this.monthSel.value; this.refresh(true); };
    this.yearIn = nav.createEl('input', { type: 'number', cls: 'mc-year' });
    this.yearIn.onchange = () => { const y = parseInt(this.yearIn.value); if (y > 1800 && y < 3000) { this.year = y; this.refresh(true); } };
    this.summary = b.createDiv({ cls: 'mc-summary mc-grow' });
    this.search = b.createEl('input', { type: 'search', cls: 'mc-find', attr: { placeholder: 'Search logged…' } });
    this.search.oninput = () => this.renderFound();
    const sz = b.createEl('input', { type: 'range', cls: 'mc-size', attr: { min: '24', max: '120', step: '2', title: 'Cover size' } });
    sz.value = String(this.plugin.settings.coverWidth);
    sz.oninput = () => { this.plugin.settings.coverWidth = +sz.value; this.refresh(); };
    sz.onchange = () => this.plugin.saveData(this.plugin.settings);
    const fs = this.filterSel = b.createEl('select', { cls: 'mc-filter' }); ['All', ...TYPES].forEach(t => fs.createEl('option', { text: t === 'All' ? 'All types' : typeLabel(t), value: t }));
    fs.onchange = () => { this.filter = fs.value; this.refresh(true); };
    const qa = b.createEl('button', { cls: 'mod-cta mc-quick', attr: { 'aria-label': 'Quick add' } });
    setIcon(qa.createSpan('mc-quick-ico'), 'plus'); qa.createSpan({ cls: 'mc-quick-t', text: 'Quick add' });
    qa.onclick = () => new AddModal(this.app, this.plugin, fmt(new Date())).open();
    this.insBtn = b.createEl('button', { cls: 'mc-icon-btn', attr: { 'aria-label': 'Show or hide the month in review', title: 'Show or hide the month in review' } });
    setIcon(this.insBtn, 'bar-chart-2');
    this.insBtn.onclick = async () => { const s = this.plugin.settings; s.reviewOpen = s.reviewOpen === false; await this.plugin.save(); this.renderInsights(); };
    const gear = b.createEl('button', { cls: 'mc-icon-btn', attr: { 'aria-label': 'Media Calendar settings', title: 'Settings' } });
    setIcon(gear, 'settings');
    gear.onclick = () => this.plugin.openSettings();
  }
  refresh(anim) { // anim: covers and panels arrive with a short cascade (only for a freshly shown month, never for edits)
    this.anim = !!anim;
    this.monthSel.value = String(this.month); this.yearIn.value = this.year;
    this.renderGrid(); this.renderSummary(); this.renderFound(); this.renderInsights();
    this.anim = false;
  }
  renderSummary() {
    const pre = `${this.year}-${pad(this.month + 1)}-`;
    const list = this.plugin.store.entries.filter(e => e.date.startsWith(pre) && (this.filter === 'All' || e.type === this.filter));
    const by = {}; list.forEach(e => { by[e.type] = (by[e.type] || 0) + 1; });
    const parts = Object.entries(by).map(([k, v]) => `${v} ${pluralType(k, v)}`).join(' · ');
    this.summary.setText(`${MONTHS[this.month]}: ${list.length} item${list.length === 1 ? '' : 's'}${parts ? ' — ' + parts : ''}`);
  }
  renderFound() {
    const q = this.search.value.trim().toLowerCase(); this.found.empty();
    if (!q) { this.found.hide(); return; }
    this.found.show();
    const groups = new Map(); // one row per title, however many days it was logged
    for (const e of this.plugin.store.entries) {
      if (!(e.title.toLowerCase().includes(q) || (e.info || '').toLowerCase().includes(q))) continue;
      const k = e.type + '|' + norm(e.title), g = groups.get(k);
      if (g) g.push(e); else groups.set(k, [e]);
    }
    const rows = [...groups.values()].map(l => l.sort((a, b) => a.date.localeCompare(b.date)))
      .sort((a, b) => b[b.length - 1].date.localeCompare(a[a.length - 1].date)).slice(0, 24);
    if (!rows.length) { this.found.createDiv({ cls: 'mc-empty', text: 'No logged entries match.' }); return; }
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
  /* ── insights: "month in review" for the month on screen, "on this day" for today in earlier years ── */
  renderInsights() {
    const s = this.plugin.settings, box = this.ins; box.empty();
    const showRev = s.showReview !== false && s.reviewOpen !== false, showOtd = s.showOnThisDay !== false, open = showRev || showOtd;
    box.toggleClass('is-hidden', !open); box.toggleClass('mc-arrive', !!this.anim && open);
    if (this.insBtn) { this.insBtn.toggleClass('is-on', showRev); this.insBtn.toggleClass('is-hidden', s.showReview === false); }
    if (showRev) this.reviewCard(box);
    if (showOtd) this.otdCard(box);
  }
  panelHead(card, icon, title, sub) {
    const h = card.createDiv({ cls: 'mc-panel-h' });
    setIcon(h.createSpan({ cls: 'mc-panel-ico' }), icon);
    h.createSpan({ cls: 'mc-panel-t', text: title });
    if (sub) h.createSpan({ cls: 'mc-panel-sub', text: sub });
  }
  reviewCard(box) {
    const store = this.plugin.store, pre = `${this.year}-${pad(this.month + 1)}-`, dim = new Date(this.year, this.month + 1, 0).getDate();
    const list = store.entries.filter(e => e.date.startsWith(pre) && (this.filter === 'All' || e.type === this.filter));
    const card = box.createDiv({ cls: 'mc-panel mc-review' });
    this.panelHead(card, 'sparkles', `${MONTHS[this.month]} ${this.year} in review`, this.filter === 'All' ? '' : this.filter);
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
    const legend = card.createDiv({ cls: 'mc-legend' });
    for (const [t, n] of types) {
      const l = legend.createSpan({ cls: 'mc-legend-i' + (this.filter === t ? ' on' : ''), attr: { title: 'Click to filter the calendar by this type' } });
      l.createSpan({ cls: 'mc-dot', attr: { style: `background:hsl(${TYPE_HUE[t] || 0} 55% 52%)` } });
      l.createSpan({ text: `${n} ${pluralType(t, n)}` });
      l.onclick = () => { this.filter = this.filter === t ? 'All' : t; this.filterSel.value = this.filter; this.refresh(true); };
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
    const hits = store.entries.filter(e => e.date.slice(5) === md && +e.date.slice(0, 4) < y0 && (this.filter === 'All' || e.type === this.filter));
    const card = box.createDiv({ cls: 'mc-panel mc-otd' });
    this.panelHead(card, 'history', 'On this day', now.toLocaleDateString(undefined, { day: 'numeric', month: 'long' }));
    if (!hits.length) { card.createDiv({ cls: 'mc-panel-empty', text: 'Nothing logged on this date in earlier years.' }); return; }
    const years = new Map();
    hits.sort((a, b) => b.date.localeCompare(a.date) || stackSort(a, b)).forEach(e => { const y = +e.date.slice(0, 4); if (!years.has(y)) years.set(y, []); years.get(y).push(e); });
    for (const [y, items] of years) {
      const row = card.createDiv({ cls: 'mc-otd-row' });
      const lab = row.createDiv({ cls: 'mc-otd-y', attr: { title: 'Show this day on the calendar' } });
      lab.createDiv({ text: String(y) }); lab.createEl('small', { text: y0 - y === 1 ? '1 year ago' : `${y0 - y} years ago` });
      lab.onclick = () => { this.year = y; this.month = now.getMonth(); this.refresh(true); };
      const list = row.createDiv({ cls: 'mc-otd-items' });
      for (const e of items) {
        const it = list.createDiv({ cls: 'mc-otd-item' });
        coverEl(it, e, 'mc-rv-cover');
        const t = it.createDiv({ cls: 'mc-otd-text' });
        t.createDiv({ cls: 'mc-otd-title', text: e.title });
        t.createDiv({ cls: 'mc-card-meta', text: [e.type, e.info].filter(Boolean).join(' · ') });
        it.onclick = () => new DetailsModal(this.app, this.plugin, e).open();
        it.addEventListener('contextmenu', ev => entryMenu(this.plugin, ev, e));
      }
    }
  }
  clearDrop() { this.contentEl.querySelectorAll('.mc-drop-before, .mc-drop-after').forEach(x => x.classList.remove('mc-drop-before', 'mc-drop-after')); }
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
    this.drag = null;
    const names = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat']; if (mon) names.push(names.shift());
    const head = g.createDiv({ cls: 'mc-grid mc-head' }); names.forEach(n => head.createDiv({ text: n }));
    const first = new Date(this.year, this.month, 1);
    const off = (first.getDay() - (mon ? 1 : 0) + 7) % 7;
    const dim = new Date(this.year, this.month + 1, 0).getDate();
    const weeks = Math.ceil((off + dim) / 7);
    const grid = g.createDiv({ cls: 'mc-grid mc-body' }); if (this.anim) grid.addClass('mc-arrive'); grid.style.gridTemplateRows = `repeat(${weeks}, minmax(${Math.round(stacked ? cw * 1.5 + 52 : cw * 3 + 34)}px, 1fr))`;
    const map = this.plugin.store.byDate(this.filter), today = fmt(new Date());
    for (let i = 0; i < weeks * 7; i++) {
      const d = new Date(this.year, this.month, 1 - off + i), ds = fmt(d), items = map.get(ds) || [];
      const cell = grid.createDiv({ cls: 'mc-day' + (d.getMonth() !== this.month ? ' other' : '') + (ds === today ? ' today' : '') });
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
      shown.forEach((e, idx) => {
        const host = stacked ? covers.createDiv({ cls: 'mc-slot' }) : covers; // the slot stays put while its card lifts, so hovering doesn't flicker
        const el = coverEl(host, e), hit = stacked ? host : el;
        if (stacked) host.style.zIndex = String(shown.length - idx);
        hit.setAttr('title', `${e.title} (${e.type})`);
        hit.onclick = ev => { ev.stopPropagation(); new DetailsModal(this.app, this.plugin, e).open(); };
        hit.addEventListener('contextmenu', ev => entryMenu(this.plugin, ev, e));
        hit.draggable = true;
        hit.addEventListener('dragstart', ev => { this.drag = { id: e.id, date: e.date }; hit.addClass('dragging'); ev.dataTransfer.setData('text/mc-id', e.id); ev.dataTransfer.effectAllowed = 'copyMove'; });
        hit.addEventListener('dragend', () => { this.drag = null; hit.removeClass('dragging'); this.clearDrop(); });
        // Dropping on a card of the same day reorders; anything else bubbles up to the day cell (copy to that day).
        const sameDay = () => this.drag && this.drag.date === e.date && this.drag.id !== e.id;
        const isAfter = ev => { const r = hit.getBoundingClientRect(); return ev.clientX > r.left + r.width / 2; };
        hit.addEventListener('dragover', ev => {
          if (!sameDay()) return;
          ev.preventDefault(); ev.stopPropagation(); ev.dataTransfer.dropEffect = 'move';
          this.clearDrop(); hit.addClass(isAfter(ev) ? 'mc-drop-after' : 'mc-drop-before');
        });
        hit.addEventListener('drop', async ev => {
          if (!sameDay()) return;
          ev.preventDefault(); ev.stopPropagation();
          const id = this.drag.id, after = isAfter(ev); this.clearDrop(); this.drag = null;
          await this.reorderStack(ds, items, id, e.id, after);
        });
      });
      if (hidden > 0) covers.createDiv({ cls: 'mc-more', text: `+${hidden}` });
      cell.onclick = () => new DayModal(this.app, this.plugin, ds, this.filter).open();
      cell.addEventListener('dragover', ev => { if (this.drag && this.drag.date === ds) return; if (ev.dataTransfer.types.includes('text/mc-id')) { ev.preventDefault(); ev.dataTransfer.dropEffect = this.plugin.settings.dragAction === 'move' ? 'move' : 'copy'; cell.addClass('drop'); } });
      cell.addEventListener('dragleave', () => cell.removeClass('drop'));
      cell.addEventListener('drop', async ev => {
        ev.preventDefault(); cell.removeClass('drop');
        const src = this.plugin.store.entries.find(x => x.id === ev.dataTransfer.getData('text/mc-id'));
        if (!src) return;
        if (src.date === ds) return; // same day: drop onto another card to reorder
        if (this.plugin.settings.dragAction === 'move') { // setting: dragging onto another day moves the entry
          if (await this.plugin.store.update(src.id, { date: ds })) new Notice(`Moved “${src.title}” to ${ds}`);
        } else if (await this.plugin.store.add({ ...src, date: ds })) new Notice(`Duplicated “${src.title}” to ${ds}`);
      });
    }
  }
}

/* ───────────── settings + plugin ───────────── */

const SETTING_TABS = [
  ['look', 'Calendar', 'calendar-days'],
  ['online', 'Online info', 'globe'],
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
    const draw = { look: this.tabLook, online: this.tabOnline, windows: this.tabWindows, data: this.tabData }[this.tab] || this.tabLook;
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
    new Setting(c).setName('Cover size').setDesc('Width of each cover in the calendar, in pixels (also adjustable from the calendar toolbar).')
      .addSlider(s => s.setLimits(24, 120, 2).setValue(p.settings.coverWidth).setDynamicTooltip().onChange(async v => { p.settings.coverWidth = v; await p.save(); redraw(); }));
    new Setting(c).setName('Covers shown per day').setDesc('Extra entries collapse into a “+N” tile.')
      .addSlider(s => s.setLimits(2, 12, 1).setValue(p.settings.maxCovers).setDynamicTooltip().onChange(async v => { p.settings.maxCovers = v; await p.save(); redraw(); }));
    new Setting(c).setName('Stack covers like a deck').setDesc('Overlap each day’s covers like a deck of cards: hover to lift one, drag a card onto another to reorder. Turn off for a plain grid.')
      .addToggle(t => t.setValue(p.settings.stackCovers !== false).onChange(async v => { p.settings.stackCovers = v; await p.save(); redraw(); }));
    new Setting(c).setName('Dragging a cover to another day').setDesc('What happens when you drag an entry onto a different day. (Dragging onto a card on the same day always reorders.)')
      .addDropdown(d => d.addOption('copy', 'Duplicate it').addOption('move', 'Move it').setValue(p.settings.dragAction === 'move' ? 'move' : 'copy')
        .onChange(async v => { p.settings.dragAction = v === 'move' ? 'move' : 'copy'; await p.save(); }));
    this.head(c, 'Insights', 'The strip above the calendar.');
    new Setting(c).setName('Month in review').setDesc('Distinct titles, days with something, busiest day, revisits, a type breakdown, top genres and the most logged titles for the month on screen.')
      .addToggle(t => t.setValue(p.settings.showReview !== false).onChange(async v => { p.settings.showReview = v; await p.save(); redraw(); }));
    new Setting(c).setName('On this day').setDesc('What you logged on today’s date in earlier years.')
      .addToggle(t => t.setValue(p.settings.showOnThisDay !== false).onChange(async v => { p.settings.showOnThisDay = v; await p.save(); redraw(); }));
    new Setting(c).setName('Show month in review when the calendar opens').setDesc('The chart button in the toolbar shows or hides it any time. Starts hidden on phones by default.')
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
    this.head(c, 'Data file', 'Your whole calendar is one JSON file in the vault, so it syncs with the vault and stays when you uninstall the plugin. A safety copy (.bak.json) is made once per session.');
    new Setting(c).setName('Data file').setDesc('Vault path of the JSON database. Changing it loads (or creates) that file; the old one is left untouched.')
      .addText(t => { // applied on blur/Enter, not per keystroke, so partial paths never create stray files
        t.setPlaceholder(DEFAULTS.dataPath).setValue(p.settings.dataPath);
        t.inputEl.addEventListener('change', async () => { p.settings.dataPath = t.getValue().trim() || DEFAULTS.dataPath; await p.save(); p.store.load(); });
      });
    new Setting(c).setName('Reload data from file').setDesc(`${p.store.entries.length} entries loaded from ${p.store.path}. Use this after editing the file by hand.`)
      .addButton(b => b.setButtonText('Reload').onClick(async () => { await p.store.load(); this.paint(); }));
    this.head(c, 'Support');
    new Setting(c).setName('Buy me a coffee').setDesc('Optional. If this plugin is useful to you, you can buy me a coffee. Nothing is locked behind it.')
      .addButton(b => b.setButtonText('Buy me a coffee').onClick(() => { window.open(SUPPORT_URL, '_blank'); }));
  }
}

module.exports = class MediaCalendarPlugin extends Plugin {
  async onload() {
    APP = this.app;
    this.settings = Object.assign({}, DEFAULTS, await this.loadData());
    GLASS_BLUR = Number.isFinite(+this.settings.modalBlur) ? +this.settings.modalBlur : DEFAULTS.modalBlur;
    this.store = new Store(this);
    this.registerView(VIEW_TYPE, leaf => new CalView(leaf, this));
    this.addRibbonIcon('calendar-days', 'Open Media Calendar', () => this.openView());
    this.addCommand({ id: 'open', name: 'Open calendar', callback: () => this.openView() });
    this.addCommand({ id: 'quick-add', name: 'Quick add media for today', callback: () => new AddModal(this.app, this, fmt(new Date())).open() });
    this.addCommand({ id: 'reload', name: 'Reload data from file', callback: () => this.store.load() });
    this.addCommand({ id: 'fetch-info', name: 'Fetch info for entries that have none', callback: () => this.enrichAll(false) });
    this.addSettingTab(new SettingsTab(this.app, this));
    this.registerEvent(this.app.vault.on('modify', f => { if (f.path === this.store.path && !this.store.selfWrite) this.store.load(); }));
    this.applyLook();
    this.app.workspace.onLayoutReady(() => this.store.load());
  }
  onunload() { document.body.classList.remove('mc-no-frost'); }
  applyLook() { document.body.classList.toggle('mc-no-frost', this.settings.frosted === false); }
  save() { return this.saveData(this.settings); }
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
  async enrich(id, quiet) {
    const e = this.store.entries.find(x => x.id === id); if (!e || !e.src || !e.pid) return false;
    try {
      const d = await fetchDetails(this.settings, e.src, e.pid);
      if (!d) return false;
      const patch = { d: { ...(e.d || {}), ...d } };
      if (!e.coverUrl && d.coverUrl) patch.coverUrl = d.coverUrl;
      if (!e.year && d.year) patch.year = d.year;
      return await this.store.update(id, patch);
    } catch (err) {
      console.warn('Media Calendar: could not fetch info for', e.title, err);
      if (!quiet) new Notice(`Couldn’t fetch info: ${err.message}`);
      return false;
    }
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
  async enrichAll(force) {
    if (this.bulk) { new Notice('Already fetching info…'); return; }
    const s = this.settings, groups = new Map();
    for (const e of this.store.entries) {
      if (e.d || NO_INFO.has(e.type) || (e.noMatch && !force)) continue;
      const k = e.src && e.pid ? `${e.src}|${e.pid}` : `${e.type}|${norm(e.title)}|${e.year || ''}`;
      if (!groups.has(k)) groups.set(k, []);
      groups.get(k).push(e);
    }
    const queue = [...groups.values()], total = queue.length;
    if (!total) { new Notice('Every entry already has its info.'); return; }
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
