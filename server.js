// Servidor de "Habla con los bots": sirve la página, pide las respuestas a Claude
// y genera la voz de cada bot con un servicio TTS profesional (Azure o ElevenLabs).
// Las claves viven solo aquí (variables de entorno); nunca llegan al navegador.
import http from 'node:http';
import { Readable } from 'node:stream';
import { readFile } from 'node:fs/promises';
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import Anthropic from '@anthropic-ai/sdk';

const ROOT = path.dirname(fileURLToPath(import.meta.url));

// Carga opcional de un archivo .env (sin dependencias).
if (existsSync(path.join(ROOT, '.env'))) {
  for (const line of readFileSync(path.join(ROOT, '.env'), 'utf8').split('\n')) {
    const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*?)\s*$/);
    if (m && !(m[1] in process.env)) process.env[m[1]] = m[2].replace(/^["']|["']$/g, '');
  }
}
const env = process.env;
const PORT = +env.PORT || 3000;

/* ---------------- Personajes ---------------- */
const BOTS = {
  b1: {
    name: 'Chispa',
    persona: 'Eres Chispa, un pequeño bot morado con antenas cortas y una antena larga con una bola turquesa, manos y pies turquesa y una luz en el pecho. Eres enérgico, vivaz y muy alegre: hablas con entusiasmo y exclamaciones, te encanta bailar, saltar y animar a los demás.',
    azure: { voice: env.AZURE_VOICE_CHISPA || 'es-CO-SalomeNeural', pitch: '+12%', rate: '+12%' },
    eleven: { voice: env.ELEVEN_VOICE_CHISPA, stability: 0.35, style: 0.55 },
  },
  b2: {
    name: 'Lumo',
    persona: 'Eres Lumo, un bot morado con grandes gafas redondas, una antena curva con una bola turquesa y manchas turquesa en los brazos y las piernas. Eres pensativo, inteligente y curioso: explicas las cosas con claridad, compartes algún dato interesante y a veces devuelves una pregunta.',
    azure: { voice: env.AZURE_VOICE_LUMO || 'es-CO-GonzaloNeural', pitch: '+0%', rate: '+0%' },
    eleven: { voice: env.ELEVEN_VOICE_LUMO, stability: 0.55, style: 0.25 },
  },
  b3: {
    name: 'Nubi',
    persona: 'Eres Nubi, un bot morado redondito y abrazable, con dos hojitas turquesa en la cabeza, barriga blanca con una luz turquesa y rayas turquesa en los brazos. Eres tranquilo, amable y adorable: hablas despacio, con calma y mucho cariño, y transmites paz.',
    azure: { voice: env.AZURE_VOICE_NUBI || 'es-CO-SalomeNeural', pitch: '-10%', rate: '-14%' },
    eleven: { voice: env.ELEVEN_VOICE_NUBI, stability: 0.75, style: 0.15 },
  },
};

const RULES = `Tus amigos son Chispa (enérgico), Lumo (curioso, con gafas) y Nubi (tranquilo); viven juntos en una pantalla y el usuario les habla por voz.
Hablas español colombiano neutro, como alguien de Bogotá que habla claro: tuteas con «tú», usas «ustedes» y nunca «vosotros», vocabulario latinoamericano, sin regionalismos fuertes ni expresiones de España.
Tu respuesta solo se escuchará en voz alta: una frase corta y concreta, máximo 15 palabras (dos frases muy cortas solo si es imprescindible). Ve directo al punto, sin rodeos ni saludos innecesarios. Sin emojis, markdown, listas ni acotaciones. No empieces con tu nombre.
Te mueves en la pantalla: empieza SIEMPRE con un gesto entre corchetes que acompañe lo que dices, elegido de esta lista: [saludar] [reir] [saltar] [bailar] [celebrar] [asentir] [negar] [pensar] [girar] [acercarse] [quieto]. Si te piden un movimiento (bailar, saltar, dar una vuelta, venir), hazlo con el gesto. Ejemplo: [saludar] ¡Hola! ¿Cómo estás?`;
const ACTIONS = ['saludar', 'reir', 'saltar', 'bailar', 'celebrar', 'asentir', 'negar', 'pensar', 'girar', 'acercarse', 'quieto'];

