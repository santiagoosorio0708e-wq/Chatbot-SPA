import crypto from 'node:crypto';
import express from 'express';
import QRCode from 'qrcode';
import { renderAdminPage, renderWhatsAppPage } from './adminPage.js';
import { todayIn } from './parsers.js';

function safeEqual(a, b) {
  const x = Buffer.from(String(a || ''));
  const y = Buffer.from(String(b || ''));
  return x.length > 0 && x.length === y.length && crypto.timingSafeEqual(x, y);
}

export function createApp({ conversation, whatsapp, scheduler, desk, config, logger = console }) {
  const app = express();
  app.use(express.json());
  app.use(express.urlencoded({ extended: false }));

  // Mensajes de una misma persona se procesan en orden, uno tras otro.
  const queues = new Map();
  function enqueue(key, task) {
    const prev = queues.get(key) || Promise.resolve();
    const next = prev.then(task).catch((err) => { logger.error('[cola]', err); return []; });
    queues.set(key, next);
    next.finally(() => { if (queues.get(key) === next) queues.delete(key); });
    return next;
  }

  /** Decide quién atiende el mensaje: una encargada o una clienta. */
  async function route({ from, text, quotedId, profileName, media = null }) {
    const workerId = desk.workerFor(from);
    if (workerId) return text ? desk.handleText(workerId, text, quotedId) : []; // encargadas: solo texto de citas
    // Audios de clientas: se les pide escribir. Stickers, fotos, videos, etc.: se ignoran.
    if (!text) return media === 'audio' ? conversation.handleAudio(from) : [];
    return conversation.handle(from, text, profileName);
  }

  /** Mensaje entrante de WhatsApp (lo llama la conexión de whatsapp.js). */
  async function handleIncoming(msg) {
    await enqueue(msg.from, async () => {
      const replies = await route(msg);
      for (const r of replies) {
        if (msg.stillAutomatic && !msg.stillAutomatic()) return; // la dueña tomó el chat
        await whatsapp.sendText(msg.from, r);
      }
    });
  }

  const requireToken = (req, res, next) => {
    const token = req.query.token || req.body?.token;
    if (!safeEqual(token, config.adminToken)) return res.sendStatus(404);
    req.token = String(token);
    res.set('Cache-Control', 'no-store');
    next();
  };

  app.get('/', (_req, res) => res.send('Chatbot Spa activo ✅'));

  // Render revisa esta ruta: responde bien aunque WhatsApp esté desvinculado,
  // para que Render no reinicie el servicio en bucle mientras se escanea el QR.
  app.get('/health', async (_req, res) => {
    try {
      await scheduler.getConfig();
      res.json({ ok: true, whatsapp: whatsapp.status().status });
    } catch {
      res.status(503).json({ ok: false, scheduler: 'down' });
    }
  });

  // Simulador para probar el bot sin WhatsApp (desactivado por defecto).
  app.post('/simulate', async (req, res) => {
    if (!config.enableSimulator || !safeEqual(req.get('x-admin-token'), config.adminToken)) {
      return res.sendStatus(404);
    }
    const { from = 'simulador', text = '', quotedId = null, media = null } = req.body || {};
    const replies = await enqueue(String(from), () => route({
      from: String(from), text: media ? null : String(text), quotedId, media,
    }));
    res.json({ replies });
  });

  // Agenda del día: /admin?token=XXXX&fecha=2026-12-04
  app.get('/admin', requireToken, async (req, res) => {
    const today = todayIn(config.timezone);
    const fecha = /^\d{4}-\d{2}-\d{2}$/.test(req.query.fecha || '') ? req.query.fecha : today;
    try {
      const [cfg, list] = await Promise.all([scheduler.getConfig(), scheduler.dayAgenda(fecha)]);
      const [h, m] = new Intl.DateTimeFormat('en-GB', {
        timeZone: config.timezone, hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
      }).format(new Date()).split(':').map(Number);
      res.send(renderAdminPage({
        fecha, today, nowMin: h * 60 + m, cfg, list, token: req.token,
        businessName: config.businessName || 'Spa', waStatus: whatsapp.status().status,
      }));
    } catch (err) {
      logger.error('[admin]', err);
      res.status(500).send('Error consultando la agenda');
    }
  });

  // Vincular el número del spa: QR o código de 8 letras.
  app.get('/admin/whatsapp', requireToken, async (req, res) => {
    const st = whatsapp.status();
    const qrSvg = st.qr ? await QRCode.toString(st.qr, { type: 'svg', margin: 1, width: 280 }) : null;
    res.send(renderWhatsAppPage({
      ...st, qrSvg, token: req.token, businessName: config.businessName || 'Spa',
      error: req.query.error ? String(req.query.error) : null,
    }));
  });

  app.post('/admin/whatsapp/pair', requireToken, async (req, res) => {
    const tk = encodeURIComponent(req.token);
    try {
      await whatsapp.requestPairingCode(String(req.body.phone || ''));
      res.redirect(303, `/admin/whatsapp?token=${tk}`);
    } catch (err) {
      res.redirect(303, `/admin/whatsapp?token=${tk}&error=${encodeURIComponent(err.message)}`);
    }
  });

  app.post('/admin/whatsapp/logout', requireToken, async (req, res) => {
    await whatsapp.logout();
    res.redirect(303, `/admin/whatsapp?token=${encodeURIComponent(req.token)}`);
  });

  app.handleIncoming = handleIncoming;
  return app;
}
