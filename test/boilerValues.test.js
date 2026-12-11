'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const {
  EXTRA_TITLES,
  extraValuesFromData,
  extraValuesFromMenu,
  flowAbove,
} = require('../lib/boilerValues');

test('extra waarden uit dataItems van een cv-ketel', () => {
  const data = {
    items: [
      { id: 'ChFlowTemp', value: 54 },
      { id: 'ChFlowSetpointTemp', value: 60 },
      { id: 'DhwTemp', value: 48 },
      { id: 'ZoneHeatRequest', zone: 1, value: 1 },
    ],
  };
  assert.deepEqual(extraValuesFromData(data, 1), {
    'measure_temperature.flow': 54,
    'measure_temperature.flow_setpoint': 60,
    'measure_temperature.dhw': 48,
    zone_heat_request: true,
  });
});

test('warmtevraag komt van de eigen zone, niet van zone 0', () => {
  const data = { items: [{ id: 'ZoneHeatRequest', zone: 2, value: 0 }] };
  assert.deepEqual(extraValuesFromData(data, 2), { zone_heat_request: false });
  assert.deepEqual(extraValuesFromData(data, 1), {});
});

test('ontbrekende of lege waarden leveren geen capability op (warmtepomp)', () => {
  const data = { items: [{ id: 'ChFlowTemp', value: null }, { id: 'IsHeatingPumpOn', value: 1 }] };
  assert.deepEqual(extraValuesFromData(data, 1), {});
  assert.deepEqual(extraValuesFromData(null, 1), {});
});

test('retourtemperatuur en wifi-signaal uit menuItems', () => {
  const menu = [{ id: 119, value: 90 }, { id: 124, value: 52 }];
  assert.deepEqual(extraValuesFromMenu(menu), {
    'measure_temperature.return': 52,
    gateway_signal: 90,
  });
  assert.deepEqual(extraValuesFromMenu([{ id: 124, value: '--' }]), {});
  assert.deepEqual(extraValuesFromMenu(null), {});
});

test('conditie aanvoertemperatuur hoger dan', () => {
  assert.equal(flowAbove(55, 50), true);
  assert.equal(flowAbove(50, 50), false);
  assert.equal(flowAbove(null, 0), false);
  assert.equal(flowAbove(undefined, 0), false);
});

test('elke sub-capability heeft een Engelse en Nederlandse titel', () => {
  for (const [cap, title] of Object.entries(EXTRA_TITLES)) {
    assert.ok(cap.startsWith('measure_temperature.'), cap);
    assert.ok(title.en && title.nl, cap);
  }
});
