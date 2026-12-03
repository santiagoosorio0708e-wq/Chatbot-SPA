import crypto from 'node:crypto';
import express from 'express';
import { addDays, fmt12, fmtDate, todayIn } from './parsers.js';
import { extractMessages, isValidSignature } from './whatsapp.js';

const escapeHtml = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => (
  { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

function safeEqual(a, b) {
  const x = Buffer.from(String(a || ''));
  const y = Buffer.from(String(b || ''));
  return x.length > 0 && x.length === y.length && crypto.timingSafeEqual(x, y);
}

export function createApp({ conversation, whatsapp, scheduler, desk, config, logger = console }) {
  const app = express();
  app.use(express.json({ verify: (req, _res, buf) => { req.rawBody = buf; } }));

  // Mensajes de una misma clienta se procesan en orden, uno tras otro.
  const queues = new Map();
  const seen = new Set();

  function enqueue(phone, task) {
    const prev = queues.get(phone) || Promise.resolve();
    const next = prev.then(task).catch((err) => logger.error('[queue]', err));
    queues.set(phone, next);
    next.finally(() => { if (queues.get(phone) === next) queues.delete(phone); });
    return next;
  }

  /** Decide quién atiende el mensaje: respuesta de encargada, encargada o clienta. */
  async function route({ from, text, buttonId, profileName }) {
    if (desk.isResponse(buttonId)) return desk.handleResponse(from, buttonId);
    const workerId = desk.workerFor(from);
    if (workerId) return text ? desk.handleText(workerId, text) : [];
    if (!text) return ['Por ahora solo puedo leer mensajes de texto 🙏. Escribe *menu* para ver las opciones.'];
    return conversation.handle(from, text, profileName);
  }

  app.get('/', (_req, res) => res.send('Chatbot Spa activo ✅'));

  app.get('/health', async (_req, res) => {
    try {
      await scheduler.getConfig();
      res.json({ ok: true });
    } catch {
      res.status(503).json({ ok: false, scheduler: 'down' });
    }
  });

  // Verificación del webhook (Meta lo llama una sola vez al configurarlo).
  app.get('/webhook', (req, res) => {
    const mode = req.query['hub.mode'];
    const token = req.query['hub.verify_token'];
    if (mode === 'subscribe' && config.verifyToken && token === config.verifyToken) {
      return res.status(200).send(req.query['hub.challenge']);
    }
    return res.sendStatus(403);
  });

  // Mensajes entrantes de WhatsApp.
  app.post('/webhook', (req, res) => {
    if (!isValidSignature(req.rawBody, req.get('x-hub-signature-256'), config.appSecret)) {
      return res.sendStatus(401);
    }
    res.sendStatus(200); // Meta exige respuesta rápida; procesamos después.

    for (const msg of extractMessages(req.body)) {
      if (seen.has(msg.id)) continue; // Meta a veces reenvía el mismo mensaje
      seen.add(msg.id);
      if (seen.size > 2000) seen.delete(seen.values().next().value);

      if (desk.workerFor(msg.from)) desk.noteInbound(msg.from);

      enqueue(msg.from, async () => {
        whatsapp.markAsReadTyping(msg.id); // "escribiendo…" mientras respondemos
        const replies = await route(msg);
        for (const r of replies) await whatsapp.sendText(msg.from, r);
      });
    }
  });

  // Simulador para probar el bot sin WhatsApp (desactivado por defecto).
  app.post('/simulate', async (req, res) => {
    if (!config.enableSimulator || !safeEqual(req.get('x-admin-token'), config.adminToken)) {
      return res.sendStatus(404);
    }
    const { from = 'simulador', text = '', buttonId = null } = req.body || {};
    const replies = await enqueue(String(from), () => route({ from: String(from), text: String(text), buttonId }));
    res.json({ replies });
  });

  // Agenda del día para las encargadas: /admin?token=XXXX&fecha=2026-12-04
  app.get('/admin', async (req, res) => {
    if (!safeEqual(req.query.token, config.adminToken)) return res.sendStatus(404);
    const today = todayIn(config.timezone);
    const fecha = /^\d{4}-\d{2}-\d{2}$/.test(req.query.fecha || '') ? req.query.fecha : today;
    try {
      const [cfg, list] = await Promise.all([scheduler.getConfig(), scheduler.dayAgenda(fecha)]);
      const tk = encodeURIComponent(req.query.token);
      const cols = cfg.workers.map((w) => {
        const rows = list.filter((a) => a.worker === w.id).map((a) => `
          <li><b>${fmt12(a.start)} – ${fmt12(a.end)}</b>${a.status === 'pending' ? ' <span title="La encargada aún no responde">⏳ pendiente</span>' : ' ✅'}<br>${escapeHtml(a.client_name)}
          <br><a href="https://wa.me/${escapeHtml(a.client_phone)}">+${escapeHtml(a.client_phone)}</a> · #${a.id}</li>`).join('');
        return `<section><h2>${escapeHtml(w.name)}</h2><ul>${rows || '<li class="empty">Sin citas</li>'}</ul></section>`;
      }).join('');
      res.send(`<!doctype html><html lang="es"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1"><title>Agenda ${fecha}</title>
<style>body{font-family:system-ui,sans-serif;margin:1rem;background:#faf7f5;color:#222}
nav{display:flex;gap:1rem;align-items:center;margin-bottom:1rem}nav a{text-decoration:none}
main{display:grid;grid-template-columns:repeat(auto-fit,minmax(220px,1fr));gap:1rem}
section{background:#fff;border-radius:12px;padding:.75rem 1rem;box-shadow:0 1px 3px #0001}
ul{list-style:none;padding:0}li{padding:.5rem 0;border-bottom:1px solid #eee}.empty{color:#999}</style></head>
<body><nav><a href="?token=${tk}&fecha=${addDays(fecha, -1)}">◀</a>
<h1 style="margin:0;font-size:1.2rem">Agenda del ${escapeHtml(fmtDate(fecha))}</h1>
<a href="?token=${tk}&fecha=${addDays(fecha, 1)}">▶</a><a href="?token=${tk}">Hoy</a></nav>
<main>${cols}</main></body></html>`);
    } catch (err) {
      logger.error('[admin]', err);
      res.status(500).send('Error consultando la agenda');
    }
  });

  return app;
}
