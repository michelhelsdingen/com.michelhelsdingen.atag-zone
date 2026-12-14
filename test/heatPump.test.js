'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { flowTemperatureFromMenu, heatPumpStateFromMenu } = require('../lib/heatPump');

// Vorm van het antwoord op 13-12-2026 bij een ATAG lucht/water-warmtepomp. De
// teksten bij 340 zijn verzonnen, de echte komen van de cloud.
const MENU = [
  {
    id: 340, value: 1, min: 0, max: 255, isEnum: true, error: false, options: { 0: 'OFF', 1: 'Stand-by', 2: 'Heating' },
  },
  {
    id: 349, value: 32, min: -3277, max: 3276, unit: '°C', isEnum: false, error: false,
  },
];

test('de aanvoertemperatuur komt uit menu-item 349', () => {
  assert.equal(flowTemperatureFromMenu(MENU), 32);
  assert.equal(flowTemperatureFromMenu([{ id: 349, value: 0, max: 3276, error: false }]), 0);
});

test('zonder menu-item, bij een fout of bij het eigen maximum is er geen aanvoertemperatuur', () => {
  assert.equal(flowTemperatureFromMenu([]), null);
  assert.equal(flowTemperatureFromMenu(null), null);
  assert.equal(flowTemperatureFromMenu([{ id: 349, value: 32, max: 3276, error: true }]), null);
  assert.equal(flowTemperatureFromMenu([{ id: 349, value: 3276, max: 3276, error: false }]), null);
  assert.equal(flowTemperatureFromMenu([{ id: 349, value: null, max: 3276, error: false }]), null);
});

test('de stand van de warmtepomp is de tekst die de cloud bij de code geeft', () => {
  assert.equal(heatPumpStateFromMenu(MENU), 'Stand-by');
  assert.equal(heatPumpStateFromMenu([{ ...MENU[0], value: 0 }]), 'OFF');
});

test('zonder tekst bij de code is de stand onbekend', () => {
  assert.equal(heatPumpStateFromMenu([{ ...MENU[0], value: 7 }]), null);
  assert.equal(heatPumpStateFromMenu([{ ...MENU[0], options: undefined }]), null);
  assert.equal(heatPumpStateFromMenu([{ ...MENU[0], error: true }]), null);
  assert.equal(heatPumpStateFromMenu([{ ...MENU[0], options: { 1: '  ' } }]), null);
  assert.equal(heatPumpStateFromMenu([]), null);
  assert.equal(heatPumpStateFromMenu(null), null);
});
