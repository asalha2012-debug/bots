// Estadísticas de fiebros: tráfico, uso de la práctica y consumo de las APIs.
// Se guardan agregadas por día (sin IPs ni datos personales) en un archivo JSON.
// Para que sobrevivan a los despliegues, monta un disco persistente y define STATS_DIR (p. ej. /var/data).
import { readFileSync, writeFileSync, mkdirSync, renameSync, existsSync } from 'node:fs';
import { timingSafeEqual, createHash } from 'node:crypto';
import path from 'node:path';

const env = process.env;
export const TZ = env.STATS_TZ || 'America/Bogota';
const DIR = env.STATS_DIR || path.join(path.dirname(new URL(import.meta.url).pathname), 'data');
const FILE = path.join(DIR, 'stats.json');
const KEEP_DAYS = 400;

let DB = { since: null, days: {} };
try { if (existsSync(FILE)) DB = JSON.parse(readFileSync(FILE, 'utf8')); } catch (e) { console.error('Estadísticas: no se pudo leer', e.message); }
DB.since ||= new Date().toISOString();
export const persistent = !!env.STATS_DIR;

let dirty = false;
function save() {
  if (!dirty) return;
  try {
    mkdirSync(DIR, { recursive: true });
    const t = FILE + '.tmp';
    writeFileSync(t, JSON.stringify(DB));
    renameSync(t, FILE);
    dirty = false;
  } catch (e) { console.error('Estadísticas: no se pudo guardar', e.message); }
}
setInterval(save, 30_000).unref();
for (const s of ['SIGTERM', 'SIGINT']) process.on(s, () => { save(); process.exit(0); });

const fmtDay = new Intl.DateTimeFormat('en-CA', { timeZone: TZ, year: 'numeric', month: '2-digit', day: '2-digit' });
const fmtHour = new Intl.DateTimeFormat('en-US', { timeZone: TZ, hour: 'numeric', hourCycle: 'h23' });
export const dayKey = (t = Date.now()) => fmtDay.format(t);
const hourOf = (t = Date.now()) => +fmtHour.format(t) % 24;

function day(k = dayKey()) {
  let d = DB.days[k];
  if (!d) {
    d = DB.days[k] = {
      views: 0, sessions: 0, newVisitors: 0, vids: [], ret: [], dur: 0, engaged: 0, bounces: 0,
      countries: {}, devices: {}, os: {}, browsers: {}, sources: {}, langs: {}, hours: Array(24).fill(0),
      topics: {}, answers: 0, correct: 0, stepsDone: 0, mic: 0, chats: 0, lessons: 0,
      claude: { calls: 0, in: 0, out: 0, cacheRead: 0, cacheWrite: 0, usd: 0, models: {}, kinds: {}, errors: 0 },
      tts: { calls: 0, chars: 0, hits: 0, hitChars: 0, errors: 0, provider: '' },
    };
    const ks = Object.keys(DB.days).sort();
    while (ks.length > KEEP_DAYS) delete DB.days[ks.shift()];
  }
  return d;
}
const inc = (o, k, n = 1) => { k = String(k || '—').slice(0, 40); o[k] = (o[k] || 0) + n; };

/* ---------- precios (USD por millón de tokens / caracteres) ---------- */
const CLAUDE_PRICE = [
  [/fable-5-2|mythos-5-2/, 8, 40, 0.2], [/fable|mythos/, 10, 50, 0.25],
  [/opus-5-5/, 4, 20, 0.2], [/opus/, 5, 25, 0.5],
  [/sonnet-5-5|sonnet-5/, 2, 10, 0.1], [/sonnet/, 3, 15, 0.3],
  [/haiku-5-5/, 0.1, 0.5, 0.01], [/haiku/, 1, 5, 0.1],
];
export function claudeUsd(model, u) {
  const [, pi, po, pc] = CLAUDE_PRICE.find(([re]) => re.test(model)) || [, 4, 20, 0.2];
  return ((u.input_tokens || 0) * pi + (u.output_tokens || 0) * po + (u.cache_read_input_tokens || 0) * pc
    + (u.cache_creation_input_tokens || 0) * pi * 1.25) / 1e6;
}

