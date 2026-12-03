import assert from 'node:assert/strict';
import { test } from 'node:test';
import { digits, extractText, typingDelay } from '../src/adapters/whatsapp/baileysClient.js';

test('extrae el texto de los distintos tipos de mensaje', () => {
  assert.deepEqual(extractText({ conversation: ' hola ' }), { kind: 'text', text: 'hola', quotedId: null });
  assert.deepEqual(
    extractText({ extendedTextMessage: { text: 'si', contextInfo: { stanzaId: 'ABC' } } }),
    { kind: 'text', text: 'si', quotedId: 'ABC' },
  );
  assert.equal(extractText({ ephemeralMessage: { message: { conversation: 'x' } } }).text, 'x');
  assert.equal(extractText({ imageMessage: { caption: 'mi foto' } }).kind, 'media'); // fotos: se ignoran aunque traigan texto
  assert.equal(extractText({ audioMessage: { ptt: true } }).kind, 'audio');
  assert.equal(extractText({ imageMessage: {} }).kind, 'media');
  assert.equal(extractText({ reactionMessage: { text: '👍' } }).kind, 'ignore');
  assert.equal(extractText({ stickerMessage: {} }).kind, 'ignore');
  assert.equal(extractText({ protocolMessage: {} }).kind, 'ignore');
});

test('el tiempo de "escribiendo…" es humano pero corto', () => {
  for (const t of ['ok', 'x'.repeat(200), 'x'.repeat(5000)]) {
    const ms = typingDelay(t);
    assert.ok(ms >= 900 && ms <= 3900, `${ms}`);
  }
});

test('digits limpia JIDs y números', () => {
  assert.equal(digits('573001112233@s.whatsapp.net'), '573001112233');
  assert.equal(digits('573001112233:12@s.whatsapp.net'), '573001112233');
  assert.equal(digits('+57 300 111 2233'), '573001112233');
});

test('solo se atienden mensajes posteriores a la vinculación', async () => {
  const { isFresh } = await import('../src/adapters/whatsapp/baileysClient.js');
  const linked = 1_000_000;
  const MAX = 600;
  assert.equal(isFresh(linked - 1, linked, linked + 5, MAX), false); // llegó antes de vincular
  assert.equal(isFresh(linked - 3600, linked, linked + 5, MAX), false); // pendiente de hace una hora
  assert.equal(isFresh(linked, linked, linked + 5, MAX), true);
  assert.equal(isFresh(linked + 30, linked, linked + 31, MAX), true); // mensaje nuevo
  assert.equal(isFresh(linked + 30, Number.MAX_SAFE_INTEGER, linked + 31, MAX), false); // aún sin conexión
  assert.equal(isFresh(linked + 30, linked, linked + 30 + 3600, MAX), false); // demasiado viejo
});
