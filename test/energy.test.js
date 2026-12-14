'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const {
  energyTotals, energyUsages, localClock, readUsage, supportsEnergy,
} = require('../lib/energy');

const HOUR = 60 * 60 * 1000;
const DAY = 24 * HOUR;
const OFFSET = 60; // utcOft van een toestel in Nederland, wintertijd
const round3 = (x) => Math.round(x * 1000) / 1000;

// Nagemaakte cloud met de indeling die op 13-12-2026 gemeten is bij een ATAG
// lucht/water-warmtepomp: 24 vakken van twee uur tot en met het laatst
// afgeronde vak, en hele dagen tot en met gisteren. De getallen zijn verzonnen.
//   use(k, bucket)  verbruik in kWh van een vak van twee uur (vaknummer sinds 1970, lokale tijd)
//   lagBuckets      zoveel afgeronde vakken zijn nog niet binnen
//   lagDays         zoveel dagen loopt de dagreeks achter
function cloud(use, nowMs, {
  offset = OFFSET, lagBuckets = 0, lagDays = 0, days = 40, kinds = [1, 2, 3],
} = {}) {
  const local = nowMs + offset * 60 * 1000;
  const lastBucket = Math.floor(local / (2 * HOUR)) - 1 - lagBuckets;
  const yesterday = Math.floor(local / DAY) - 1 - lagDays;
  const dayTotal = (k, day) => round3(
    Array.from({ length: 12 }, (_, i) => use(k, day * 12 + i)).reduce((a, b) => a + b, 0),
  );
  return kinds.flatMap((k) => [
    { k, p: 1, v: Array.from({ length: 24 }, (_, i) => use(k, lastBucket - 23 + i)) },
    { k, p: 2, v: Array.from({ length: 7 }, (_, i) => dayTotal(k, yesterday - 6 + i)) },
    { k, p: 3, v: Array.from({ length: days }, (_, i) => dayTotal(k, yesterday - days + 1 + i)) },
  ]);
}

// Vast maar grillig verbruik: verwarmen in de ochtend en avond, warm water in
// twee vakken per dag, koelen nooit.
function use(k, bucket) {
  const slot = ((bucket % 12) + 12) % 12;
  const wobble = ((bucket * 7919) % 13) / 100;
  if (k === 1) return [3, 4, 8, 9, 10].includes(slot) ? round3(0.8 + wobble) : 0;
  if (k === 2) return [5, 9].includes(slot) ? round3(1.2 + wobble) : 0;
  return 0;
}

// Wat er werkelijk verbruikt is in de vakken [van, tot).
function used(k, fromBucket, toBucket) {
  let total = 0;
  for (let b = fromBucket; b < toBucket; b += 1) total += use(k, b);
  return total;
}

const at = (iso) => Date.parse(iso);
const bucketOf = (ms) => Math.floor((ms + OFFSET * 60 * 1000) / (2 * HOUR));
const dayStartBucket = (ms) => Math.floor((ms + OFFSET * 60 * 1000) / DAY) * 12;

test('de lokale klok volgt de tijdzone van het toestel', () => {
  // 13 december 2026, 19:07 UTC is 20:07 in Nederland.
  assert.deepEqual(localClock(at('2026-12-13T19:07:00Z'), 60), { day: 20800, hour: 20 });
  assert.deepEqual(localClock(at('2026-12-13T23:30:00Z'), 60), { day: 20801, hour: 0 });
});

test('de vakken van vandaag en gisteren komen uit het eind van de reeks', () => {
  const now = at('2026-12-13T19:07:00Z'); // 20:07 lokaal: tien vakken van vandaag zijn af
  const usage = readUsage(cloud(use, now), 1, 20);
  assert.equal(round3(usage.today), round3(used(1, dayStartBucket(now), dayStartBucket(now) + 10)));
  assert.equal(round3(usage.yesterday), round3(used(1, dayStartBucket(now) - 12, dayStartBucket(now))));
  assert.equal(usage.matches, true);
});

test('de eerste keer begint de teller op het verbruik van vandaag', () => {
  const now = at('2026-12-13T19:07:00Z');
  const { totals, state, reason } = energyTotals(cloud(use, now), null, now, OFFSET);
  assert.equal(reason, null);
  assert.equal(state.confirmed, true);
  assert.equal(totals.heating, round3(used(1, dayStartBucket(now), dayStartBucket(now) + 10)));
  assert.equal(totals.dhw, round3(used(2, dayStartBucket(now), dayStartBucket(now) + 10)));
  assert.equal(totals.cooling, 0);
  assert.equal(totals.total, round3(totals.heating + totals.dhw));
});