/* ---------- servidor: consumo de APIs ---------- */
export function claude(msg, kind) {
  try {
    const u = msg?.usage || {}, m = String(msg?.model || '?'), c = day().claude, usd = claudeUsd(m, u);
    c.calls++; c.in += u.input_tokens || 0; c.out += u.output_tokens || 0;
    c.cacheRead += u.cache_read_input_tokens || 0; c.cacheWrite += u.cache_creation_input_tokens || 0; c.usd += usd;
    const mm = (c.models[m] ||= { calls: 0, in: 0, out: 0, usd: 0 }); mm.calls++; mm.in += u.input_tokens || 0; mm.out += u.output_tokens || 0; mm.usd += usd;
    inc(c.kinds, kind);
    if (kind === 'chat') day().chats++;
    if (kind === 'clase') day().lessons++;
    dirty = true;
  } catch {}
}
export function claudeError() { day().claude.errors++; dirty = true; }
export function tts(text, hit, provider) {
  const t = day().tts; t.provider = provider || t.provider;
  if (hit) { t.hits++; t.hitChars += text.length; } else { t.calls++; t.chars += text.length; }
  dirty = true;
}
export function ttsError() { day().tts.errors++; dirty = true; }

/* ---------- navegador: visitas y uso ---------- */
const TZ_COUNTRY = {
  Bogota: 'CO', Mexico_City: 'MX', Monterrey: 'MX', Merida: 'MX', Cancun: 'MX', Chihuahua: 'MX', Tijuana: 'MX', Hermosillo: 'MX', Mazatlan: 'MX', Matamoros: 'MX',
  Lima: 'PE', Santiago: 'CL', Punta_Arenas: 'CL', Buenos_Aires: 'AR', Cordoba: 'AR', Mendoza: 'AR', Salta: 'AR', Jujuy: 'AR', Tucuman: 'AR', Ushuaia: 'AR', Catamarca: 'AR', La_Rioja: 'AR', San_Juan: 'AR', San_Luis: 'AR', Rio_Gallegos: 'AR',
  Caracas: 'VE', Guayaquil: 'EC', Galapagos: 'EC', La_Paz: 'BO', Asuncion: 'PY', Montevideo: 'UY', Panama: 'PA', Costa_Rica: 'CR', Managua: 'NI',
  Tegucigalpa: 'HN', El_Salvador: 'SV', Guatemala: 'GT', Santo_Domingo: 'DO', Havana: 'CU', Puerto_Rico: 'PR', Madrid: 'ES', Canary: 'ES', Ceuta: 'ES',
  Sao_Paulo: 'BR', Bahia: 'BR', Fortaleza: 'BR', Recife: 'BR', Manaus: 'BR', Belem: 'BR', Cuiaba: 'BR', Porto_Velho: 'BR', Rio_Branco: 'BR', Maceio: 'BR', Araguaina: 'BR', Campo_Grande: 'BR', Boa_Vista: 'BR', Noronha: 'BR', Santarem: 'BR',
  New_York: 'US', Chicago: 'US', Denver: 'US', Los_Angeles: 'US', Phoenix: 'US', Anchorage: 'US', Detroit: 'US', Boise: 'US', Honolulu: 'US', Indiana: 'US', Kentucky: 'US', North_Dakota: 'US', Menominee: 'US', Juneau: 'US',
  Toronto: 'CA', Vancouver: 'CA', Edmonton: 'CA', Winnipeg: 'CA', Halifax: 'CA', St_Johns: 'CA', Regina: 'CA',
  London: 'GB', Paris: 'FR', Berlin: 'DE', Rome: 'IT', Lisbon: 'PT', Amsterdam: 'NL', Brussels: 'BE', Zurich: 'CH', Vienna: 'AT', Dublin: 'IE', Stockholm: 'SE', Oslo: 'NO', Copenhagen: 'DK', Warsaw: 'PL',
  Tokyo: 'JP', Sydney: 'AU', Melbourne: 'AU', Kolkata: 'IN', Calcutta: 'IN', Shanghai: 'CN', Dubai: 'AE', Jerusalem: 'IL', Tel_Aviv: 'IL',
};
function country(req, b) {
  const h = req.headers['cf-ipcountry'] || req.headers['x-vercel-ip-country'] || req.headers['x-country-code'];
  if (h && /^[A-Z]{2}$/i.test(h) && !/^(XX|T1)$/i.test(h)) return [h.toUpperCase(), 'red'];
  const tz = String(b.tz || ''), city = tz.split('/').pop();
  if (TZ_COUNTRY[city]) return [TZ_COUNTRY[city], 'zona horaria'];
  const lr = String(b.lang || '').match(/-([A-Z]{2})$/i);
  return lr ? [lr[1].toUpperCase(), 'idioma'] : ['—', 'desconocido'];
}
function ua(s = '') {
  const device = /iPad|Tablet|(Android(?!.*Mobile))/i.test(s) ? 'Tablet' : /Mobi|iPhone|Android/i.test(s) ? 'Celular' : 'Computador';
  const os = /iPhone|iPad|iOS/i.test(s) ? 'iOS' : /Android/i.test(s) ? 'Android' : /Windows/i.test(s) ? 'Windows' : /Mac OS X|Macintosh/i.test(s) ? 'macOS' : /CrOS/i.test(s) ? 'ChromeOS' : /Linux/i.test(s) ? 'Linux' : 'Otro';
  const browser = /Instagram/i.test(s) ? 'Instagram (app)' : /FBAN|FBAV/i.test(s) ? 'Facebook (app)' : /TikTok|musical_ly|BytedanceWebview/i.test(s) ? 'TikTok (app)'
    : /WhatsApp/i.test(s) ? 'WhatsApp' : /Edg\//i.test(s) ? 'Edge' : /OPR\/|Opera/i.test(s) ? 'Opera' : /SamsungBrowser/i.test(s) ? 'Samsung Internet'
    : /CriOS|Chrome\//i.test(s) ? 'Chrome' : /FxiOS|Firefox/i.test(s) ? 'Firefox' : /Safari/i.test(s) ? 'Safari' : 'Otro';
  return { device, os, browser };
}
const BOT_UA = /bot|crawl|spider|slurp|headless|lighthouse|preview|facebookexternalhit|curl|wget|python|node-fetch|axios|go-http/i;
// Fuente de la visita, en este orden:
// 1) ?utm_source=… en el enlace (lo más confiable: lo pones tú en tus enlaces)
// 2) la app desde la que se abrió (el navegador interno de Instagram, TikTok… se reconoce por su identificación)
// 3) la página anterior que informa el navegador (referente)
function inApp(s = '') {
  if (/Instagram/i.test(s)) return 'instagram';
  if (/MessengerForiOS|FB_IAB\/MESSENGER|Orca-Android/i.test(s)) return 'messenger';
  if (/FBAN|FBAV|FB_IAB|FBIOS/i.test(s)) return 'facebook';
  if (/TikTok|musical_ly|BytedanceWebview|trill/i.test(s)) return 'tiktok';
  if (/Snapchat/i.test(s)) return 'snapchat';
  if (/LinkedInApp/i.test(s)) return 'linkedin';
  if (/Twitter|TwitterAndroid/i.test(s)) return 'x / twitter';
  if (/WhatsApp/i.test(s)) return 'whatsapp';
  return '';
}
const refHost = ref => { try { return new URL(ref).hostname.replace(/^www\./, ''); } catch { return ''; } };
function source(ref, utm, host, uaStr) {
  if (utm) return String(utm).toLowerCase().slice(0, 30);
  const app = inApp(uaStr);
  if (app) return app;
  const h = refHost(ref).replace(/^(m|l|lm|mobile)\./, '');
  if (!h || h === host || h.endsWith('fiebros.com')) return 'Directo';
  if (/instagram/.test(h)) return 'instagram';
  if (/facebook|fb\.com|fb\.me/.test(h)) return 'facebook';
  if (/tiktok/.test(h)) return 'tiktok';
  if (/google\./.test(h)) return 'google';
  if (/^t\.co$|twitter|x\.com/.test(h)) return 'x / twitter';
  if (/whatsapp|wa\.me/.test(h)) return 'whatsapp';
  if (/youtube|youtu\.be/.test(h)) return 'youtube';
  if (/bing\./.test(h)) return 'bing';
  return h.slice(0, 30);
}

