export const config = {
  port: Number(process.env.PORT || 3000),
  schedulerUrl: process.env.SCHEDULER_URL || 'http://127.0.0.1:8000',
  timezone: process.env.TZ_NEGOCIO || 'America/Bogota',
  businessName: process.env.BUSINESS_NAME || 'Spa Diosa',

  // WhatsApp Cloud API (Meta)
  whatsappToken: process.env.WHATSAPP_TOKEN || '',
  phoneNumberId: process.env.WHATSAPP_PHONE_NUMBER_ID || '',
  verifyToken: process.env.WHATSAPP_VERIFY_TOKEN || '',
  appSecret: process.env.WHATSAPP_APP_SECRET || '',
  graphVersion: process.env.GRAPH_API_VERSION || 'v23.0',

  // Números de WhatsApp de las encargadas (con código de país, ej. 573001234567).
  // Si una no tiene número, sus citas se confirman solas sin preguntarle.
  workerPhones: {
    yuri: process.env.WORKER_PHONE_YURI || '',
    ivon: process.env.WORKER_PHONE_IVON || '',
    maria: process.env.WORKER_PHONE_MARIA || '',
  },
  // Plantilla aprobada en Meta para avisar a las encargadas fuera de la ventana de 24 h.
  workerTemplate: {
    name: process.env.WORKER_TEMPLATE_NAME || '',
    lang: process.env.WORKER_TEMPLATE_LANG || 'es',
  },

  // Panel de agenda para las encargadas y simulador de pruebas
  adminToken: process.env.ADMIN_TOKEN || '',
  enableSimulator: process.env.ENABLE_SIMULATOR === 'true',

  // Minutos sin escribir tras los cuales la conversación vuelve al inicio
  sessionTtlMin: Number(process.env.SESSION_TTL_MINUTES || 30),

  // Render (plan gratuito) apaga el servicio tras 15 min sin visitas; el bot se
  // visita solo cada 10 min para responder siempre al instante.
  keepAliveUrl: process.env.KEEP_ALIVE === 'false' ? '' : (process.env.KEEP_ALIVE_URL || process.env.RENDER_EXTERNAL_URL || ''),
};
