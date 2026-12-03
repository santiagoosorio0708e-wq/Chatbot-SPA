// Integración con WhatsApp Cloud API (Meta).
import crypto from 'node:crypto';

export function createWhatsApp({ token, phoneNumberId, graphVersion, logger = console }) {
  async function post(payload) {
    if (!token || !phoneNumberId) {
      logger.warn(`[whatsapp] Sin credenciales; no se envió a ${payload.to || '-'}:`, JSON.stringify(payload));
      return { ok: false };
    }
    try {
      const res = await fetch(`https://graph.facebook.com/${graphVersion}/${phoneNumberId}/messages`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ messaging_product: 'whatsapp', ...payload }),
      });
      const body = await res.json().catch(() => ({}));
      if (!res.ok) logger.error(`[whatsapp] Error ${res.status} (${payload.type || 'status'} a ${payload.to || '-'}):`, JSON.stringify(body));
      return { ok: res.ok, status: res.status, body };
    } catch (err) {
      logger.error('[whatsapp] Error de red', err);
      return { ok: false };
    }
  }

  return {
    sendText: (to, body) => post({
      recipient_type: 'individual', to, type: 'text', text: { preview_url: false, body },
    }),

    /** Mensaje con botones de respuesta (máx. 3 botones, título de máx. 20 caracteres). */
    sendButtons: (to, body, buttons) => post({
      recipient_type: 'individual',
      to,
      type: 'interactive',
      interactive: {
        type: 'button',
        body: { text: body },
        action: { buttons: buttons.map((b) => ({ type: 'reply', reply: { id: b.id, title: b.title } })) },
      },
    }),

    /** Plantilla aprobada por Meta, con variables {{1}}, {{2}}... y botones de respuesta rápida. */
    sendTemplate: (to, name, lang, bodyParams, buttonPayloads = []) => post({
      to,
      type: 'template',
      template: {
        name,
        language: { code: lang },
        components: [
          { type: 'body', parameters: bodyParams.map((text) => ({ type: 'text', text: String(text) })) },
          ...buttonPayloads.map((payload, index) => ({
            type: 'button', sub_type: 'quick_reply', index: String(index), parameters: [{ type: 'payload', payload }],
          })),
        ],
      },
    }),

    /** Marca el mensaje como leído y muestra "escribiendo…" mientras preparamos la respuesta. */
    markAsReadTyping: (messageId) => post({
      status: 'read', message_id: messageId, typing_indicator: { type: 'text' },
    }),
  };
}

/** Verifica que el webhook realmente venga de Meta (cabecera X-Hub-Signature-256). */
export function isValidSignature(rawBody, header, appSecret) {
  if (!appSecret) return true; // sin secreto configurado no se valida (solo para desarrollo)
  if (!header || !rawBody) return false;
  const expected = `sha256=${crypto.createHmac('sha256', appSecret).update(rawBody).digest('hex')}`;
  const a = Buffer.from(expected);
  const b = Buffer.from(header);
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

/** Extrae los mensajes entrantes del payload del webhook. */
export function extractMessages(payload) {
  const out = [];
  for (const entry of payload?.entry || []) {
    for (const change of entry.changes || []) {
      const value = change.value || {};
      const names = Object.fromEntries((value.contacts || []).map((c) => [c.wa_id, c.profile?.name]));
      for (const msg of value.messages || []) {
        let text = null;
        let buttonId = null;
        if (msg.type === 'text') {
          text = msg.text?.body;
        } else if (msg.type === 'interactive') {
          const reply = msg.interactive?.button_reply || msg.interactive?.list_reply;
          text = reply?.title;
          buttonId = reply?.id;
        } else if (msg.type === 'button') { // botón de una plantilla
          text = msg.button?.text;
          buttonId = msg.button?.payload;
        }
        out.push({ id: msg.id, from: msg.from, text, buttonId, type: msg.type, profileName: names[msg.from] });
      }
    }
  }
  return out;
}
