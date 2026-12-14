'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { buildZoneDevices, isPlantDevice, resolveZoneNum } = require('../lib/zones');

const plant = { gw: 'gateway-1', name: 'Woonhuis' };
const store = { username: 'test@example.com', password: 'test', brand_id: 'atag' };

test('twee zichtbare zones behouden de bestaande identiteit voor de eerste zone', () => {
  const devices = buildZoneDevices(plant, {
    zones: [{ num: 1, name: 'Woonkamer' }, { num: 2, name: 'Vloerverwarming' }],
  }, store);

  assert.equal(devices.length, 2);
  assert.deepEqual(devices[0], {
    name: 'Woonhuis - Woonkamer', data: { id: 'gateway-1' }, store,
  });
  assert.deepEqual(devices[1], {
    name: 'Woonhuis - Vloerverwarming', data: { id: 'gateway-1', zone: 2 }, store,
  });
});

test('verborgen zones worden niet aangeboden', () => {
  const devices = buildZoneDevices(plant, {
    zones: [{ num: 1, name: 'Woonkamer' }, { num: 2, name: 'Privé', isHidden: true }],
  }, store);

  assert.equal(devices.length, 1);
  assert.deepEqual(devices[0].data, { id: 'gateway-1' });
  assert.equal(devices[0].name, 'Woonhuis');
});

test('zonder zichtbare zones blijft het bestaande apparaat beschikbaar', () => {
  for (const features of [{}, { zones: [{ num: 1, isHidden: true }] }]) {
    assert.deepEqual(buildZoneDevices(plant, features, store), [{
      name: 'Woonhuis', data: { id: 'gateway-1' }, store,
    }]);
  }
});

test('meerdere zones zonder naam krijgen een nummer in de apparaatnaam', () => {
  const devices = buildZoneDevices({ gw: 'gateway-2' }, {
    zones: [{ num: 1, name: '  ' }, { num: 2, name: '' }],
  }, store);

  assert.deepEqual(devices.map((device) => device.name), [
    'gateway-2 - zone 1', 'gateway-2 - zone 2',
  ]);
});

test('een gekoppelde zone kiest het eigen zonenummer', () => {
  assert.equal(resolveZoneNum({ id: 'gateway-1', zone: 2 }, {
    zones: [{ num: 1 }, { num: 2 }],
  }), 2);
});

test('een bestaand apparaat blijft de eerste zone uitlezen', () => {
  assert.equal(resolveZoneNum({ id: 'gateway-1' }, { zones: [{ num: 3 }] }), 3);
});

test('zonder features wordt zone 1 gebruikt', () => {
  assert.equal(resolveZoneNum({ id: 'gateway-1' }, {}), 1);
  assert.equal(resolveZoneNum({ id: 'gateway-1' }, null), 1);
});

test('een verborgen eerste zone laat het eerste apparaat zijn nummer meenemen', () => {
  const features = { zones: [{ num: 1, isHidden: true }, { num: 2, name: 'Vloer' }, { num: 3 }] };
  const devices = buildZoneDevices(plant, features, store);

  assert.equal(devices.length, 2);
  // Zonder zonenummer zou dit apparaat via resolveZoneNum de verborgen zone 1 uitlezen.
  assert.deepEqual(devices[0].data, { id: 'gateway-1', zone: 2 });
  assert.deepEqual(devices[1].data, { id: 'gateway-1', zone: 3 });
  assert.deepEqual(devices.map((d) => resolveZoneNum(d.data, features)), [2, 3]);
});

test('warm water en verbruik horen op precies een apparaat per installatie', () => {
  const features = { zones: [{ num: 1 }, { num: 2 }] };
  assert.equal(isPlantDevice({ id: 'gateway-1' }, features), true);
  assert.equal(isPlantDevice({ id: 'gateway-1', zone: 2 }, features), false);
  // Apparaat van voor 1.4.0, of features die niet op te halen waren.
  assert.equal(isPlantDevice({ id: 'gateway-1' }, null), true);
});

test('staat er een verborgen zone vooraan, dan is de eerste zichtbare zone het installatie-apparaat', () => {
  const features = { zones: [{ num: 1, isHidden: true }, { num: 2 }, { num: 3 }] };
  const devices = buildZoneDevices(plant, features, store);
  assert.deepEqual(devices.map((d) => isPlantDevice(d.data, features)), [true, false]);
});
