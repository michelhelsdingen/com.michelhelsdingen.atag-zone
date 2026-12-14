'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const {
  dhwBelow,
  dhwModeCode,
  dhwModeFromData,
  dhwTargetFromData,
  dhwTargetValue,
  dhwTemperatureFromData,
  offeredDhwModes,
} = require('../lib/dhw');

const item = (id, fields) => ({ id, zone: 0, error: false, invalid: false, ...fields });
const data = (...items) => ({ items });

// Uitgelezen op 13-12-2026 bij een ATAG lucht/water-warmtepomp met een voorraadvat.
const HEAT_PUMP = data(
  item('DhwStorageTemperature', { value: 50, min: -3277, max: 3276, step: 1, readOnly: true }),
  item('DhwTemp', { value: 50, min: 35, max: 65, step: 1, readOnly: false }),
  item('DhwMode', { value: 2, options: [0, 1, 2], readOnly: false }),
  item('DhwTimeProgComfortTemp', { value: 50, min: 35, max: 65, step: 1, readOnly: false }),
  item('DhwTimeProgEconomyTemp', { value: 35, min: 35, max: 50, step: 1, readOnly: false }),
);

test('de temperatuur van het warme water komt uit DhwStorageTemperature', () => {
  assert.equal(dhwTemperatureFromData(HEAT_PUMP), 50);
});

test('zonder voeler, bij een fout of zonder data is er geen temperatuur', () => {
  // Een toestel zonder voeler geeft zijn eigen maximum terug.
  assert.equal(dhwTemperatureFromData(data(item('DhwStorageTemperature', { value: 3276, max: 3276 }))), null);
  assert.equal(dhwTemperatureFromData(data(item('DhwStorageTemperature', { value: 48, max: 3276, error: true }))), null);
  assert.equal(dhwTemperatureFromData(data(item('DhwStorageTemperature', { value: 48, max: 3276, invalid: true }))), null);
  assert.equal(dhwTemperatureFromData(data(item('DhwStorageTemperature', { value: null, max: 3276 }))), null);
  assert.equal(dhwTemperatureFromData(data()), null);
  assert.equal(dhwTemperatureFromData(null), null);
});

test('nul graden is een echte meting', () => {
  assert.equal(dhwTemperatureFromData(data(item('DhwStorageTemperature', { value: 0, max: 3276 }))), 0);
});

test('de gewenste temperatuur neemt de grenzen van het toestel over', () => {
  assert.deepEqual(dhwTargetFromData(HEAT_PUMP), {
    value: 50, min: 35, max: 65, step: 1, writable: true,
  });
});

test('zonder grenzen of bij alleen-lezen is de gewenste temperatuur niet te zetten', () => {
  const readOnly = data(item('DhwTemp', { value: 55, min: 35, max: 65, step: 1, readOnly: true }));
  assert.equal(dhwTargetFromData(readOnly).writable, false);
  const noRange = data(item('DhwTemp', { value: 55, min: 0, max: 0, step: 0, readOnly: false }));
  assert.deepEqual(dhwTargetFromData(noRange), {
    value: 55, min: null, max: null, step: 1, writable: false,
  });
  assert.equal(dhwTargetFromData(data()), null);
});

test('schrijven geeft de gevraagde temperatuur op de stap van het toestel', () => {
  assert.equal(dhwTargetValue(HEAT_PUMP, 55), 55);
  assert.equal(dhwTargetValue(HEAT_PUMP, '60'), 60);
  assert.equal(dhwTargetValue(HEAT_PUMP, 54.6), 55);
  const half = data(item('DhwTemp', { value: 50, min: 35, max: 65, step: 0.5, readOnly: false }));
  assert.equal(dhwTargetValue(half, 54.6), 54.5);
});

test('een temperatuur buiten de grenzen van het toestel wordt geweigerd', () => {
  assert.throws(() => dhwTargetValue(HEAT_PUMP, 34), /tussen 35 en 65/);
  assert.throws(() => dhwTargetValue(HEAT_PUMP, 66), /tussen 35 en 65/);
  assert.throws(() => dhwTargetValue(HEAT_PUMP, 'warm'), /Ongeldige warmwatertemperatuur/);
});

