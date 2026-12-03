export const config = {
  port: Number(process.env.PORT || 3000),
  schedulerUrl: process.env.SCHEDULER_URL || 'http://127.0.0.1:8000',
  timezone: process.env.TZ_NEGOCIO || 'America/Bogota',
  businessName: process.env.BUSINESS_NAME || 'el Spa',

  // WhatsApp Cloud API (Meta)
  whatsappToken: process.env.WHATSAPP_TOKEN || '',
  phoneNumberId: process.env.WHATSAPP_PHONE_NUMBER_ID || '',
  verifyToken: process.env.WHATSAPP_VERIFY_TOKEN || '',
  appSecret: process.env.WHATSAPP_APP_SECRET || '',
  graphVersion: process.env.GRAPH_API_VERSION || 'v23.0',

  // Panel de agenda para las encargadas y simulador de pruebas
  adminToken: process.env.ADMIN_TOKEN || '',
  enableSimulator: process.env.ENABLE_SIMULATOR === 'true',

  // Minutos sin escribir tras los cuales la conversación vuelve al inicio
  sessionTtlMin: Number(process.env.SESSION_TTL_MINUTES || 30),
};
