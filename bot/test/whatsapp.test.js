import assert from 'node:assert/strict';
import { test } from 'node:test';
import { digits, extractText, typingDelay } from '../src/whatsapp.js';

test('extrae el texto de los distintos tipos de mensaje', () => {
  assert.deepEqual(extractText({ conversation: ' hola ' }), { kind: 'text', text: 'hola', quotedId: null });
  assert.deepEqual(
    extractText({ extendedTextMessage: { text: 'si', contextInfo: { stanzaId: 'ABC' } } }),
    { kind: 'text', text: 'si', quotedId: 'ABC' },
  );
  assert.equal(extractText({ ephemeralMessage: { message: { conversation: 'x' } } }).text, 'x');
  assert.equal(extractText({ imageMessage: { caption: 'mi foto' } }).kind, 'media'); // fotos: se ignoran aunque traigan texto
  assert.equal(extractText({ audioMessage: {} }).kind, 'media');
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
