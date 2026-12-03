import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createMessageRouter } from '../src/application/messageRouter.js';

function setup() {
  const sent = [];
  const router = createMessageRouter({
    conversation: {
      handle: async (from, text) => [`eco: ${text}`],
      handleAudio: () => ['escríbeme, por favor'],
    },
    desk: {
      workerFor: (from) => (from === 'YURI' ? 'yuri' : null),
      handleText: async (worker, text) => (text === 'si' ? [`${worker} aceptó`] : []),
    },
    messaging: { sendText: async (to, text) => { sent.push([to, text]); return { ok: true }; } },
    logger: { error() {} },
  });
  return { router, sent };
}

test('clienta: texto va a la conversación, audio pide escribir, fotos se ignoran', async () => {
  const { router, sent } = setup();
  await router.handleIncoming({ from: 'A', text: 'hola' });
  await router.handleIncoming({ from: 'A', text: null, media: 'audio' });
  await router.handleIncoming({ from: 'A', text: null, media: 'media' });
  assert.deepEqual(sent, [['A', 'eco: hola'], ['A', 'escríbeme, por favor']]);
});

test('encargada: solo respuestas de citas; nunca pasa a la conversación de clientas', async () => {
  const { router, sent } = setup();
  await router.handleIncoming({ from: 'YURI', text: 'hola chicas' });
  await router.handleIncoming({ from: 'YURI', text: null, media: 'audio' });
  await router.handleIncoming({ from: 'YURI', text: 'si' });
  assert.deepEqual(sent, [['YURI', 'yuri aceptó']]);
});

test('si la dueña toma el chat, no se envía nada más', async () => {
  const { router, sent } = setup();
  await router.handleIncoming({ from: 'B', text: 'hola', stillAutomatic: () => false });
  assert.deepEqual(sent, []);
});

test('el simulador devuelve las respuestas sin enviarlas', async () => {
  const { router, sent } = setup();
  assert.deepEqual(await router.simulate({ from: 'C', text: 'hola' }), ['eco: hola']);
  assert.deepEqual(sent, []);
});