const SESS = new Map(); // sid -> {last, day, engaged, counted}
setInterval(() => { const now = Date.now(); for (const [k, s] of SESS) if (now - s.last > 30 * 60_000) SESS.delete(k); }, 60_000).unref();
const hid = v => createHash('sha256').update('fiebros|' + v).digest('base64url').slice(0, 12);

export function event(req, b) {
  const s = req.headers['user-agent'] || '';
  if (BOT_UA.test(s) || typeof b !== 'object' || !b) return;
  const sid = String(b.sid || '').slice(0, 40), vid = String(b.vid || '').slice(0, 40);
  if (!sid || !vid) return;
  const now = Date.now(), d = day();
  let S = SESS.get(sid);
  if (b.t === 'view' || !S) {
    if (!S) { S = { last: now, engaged: false, vh: hid(vid) }; SESS.set(sid, S); }
    if (b.t === 'view') {
      d.views++;
      if (!S.counted) {
        S.counted = true; d.sessions++; d.bounces++; S.bounceDay = dayKey(now);
        const h = hid(vid); if (!d.vids.includes(h)) d.vids.push(h);
        if (b.isNew) d.newVisitors++; else { const h2 = hid(vid); if (!(d.ret ||= []).includes(h2)) d.ret.push(h2); }
        const u = ua(s);
        const [cc, how] = country(req, b); inc(d.countries, cc); inc(d.geo ||= {}, how); inc(d.devices, u.device); inc(d.os, u.os); inc(d.browsers, u.browser);
        inc(d.sources, source(b.ref, b.utm, req.headers.host, s)); inc(d.refs ||= {}, refHost(b.ref) || '(sin referente)'); { const ap = inApp(s); inc(d.apps ||= {}, ap || 'Navegador normal'); } inc(d.langs, String(b.lang || '—').slice(0, 2).toLowerCase());
        d.hours[hourOf(now)]++;
        // registro anónimo de cada visita (sin IP), para ver qué hizo cada sesión
        S.log = { t: now, end: now, day: dayKey(now), v: S.vh, nw: !!b.isNew, cc, src: source(b.ref, b.utm, req.headers.host, s), dev: u.device, os: u.os, app: inApp(s) || '', dur: 0, ev: {} };
        (DB.log ||= []).push(S.log); if (DB.log.length > 400) DB.log.splice(0, DB.log.length - 400);
      }
    }
  }
  // tiempo activo: solo cuenta mientras la página está visible (latidos cada ~20 s)
  // Suma el tiempo entre un evento y el siguiente (máx. 30 s por tramo) mientras la página está visible:
  // latidos cada 15 s, cada respuesta, y un aviso al ocultar o cerrar la página.
  if (b.t !== 'view' && b.t !== 'show' && !S.hidden) { const add = Math.min(30_000, Math.max(0, now - S.last)) / 1000; d.dur += add; if (S.log) S.log.dur += add; }
  if (S.log) { S.log.end = now; const L = S.log.ev, k = b.t === 'act' ? 'a_' + String(b.a || '').slice(0, 8) : b.t; if (!['hb', 'show'].includes(k)) L[k] = (L[k] || 0) + 1;
    if (b.t === 'ans' && b.ok) L.ok = (L.ok || 0) + 1; if (b.t === 'pz' || b.t === 'pdone') { L.pok = (L.pok || 0) + (+b.ok || 0); L.pbad = (L.pbad || 0) + (+b.bad || 0); } }
  if (b.t === 'hide') S.hidden = true; else if (b.t === 'show' || b.t === 'view' || b.t === 'hb') S.hidden = false;
  S.last = now;
  const engage = () => { if (!S.engaged) { S.engaged = true; d.engaged++; const bd = DB.days[S.bounceDay]; if (bd && bd.bounces > 0) bd.bounces--; } };
  const tp = String(b.topic || '').slice(0, 12), T = tp ? (d.topics[tp] ||= { opens: 0, answers: 0, correct: 0, steps: 0, lids: {} }) : null;
  switch (b.t) {
    case 'topic': if (T) { T.opens++; engage(); } break;
    case 'ans': if (T) {
      const lid = String(b.lid || '?').slice(0, 12), L = (T.lids[lid] ||= { a: 0, c: 0, secs: 0 });
      T.answers++; L.a++; d.answers++; if (b.ok) { T.correct++; L.c++; d.correct++; }
      L.secs += Math.min(300, Math.max(0, +b.secs || 0)); engage();
    } break;
    case 'step': if (T) { T.steps++; d.stepsDone++; const lid = String(b.lid || '?').slice(0, 12); (T.done ||= {})[lid] = (T.done[lid] || 0) + 1; if (lid === 'reto') { T.retos = (T.retos || 0) + 1; T.retoGood = (T.retoGood || 0) + Math.min(5, Math.max(0, +b.good || 0)); } } break;
    case 'mic': d.mic++; engage(); break;
    case 'act': { const a = String(b.a || ''); if (['bot', 'walk', 'fs', 'paint', 'logo', 'scroll'].includes(a)) inc(d.acts ||= {}, a); } break;   // toques en la portada
    case 'pv': { const P = (d.paint ||= { visits: 0, players: [], arts: {} }); P.visits++; } break;   // entró a la sección
    case 'pstart': case 'pz': case 'pdone': {   // juego «Jugar y pintar»
      const P = (d.paint ||= { visits: 0, players: [], arts: {} }), art = String(b.art || '?').slice(0, 16);
      const A = (P.arts[art] ||= { starts: 0, resumes: 0, done: 0, ok: 0, bad: 0, secs: 0 });
      const h = S.vh || hid(vid); if (!P.players.includes(h)) P.players.push(h);
      if (b.t === 'pstart') { if (b.resume) A.resumes++; else A.starts++; engage(); }
      if (b.t === 'pdone') { A.done++; if (!(P.finishers ||= []).includes(h)) P.finishers.push(h); }
      A.ok += Math.min(200, Math.max(0, +b.ok || 0)); A.bad += Math.min(200, Math.max(0, +b.bad || 0)); A.secs += Math.min(600, Math.max(0, +b.secs || 0));
    } break;
  }
  dirty = true;
}
export const activeNow = () => { const now = Date.now(), v = new Set(); for (const s of SESS.values()) if (!s.hidden && now - s.last < 45_000) v.add(s.vh); return v.size; };

