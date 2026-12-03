export const config = {
  port: Number(process.env.PORT || 3000),
  schedulerUrl: process.env.SCHEDULER_URL || 'http://127.0.0.1:8000',
  timezone: process.env.TZ_NEGOCIO || 'America/Bogota',
  businessName: process.env.BUSINESS_NAME || 'Spa Diosa',

  // La sesión de WhatsApp se guarda en esta base de datos (la misma de las citas).
  // Sin ella se guarda en la carpeta WA_AUTH_DIR (solo para pruebas en tu computador).
  databaseUrl: process.env.DATABASE_URL || '',
  waAuthDir: process.env.WA_AUTH_DIR || 'auth_info',
  // WHATSAPP=off arranca sin conectarse (útil para probar con el simulador).
  whatsappEnabled: process.env.WHATSAPP !== 'off',

  // Números de WhatsApp de las encargadas (con código de país, ej. 573001234567).
  // Si una no tiene número, sus citas se confirman solas sin preguntarle.
  workerPhones: {
    yuri: process.env.WORKER_PHONE_YURI || '',
    ivon: process.env.WORKER_PHONE_IVON || '',
    maria: process.env.WORKER_PHONE_MARIA || '',
  },

  // Panel de agenda, vinculación de WhatsApp y simulador de pruebas
  adminToken: process.env.ADMIN_TOKEN || '',
  enableSimulator: process.env.ENABLE_SIMULATOR === 'true',

  // Minutos sin escribir tras los cuales la conversación vuelve al inicio
  sessionTtlMin: Number(process.env.SESSION_TTL_MINUTES || 30),

  // Render (plan gratuito) apaga el servicio tras 15 min sin visitas; el bot se
  // visita solo cada 10 min para seguir conectado a WhatsApp y responder al instante.
  keepAliveUrl: process.env.KEEP_ALIVE === 'false' ? '' : (process.env.KEEP_ALIVE_URL || process.env.RENDER_EXTERNAL_URL || ''),
};
