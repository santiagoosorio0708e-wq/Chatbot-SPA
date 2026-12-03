import crypto from 'node:crypto';
import express from 'express';
import { renderAdminPage } from './adminPage.js';
import { todayIn } from './parsers.js';
import { extractMessages, isValidSignature } from './whatsapp.js';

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
      const [h, m] = new Intl.DateTimeFormat('en-GB', {
        timeZone: config.timezone, hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
      }).format(new Date()).split(':').map(Number);
      res.set('Cache-Control', 'no-store');
      res.send(renderAdminPage({
        fecha, today, nowMin: h * 60 + m, cfg, list,
        token: String(req.query.token), businessName: config.businessName || 'Spa',
      }));
    } catch (err) {
      logger.error('[admin]', err);
      res.status(500).send('Error consultando la agenda');
    }
  });

  return app;
}
