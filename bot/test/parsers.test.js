import assert from 'node:assert/strict';
import { test } from 'node:test';
import { fmt12, fmtDate, fmtDuration, parseDate, parseTime } from '../src/domain/calendar.js';

const TODAY = '2026-12-03'; // jueves

test('parseTime entiende las formas comunes', () => {
  assert.equal(parseTime('2pm'), '14:00');
  assert.equal(parseTime('a las 2:30 pm'), '14:30');
  assert.equal(parseTime('2:30 p.m.'), '14:30');
  assert.equal(parseTime('14:30'), '14:30');
  assert.equal(parseTime('2'), '14:00'); // 1 a 6 sin am/pm = tarde
  assert.equal(parseTime('9'), '09:00');
  assert.equal(parseTime('7:30'), '07:30');
  assert.equal(parseTime('12'), '12:00');
  assert.equal(parseTime('2 y media'), '14:30');
  assert.equal(parseTime('8 de la mañana'), '08:00');
  assert.equal(parseTime('3 de la tarde'), '15:00');
  assert.equal(parseTime('mediodía'), '12:00');
  assert.equal(parseTime('12 am'), '00:00');
  assert.equal(parseTime('el lunes 7/12 a las 2 pm'), '14:00');
  assert.equal(parseTime('el 15 de diciembre a las 9'), '09:00');
  assert.equal(parseTime('mañana 3pm'), '15:00');
  assert.equal(parseTime('hola'), null);
  assert.equal(parseTime('25:00'), null);
});

test('parseDate entiende días relativos, nombres y fechas', () => {
  assert.equal(parseDate('hoy', TODAY), '2026-12-03');
  assert.equal(parseDate('mañana', TODAY), '2026-12-04');
  assert.equal(parseDate('para mañana a las 2', TODAY), '2026-12-04');
  assert.equal(parseDate('pasado mañana', TODAY), '2026-12-05');
  assert.equal(parseDate('el viernes', TODAY), '2026-12-04');
  assert.equal(parseDate('jueves', TODAY), '2026-12-03');
  assert.equal(parseDate('miércoles', TODAY), '2026-12-09');
  assert.equal(parseDate('15/12', TODAY), '2026-12-15');
  assert.equal(parseDate('10/01', TODAY), '2027-01-10'); // ya pasó este año -> el siguiente
  assert.equal(parseDate('15-12-2026', TODAY), '2026-12-15');
  assert.equal(parseDate('20 de diciembre', TODAY), '2026-12-20');
  assert.equal(parseDate('31/02', TODAY), null);
  assert.equal(parseDate('a las 8 de la mañana', TODAY), null);
  assert.equal(parseDate('2pm', TODAY), null);
});

test('formatos para mostrar', () => {
  assert.equal(fmt12('14:00'), '2:00 pm');
  assert.equal(fmt12('07:30'), '7:30 am');
  assert.equal(fmt12('12:00'), '12:00 pm');
  assert.equal(fmtDate('2026-12-04'), 'viernes 4 de diciembre');
  assert.equal(fmtDuration(150), '2 h 30 min');
  assert.equal(fmtDuration(120), '2 h');
});
