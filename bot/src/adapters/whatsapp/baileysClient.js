// Conexión con WhatsApp como "dispositivo vinculado" (igual que WhatsApp Web), usando Baileys.
//
// No usa la API de Meta, así que todo lo que sigue está pensado para que el número
// se comporte como una persona atendiendo su WhatsApp y no como un robot:
//
//  • Se presenta como un navegador normal y NO se marca "en línea" al conectar
//    (el celular del spa sigue recibiendo sus notificaciones).
//  • Antes de cada respuesta marca el mensaje como leído, muestra "escribiendo…"
//    y espera un tiempo proporcional al largo del texto.
//  • Envía los mensajes de uno en uno, con una pausa entre cada uno.
//  • Solo responde chats individuales: ignora grupos, estados, canales y difusiones.
//  • Nunca escribe primero a desconocidos: solo responde a quien escribió y avisa a las encargadas.
//  • Freno anti-bucle: si un chat manda demasiados mensajes seguidos (por ejemplo,
//    otro bot), deja de responderle un rato. Los bucles bot-contra-bot son de lo
//    que más bloqueos causa.
//  • Límite de mensajes por hora para todo el número y tope por chat cada 10 minutos.
//  • Ignora por completo stickers, fotos, videos, audios y documentos.
//  • Vigilante: si la conexión se queda colgada, reconecta sola.
//  • Si la dueña responde a mano desde el celular, el bot se calla en ese chat.
//  • Ignora mensajes viejos al reconectar y reconecta con esperas crecientes.
import makeWASocket, {
  Browsers, DisconnectReason, fetchLatestBaileysVersion, generateMessageIDV2, jidNormalizedUser,
  makeCacheableSignalKeyStore, proto,
} from '@whiskeysockets/baileys';
import pino from 'pino';
import { loadAuthState } from './postgresSession.js';

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const rand = (min, max) => min + Math.floor(Math.random() * (max - min + 1));
export const digits = (s) => String(s || '').split('@')[0].split(':')[0].replace(/\D/g, '');

/** Caché pequeño con vencimiento, compatible con lo que pide Baileys. */
class TtlCache {
  constructor(ttlMs, max) { this.ttlMs = ttlMs; this.max = max; this.map = new Map(); }
  get(k) {
    const e = this.map.get(k);
    if (!e) return undefined;
    if (Date.now() > e.exp) { this.map.delete(k); return undefined; }
    return e.v;
  }
  set(k, v) {
    if (this.map.size >= this.max && !this.map.has(k)) this.map.delete(this.map.keys().next().value);
    this.map.set(k, { v, exp: Date.now() + this.ttlMs });
  }
  del(k) { this.map.delete(k); }
  flushAll() { this.map.clear(); }
}

/** Tiempo de "escribiendo…" según el largo de la respuesta: rápido, pero humano. */
export function typingDelay(text) {
  return Math.min(3500, 900 + String(text).length * 12) + rand(0, 400);
}

/**
 * Extrae el texto de un mensaje entrante. Solo cuenta el texto escrito: stickers, fotos,
 * videos, audios, documentos, ubicaciones y contactos se ignoran por completo
 * (aunque la foto traiga un comentario).
 */
export function extractText(message) {
  const m = message?.ephemeralMessage?.message || message?.viewOnceMessage?.message
    || message?.viewOnceMessageV2?.message || message?.documentWithCaptionMessage?.message || message;
  if (!m) return { kind: 'empty' };
  if (m.protocolMessage || m.reactionMessage || m.pollUpdateMessage || m.stickerMessage
    || m.senderKeyDistributionMessage && Object.keys(m).length === 1) return { kind: 'ignore' };
  const text = m.conversation || m.extendedTextMessage?.text || '';
  const quotedId = m.extendedTextMessage?.contextInfo?.stanzaId || null;
  if (text.trim()) return { kind: 'text', text: text.trim().slice(0, 1000), quotedId };
  if (m.audioMessage) return { kind: 'audio' }; // audio o nota de voz
  return { kind: 'media' };
}

/** ¿El mensaje llegó después del corte (vinculación/conexión) y no es demasiado viejo? */
export function isFresh(ts, acceptAfterSec, nowSec, maxAgeSec) {
  if (!ts) return acceptAfterSec !== Number.MAX_SAFE_INTEGER; // sin hora: solo si ya hay conexión
  return ts >= acceptAfterSec && nowSec - ts <= maxAgeSec;
}

