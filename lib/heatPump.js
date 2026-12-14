'use strict';

// Pure logica voor de stand en de aanvoertemperatuur van een warmtepomp, los
// van Homey testbaar.
//
// Een warmtepomp geeft geen ChFlowTemp terug (zie NOTES.md). De aanvoer en de
// stand staan bij de menu-items: 349 is de aanvoertemperatuur van het systeem,
// 340 wat de warmtepomp op dit moment doet. De cloud levert bij 340 zelf de
// tekst per code mee in options, dus hier staat geen eigen lijst.

const { findMenuItem } = require('./aristonClient');

const MENU_FLOW_TEMP = 349;
const MENU_HEAT_PUMP_STATE = 340;

function usable(item) {
  return Boolean(item) && item.error !== true
    && typeof item.value === 'number' && Number.isFinite(item.value);
}

// Aanvoertemperatuur, of null als het toestel die niet geeft. Net als bij de
// dataItems is het eigen maximum van het item "geen waarde".
function flowTemperatureFromMenu(menu) {
  const item = findMenuItem(menu, MENU_FLOW_TEMP);
  if (!usable(item) || item.value === item.max) return null;
  return item.value;
}

// De stand van de warmtepomp als tekst van de cloud, of null als die ontbreekt
// of de cloud er geen tekst bij geeft.
function heatPumpStateFromMenu(menu) {
  const item = findMenuItem(menu, MENU_HEAT_PUMP_STATE);
  if (!usable(item) || !item.options) return null;
  const text = item.options[String(item.value)];
  return typeof text === 'string' && text.trim() ? text.trim() : null;
}

module.exports = { flowTemperatureFromMenu, heatPumpStateFromMenu };
