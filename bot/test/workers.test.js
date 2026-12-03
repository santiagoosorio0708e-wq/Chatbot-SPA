import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createConversation } from '../src/application/clientConversation.js';
import { AgendaError } from '../src/application/ports.js';
import { createWorkerDesk } from '../src/application/workerDesk.js';
import { parseWorkerAnswer } from '../src/domain/workerAnswer.js';

const YURI = '573001112233';
const CLIENT = '573009998877';
const now = () => new Date('2026-12-03T14:00:00Z');

function fakes() {
  const appts = new Map();
  let nextId = 1;
  const agenda = {
    getConfig: async () => ({ workers: [{ id: 'yuri', name: 'Yuri', duration_min: 120 }], work_blocks: [[450, 720], [810, 1080]] }),
    availability: async (worker, date) => ({ worker, date, slots: ['14:00'] }),
    nextAvailable: async () => ({ next: null }),
    check: async (p) => ({ available: true, worker: p.worker, worker_name: 'Yuri', date: p.date, start: p.time, end: '16:00', service: p.service }),
    async book(p) {
      const a = { id: nextId++, worker: p.worker, worker_name: 'Yuri', date: p.date, start: p.time, end: '16:00',
        client_phone: p.client_phone, client_name: p.client_name, service: p.service, status: p.require_confirmation ? 'pending' : 'booked' };
      appts.set(a.id, a);
      return { ...a };
    },
    async respond(id, worker, accept) {
      const a = appts.get(id);
      if (a.worker !== worker) throw new AgendaError(403, { error: 'wrong_worker' });
      if (a.status !== 'pending') throw new AgendaError(409, { error: 'already_responded', appointment: a });
      a.status = accept ? 'booked' : 'rejected';
      return { ...a };
    },
    workerPending: async (worker) => [...appts.values()].filter((a) => a.worker === worker && a.status === 'pending'),
    dayAgenda: async () => [...appts.values()].filter((a) => a.status === 'pending' || a.status === 'booked'),
    clientAppointments: async () => [],
  };
  const sent = [];
  const messaging = {
    sendText: async (to, body) => { sent.push({ to, body }); return { ok: true, id: `wamid-${sent.length}` }; },
  };
  return { agenda, messaging, sent, appts };
}

const flush = () => new Promise((r) => setTimeout(r, 10));

test('el número de la encargada se reconoce aunque se escriba con + y espacios', () => {
  const f = fakes();
  const desk = createWorkerDesk({ ...f, workerPhones: { yuri: '+57 300 111 2233' }, now });
  assert.equal(desk.workerFor(YURI), 'yuri');
  assert.equal(desk.hasPhone('yuri'), true);
  assert.equal(desk.hasPhone('ivon'), false);
});

test('flujo completo: clienta agenda, Yuri acepta, la clienta recibe confirmación', async () => {
  const f = fakes();
  const desk = createWorkerDesk({ ...f, workerPhones: { yuri: YURI }, now });
  const bot = createConversation({
    agenda: f.agenda, now, logger: { error() {} },
    needsConfirmation: desk.hasPhone, onBooked: desk.notifyNewAppointment,
  });
  await bot.handle(CLIENT, 'cita con yuri el viernes a las 2 pm');
  await bot.handle(CLIENT, 'Ana');
  assert.match((await bot.handle(CLIENT, 'acrílicas')).join('\n'), /confirma tu cita/);
  const reply = (await bot.handle(CLIENT, 'si')).join('\n');
  assert.match(reply, /quedó \*reservada\*/);
  assert.match(reply, /Ya le avisamos a Yuri/);
  await flush();

  const msg = f.sent.find((m) => m.to === YURI);
  assert.match(msg.body, /Cliente: \*Ana\*/);
  assert.match(msg.body, /Servicio: \*Uñas acrílicas\*/);
  assert.match(msg.body, /2:00 pm a 4:00 pm/);
  assert.match(msg.body, /\*SI\* para aceptar/);

  const yuriReply = await desk.handleText('yuri', 'Sí');
  assert.match(yuriReply[0], /aceptada/);
  const toClient = f.sent.find((m) => m.to === CLIENT);
  assert.match(toClient.body, /Yuri\* confirmó tu cita/);

  // Responder otra vez no cambia nada
  assert.match((await desk.handleText('yuri', 'no 1'))[0], /Ya habías respondido/);
});

test('si Yuri rechaza, la clienta recibe que no hay disponibilidad por un asunto pendiente', async () => {
  const f = fakes();
  const desk = createWorkerDesk({ ...f, workerPhones: { yuri: YURI }, now });
  await f.agenda.book({ worker: 'yuri', date: '2026-12-04', time: '14:00', client_phone: CLIENT, client_name: 'Ana', require_confirmation: true });
  const reply = await desk.handleText('yuri', 'NO');
  assert.match(reply[0], /rechazada/);
  const toClient = f.sent.find((m) => m.to === CLIENT);
  assert.match(toClient.body, /Yuri\* no tiene disponibilidad .* porque tiene un asunto pendiente/);
  assert.equal(f.appts.get(1).status, 'rejected');
});

