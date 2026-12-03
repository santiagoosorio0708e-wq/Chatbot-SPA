// Punto de arranque: conecta los adaptadores con los casos de uso.
//
//   domain/       reglas puras (fechas, horas, servicios, respuestas SI/NO)
//   application/  casos de uso (conversación con clientas, encargadas, enrutador) y puertos
//   adapters/     agenda por HTTP, WhatsApp (Baileys + sesión en Postgres), web (Express)
//
// Este es el único archivo que sabe qué piezas concretas se usan.
import { createHttpAgendaClient } from './adapters/agenda/httpAgendaClient.js';
import { createApp } from './adapters/http/server.js';
import { createWhatsApp } from './adapters/whatsapp/baileysClient.js';
import { acquireSingleInstanceLock, createPool } from './adapters/whatsapp/postgresSession.js';
import { createConversation } from './application/clientConversation.js';
import { createMessageRouter } from './application/messageRouter.js';
import { createWorkerDesk } from './application/workerDesk.js';
import { config } from './config.js';

// ---------- adaptadores de salida ----------
const agenda = createHttpAgendaClient(config.schedulerUrl);
const pool = createPool(config.databaseUrl);

let router;
const whatsapp = createWhatsApp({
  pool,
  authDir: config.waAuthDir,
  dryRun: !config.whatsappEnabled,
  isUnlimited: (to) => Boolean(desk.workerFor(to)),
  onMessage: (msg) => router.handleIncoming(msg),
  // Aprender el identificador interno (@lid) de cada encargada para reconocerla siempre.
  onOpen: async () => { for (const p of desk.phones()) await whatsapp.learnLid(p); },
});

// ---------- casos de uso ----------
const desk = createWorkerDesk({
  agenda,
  messaging: whatsapp,
  workerPhones: config.workerPhones,
  businessName: config.businessName,
  timezone: config.timezone,
});
const conversation = createConversation({
  agenda,
  timezone: config.timezone,
  businessName: config.businessName,
  sessionTtlMin: config.sessionTtlMin,
  needsConfirmation: desk.hasPhone,
  onBooked: desk.notifyNewAppointment,
  onCancelled: desk.notifyCancellation,
});
router = createMessageRouter({ conversation, desk, messaging: whatsapp });

// ---------- adaptador de entrada web ----------
const app = createApp({ router, agenda, whatsapp, config });

let lock = null;
const server = app.listen(config.port, async () => {
  console.log(`Bot escuchando en el puerto ${config.port}`);
  if (!config.adminToken) console.warn('⚠️  Falta ADMIN_TOKEN: el panel y la vinculación de WhatsApp quedan desactivados.');
  for (const [id, phone] of Object.entries(config.workerPhones)) {
    if (!phone) console.warn(`⚠️  Sin WORKER_PHONE_${id.toUpperCase()}: las citas de ${id} se confirman solas.`);
  }

  if (config.keepAliveUrl) {
    setInterval(() => fetch(`${config.keepAliveUrl}/health`).catch(() => {}), 10 * 60_000);
    console.log(`Keep-alive activo: ${config.keepAliveUrl}/health cada 10 min`);
  }

  if (!config.whatsappEnabled) {
    console.warn('⚠️  WHATSAPP=off: no se conecta a WhatsApp; los mensajes se muestran aquí.');
    return;
  }
  for (let attempt = 1; !shuttingDown; attempt++) {
    try {
      lock = await acquireSingleInstanceLock(pool);
      if (!shuttingDown) whatsapp.start();
      return;
    } catch (err) {
      console.error(`No se pudo tomar el candado de WhatsApp (intento ${attempt}):`, err.message);
      await new Promise((r) => setTimeout(r, Math.min(60_000, 5000 * attempt)));
    }
  }
});

// Render envía SIGTERM al desplegar: cerrar WhatsApp con calma y soltar el candado
// para que la versión nueva se conecte sin que haya dos sesiones a la vez.
let shuttingDown = false;
async function shutdown(signal) {
  if (shuttingDown) return;
  shuttingDown = true;
  console.log(`${signal} recibido: cerrando WhatsApp…`);
  const force = setTimeout(() => process.exit(0), 10_000);
  force.unref();
  await whatsapp.stop().catch(() => {});
  await lock?.release().catch(() => {});
  await pool?.end().catch(() => {});
  server.close(() => process.exit(0));
}
process.on('SIGTERM', () => shutdown('SIGTERM'));
process.on('SIGINT', () => shutdown('SIGINT'));
// Un error inesperado en un mensaje nunca debe tumbar el bot: se registra y se sigue atendiendo.
process.on('unhandledRejection', (err) => console.error('[error no controlado]', err));
process.on('uncaughtException', (err) => console.error('[excepción no controlada]', err));