export function createWhatsApp({
  pool = null,
  authDir = 'auth_info',
  logger = console,
  onMessage = async () => {},
  onOpen = async () => {},
  maxPerHour = Number(process.env.WA_MAX_PER_HOUR || 400),
  // Tope de mensajes del bot a un mismo chat cada 10 minutos (evita spam si algo falla).
  maxPerChat = Number(process.env.WA_MAX_PER_CHAT || 12),
  // Chats sin ese tope (las encargadas pueden recibir muchos avisos seguidos).
  isUnlimited = () => false,
  manualMuteHours = Number(process.env.MANUAL_MUTE_HOURS || 5),
  maxMessageAgeSec = 10 * 60,
  dryRun = false, // sin conexión: los mensajes se muestran en la consola (pruebas)
} = {}) {
  const silent = pino({ level: 'silent' });
  const retryCache = new TtlCache(60 * 60_000, 600);
  const devicesCache = new TtlCache(5 * 60_000, 400);
  const sentCache = new TtlCache(6 * 60 * 60_000, 500); // mensajes propios, para reintentos de cifrado
  const botIds = new TtlCache(6 * 60 * 60_000, 1000); // ids enviados por el bot (vs. la dueña a mano)
  const seen = new TtlCache(60 * 60_000, 2000);
  const jidByPhone = new Map(); // a qué JID responderle a cada número (algunos llegan como @lid)
  const lidToPhone = new Map();
  const muted = new Map(); // chat -> hasta cuándo el bot no responde
  const inbound = new Map(); // chat -> marcas de tiempo de sus mensajes recientes (anti-bucle)
  const sentTimes = []; // marcas de tiempo de envíos (límite por hora)
  const sentPerChat = new Map(); // chat -> marcas de tiempo de lo que el bot le envió
  const chatChains = new Map(); // chat -> cola de envíos (orden dentro de cada chat)

  let sock = null;
  let auth = null;
  let status = 'starting'; // starting | qr | pairing | open | closed | logged_out
  let qr = null;
  let pairingCode = null;
  let me = null;
  let stopping = false;
  let retries = 0;
  // Solo se atienden mensajes que llegan DESPUÉS de conectarse. Al vincular el número
  // por primera vez, el corte es el instante exacto de la vinculación: los mensajes que
  // ya estaban en el WhatsApp del spa (leídos o pendientes) nunca se responden.
  let linkingInProgress = false; // en este arranque se vinculó un número nuevo
  let linkedAtSec = 0; // momento de la última vinculación nueva
  let acceptAfterSec = Number.MAX_SAFE_INTEGER; // nada se atiende hasta que la conexión abra
  let reconnectTimer = null;
  let sendGate = Promise.resolve(); // la salida a la red es de a un mensaje a la vez
  let lastSendAt = 0;
  let statusSince = Date.now();
  const setStatus = (x) => { if (x !== status) { status = x; statusSince = Date.now(); } };

  const setLid = (lid, pn) => {
    const p = digits(pn);
    if (lid && p.length >= 8) lidToPhone.set(jidNormalizedUser(lid), p);
  };

  /** Número real de quien escribe (aunque WhatsApp lo entregue como @lid). */
  function phoneOf(jid, key) {
    const j = jidNormalizedUser(jid);
    if (j.endsWith('@s.whatsapp.net')) return digits(j);
    const pn = digits(key?.senderPn || key?.participantPn || '');
    if (pn.length >= 8) { setLid(j, pn); return pn; }
    return lidToPhone.get(j) || j; // si no se conoce el número, se usa el identificador tal cual
  }

  function toJid(to) {
    if (String(to).includes('@')) return to;
    return jidByPhone.get(digits(to)) || `${digits(to)}@s.whatsapp.net`;
  }

  function isMuted(chat) {
    const until = muted.get(chat);
    if (!until) return false;
    if (Date.now() > until) { muted.delete(chat); return false; }
    return true;
  }

  /** Anti-bucle: más de 8 mensajes en 1 minuto o 40 en 10 minutos desde un mismo chat. */
  function isFlooding(chat) {
    const now = Date.now();
    const list = (inbound.get(chat) || []).filter((t) => now - t < 10 * 60_000);
    list.push(now);
    inbound.set(chat, list);
    if (inbound.size > 1000) inbound.delete(inbound.keys().next().value);
    const lastMin = list.filter((t) => now - t < 60_000).length;
    if (lastMin > 8 || list.length > 40) {
      muted.set(chat, now + 30 * 60_000);
      logger.warn(`[whatsapp] Demasiados mensajes de ${chat}; lo silencio 30 min (posible bot).`);
      return true;
    }
    return false;
  }

  function hourlyBudgetLeft() {
    const now = Date.now();
    while (sentTimes.length && now - sentTimes[0] > 60 * 60_000) sentTimes.shift();
    return sentTimes.length < maxPerHour;
  }

  function chatBudgetLeft(jid, to) {
    if (isUnlimited(to)) return true;
    const now = Date.now();
    const list = (sentPerChat.get(jid) || []).filter((t) => now - t < 10 * 60_000);
    sentPerChat.set(jid, list);
    if (sentPerChat.size > 3000) sentPerChat.delete(sentPerChat.keys().next().value);
    return list.length < maxPerChat;
  }

  async function waitUntilOpen(maxMs = 20_000) {
    const start = Date.now();
    while (status !== 'open' && !stopping && Date.now() - start < maxMs) await sleep(400);
    return status === 'open' && sock;
  }

  /** Envía un texto con pausas humanas. Devuelve { ok, id }. */
  function sendText(to, text, { typing = true } = {}) {
    if (dryRun) {
      logger.log(`[whatsapp:prueba] → ${to}
${text}
`);
      return Promise.resolve({ ok: true, id: `prueba-${Date.now()}-${rand(0, 1e6)}` });
    }
    const jid = toJid(to);
    const run = async () => {
      if (!(await waitUntilOpen())) {
        logger.error(`[whatsapp] Sin conexión; no se pudo enviar a ${to}.`);
        return { ok: false };
      }
      if (!hourlyBudgetLeft()) {
        logger.error(`[whatsapp] Límite de ${maxPerHour} mensajes/hora alcanzado; no se envió a ${to}.`);
        return { ok: false };
      }
      if (!chatBudgetLeft(jid, to)) {
        logger.warn(`[whatsapp] Tope de ${maxPerChat} mensajes en 10 min para ${to}; no se envía más (anti-spam).`);
        return { ok: false, limited: true };
      }
      try {
        // "escribiendo…" corre en paralelo para cada chat: con mucho flujo nadie espera a los demás.
        if (typing) {
          await sock.sendPresenceUpdate('composing', jid).catch(() => {});
          await sleep(typingDelay(text));
          await sock.sendPresenceUpdate('paused', jid).catch(() => {});
        }
        // La salida a la red sí va de a uno, con una pequeña pausa entre mensajes.
        const deliver = async () => {
          const gap = rand(250, 600) - (Date.now() - lastSendAt);
          if (gap > 0) await sleep(gap);
          // El id se genera antes de enviar, para que el eco de este mensaje nunca
          // se confunda con una respuesta manual de la dueña.
          const messageId = generateMessageIDV2(sock.user?.id);
          botIds.set(messageId, true);
          sentCache.set(messageId, { conversation: text });
          const msg = await Promise.race([
            sock.sendMessage(jid, { text }, { messageId }),
            sleep(20_000).then(() => { throw new Error('tiempo de envío agotado'); }),
          ]);
          lastSendAt = Date.now();
          return msg;
        };
        const pending = sendGate.then(deliver, deliver);
        sendGate = pending.catch(() => {});
        const msg = await pending;
        sentTimes.push(Date.now());
        (sentPerChat.get(jid) || sentPerChat.set(jid, []).get(jid)).push(Date.now());
        if (msg?.key?.id) {
          botIds.set(msg.key.id, true);
          if (msg.message) sentCache.set(msg.key.id, msg.message);
        }
        return { ok: true, id: msg?.key?.id || null };
      } catch (err) {
        logger.error(`[whatsapp] Error enviando a ${to}:`, err.message);
        return { ok: false };
      }
    };
    const prev = chatChains.get(jid) || Promise.resolve();
    const p = prev.then(run, run);
    const tail = p.catch(() => {});
    chatChains.set(jid, tail);
    tail.then(() => { if (chatChains.get(jid) === tail) chatChains.delete(jid); });
    return p;
  }

  async function markRead(key) {
    try {
      await sleep(rand(300, 900));
      await sock?.readMessages([key]);
    } catch { /* no es grave */ }
  }

  async function handleUpsert({ messages, type }) {
    for (const m of messages || []) {
      if (m?.key?.fromMe && m.key.id && m.message) sentCache.set(m.key.id, m.message);
    }
    if (type !== 'notify') return;

    for (const msg of messages || []) {
      const key = msg?.key;
      const chat = key?.remoteJid;
      if (!chat || !key.id || !msg.message) continue;
      // Solo chats individuales: nada de grupos, estados, canales ni difusiones.
      if (!/@(s\.whatsapp\.net|lid)$/.test(chat)) continue;
      if (me && (digits(chat) === digits(me.id) || (me.lid && digits(chat) === digits(me.lid)))) continue;

      // La dueña escribió a mano desde el celular: el bot se calla en ese chat.
      const ts = Number(msg.messageTimestamp?.low ?? msg.messageTimestamp ?? 0);
      // Anterior a la vinculación/conexión, o demasiado viejo: no se toca.
      if (!isFresh(ts, acceptAfterSec, Date.now() / 1000, maxMessageAgeSec)) continue;

      if (key.fromMe) {
        if (botIds.get(key.id)) continue;
        const { kind, text } = extractText(msg.message);
        if (kind !== 'text') continue;
        if (/^\/bot\b/i.test(text)) {
          muted.delete(chat);
          logger.log(`[whatsapp] Bot reactivado en ${chat}.`);
        } else {
          muted.set(chat, Date.now() + manualMuteHours * 60 * 60_000);
          logger.log(`[whatsapp] Atención manual en ${chat}; bot en silencio ${manualMuteHours} h.`);
        }
        continue;
      }

      if (seen.get(key.id)) continue;
      seen.set(key.id, true);


      const parsed = extractText(msg.message);
      if (parsed.kind === 'ignore' || parsed.kind === 'empty') continue;
      if (isMuted(chat) || isFlooding(chat)) continue;

      const phone = phoneOf(chat, key);
      jidByPhone.set(digits(phone) || phone, chat);
      if (jidByPhone.size > 5000) jidByPhone.delete(jidByPhone.keys().next().value);

      markRead(key);
      Promise.resolve(onMessage({
        id: key.id,
        from: phone,
        text: parsed.kind === 'text' ? parsed.text : null,
        media: parsed.kind === 'text' ? null : parsed.kind, // 'audio' | 'media'
        quotedId: parsed.quotedId || null,
        profileName: msg.pushName || '',
        // Antes de responder se revisa otra vez: la dueña pudo intervenir mientras tanto.
        stillAutomatic: () => !isMuted(chat),
      })).catch((err) => logger.error('[whatsapp] Error atendiendo mensaje', err));
    }
  }

  function scheduleReconnect(ms) {
    clearTimeout(reconnectTimer);
    reconnectTimer = setTimeout(connect, ms);
  }

  async function connect() {
    if (stopping) return;
    try { sock?.ev.removeAllListeners(); sock?.end(undefined); } catch { /* ya cerrado */ }
    setStatus('starting');
    qr = null;
    pairingCode = null;

    auth = await loadAuthState({ pool, authDir });
    if (!auth.state.creds.registered) linkingInProgress = true; // va a mostrarse un QR nuevo
    const { version } = await fetchLatestBaileysVersion().catch(() => ({ version: undefined }));

    sock = makeWASocket({
      ...(version ? { version } : {}),
      logger: silent,
      auth: { creds: auth.state.creds, keys: makeCacheableSignalKeyStore(auth.state.keys, silent) },
      browser: Browsers.ubuntu('Chrome'),
      printQRInTerminal: false,
      markOnlineOnConnect: false,
      syncFullHistory: false,
      generateHighQualityLinkPreview: false,
      shouldSyncHistoryMessage: (m) => {
        const T = proto.Message.HistorySyncNotification.HistorySyncType;
        return m?.syncType === T.INITIAL_BOOTSTRAP || m?.syncType === T.PUSH_NAME;
      },
      msgRetryCounterCache: retryCache,
      userDevicesCache: devicesCache,
      getMessage: async (key) => sentCache.get(key.id),
      connectTimeoutMs: 60_000,
      defaultQueryTimeoutMs: 60_000,
      keepAliveIntervalMs: 25_000,
    });

    sock.ev.on('creds.update', () => auth.saveCreds().catch((e) => logger.error('[whatsapp] No se guardó la sesión', e.message)));
    sock.ev.on('chats.phoneNumberShare', ({ lid, jid }) => setLid(lid, jid));
    sock.ev.on('messaging-history.set', ({ chats = [], contacts = [] }) => {
      for (const c of chats) if (c.lidJid && c.pnJid) setLid(c.lidJid, c.pnJid);
      for (const c of contacts) if (c.lid && (c.jid || c.id?.endsWith('@s.whatsapp.net'))) setLid(c.lid, c.jid || c.id);
    });
    sock.ev.on('messages.upsert', (u) => handleUpsert(u).catch((e) => logger.error('[whatsapp] upsert', e)));

    sock.ev.on('connection.update', async ({ connection, lastDisconnect, qr: newQr }) => {
      if (newQr) {
        qr = newQr;
        if (status !== 'pairing') setStatus('qr');
      }
      if (connection === 'open') {
        const openSec = Math.floor(Date.now() / 1000);
        if (linkingInProgress) {
          // Vinculación nueva: el corte es este instante, sin margen.
          linkingInProgress = false;
          linkedAtSec = openSec;
          acceptAfterSec = openSec;
          logger.log('[whatsapp] Número recién vinculado: solo se atienden mensajes nuevos desde ahora.');
        } else {
          // Reconexión de una sesión que ya existía (por ejemplo, un reinicio de Render):
          // se atiende lo que llegó en los últimos 2 minutos, pero nunca nada anterior
          // a la vinculación.
          acceptAfterSec = Math.max(linkedAtSec, openSec - 120);
        }
        setStatus('open');
        qr = null;
        pairingCode = null;
        retries = 0;
        me = sock.user;
        logger.log(`✅ WhatsApp conectado como +${digits(me?.id)}`);
        setTimeout(() => Promise.resolve(onOpen()).catch(() => {}), 3000);
      }
      if (connection === 'close') {
        acceptAfterSec = Number.MAX_SAFE_INTEGER;
        if (stopping) { setStatus('closed'); return; }
        const code = lastDisconnect?.error?.output?.statusCode;
        if (code === DisconnectReason.loggedOut) {
          setStatus('logged_out');
          logger.warn('[whatsapp] La sesión se cerró desde el celular. Hay que vincular de nuevo desde /admin/whatsapp.');
          await auth.clear().catch(() => {});
          scheduleReconnect(3000);
          return;
        }
        setStatus('closed');
        if (code === DisconnectReason.restartRequired) { scheduleReconnect(1500); return; }
        // connectionReplaced: otra sesión tomó el control; esperar más antes de reintentar.
        const base = code === DisconnectReason.connectionReplaced ? 60_000 : 3000;
        retries += 1;
        const wait = Math.min(5 * 60_000, base * 2 ** Math.min(retries - 1, 6)) + rand(0, 2000);
        logger.warn(`[whatsapp] Conexión cerrada (código ${code}); reintento en ${Math.round(wait / 1000)} s.`);
        scheduleReconnect(wait);
      }
    });
  }

  return {
    start() {
      // Vigilante: si la conexión queda colgada (ni abierta ni esperando QR) más de
      // 4 minutos, se fuerza una reconexión. Así el bot se recupera solo.
      setInterval(() => {
        if (stopping) return;
        if (['starting', 'closed'].includes(status) && Date.now() - statusSince > 4 * 60_000) {
          logger.warn(`[whatsapp] Conexión atascada en "${status}"; reconectando.`);
          statusSince = Date.now();
          scheduleReconnect(0);
        }
      }, 60_000).unref();
      return connect().catch((err) => {
        logger.error('[whatsapp] No se pudo iniciar', err);
        scheduleReconnect(10_000);
      });
    },
    async stop() {
      stopping = true;
      clearTimeout(reconnectTimer);
      try { await sendGate; } catch { /* nada */ }
      try { sock?.ev.removeAllListeners(); sock?.end(undefined); } catch { /* nada */ }
    },
    sendText,
    status: () => ({ status, qr, pairingCode, phone: me ? digits(me.id) : null }),

    /** Código de 8 letras para vincular escribiéndolo en el celular (sin escanear QR). */
    async requestPairingCode(phone) {
      if (!sock || status === 'open') throw new Error('WhatsApp ya está conectado');
      if (sock.authState.creds.registered) throw new Error('Ya hay una sesión registrada');
      pairingCode = await sock.requestPairingCode(digits(phone));
      setStatus('pairing');
      return pairingCode;
    },

    /** Desvincula el número (cierra la sesión) y deja listo un QR nuevo. */
    async logout() {
      try { await sock?.logout(); } catch { /* si ya estaba cerrada */ }
      await auth?.clear().catch(() => {});
      setStatus('logged_out');
      scheduleReconnect(2000);
    },

    /** Busca el @lid de un número (para reconocer a las encargadas aunque escriban como @lid). */
    async learnLid(phone) {
      try {
        const [r] = (await sock?.onWhatsApp(`${digits(phone)}@s.whatsapp.net`)) || [];
        if (r?.lid) setLid(r.lid, phone);
        return Boolean(r?.exists);
      } catch { return false; }
    },
  };
}
