'use strict';

// Pure logica voor warm water (DHW), los van Homey testbaar.
//
// DhwStorageTemperature is de gemeten temperatuur in het voorraadvat. Een
// toestel zonder vat of zonder voeler geeft daar zijn eigen maximum terug als
// "geen waarde" (zelfde afspraak als in fustom/python-ariston-api). DhwTemp is
// de gewenste temperatuur; grenzen en stap staan per toestel in het item zelf.
//
// DhwMode zegt wanneer het toestel warm water maakt. In de stand Time Based
// horen daar twee temperaturen bij, voor de comfort- en de eco-uren van het
// tijdprogramma. Codes van DhwMode uit fustom/python-ariston-api (const.py);
// welke een toestel kent staat per toestel in DhwMode.options.

const { findItem } = require('./aristonClient');

const DHW_MODES = {
  0: 'disabled',
  1: 'time_based',
  2: 'always_active',
  3: 'hc_hp',
  4: 'hc_hp_40',
  5: 'green',
};

// De warmwatertemperaturen die in te stellen zijn, met hun item in de cloud.
const DHW_TARGETS = {
  target: 'DhwTemp',
  comfort: 'DhwTimeProgComfortTemp',
  economy: 'DhwTimeProgEconomyTemp',
};

function usable(item) {
  return Boolean(item) && item.error !== true && item.invalid !== true
    && typeof item.value === 'number' && Number.isFinite(item.value);
}

// Gemeten temperatuur van het warme water, of null als het toestel die niet heeft.
function dhwTemperatureFromData(data) {
  const item = findItem(data, 'DhwStorageTemperature');
  if (!usable(item) || item.value === item.max) return null;
  return item.value;
}

// Gewenste temperatuur met de grenzen van dit toestel, of null als die ontbreekt.
// Zonder bruikbare grenzen is hij alleen te lezen. which kiest tussen de
// gewenste temperatuur zelf (target) en die van het tijdprogramma (comfort, economy).
function dhwTargetFromData(data, which = 'target') {
  const item = findItem(data, DHW_TARGETS[which]);
  if (!usable(item)) return null;
  const hasRange = Number.isFinite(item.min) && Number.isFinite(item.max) && item.max > item.min;
  return {
    value: item.value,
    min: hasRange ? item.min : null,
    max: hasRange ? item.max : null,
    step: Number.isFinite(item.step) && item.step > 0 ? item.step : 1,
    writable: hasRange && item.readOnly !== true,
  };
}

// De waarde om te schrijven. Gooit een fout als dat niet kan, zodat er nooit
// een temperatuur naar de cloud gaat buiten de grenzen van het toestel zelf.
function dhwTargetValue(data, value, which = 'target') {
  if (!DHW_TARGETS[which]) throw new Error(`Onbekende warmwatertemperatuur: ${which}`);
  const target = dhwTargetFromData(data, which);
  if (!target) {
    throw new Error(
      'De warmwatertemperatuur is nog niet bekend, probeer het na de volgende verversing opnieuw.',
    );
  }
  if (!target.writable) {
    throw new Error('Dit toestel laat de warmwatertemperatuur niet instellen.');
  }
  const wanted = Number(value);
  if (!Number.isFinite(wanted)) throw new Error(`Ongeldige warmwatertemperatuur: ${value}`);
  if (wanted < target.min || wanted > target.max) {
    throw new Error(`De warmwatertemperatuur moet tussen ${target.min} en ${target.max} °C liggen.`);
  }
  // Op de stap van het toestel, geteld vanaf zijn minimum.
  const steps = Math.round((wanted - target.min) / target.step);
  return Math.round((target.min + steps * target.step) * 100) / 100;
}

// De warmwatermodus die nu actief is, of null als die ontbreekt of onbekend is.
function dhwModeFromData(data) {
  const item = findItem(data, 'DhwMode');
  if (!item || item.value === null || item.value === undefined) return null;
  return DHW_MODES[Number(item.value)] || null;
}

// De modi die dit toestel aanbiedt. De actieve modus hoort er altijd bij,
// anders kan Homey hem niet tonen.
function offeredDhwModes(data) {
  const item = findItem(data, 'DhwMode');
  if (!item || !Array.isArray(item.options)) return [];
  const active = dhwModeFromData(data);
  return Object.entries(DHW_MODES)
    .filter(([code, id]) => item.options.map(Number).includes(Number(code)) || id === active)
    .map(([, id]) => id);
}

// De code om te schrijven. Gooit een fout als dat niet kan, zodat er nooit een
// code naar de cloud gaat die het toestel zelf niet aanbiedt.
function dhwModeCode(data, id) {
  const entry = Object.entries(DHW_MODES).find(([, mode]) => mode === id);
  if (!entry) throw new Error(`Onbekende warmwatermodus: ${id}`);

  const item = findItem(data, 'DhwMode');
  if (!item) {
    throw new Error('De warmwatermodus is nog niet bekend, probeer het na de volgende verversing opnieuw.');
  }
  if (item.readOnly === true) throw new Error('Dit toestel laat de warmwatermodus niet instellen.');
  const code = Number(entry[0]);
  if (!(item.options || []).map(Number).includes(code)) {
    throw new Error('Dit toestel kent deze warmwatermodus niet.');
  }
  return code;
}

// Run listener van de conditie ariston_dhw_temperature_below.
function dhwBelow(current, threshold) {
  if (current === null || current === undefined) return false;
  return Number(current) < Number(threshold);
}

module.exports = {
  DHW_TARGETS,
  dhwBelow,
  dhwModeCode,
  dhwModeFromData,
  dhwTargetFromData,
  dhwTargetValue,
  dhwTemperatureFromData,
  offeredDhwModes,
};