test('over een week loopt de teller gelijk met het echte verbruik en gaat hij nooit terug', () => {
  const start = at('2026-12-13T19:07:00Z');
  let state = null;
  let last = { heating: 0, dhw: 0, total: 0 };
  for (let now = start; now <= start + 7 * DAY; now += 30 * 60 * 1000) {
    const result = energyTotals(cloud(use, now), state, now, OFFSET);
    state = JSON.parse(JSON.stringify(result.state)); // zoals het uit de store terugkomt
    for (const name of ['heating', 'dhw', 'total']) {
      assert.ok(result.totals[name] >= last[name], `${name} loopt terug op ${new Date(now).toISOString()}`);
      // Nooit meer dan er werkelijk verbruikt is sinds de dag van de eerste meting.
      const k = { heating: 1, dhw: 2 }[name];
      if (k) {
        const real = used(k, dayStartBucket(start), bucketOf(now));
        assert.ok(Math.abs(result.totals[name] - real) < 0.01, `${name} wijkt af op ${new Date(now).toISOString()}`);
      }
    }
    last = result.totals;
  }
  assert.ok(last.total > 50);
});

test('loopt de cloud rond middernacht achter, dan telt er geen dag dubbel of verkeerd', () => {
  const start = at('2026-12-13T19:07:00Z');
  let state = null;
  let last = 0;
  for (let now = start; now <= start + 4 * DAY; now += 30 * 60 * 1000) {
    const { hour } = localClock(now, OFFSET);
    // Tot vier uur 's nachts mist de dagreeks gisteren; het laatste vak komt een uur te laat.
    const lagDays = hour < 4 ? 1 : 0;
    const lagBuckets = (now + OFFSET * 60 * 1000) % (2 * HOUR) < HOUR ? 1 : 0;
    const result = energyTotals(cloud(use, now, { lagDays, lagBuckets }), state, now, OFFSET);
    state = result.state;
    assert.ok(result.totals.heating >= last, `loopt terug op ${new Date(now).toISOString()}`);
    last = result.totals.heating;
    const real = used(1, dayStartBucket(start), bucketOf(now));
    // Door de vertraging loopt hij hooguit twee vakken voor of achter.
    assert.ok(Math.abs(last - real) <= 2 * 0.93 + 0.01, `wijkt te ver af op ${new Date(now).toISOString()}`);
  }
  // Na afloop, zonder vertraging, klopt hij weer op de komma.
  const end = start + 4 * DAY + 2 * HOUR;
  const result = energyTotals(cloud(use, end), state, end, OFFSET);
  assert.ok(Math.abs(result.totals.heating - used(1, dayStartBucket(start), bucketOf(end))) < 0.01);
});

test('na vijf dagen zonder verbinding haalt de dagreeks de teller bij', () => {
  const start = at('2026-12-13T19:07:00Z');
  const first = energyTotals(cloud(use, start), null, start, OFFSET);
  const later = start + 5 * DAY;
  const result = energyTotals(cloud(use, later), first.state, later, OFFSET);
  assert.ok(Math.abs(result.totals.heating - used(1, dayStartBucket(start), bucketOf(later))) < 0.01);
});

test('dagen van voor het begin van de dagreeks zijn verloren, de teller loopt wel door', () => {
  const start = at('2026-12-13T19:07:00Z');
  const first = energyTotals(cloud(use, start), null, start, OFFSET);
  const later = start + 20 * DAY;
  const result = energyTotals(cloud(use, later, { days: 10 }), first.state, later, OFFSET);
  // Alleen de laatste tien hele dagen en vandaag komen erbij.
  const expected = first.totals.heating - used(1, dayStartBucket(start), dayStartBucket(start) + 10)
    + used(1, dayStartBucket(later) - 120, bucketOf(later));
  assert.ok(Math.abs(result.totals.heating - expected) < 0.01);
  assert.ok(result.totals.heating >= first.totals.heating);
});

test('zonder dagreeks van een maand werkt de weekreeks', () => {
  const now = at('2026-12-13T19:07:00Z');
  const sequences = cloud(use, now).filter((s) => s.p !== 3);
  assert.equal(energyTotals(sequences, null, now, OFFSET).reason, null);
});

