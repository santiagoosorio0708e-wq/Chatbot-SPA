import { config } from './config.js';
import { createConversation } from './conversation.js';
import { createSchedulerClient } from './schedulerClient.js';
import { createApp } from './server.js';
import { createWhatsApp } from './whatsapp.js';

const scheduler = createSchedulerClient(config.schedulerUrl);
const conversation = createConversation({
  scheduler,
  timezone: config.timezone,
  businessName: config.businessName,
  sessionTtlMin: config.sessionTtlMin,
});
const whatsapp = createWhatsApp({
  token: config.whatsappToken,
  phoneNumberId: config.phoneNumberId,
  graphVersion: config.graphVersion,
});

const app = createApp({ conversation, whatsapp, scheduler, config });

app.listen(config.port, () => {
  console.log(`Bot escuchando en el puerto ${config.port}`);
  if (!config.whatsappToken) console.warn('⚠️  Falta WHATSAPP_TOKEN: no se enviarán mensajes reales.');
  if (!config.appSecret) console.warn('⚠️  Falta WHATSAPP_APP_SECRET: no se valida la firma de Meta.');
});
