// Integración con WhatsApp Cloud API (Meta).
import crypto from 'node:crypto';

export function createWhatsApp({ token, phoneNumberId, graphVersion, logger = console }) {
  async function sendText(to, body) {
    if (!token || !phoneNumberId) {
      logger.warn(`[whatsapp] Sin credenciales; mensaje para ${to} no enviado:\n${body}`);
      return;
    }
    const res = await fetch(`https://graph.facebook.com/${graphVersion}/${phoneNumberId}/messages`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        messaging_product: 'whatsapp',
        recipient_type: 'individual',
        to,
        type: 'text',
        text: { preview_url: false, body },
      }),
    });
    if (!res.ok) {
      logger.error(`[whatsapp] Error ${res.status} enviando a ${to}: ${await res.text()}`);
    }
  }

  async function markAsRead(messageId) {
    if (!token || !phoneNumberId) return;
    await fetch(`https://graph.facebook.com/${graphVersion}/${phoneNumberId}/messages`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ messaging_product: 'whatsapp', status: 'read', message_id: messageId }),
    }).catch(() => {});
  }

  return { sendText, markAsRead };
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
        if (msg.type === 'text') text = msg.text?.body;
        else if (msg.type === 'interactive') {
          text = msg.interactive?.button_reply?.title || msg.interactive?.list_reply?.title;
        } else if (msg.type === 'button') text = msg.button?.text;
        out.push({ id: msg.id, from: msg.from, text, type: msg.type, profileName: names[msg.from] });
      }
    }
  }
  return out;
}
