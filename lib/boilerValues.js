'use strict';

// Pure logica voor de extra ketelwaarden (aanvoer, retour, warm water,
// warmtevraag, wifi-signaal), los van Homey testbaar.
//
// Deze capabilities komen alleen op het apparaat als het toestel de waarde ook
// echt teruggeeft. Een warmtepomp kent bijvoorbeeld geen ChFlowTemp (zie
// NOTES.md), dan komt er geen lege tegel bij.

const { findItem, findMenuItem } = require('./aristonClient');

// Titels voor de sub-capabilities van measure_temperature.
const EXTRA_TITLES = {
  'measure_temperature.flow': { en: 'Flow temperature', nl: 'Aanvoertemperatuur' },
  'measure_temperature.flow_setpoint': { en: 'Flow setpoint', nl: 'Aanvoer-setpoint' },
  'measure_temperature.return': { en: 'Return temperature', nl: 'Retourtemperatuur' },
  'measure_temperature.dhw': { en: 'Hot water temperature', nl: 'Warmwatertemperatuur' },
};

function numberOrNull(item) {
  if (!item || item.value === null || item.value === undefined) return null;
  const n = Number(item.value);
  return Number.isFinite(n) ? n : null;
}

// Waarden uit dataItems, als { capability: waarde }. Ontbrekend = niet in het object.
function extraValuesFromData(data, zone) {
  const out = {};
  const flow = numberOrNull(findItem(data, 'ChFlowTemp'));
  if (flow !== null) out['measure_temperature.flow'] = flow;
  const flowSet = numberOrNull(findItem(data, 'ChFlowSetpointTemp'));
  if (flowSet !== null) out['measure_temperature.flow_setpoint'] = flowSet;
  const dhw = numberOrNull(findItem(data, 'DhwTemp'));
  if (dhw !== null) out['measure_temperature.dhw'] = dhw;
  const heatRequest = findItem(data, 'ZoneHeatRequest', zone);
  if (heatRequest && heatRequest.value !== null && heatRequest.value !== undefined) {
    out.zone_heat_request = Boolean(Number(heatRequest.value));
  }
  return out;
}

// Waarden uit menuItems (119 wifi-signaal, 124 retourtemperatuur).
function extraValuesFromMenu(menu) {
  const out = {};
  const ret = numberOrNull(findMenuItem(menu, 124));
  if (ret !== null) out['measure_temperature.return'] = ret;
  const signal = numberOrNull(findMenuItem(menu, 119));
  if (signal !== null) out.gateway_signal = signal;
  return out;
}

// Run listener van de conditie "aanvoertemperatuur is hoger dan".
function flowAbove(current, threshold) {
  if (current === null || current === undefined) return false;
  return Number(current) > Number(threshold);
}

module.exports = {
  EXTRA_TITLES,
  extraValuesFromData,
  extraValuesFromMenu,
  flowAbove,
};
