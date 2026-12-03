import { config } from './config.js';
import { createConversation } from './conversation.js';
import { createSchedulerClient } from './schedulerClient.js';
import { createApp } from './server.js';
import { createWhatsApp } from './whatsapp.js';
import { createWorkerDesk } from './workers.js';

const scheduler = createSchedulerClient(config.schedulerUrl);
const whatsapp = createWhatsApp({
  token: config.whatsappToken,
  phoneNumberId: config.phoneNumberId,
  graphVersion: config.graphVersion,
});
const desk = createWorkerDesk({
  scheduler,
  whatsapp,
  workerPhones: config.workerPhones,
  template: config.workerTemplate,
  businessName: config.businessName,
  timezone: config.timezone,
});
const conversation = createConversation({
  scheduler,
  timezone: config.timezone,
  businessName: config.businessName,
  sessionTtlMin: config.sessionTtlMin,
  needsConfirmation: desk.hasPhone,
  onBooked: desk.notifyNewAppointment,
  onCancelled: desk.notifyCancellation,
});

const app = createApp({ conversation, whatsapp, scheduler, desk, config });

app.listen(config.port, () => {
  console.log(`Bot escuchando en el puerto ${config.port}`);
  if (!config.whatsappToken) console.warn('⚠️  Falta WHATSAPP_TOKEN: no se enviarán mensajes reales.');
  if (!config.appSecret) console.warn('⚠️  Falta WHATSAPP_APP_SECRET: no se valida la firma de Meta.');
  for (const [id, phone] of Object.entries(config.workerPhones)) {
    if (!phone) console.warn(`⚠️  Sin WORKER_PHONE_${id.toUpperCase()}: las citas de ${id} se confirman solas.`);
  }

  if (config.keepAliveUrl) {
    const ping = () => fetch(`${config.keepAliveUrl}/health`).catch(() => {});
    setInterval(ping, 10 * 60_000);
    console.log(`Keep-alive activo: ${config.keepAliveUrl}/health cada 10 min`);
  }
});