test('zonder data of bij alleen-lezen wordt schrijven geweigerd', () => {
  assert.throws(() => dhwTargetValue(null, 50), /nog niet bekend/);
  const readOnly = data(item('DhwTemp', { value: 55, min: 35, max: 65, step: 1, readOnly: true }));
  assert.throws(() => dhwTargetValue(readOnly, 50), /laat de warmwatertemperatuur niet instellen/);
});

test('de conditie "lager dan" is onwaar zolang er geen meting is', () => {
  assert.equal(dhwBelow(44, 45), true);
  assert.equal(dhwBelow(45, 45), false);
  assert.equal(dhwBelow(null, 45), false);
  assert.equal(dhwBelow(undefined, 45), false);
});

test('de temperaturen van het tijdprogramma hebben hun eigen grenzen', () => {
  assert.deepEqual(dhwTargetFromData(HEAT_PUMP, 'comfort'), {
    value: 50, min: 35, max: 65, step: 1, writable: true,
  });
  assert.deepEqual(dhwTargetFromData(HEAT_PUMP, 'economy'), {
    value: 35, min: 35, max: 50, step: 1, writable: true,
  });
  assert.equal(dhwTargetFromData(data(), 'comfort'), null);
});

test('een programmatemperatuur wordt tegen zijn eigen grenzen gehouden', () => {
  assert.equal(dhwTargetValue(HEAT_PUMP, 45, 'economy'), 45);
  assert.equal(dhwTargetValue(HEAT_PUMP, 60, 'comfort'), 60);
  // 60 mag als comfort maar niet als eco.
  assert.throws(() => dhwTargetValue(HEAT_PUMP, 60, 'economy'), /tussen 35 en 50/);
  assert.throws(() => dhwTargetValue(HEAT_PUMP, 50, 'vakantie'), /Onbekende warmwatertemperatuur/);
});

test('de actieve warmwatermodus komt uit DhwMode', () => {
  assert.equal(dhwModeFromData(HEAT_PUMP), 'always_active');
  assert.equal(dhwModeFromData(data(item('DhwMode', { value: 1, options: [0, 1, 2] }))), 'time_based');
  assert.equal(dhwModeFromData(data(item('DhwMode', { value: 0, options: [0, 1, 2] }))), 'disabled');
});

test('zonder DhwMode of bij een onbekende code is de modus null', () => {
  assert.equal(dhwModeFromData(null), null);
  assert.equal(dhwModeFromData(data()), null);
  assert.equal(dhwModeFromData(data(item('DhwMode', { value: null, options: [0, 1] }))), null);
  assert.equal(dhwModeFromData(data(item('DhwMode', { value: 9, options: [0, 1] }))), null);
});

test('alleen de warmwatermodi die het toestel aanbiedt', () => {
  assert.deepEqual(offeredDhwModes(HEAT_PUMP), ['disabled', 'time_based', 'always_active']);
  assert.deepEqual(offeredDhwModes(data(item('DhwMode', { value: 5, options: [0, 5] }))), ['disabled', 'green']);
  assert.deepEqual(offeredDhwModes(data()), []);
  assert.deepEqual(offeredDhwModes(data(item('DhwMode', { value: 2 }))), []);
});

test('de actieve warmwatermodus staat altijd in de lijst', () => {
  assert.deepEqual(offeredDhwModes(data(item('DhwMode', { value: 2, options: [0, 1] }))), [
    'disabled', 'time_based', 'always_active',
  ]);
});

test('schrijven geeft de code van de gekozen warmwatermodus', () => {
  assert.equal(dhwModeCode(HEAT_PUMP, 'time_based'), 1);
  assert.equal(dhwModeCode(HEAT_PUMP, 'disabled'), 0);
  assert.equal(dhwModeCode(HEAT_PUMP, 'always_active'), 2);
});

test('een warmwatermodus die het toestel niet aanbiedt wordt geweigerd', () => {
  assert.throws(() => dhwModeCode(HEAT_PUMP, 'green'), /kent deze warmwatermodus niet/);
  assert.throws(() => dhwModeCode(HEAT_PUMP, 'vakantie'), /Onbekende warmwatermodus/);
  assert.throws(() => dhwModeCode(null, 'time_based'), /nog niet bekend/);
  const readOnly = data(item('DhwMode', { value: 2, options: [0, 1, 2], readOnly: true }));
  assert.throws(() => dhwModeCode(readOnly, 'time_based'), /laat de warmwatermodus niet instellen/);
});
