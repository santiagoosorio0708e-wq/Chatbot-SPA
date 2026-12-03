// Caso de uso de entrada: decide quién atiende cada mensaje y envía las respuestas.
//
//   encargada → escritorio de encargadas (solo respuestas de citas)
//   clienta   → conversación (texto) o aviso de audio; fotos y stickers se ignoran
//
// Los mensajes de una misma persona se procesan en orden, uno tras otro.

/**
 * @param {object} deps
 * @param {ReturnType<import('./clientConversation.js').createConversation>} deps.conversation
 * @param {ReturnType<import('./workerDesk.js').createWorkerDesk>} deps.desk
 * @param {import('./ports.js').MessagingPort} deps.messaging
 */
export function createMessageRouter({ conversation, desk, messaging, logger = console }) {
  const queues = new Map();
  function enqueue(key, task) {
    const prev = queues.get(key) || Promise.resolve();
    const next = prev.then(task).catch((err) => { logger.error('[cola]', err); return []; });
    queues.set(key, next);
    next.finally(() => { if (queues.get(key) === next) queues.delete(key); });
    return next;
  }

  /** Respuestas para un mensaje (sin enviarlas). */
  async function route({ from, text, quotedId, profileName, media = null }) {
    const workerId = desk.workerFor(from);
    if (workerId) return text ? desk.handleText(workerId, text, quotedId) : []; // encargadas: solo texto de citas
    // Audios de clientas: se les pide escribir. Stickers, fotos, videos, etc.: se ignoran.
    if (!text) return media === 'audio' ? conversation.handleAudio(from) : [];
    return conversation.handle(from, text, profileName);
  }

  return {
    /**
     * Mensaje entrante de WhatsApp: calcula las respuestas y las envía.
     * @param {import('./ports.js').IncomingMessage} msg
     */
    async handleIncoming(msg) {
      await enqueue(msg.from, async () => {
        const replies = await route(msg);
        for (const r of replies) {
          if (msg.stillAutomatic && !msg.stillAutomatic()) return; // la dueña tomó el chat
          await messaging.sendText(msg.from, r);
        }
      });
    },

    /** Para el simulador: devuelve las respuestas en vez de enviarlas. */
    simulate: (msg) => enqueue(msg.from, () => route(msg)),
  };
}