test('con varias citas sin responder pide el código, o usa el aviso citado', async () => {
  const f = fakes();
  const desk = createWorkerDesk({ ...f, workerPhones: { yuri: YURI }, now });
  const a1 = await f.agenda.book({ worker: 'yuri', date: '2026-12-04', time: '08:00', client_phone: CLIENT, client_name: 'Ana', require_confirmation: true });
  const a2 = await f.agenda.book({ worker: 'yuri', date: '2026-12-04', time: '14:00', client_phone: '573005555555', client_name: 'Bea', require_confirmation: true });
  await desk.notifyNewAppointment(a1);
  await desk.notifyNewAppointment(a2);

  const ask = await desk.handleText('yuri', 'si');
  assert.match(ask[0], /2 citas sin responder/);
  assert.match(ask[0], /#1 — Ana/);
  assert.equal(f.appts.get(1).status, 'pending');

  // Responder citando el aviso de Bea (wamid-2)
  assert.match((await desk.handleText('yuri', 'no', 'wamid-2'))[0], /#2 rechazada/);
  // Con código explícito
  assert.match((await desk.handleText('yuri', 'si #1'))[0], /#1 aceptada/);
  assert.deepEqual(await desk.handleText('yuri', 'si'), []); // sin pendientes: charla normal, se ignora
});

test('una encargada no puede responder la cita de otra', async () => {
  const f = fakes();
  const desk = createWorkerDesk({ ...f, workerPhones: { yuri: YURI, ivon: '573002223344' }, now });
  await f.agenda.book({ worker: 'yuri', date: '2026-12-04', time: '14:00', client_phone: CLIENT, client_name: 'Ana', require_confirmation: true });
  assert.match((await desk.handleText('ivon', 'si 1'))[0], /no está a tu nombre/);
  assert.equal(f.appts.get(1).status, 'pending');
});

test('interpreta las respuestas de las encargadas', () => {
  assert.deepEqual(parseWorkerAnswer('Sí!'), { accept: true, id: null });
  assert.deepEqual(parseWorkerAnswer('1'), { accept: true, id: null });
  assert.deepEqual(parseWorkerAnswer('2'), { accept: false, id: null });
  assert.deepEqual(parseWorkerAnswer('SI 12'), { accept: true, id: 12 });
  assert.deepEqual(parseWorkerAnswer('no #7'), { accept: false, id: 7 });
  assert.deepEqual(parseWorkerAnswer('no puedo'), { accept: false, id: null });
  assert.deepEqual(parseWorkerAnswer('ok 👍'), { accept: true, id: null });
  assert.equal(parseWorkerAnswer('hoy'), null);
  assert.equal(parseWorkerAnswer('si mañana tengo citas?'), null);
  assert.equal(parseWorkerAnswer('15/12'), null);
});

test('sin número configurado la cita se confirma sola', async () => {
  const f = fakes();
  const desk = createWorkerDesk({ ...f, workerPhones: {}, now });
  const bot = createConversation({ agenda: f.agenda, now, logger: { error() {} }, needsConfirmation: desk.hasPhone });
  await bot.handle(CLIENT, 'cita con yuri el viernes a las 2 pm');
  await bot.handle(CLIENT, 'Ana');
  await bot.handle(CLIENT, 'pedicure');
  assert.match((await bot.handle(CLIENT, '1')).join('\n'), /quedó agendada/);
});

test('la encargada ve su agenda solo si la pide explícitamente', async () => {
  const f = fakes();
  const desk = createWorkerDesk({ ...f, workerPhones: { yuri: YURI }, now });
  await f.agenda.book({ worker: 'yuri', date: '2026-12-03', time: '14:00', client_phone: CLIENT, client_name: 'Ana', require_confirmation: true });
  assert.equal(desk.workerFor(YURI), 'yuri');
  assert.match((await desk.handleText('yuri', 'agenda'))[0], /Ana ⏳ \(sin responder\)/);
  assert.match((await desk.handleText('yuri', 'mis citas de hoy'))[0], /Tus citas del jueves 3/);
});

test('lo que la encargada escriba que no sea sobre citas se ignora', async () => {
  const f = fakes();
  const desk = createWorkerDesk({ ...f, workerPhones: { yuri: YURI }, now });
  for (const t of ['hola', 'buenos días', 'hoy no puedo ir temprano', 'mañana llego tarde', 'jajaja', 'ok', 'si', 'gracias']) {
    assert.deepEqual(await desk.handleText('yuri', t), [], t);
  }
  assert.equal(f.sent.length, 0);
});
