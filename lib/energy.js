'use strict';

// Pure logica voor het stroomverbruik van een warmtepomp, los van Homey testbaar.
//
// De cloud geeft geen meterstand maar reeksen: een lijst van { k, p, v }.
//   k = waarvoor: 1 verwarmen, 2 warm water, 3 koelen
//   p = periode. Gemeten op 13-12-2026 bij een ATAG lucht/water-warmtepomp:
//       1 = 24 vakken van twee uur, op even uren in de lokale tijd van het
//           toestel; het laatste vak is het laatst afgeronde
//       2 = 7 hele dagen, de laatste is gisteren
//       3 = hele dagen vanaf de 1e van de vorige maand, de laatste is gisteren
// Zie NOTES.md. Homey wil een teller die alleen oploopt. Die bouwen we zo:
//   teller = hele dagen sinds de app begon te tellen (uit de dagreeks)
//          + de vakken van vandaag
//
// De reeksen dragen geen tijdstempels, dus de indeling hierboven is een
// aanname. Die wordt bij elke verversing getoetst: de twaalf vakken van
// gisteren moeten optellen tot de dagwaarde van gisteren. Klopt dat niet (de
// cloud loopt achter rond middernacht, of een toestel deelt zijn reeksen
// anders in), dan wordt er geen dag bijgeteld. Liever een teller die even
// stilstaat dan een die een verkeerde dag meetelt.

const USAGES = { heating: 1, dhw: 2, cooling: 3 };
const BUCKETS = 24;
const BUCKETS_PER_DAY = 12;
const DAY_MS = 24 * 60 * 60 * 1000;
// Twaalf vakken op drie decimalen tegenover een dagwaarde op drie decimalen.
const TOLERANCE_KWH = 0.02;

function numbers(list) {
  if (!Array.isArray(list) || list.length === 0) return null;
  return list.every((x) => typeof x === 'number' && Number.isFinite(x) && x >= 0) ? list : null;
}

function findSeries(sequences, k, p) {
  if (!Array.isArray(sequences)) return null;
  const hit = sequences.find((s) => s && s.k === k && s.p === p);
  return hit ? numbers(hit.v) : null;
}

const sum = (list) => list.reduce((total, x) => total + x, 0);
const round3 = (x) => Math.round(x * 1000) / 1000;

// Dagnummer en uur in de lokale tijd van het toestel (utcOft uit de
// plants-respons, in minuten, inclusief zomertijd).
function localClock(nowMs, utcOffsetMin) {
  const local = nowMs + utcOffsetMin * 60 * 1000;
  return { day: Math.floor(local / DAY_MS), hour: new Date(local).getUTCHours() };
}

// Leest een soort verbruik uit de reeksen. null als de reeksen ontbreken of
// een andere vorm hebben dan hierboven beschreven.
function readUsage(sequences, k, hour) {
  const buckets = findSeries(sequences, k, 1);
  const days = findSeries(sequences, k, 3) || findSeries(sequences, k, 2);
  if (!buckets || buckets.length !== BUCKETS || !days) return null;

  const done = Math.floor(hour / 2); // afgeronde vakken van vandaag
  const today = sum(buckets.slice(BUCKETS - done));
  const yesterday = sum(buckets.slice(BUCKETS - done - BUCKETS_PER_DAY, BUCKETS - done));
  return {
    today,
    yesterday,
    days,
    // De dagreeks eindigt aantoonbaar op gisteren.
    matches: Math.abs(yesterday - days[days.length - 1]) <= TOLERANCE_KWH,
  };
}

// De nieuwe stand van een teller. state = { day, base, shown }:
//   day   = laatste hele dag die in base zit (dagnummer)
//   base  = kWh t/m die dag
//   shown = laatst getoonde stand; de teller gaat nooit terug
function advance(state, usage, yesterdayNum) {
  // Eerste keer: begin op nul en tel vanaf vandaag.
  const next = state && Number.isInteger(state.day)
    ? { day: state.day, base: state.base || 0, shown: state.shown || 0 }
    : { day: yesterdayNum, base: 0, shown: 0 };

  if (usage.matches && next.day < yesterdayNum) {
    for (let day = next.day + 1; day <= yesterdayNum; day += 1) {
      const index = usage.days.length - 1 - (yesterdayNum - day);
      // Dagen van voor het begin van de reeks (lang offline) zijn niet meer te halen.
      if (index >= 0) next.base += usage.days[index];
    }
    next.day = yesterdayNum;
  }

  // Is gisteren nog niet bijgeteld, dan komt hij zolang uit de vakken.
  const pending = next.day < yesterdayNum ? usage.yesterday : 0;
  next.base = round3(next.base);
  next.shown = Math.max(next.shown, round3(next.base + pending + usage.today));
  return next;
}

// Rekent alle tellers door.
//   sequences    antwoord van de cloud
//   state        wat de vorige keer is teruggegeven (of null)
//   nowMs        nu, in ms
//   utcOffsetMin utcOft van het toestel
// Geeft { state, totals, reason }. totals is null zolang de indeling van de
// reeksen voor dit toestel nog nooit bevestigd is; reason zegt dan waarom.
function energyTotals(sequences, state, nowMs, utcOffsetMin) {
  const { day, hour } = localClock(nowMs, utcOffsetMin);
  const yesterdayNum = day - 1;
  const previous = state || {};
  const next = { confirmed: previous.confirmed === true, usages: { ...(previous.usages || {}) } };

  const readings = {};
  for (const [name, k] of Object.entries(USAGES)) {
    const usage = readUsage(sequences, k, hour);
    if (usage) readings[name] = usage;
  }
  if (Object.keys(readings).length === 0) {
    return { state: next, totals: null, reason: 'geen bruikbare verbruiksreeksen in het antwoord' };
  }

  // Bevestigd is de indeling pas als een dag met echt verbruik klopt: nul is
  // gelijk aan nul bewijst niets.
  if (!next.confirmed) {
    next.confirmed = Object.values(readings).some((r) => r.matches && r.days[r.days.length - 1] > 0);
    if (!next.confirmed) {
      return {
        state: next,
        totals: null,
        reason: 'de vakken van gisteren tellen (nog) niet op tot de dagwaarde',
      };
    }
  }

  const totals = {};
  for (const [name, usage] of Object.entries(readings)) {
    next.usages[name] = advance(next.usages[name], usage, yesterdayNum);
    totals[name] = next.usages[name].shown;
  }
  totals.total = round3(sum(Object.keys(USAGES).map((name) => totals[name] || 0)));
  return { state: next, totals, reason: null };
}

// Alleen voor warmtepompen: daar zijn de reeksen stroom. Bij een gasketel is
// dezelfde reeks gas in kWh, en bij een hybride een mengsel; dat hoort niet in
// een stroomteller.
function supportsEnergy(features, plant) {
  return Boolean(features) && features.hasMetering === true && features.hybridSys !== true
    && Boolean(plant) && plant.hpmpSys === true;
}

// Zelfde keuze als de referentie: warm water alleen vragen als het toestel het heeft.
function energyUsages(features) {
  const f = features || {};
  const hasDhw = Boolean(f.hasBoiler || f.dhwBoilerPresent || f.dhwModeChangeable || f.dhwProgSupported);
  return ['Ch', ...(hasDhw ? ['Dhw'] : []), 'Cooling'];
}

module.exports = {
  TOLERANCE_KWH,
  USAGES,
  energyTotals,
  energyUsages,
  localClock,
  readUsage,
  supportsEnergy,
};
