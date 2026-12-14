'use strict';

// Welke apparaten horen bij een installatie, en welke zone leest een apparaat uit.
//
// Een installatie (plant) op het remotethermo-platform kan meer dan een zone
// hebben: een hoofdzone plus bijvoorbeeld een aparte vloerverwarmingszone.
// `lib/aristonClient.js` haalt de waarden van alle zones al op; hier wordt
// bepaald welke zone bij welk Homey-apparaat hoort.
//
// Deze twee functies staan apart van driver.js en device.js zodat ze zonder de
// Homey-runtime te testen zijn.

function buildZoneDevices(plant, features, store) {
  const name = plant.name || plant.gw || 'CV-ketel';
  const alleZones = Array.isArray(features?.zones) ? features.zones : [];
  const zones = alleZones.filter((zone) => zone.isHidden !== true);

  if (zones.length === 0) {
    return [{ name, data: { id: plant.gw }, store }];
  }

  // De eerste zichtbare zone houdt `data: { id }`, precies zoals apparaten die
  // voor 1.4.0 gekoppeld zijn. Dat veld is bij Homey onveranderlijk, dus een
  // bestaand apparaat kan er nooit meer een `zone` bij krijgen. Door die vorm
  // aan te houden herkent Homey hem bij opnieuw koppelen als al toegevoegd, en
  // verschijnt hij niet als dubbel apparaat. Zone twee en verder krijgen hun
  // nummer wel mee.
  //
  // Die kale vorm mag alleen als de eerste zichtbare zone ook de eerste zone in
  // de features is. `resolveZoneNum` kijkt voor zo'n apparaat namelijk naar de
  // ongefilterde lijst, dus staat er een verborgen zone vooraan, dan zou het
  // apparaat de verkeerde zone uitlezen. In dat geval krijgt elk apparaat zijn
  // eigen nummer mee.
  const eersteZichtbareIsEerste = zones[0] === alleZones[0];

  return zones.map((zone, index) => ({
    name: zones.length === 1
      ? name
      : `${name} - ${typeof zone.name === 'string' && zone.name.trim() ? zone.name.trim() : `zone ${zone.num}`}`,
    data: index === 0 && eersteZichtbareIsEerste
      ? { id: plant.gw }
      : { id: plant.gw, zone: zone.num },
    store,
  }));
}

// Staat er geen zonenummer in de apparaatdata, dan is dit een apparaat van voor
// 1.4.0 (of een installatie waarvan de features niet op te halen waren): dan
// blijft de eerste zone gelden, net als in alle eerdere versies.
function resolveZoneNum(data, features) {
  if (Number.isInteger(data?.zone)) return data.zone;
  return features?.zones?.[0]?.num || 1;
}

// Warm water en verbruik gelden voor de hele installatie, niet voor een zone.
// Bij meerdere zones horen ze op precies een apparaat, anders telt Homey het
// verbruik dubbel: het apparaat van de eerste zichtbare zone.
function isPlantDevice(data, features) {
  if (!Number.isInteger(data?.zone)) return true;
  const zones = Array.isArray(features?.zones) ? features.zones : [];
  const eerste = zones.find((zone) => zone.isHidden !== true);
  return Boolean(eerste) && eerste.num === data.zone;
}

module.exports = { buildZoneDevices, isPlantDevice, resolveZoneNum };