/* ---------- acceso al panel ---------- */
const fails = new Map();
export function authorized(req, ip) {
  const key = env.STATS_KEY;
  if (!key) return 'nokey';
  const f = fails.get(ip) || { n: 0, t: 0 };
  if (f.n >= 8 && Date.now() - f.t < 15 * 60_000) return 'locked';
  const got = Buffer.from(String(req.headers['x-stats-key'] || '')), want = Buffer.from(key);
  const ok = got.length === want.length && timingSafeEqual(got, want);
  if (!ok) { fails.set(ip, { n: f.n + 1, t: Date.now() }); return 'bad'; }
  fails.delete(ip);
  return 'ok';
}

/* ---------- facturación: datos reales de cada proveedor ---------- */
let billCache = { t: 0, v: null };
async function j(url, opt) {
  const r = await fetch(url, { ...opt, signal: AbortSignal.timeout(12_000) });
  if (!r.ok) throw new Error(`HTTP ${r.status}`);
  return r.json();
}
async function elevenAccount() {
  if (!env.ELEVEN_API_KEY) return { ok: false, error: 'Sin clave de ElevenLabs' };
  try {
    const s = await j('https://api.elevenlabs.io/v1/user/subscription', { headers: { 'xi-api-key': env.ELEVEN_API_KEY } });
    return { ok: true, tier: s.tier, status: s.status, used: s.character_count, limit: s.character_limit,
      reset: s.next_character_count_reset_unix ? s.next_character_count_reset_unix * 1000 : null,
      currency: s.currency, interval: s.billing_period || s.next_invoice?.billing_period || null,
      invoiceUsd: s.next_invoice?.amount_due_cents != null ? s.next_invoice.amount_due_cents / 100 : null };
  } catch (e) { return { ok: false, error: /401|403/.test(e.message) ? 'La clave no tiene permiso para leer la suscripción (user_read)' : e.message }; }
}
async function anthropicCost() {
  if (!env.ANTHROPIC_ADMIN_KEY) return { ok: false, error: 'Sin clave de administrador (ANTHROPIC_ADMIN_KEY)' };
  try {
    const now = new Date(), start = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1));
    let page = null, cents = 0, byDay = {};
    for (let i = 0; i < 5; i++) {
      const q = new URLSearchParams({ starting_at: start.toISOString(), bucket_width: '1d', limit: '31' }); if (page) q.set('page', page);
      const r = await j('https://api.anthropic.com/v1/organizations/cost_report?' + q, { headers: { 'x-api-key': env.ANTHROPIC_ADMIN_KEY, 'anthropic-version': '2023-06-01' } });
      for (const bk of r.data || []) { let c = 0; for (const x of bk.results || []) c += parseFloat(x.amount) || 0; cents += c; byDay[String(bk.starting_at).slice(0, 10)] = c / 100; }
      if (!r.has_more) break; page = r.next_page;
    }
    return { ok: true, monthUsd: cents / 100, byDay, note: 'Datos oficiales; llegan con 4 a 24 horas de retraso.' };
  } catch (e) { return { ok: false, error: e.message }; }
}
export async function billing() {
  if (Date.now() - billCache.t < 5 * 60_000 && billCache.v) return billCache.v;
  const [eleven, anthropic] = await Promise.all([elevenAccount(), anthropicCost()]);
  billCache = { t: Date.now(), v: { eleven, anthropic, fetchedAt: Date.now() } };
  return billCache.v;
}

/* ---------- datos para el panel ---------- */
export function snapshot(extra = {}) {
  const days = {};
  for (const [k, d] of Object.entries(DB.days)) { const { vids, ret, ...rest } = d; days[k] = { ...rest, visitors: vids.length, vidsH: vids, retH: ret || [] }; }
  return {
    now: Date.now(), today: dayKey(), tz: TZ, log: (DB.log || []).slice(-400), since: DB.since, persistent, active: activeNow(), days,
    fixed: {
      renderUsd: +(env.RENDER_MONTHLY_USD ?? 7), renderPlan: env.RENDER_PLAN || 'Starter',
      diskUsd: +(env.RENDER_DISK_USD ?? (persistent ? 0.25 : 0)),
      domainYearUsd: +(env.DOMAIN_YEARLY_USD || 0),
      elevenMonthUsd: env.ELEVEN_MONTHLY_USD != null ? +env.ELEVEN_MONTHLY_USD : null,
      azurePerMChars: +(env.AZURE_PRICE_PER_M || 16),
    },
    ...extra,
  };
}