test('een andere indeling van de vakken wordt niet getoond', () => {
  const now = at('2026-12-13T19:07:00Z');
  // Vakken van een uur in plaats van twee: gisteren telt dan niet op tot de dagwaarde.
  const hourly = cloud(use, now).map((s) => (s.p === 1 ? { ...s, v: s.v.map((x) => x / 2) } : s));
  const result = energyTotals(hourly, null, now, OFFSET);
  assert.equal(result.totals, null);
  assert.match(result.reason, /tellen \(nog\) niet op/);
  assert.equal(result.state.confirmed, false);
});

test('alleen nullen bevestigen de indeling niet', () => {
  const now = at('2026-07-13T19:07:00Z');
  const result = energyTotals(cloud(() => 0, now), null, now, OFFSET);
  assert.equal(result.totals, null);
  assert.equal(result.state.confirmed, false);
});

test('eenmaal bevestigd blijft de teller staan als een verversing niet klopt', () => {
  const now = at('2026-12-13T19:07:00Z');
  const first = energyTotals(cloud(use, now), null, now, OFFSET);
  const later = now + DAY;
  const broken = cloud(use, later).map((s) => (s.p === 1 ? { ...s, v: s.v.map(() => 0) } : s));
  const result = energyTotals(broken, first.state, later, OFFSET);
  assert.equal(result.totals.heating, first.totals.heating);
  assert.equal(result.state.usages.heating.day, first.state.usages.heating.day);
});

test('ontbrekende of kapotte reeksen geven geen tellers', () => {
  const now = at('2026-12-13T19:07:00Z');
  for (const sequences of [null, [], 'fout', [{ k: 1, p: 1, v: [1, 2] }]]) {
    const result = energyTotals(sequences, null, now, OFFSET);
    assert.equal(result.totals, null);
    assert.match(result.reason, /geen bruikbare verbruiksreeksen/);
  }
  const negative = cloud(use, now).map((s) => (s.k === 1 && s.p === 1 ? { ...s, v: s.v.map(() => -1) } : s));
  assert.equal(readUsage(negative, 1, 20), null);
  const text = cloud(use, now).map((s) => (s.k === 1 && s.p === 3 ? { ...s, v: ['veel'] } : s));
  assert.equal(readUsage(text.filter((s) => s.p !== 2), 1, 20), null);
});

test('een soort verbruik die het toestel niet heeft telt niet mee', () => {
  const now = at('2026-12-13T19:07:00Z');
  const { totals } = energyTotals(cloud(use, now, { kinds: [1] }), null, now, OFFSET);
  assert.equal(totals.dhw, undefined);
  assert.equal(totals.cooling, undefined);
  assert.equal(totals.total, totals.heating);
});

test('de wissel naar zomertijd laat de teller niet teruglopen', () => {
  const start = at('2027-03-27T12:00:00Z');
  let state = null;
  let last = 0;
  for (let now = start; now <= start + 3 * DAY; now += 30 * 60 * 1000) {
    const offset = now >= at('2027-03-28T01:00:00Z') ? 120 : 60;
    const result = energyTotals(cloud(use, now, { offset }), state, now, offset);
    state = result.state;
    if (result.totals) {
      assert.ok(result.totals.total >= last);
      last = result.totals.total;
    }
  }
  assert.ok(last > 20);
});

test('alleen een warmtepomp met meting krijgt stroomtellers', () => {
  const heatPump = { hasMetering: true, hybridSys: false };
  assert.equal(supportsEnergy(heatPump, { hpmpSys: true }), true);
  // Gasketel: dezelfde reeksen zijn daar gas.
  assert.equal(supportsEnergy({ hasMetering: true }, { hpmpSys: false }), false);
  assert.equal(supportsEnergy({ hasMetering: true, hybridSys: true }, { hpmpSys: true }), false);
  assert.equal(supportsEnergy({ hasMetering: false }, { hpmpSys: true }), false);
  assert.equal(supportsEnergy(null, { hpmpSys: true }), false);
  assert.equal(supportsEnergy(heatPump, null), false);
});

test('warm water wordt alleen gevraagd als het toestel het heeft', () => {
  assert.deepEqual(energyUsages({ dhwModeChangeable: true }), ['Ch', 'Dhw', 'Cooling']);
  assert.deepEqual(energyUsages({}), ['Ch', 'Cooling']);
  assert.deepEqual(energyUsages(null), ['Ch', 'Cooling']);
});