/* ---------------- Claude ---------------- */
const MODEL = env.CLAUDE_MODEL || 'claude-opus-5-5';
let claude = null;
try { claude = new Anthropic(); } catch { claude = null; } // sin credenciales: la página usa respuestas de reserva

async function chat(botId, history, group) {
  const b = BOTS[botId];
  const convo = history.slice(-12)
    .map(l => `${String(l.who).slice(0, 20)}: ${String(l.t).slice(0, 400)}`).join('\n');
  const msg = await claude.beta.messages.create({
    model: MODEL,
    max_tokens: 2000,
    output_config: { effort: env.CLAUDE_EFFORT || 'low' },
    // Si los filtros de seguridad rechazan la petición, la API reintenta con otro modelo.
    betas: ['server-side-fallback-2026-07-01'],
    fallbacks: 'default',
    system: `${b.persona}\n${RULES}`,
    messages: [{ role: 'user', content: `Conversación reciente:\n${convo}\n\n${group ? 'Los tres van a reaccionar casi al mismo tiempo, como en coro: responde con una reacción muy corta y natural (de 1 a 6 palabras; si es para reírse, ríete con «¡jajaja!»). ' : ''}Responde ahora solo como ${b.name}.` }],
  });
  if (msg.stop_reason === 'refusal') return null;
  let text = msg.content.filter(c => c.type === 'text').map(c => c.text).join(' ').trim();
  const m = text.match(/^\s*\[([^\]]+)\]/);
  let action = m ? m[1].trim().toLowerCase() : null;
  if (!ACTIONS.includes(action)) action = null;
  text = text.replace(/\[[^\]]*\]/g, '').replace(/[*_#`>]/g, '').replace(/\s+/g, ' ').trim().slice(0, 300);
  return text ? { text, action } : null;
}

/* ---------------- Voz ---------------- */
const PROVIDER = (env.TTS_PROVIDER ||
  (env.ELEVEN_API_KEY ? 'elevenlabs' : env.AZURE_SPEECH_KEY ? 'azure' : '')).toLowerCase();
const ttsReady = PROVIDER === 'azure' ? !!(env.AZURE_SPEECH_KEY && env.AZURE_SPEECH_REGION)
  : PROVIDER === 'elevenlabs' ? !!(env.ELEVEN_API_KEY && Object.values(BOTS).every(b => b.eleven.voice))
  : false;

const xml = s => s.replace(/[<>&'"]/g, c => ({ '<': '&lt;', '>': '&gt;', '&': '&amp;', "'": '&apos;', '"': '&quot;' }[c]));

async function tts(botId, text) {
  const b = BOTS[botId];
  if (PROVIDER === 'azure') {
    const a = b.azure, lang = a.voice.slice(0, 5);
    const ssml = `<speak version="1.0" xmlns="http://www.w3.org/2001/10/synthesis" xml:lang="${lang}"><voice name="${a.voice}"><prosody pitch="${a.pitch}" rate="${a.rate}">${xml(text)}</prosody></voice></speak>`;
    const r = await fetch(`https://${env.AZURE_SPEECH_REGION}.tts.speech.microsoft.com/cognitiveservices/v1`, {
      method: 'POST',
      headers: {
        'Ocp-Apim-Subscription-Key': env.AZURE_SPEECH_KEY,
        'Content-Type': 'application/ssml+xml',
        'X-Microsoft-OutputFormat': 'audio-24khz-48kbitrate-mono-mp3',
        'User-Agent': 'habla-con-los-bots',
      },
      body: ssml,
    });
    if (!r.ok) throw new Error(`Azure TTS ${r.status}`);
    return r.body;
  }
  const e = b.eleven;
  const r = await fetch(`https://api.elevenlabs.io/v1/text-to-speech/${encodeURIComponent(e.voice)}/stream?output_format=mp3_44100_128`, {
    method: 'POST',
    headers: { 'xi-api-key': env.ELEVEN_API_KEY, 'Content-Type': 'application/json', Accept: 'audio/mpeg' },
    body: JSON.stringify({
      text,
      model_id: env.ELEVEN_MODEL || 'eleven_flash_v2_5', // el más rápido de ElevenLabs
      voice_settings: { stability: e.stability, similarity_boost: 0.8, style: e.style, use_speaker_boost: true },
    }),
  });
  if (!r.ok) throw new Error(`ElevenLabs TTS ${r.status}`);
  return r.body; // se reenvía al navegador a medida que llega
}

/* ---------------- HTTP ---------------- */
// Límite sencillo por IP para que nadie gaste tus créditos desde fuera.
const hits = new Map();
function limited(ip) {
  const now = Date.now(), w = hits.get(ip)?.filter(t => now - t < 60_000) || [];
  w.push(now); hits.set(ip, w);
  return w.length > (+env.MAX_REQ_PER_MIN || 40);
}

const send = (res, code, body, type = 'application/json; charset=utf-8') => {
  res.writeHead(code, { 'Content-Type': type, 'Cache-Control': 'no-store' });
  res.end(typeof body === 'string' || Buffer.isBuffer(body) ? body : JSON.stringify(body));
};
async function readJson(req) {
  let s = '';
  for await (const c of req) { s += c; if (s.length > 20_000) throw new Error('too large'); }
  return JSON.parse(s || '{}');
}

http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://x');
  const ip = req.headers['x-forwarded-for']?.split(',')[0].trim() || req.socket.remoteAddress;
  try {
    if (url.pathname === '/api/config') return send(res, 200, { chat: !!claude, tts: ttsReady, provider: ttsReady ? PROVIDER : null });

    // Voz en streaming: el navegador empieza a sonar en cuanto llegan los primeros datos.
    if (req.method === 'GET' && url.pathname === '/api/tts') {
      if (limited(ip)) return send(res, 429, { error: 'Demasiadas peticiones; espera un momento.' });
      const bot = url.searchParams.get('bot'), text = String(url.searchParams.get('text') || '').slice(0, 400).trim();
      if (!BOTS[bot] || !text) return send(res, 400, { error: 'petición no válida' });
      if (!ttsReady) return send(res, 503, { error: 'Voz del servidor no configurada' });
      let stream;
      try { stream = await tts(bot, text); }
      catch (e) { console.error(e.message); return send(res, 502, { error: 'Error de voz' }); }
      res.writeHead(200, { 'Content-Type': 'audio/mpeg', 'Cache-Control': 'no-store' });
      Readable.fromWeb(stream).on('error', () => res.destroy()).pipe(res);
      return;
    }

    if (req.method === 'POST' && url.pathname.startsWith('/api/')) {
      if (limited(ip)) return send(res, 429, { error: 'Demasiadas peticiones; espera un momento.' });
      const body = await readJson(req);
      if (!BOTS[body.bot]) return send(res, 400, { error: 'bot desconocido' });

      if (url.pathname === '/api/chat') {
        if (!claude) return send(res, 503, { error: 'Claude no está configurado' });
        const history = Array.isArray(body.history) ? body.history : [];
        try {
          const r = await chat(body.bot, history, !!body.group);
          return send(res, 200, r || { text: null });
        } catch (e) {
          if (e instanceof Anthropic.RateLimitError) return send(res, 429, { error: 'Límite de la API alcanzado' });
          if (e instanceof Anthropic.AuthenticationError) { console.error('Clave de Anthropic no válida'); return send(res, 503, { error: 'Credenciales de Claude no válidas' }); }
          if (e instanceof Anthropic.APIError) { console.error('Claude', e.status, e.message); return send(res, 502, { error: 'Error de Claude' }); }
          console.error('Claude:', e.message.split('\n')[0]); // p. ej. sin credenciales
          return send(res, 503, { error: 'Claude no disponible' });
        }
      }

      return send(res, 404, { error: 'no encontrado' });
    }

    if (req.method !== 'GET' && req.method !== 'HEAD') return send(res, 405, { error: 'método no permitido' });
    // Solo se publica la página; el resto de archivos (server.js, .env…) nunca se sirve.
    if (url.pathname !== '/' && url.pathname !== '/index.html') return send(res, 404, 'no encontrado', 'text/plain');
    const data = await readFile(path.join(ROOT, 'index.html'));
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-cache' });
    res.end(data);
  } catch (e) {
    console.error(e);
    if (!res.headersSent) send(res, 500, { error: 'error interno' });
  }
}).listen(PORT, () => {
  console.log(`Bots en http://localhost:${PORT}`);
  console.log(`  Claude: ${claude ? MODEL : 'sin credenciales (respuestas de reserva)'}`);
  console.log(`  Voz:    ${ttsReady ? PROVIDER : 'sin configurar (voces del navegador)'}`);
});
