'use strict';

// Ariston NET / ATAG Zone boiler/thermostaat device.
//
// Polt de cloud op een instelbaar interval (standaard 3 minuten) en zet de
// waarden op de Homey-capabilities. Schrijven (target_temperature,
// thermostat_mode, plant_mode, warm water) is standaard uitgeschakeld via de app-brede
// instelling "Schrijven toestaan" en gooit een duidelijke fout als iemand het toch
// probeert terwijl die instelling uit staat.

const Homey = require('homey');
const { isPlantDevice, resolveZoneNum } = require('../../lib/zones');
const {
  DHW_TARGETS,
  dhwModeCode,
  dhwModeFromData,
  dhwTargetFromData,
  dhwTargetValue,
  dhwTemperatureFromData,
  offeredDhwModes,
} = require('../../lib/dhw');
const { energyTotals, energyUsages, supportsEnergy } = require('../../lib/energy');
const { flowTemperatureFromMenu, heatPumpStateFromMenu } = require('../../lib/heatPump');
const { boilerActiveFromData, featuresNeedRefresh } = require('../../lib/boiler');
const { offeredPlantModes, plantModeCode, plantModeFromData } = require('../../lib/plantMode');
const {
  DEFAULT_BRAND_ID,
  AristonClient,
  AristonAuthError,
  AristonConnectionError,
  AristonRateLimitError,
  findItem,
  getBrand,
} = require('../../lib/aristonClient');

const DEFAULT_POLL_INTERVAL = 180;
const MIN_POLL_INTERVAL = 60;
const UNAVAILABLE_AFTER_FAILURES = 2;
const DEFAULT_DEROGA_HOURS = 3;
const ZONE_MODE_TIME_PROGRAM = 3;
const UTC_OFFSET_MAX_AGE_MS = 24 * 60 * 60 * 1000;
// De cloud werkt het verbruik per twee uur bij; vaker vragen levert niets op.
const ENERGY_POLL_MS = 30 * 60 * 1000;
// Stand en aanvoer van de warmtepomp komen uit een aparte menuItems-aanvraag;
// eens per kwartier houdt het aantal aanvragen laag.
const HEAT_PUMP_POLL_MS = 15 * 60 * 1000;

// Warm water en verbruik komen er alleen bij als het toestel ze levert, en
// dan op een apparaat per installatie (zie isPlantDevice).
const DHW_MEASURE = 'measure_temperature.dhw';
const DHW_MODE = 'dhw_mode';
const FLOW_TEMPERATURE = 'measure_temperature.flow';
const HEAT_PUMP_STATE = 'heat_pump_state';
// De gewenste temperatuur en de twee van het tijdprogramma (zie DHW_TARGETS).
const DHW_TARGET_CAPABILITIES = {
  target: 'target_temperature.dhw',
  comfort: 'target_temperature.dhw_comfort',
  economy: 'target_temperature.dhw_economy',
};
const ENERGY_CAPABILITIES = {
  total: 'meter_power',
  heating: 'meter_power.heating',
  dhw: 'meter_power.dhw',
  cooling: 'meter_power.cooling',
};
const TITLES = {
  [DHW_MEASURE]: { en: 'Hot water temperature', nl: 'Temperatuur warm water' },
  'target_temperature.dhw': { en: 'Hot water target', nl: 'Warm water gewenst' },
  'target_temperature.dhw_comfort': { en: 'Hot water comfort', nl: 'Warm water comfort' },
  'target_temperature.dhw_economy': { en: 'Hot water economy', nl: 'Warm water eco' },
  [FLOW_TEMPERATURE]: { en: 'Flow temperature', nl: 'Aanvoertemperatuur' },
  meter_power: { en: 'Energy heat pump', nl: 'Stroom warmtepomp' },
  'meter_power.heating': { en: 'Energy heating', nl: 'Stroom verwarmen' },
  'meter_power.dhw': { en: 'Energy hot water', nl: 'Stroom warm water' },
  'meter_power.cooling': { en: 'Energy cooling', nl: 'Stroom koelen' },
};

// ZoneMode (Ariston) <-> thermostat_mode (Homey capabilitiesOptions.values)
const ZONE_MODE_TO_CAPABILITY = { 0: 'off', 2: 'heat', 3: 'auto' };
const CAPABILITY_TO_ZONE_MODE = { off: 0, heat: 2, auto: 3 };

class AristonThermostatDevice extends Homey.Device {
  async onInit() {
    this._pollTimer = null;
    this._consecutiveFailures = 0;
    this._lastData = null;
    this._utcOffsetMin = null;
    this._utcOffsetAt = 0;
    this._derogaActive = null;
    this._featuresAt = 0;
    this._plantModesShown = null;
    this._optionsShown = {};
    this._dhwTemperature = null;
    this._dhwMode = null;
    this._dhwModesShown = null;
    this._hpmpSys = false;
    this._energyAt = 0;
    this._heatPumpAt = 0;
    this._heatPumpState = null;
    this._energyReason = undefined;

    const store = this.getStore();
    const username = store.username || '';
    const password = store.password || '';
    if (!username || !password) {
      await this.setUnavailable('Geen inloggegevens gevonden voor dit apparaat, koppel opnieuw.');
      this.log('Geen username/password in store, device blijft unavailable');
      return;
    }

    const brand = getBrand(store.brand_id || DEFAULT_BRAND_ID);
    this._client = new AristonClient(username, password, brand.apiUrl);
    this._gw = this.getData().id;
    this._features = {};
    this.log(`Merk voor dit apparaat: ${brand.name} (${brand.apiUrl})`);

    this.registerCapabilityListener('target_temperature', (value) => this._onSetTargetTemperature(value));
    this.registerCapabilityListener('thermostat_mode', (value) => this._onSetThermostatMode(value));

    // Apparaten van voor deze versie krijgen een nieuwe capability niet vanzelf.
    // Lukt dat niet, dan werkt de rest van de thermostaat gewoon door.
    try {
      if (!this.hasCapability('plant_mode')) await this.addCapability('plant_mode');
      this.registerCapabilityListener('plant_mode', (value) => this.setPlantMode(value));
    } catch (err) {
      this.error(`Systeemstand toevoegen mislukt: ${err.message}`);
    }
    for (const id of [DHW_MODE, ...Object.values(DHW_TARGET_CAPABILITIES)]) {
      if (this.hasCapability(id)) this._registerDhwListener(id);
    }

    this._schedulePoll(0);
    this.log(`AristonThermostatDevice ready: ${this.getName()} (gw ${this._gw})`);
  }

  _getPollInterval() {
    try {
      const interval = this.getSetting('poll_interval');
      if (interval) return Math.max(MIN_POLL_INTERVAL, Number(interval));
    } catch (err) {
      // val terug op default
    }
    return DEFAULT_POLL_INTERVAL;
  }

  // App-brede instelling (settings-pagina), standaard uit.
  _writeEnabled() {
    try {
      return Boolean(this.homey.settings.get('write_enabled'));
    } catch (err) {
      return false;
    }
  }

  // De cloud leest expiresOn in de LOKALE tijd van de ketel, niet in UTC
  // (gemeten 23-10-2026: een einddatum van 19:00 werd om 20:11 lokaal als
  // verlopen gezien terwijl 19:00 UTC nog in de toekomst lag). De plants-respons
  // geeft die offset als utcOft in minuten, inclusief zomertijd.
  async _utcOffset() {
    // Niet eeuwig vasthouden: utcOft verschuift bij de overgang naar winter- of
    // zomertijd, en de app draait maanden door zonder herstart.
    const vers = Date.now() - this._utcOffsetAt < UTC_OFFSET_MAX_AGE_MS;
    if (this._utcOffsetMin !== null && vers) return this._utcOffsetMin;
    try {
      const plants = await this._client.getPlants();
      const plant = plants.find((p) => p.gw === this._gw);
      if (plant && typeof plant.utcOft === 'number') {
        this._hpmpSys = plant.hpmpSys === true;
        this._utcOffsetMin = plant.utcOft;
        this._utcOffsetAt = Date.now();
        return this._utcOffsetMin;
      }
    } catch (err) {
      this.log(`utcOft niet op te halen, val terug op de tijd van Homey: ${err.message}`);
    }
    return -new Date().getTimezoneOffset();
  }

  // Zelfde standaard als de officiele app: nu afgerond op een kwartier plus drie
  // uur, geschreven als lokale tijd zonder tijdzone-achtervoegsel.
  async _derogaExpiresOn() {
    const hours = Number(this.getSetting('deroga_hours')) || DEFAULT_DEROGA_HOURS;
    const offset = await this._utcOffset();
    const eind = new Date(Date.now() + (offset * 60 + hours * 3600) * 1000);
    eind.setUTCMinutes(Math.floor(eind.getUTCMinutes() / 15) * 15, 0, 0);
    const pad = (n) => String(n).padStart(2, '0');
    return `${eind.getUTCFullYear()}-${pad(eind.getUTCMonth() + 1)}-${pad(eind.getUTCDate())}`
      + `T${pad(eind.getUTCHours())}:${pad(eind.getUTCMinutes())}:00`;
  }

  // Houdt _lastData gelijk met wat we net geschreven hebben, zodat een tweede
  // zetje binnen de tien seconden voor de herpoll niet met de oude stand vertrekt.
  _updateLastData(itemId, zone, value, extra) {
    const item = findItem(this._lastData || {}, itemId, zone);
    if (!item) return;
    item.value = value;
    if (extra) Object.assign(item, extra);
  }

  _zoneNum() {
    return resolveZoneNum(this.getData(), this._features);
  }

  // -- Polling --

  _schedulePoll(delayMs) {
    if (this._pollTimer) clearTimeout(this._pollTimer);
    this._pollTimer = setTimeout(() => this._pollTick(), delayMs);
  }

  async _pollTick() {
    try {
      await this._pollOnce();
      this._consecutiveFailures = 0;
    } catch (err) {
      if (err instanceof AristonAuthError) {
        this.log(`Login mislukt: ${err.message}`);
        await this.setUnavailable('Inloggen mislukt, controleer e-mail/wachtwoord').catch(() => {});
      } else if (err instanceof AristonRateLimitError) {
        this.log(`Rate limit: ${err.message}`);
      } else if (err instanceof AristonConnectionError) {
        this._consecutiveFailures += 1;
        this.log(`Verbindingsfout (${this._consecutiveFailures}x): ${err.message}`);
        if (this._consecutiveFailures >= UNAVAILABLE_AFTER_FAILURES) {
          await this.setUnavailable('Cloud niet bereikbaar').catch(() => {});
        }
      } else {
        this._consecutiveFailures += 1;
        this.log(`Onverwachte pollfout: ${err.message}`);
        if (this._consecutiveFailures >= UNAVAILABLE_AFTER_FAILURES) {
          await this.setUnavailable('Onverwachte fout, zie app-logs').catch(() => {});
        }
      }
    }
    this._schedulePoll(this._getPollInterval() * 1000);
  }

  async _pollOnce() {
    if (!this._client.isAuthenticated) {
      await this._client.login();
    }
    // Features periodiek verversen, zodat een gewijzigde zone-indeling zonder
    // herstart zichtbaar wordt. Faalt dat, dan blijven de oude features staan.
    if (featuresNeedRefresh(this._features, this._featuresAt, Date.now())) {
      try {
        this._features = await this._client.getFeatures(this._gw);
        this._featuresAt = Date.now();
      } catch (err) {
        if (!this._features || Object.keys(this._features).length === 0) throw err;
        this.log(`Features verversen mislukt, oude blijven in gebruik: ${err.message}`);
      }
    }
    const data = await this._client.getProperties(this._gw, this._features);

    this._lastData = data;
    await this._applyData(data);
    await this.setAvailable();

    // Verbruik is een extra; lukt het niet, dan blijft de thermostaat gewoon werken.
    await this._pollEnergy().catch((err) => this.log(`Verbruik niet bijgewerkt: ${err.message}`));
    await this._pollHeatPump().catch((err) => this.log(`Warmtepomp niet bijgewerkt: ${err.message}`));
  }

  async _applyData(data) {
    const zone = this._zoneNum();

    const measured = findItem(data, 'ZoneMeasuredTemp', zone);
    if (measured && measured.value !== null && measured.value !== undefined) {
      await this.setCapabilityValue('measure_temperature', measured.value);
    }

    const desired = findItem(data, 'ZoneDesiredTemp', zone);
    if (desired && desired.value !== null && desired.value !== undefined) {
      await this.setCapabilityValue('target_temperature', desired.value);
    }

    const outside = findItem(data, 'OutsideTemp');
    if (outside && outside.value !== null && outside.value !== undefined) {
      await this.setCapabilityValue('measure_temperature.outdoor', outside.value);
    }

    const pressure = findItem(data, 'HeatingCircuitPressure');
    if (pressure && pressure.value !== null && pressure.value !== undefined) {
      await this.setCapabilityValue('measure_pressure', pressure.value);
    }

    // IsFlameOn, bij een warmtepomp IsHeatingPumpOn.
    const isOn = boilerActiveFromData(data);
    if (isOn !== null) {
      let previous = null;
      try {
        previous = this.getCapabilityValue('boiler_active');
      } catch (err) {
        // eerste keer, nog geen waarde
      }
      await this.setCapabilityValue('boiler_active', isOn);
      if (previous !== null && previous !== undefined && previous !== isOn) {
        await this._fireBoilerTrigger(isOn);
      }
    }

    // Een afgelopen afwijking laat de tegel terugspringen naar het schema. Dat is
    // juist gedrag, maar het ziet eruit als de oude fout, dus leg het vast.
    const deroga = findItem(data, 'ZoneDeroga', zone);
    const derogaActive = Boolean(deroga && deroga.expiresOn);
    if (this._derogaActive === true && !derogaActive) {
      this.log('Tijdelijke afwijking afgelopen, het tijdprogramma bepaalt de temperatuur weer');
    }
    this._derogaActive = derogaActive;

    const zoneMode = findItem(data, 'ZoneMode', zone);
    if (zoneMode && zoneMode.value !== null && zoneMode.value !== undefined) {
      const mapped = ZONE_MODE_TO_CAPABILITY[Number(zoneMode.value)];
      if (mapped) {
        await this.setCapabilityValue('thermostat_mode', mapped);
      }
    }

    // Een probleem met de systeemstand mag de thermostaat niet onbereikbaar maken.
    await this._applyPlantMode(data).catch((err) => this.log(`Systeemstand niet bijgewerkt: ${err.message}`));
    await this._applyDhw(data).catch((err) => this.log(`Warm water niet bijgewerkt: ${err.message}`));
  }

  async _applyPlantMode(data) {
    // Opties zetten is duur en blijft bewaard, dus alleen als de lijst wijzigt.
    const offered = offeredPlantModes(data);
    const key = offered.join(',');
    if (offered.length > 0 && key !== this._plantModesShown) {
      const { values } = this.homey.manifest.capabilities.plant_mode;
      await this.setCapabilityOptions('plant_mode', { values: values.filter((v) => offered.includes(v.id)) });
      this._plantModesShown = key;
      this.log(`Systeemstanden van dit toestel: ${key}`);
    }

    const mode = plantModeFromData(data);
    if (mode) await this.setCapabilityValue('plant_mode', mode);
  }

  async _fireBoilerTrigger(isOn) {
    if (this.homey.app && typeof this.homey.app.fireBoilerStatusChanged === 'function') {
      try {
        await this.homey.app.fireBoilerStatusChanged(this, isOn);
      } catch (err) {
        this.log(`Trigger boiler_status_changed error: ${err.message}`);
      }
    }
  }

  // -- Warm water, verbruik en warmtepomp --

  // Voegt een capability toe zodra het toestel hem blijkt te leveren. Opties
  // zetten is duur en blijft bewaard, dus alleen als ze wijzigen.
  async _ensureCapability(id, options) {
    if (!this.hasCapability(id)) {
      await this.addCapability(id);
      this._registerDhwListener(id);
    }
    if (!options) return;
    const key = JSON.stringify(options);
    if (this._optionsShown[id] !== key) {
      await this.setCapabilityOptions(id, options);
      this._optionsShown[id] = key;
    }
  }

  // De tegels voor warm water die in te stellen zijn; andere capabilities
  // hebben geen listener nodig.
  _registerDhwListener(id) {
    if (id === DHW_MODE) {
      this.registerCapabilityListener(id, (value) => this.setDhwMode(value));
      return;
    }
    const which = Object.keys(DHW_TARGET_CAPABILITIES).find((key) => DHW_TARGET_CAPABILITIES[key] === id);
    if (which) this.registerCapabilityListener(id, (value) => this.setDhwTemperature(value, which));
  }

  async _applyDhw(data) {
    // De flowkaarten werken op elk apparaat van de installatie; de tegels
    // staan alleen op het apparaat van de installatie zelf.
    const temperature = dhwTemperatureFromData(data);
    const previous = this._dhwTemperature;
    this._dhwTemperature = temperature;
    this._dhwMode = dhwModeFromData(data);
    if (temperature !== null && previous !== null && previous !== temperature) {
      await this._fireDhwTrigger(temperature);
    }

    if (!isPlantDevice(this.getData(), this._features)) return;

    if (temperature !== null) {
      await this._ensureCapability(DHW_MEASURE, { title: TITLES[DHW_MEASURE] });
      await this.setCapabilityValue(DHW_MEASURE, temperature);
    }

    for (const [which, capability] of Object.entries(DHW_TARGET_CAPABILITIES)) {
      const target = dhwTargetFromData(data, which);
      if (!target) continue;
      const options = { title: TITLES[capability], setable: target.writable };
      if (target.writable) Object.assign(options, { min: target.min, max: target.max, step: target.step });
      await this._ensureCapability(capability, options);
      await this.setCapabilityValue(capability, target.value);
    }

    await this._applyDhwMode(data);
  }

  async _applyDhwMode(data) {
    // Opties zetten is duur en blijft bewaard, dus alleen als de lijst wijzigt.
    const offered = offeredDhwModes(data);
    if (offered.length === 0) return;
    await this._ensureCapability(DHW_MODE);
    const key = offered.join(',');
    if (key !== this._dhwModesShown) {
      const { values } = this.homey.manifest.capabilities.dhw_mode;
      await this.setCapabilityOptions(DHW_MODE, { values: values.filter((v) => offered.includes(v.id)) });
      this._dhwModesShown = key;
      this.log(`Warmwatermodi van dit toestel: ${key}`);
    }
    if (this._dhwMode) await this.setCapabilityValue(DHW_MODE, this._dhwMode);
  }

  // Voor de flowkaarten; null als het toestel geen warmwatertemperatuur meet.
  getDhwTemperature() {
    return this._dhwTemperature;
  }

  // Voor de flowkaarten; null als het toestel geen warmwatermodus heeft.
  getDhwMode() {
    return this._dhwMode;
  }

  async _fireDhwTrigger(temperature) {
    if (this.homey.app && typeof this.homey.app.fireDhwTemperatureChanged === 'function') {
      try {
        await this.homey.app.fireDhwTemperatureChanged(this, temperature);
      } catch (err) {
        this.log(`Trigger dhw_temperature_changed error: ${err.message}`);
      }
    }
  }

  // Stroomverbruik, alleen bij een warmtepomp met meting. De cloud geeft
  // reeksen per twee uur en per dag; lib/energy.js maakt er tellers van.
  async _pollEnergy() {
    if (Date.now() - this._energyAt < ENERGY_POLL_MS) return;
    if (!isPlantDevice(this.getData(), this._features)) return;
    // Ook na een mislukte poging pas over een halfuur opnieuw.
    this._energyAt = Date.now();

    const utcOffsetMin = await this._utcOffset();
    if (!supportsEnergy(this._features, { hpmpSys: this._hpmpSys })) return;

    const sequences = await this._client.getConsumptionSequences(this._gw, energyUsages(this._features));
    const { state, totals, reason } = energyTotals(
      sequences, this.getStoreValue('energy'), Date.now(), utcOffsetMin,
    );
    await this.setStoreValue('energy', state);

    if (reason !== this._energyReason) {
      this.log(reason ? `Verbruik nog niet getoond: ${reason}` : 'Verbruik wordt bijgehouden');
      this._energyReason = reason;
    }
    if (!totals) return;

    for (const [name, capability] of Object.entries(ENERGY_CAPABILITIES)) {
      if (totals[name] === undefined) continue;
      await this._ensureCapability(capability, { title: TITLES[capability] });
      await this.setCapabilityValue(capability, totals[name]);
    }
  }

  // Stand en aanvoertemperatuur, alleen bij een warmtepomp. Een toestel dat de
  // menu-items niet kent geeft een lege lijst, dan komt er geen tegel bij.
  async _pollHeatPump() {
    if (Date.now() - this._heatPumpAt < HEAT_PUMP_POLL_MS) return;
    if (!isPlantDevice(this.getData(), this._features)) return;
    // Ook na een mislukte poging pas over een kwartier opnieuw.
    this._heatPumpAt = Date.now();

    // Vult ook _hpmpSys uit de plants-respons.
    await this._utcOffset();
    if (!this._hpmpSys) return;

    const menu = await this._client.getHeatPumpMenuItems(this._gw);

    const flow = flowTemperatureFromMenu(menu);
    if (flow !== null) {
      await this._ensureCapability(FLOW_TEMPERATURE, { title: TITLES[FLOW_TEMPERATURE] });
      await this.setCapabilityValue(FLOW_TEMPERATURE, flow);
    }

    const state = heatPumpStateFromMenu(menu);
    if (state !== null) {
      const previous = this._heatPumpState;
      this._heatPumpState = state;
      await this._ensureCapability(HEAT_PUMP_STATE);
      await this.setCapabilityValue(HEAT_PUMP_STATE, state);
      if (previous !== null && previous !== state) await this._fireHeatPumpTrigger(state);
    }
  }

  async _fireHeatPumpTrigger(state) {
    if (this.homey.app && typeof this.homey.app.fireHeatPumpStateChanged === 'function') {
      try {
        await this.homey.app.fireHeatPumpStateChanged(this, state);
      } catch (err) {
        this.log(`Trigger heat_pump_state_changed error: ${err.message}`);
      }
    }
  }

  // -- Setters (schrijven, staat standaard uit) --

  async _onSetTargetTemperature(value) {
    if (!this._writeEnabled()) {
      throw new Error(
        "Schrijven naar de ketel staat uit. Zet 'Schrijven toestaan' aan in de "
        + 'app-instellingen om de doeltemperatuur te wijzigen.',
      );
    }
    const zone = this._zoneNum();
    const modeItem = findItem(this._lastData || {}, 'ZoneMode', zone);
    const inTimeProgram = modeItem && Number(modeItem.value) === ZONE_MODE_TIME_PROGRAM;

    if (!this._client.isAuthenticated) {
      await this._client.login();
    }

    if (inTimeProgram) {
      // In Tijdprogramma komt de actieve temperatuur uit het tijdprogramma zelf
      // (baseTemp plus een offset per tijdvak), niet uit ZoneComfortTemp. Die
      // schrijven verandert daar niets en de volgende poll draaide de tegel
      // terug. De cloud neemt hier alleen een tijdelijke afwijking aan.
      const derogaItem = findItem(this._lastData || {}, 'ZoneDeroga', zone);
      const expiresOn = await this._derogaExpiresOn();
      await this._client.setProperty(
        this._gw, this._features, 'ZoneDeroga', value,
        derogaItem ? derogaItem.value : 0, zone, { expiresOn },
      );
      this._updateLastData('ZoneDeroga', zone, value, { expiresOn });
      this.log(`target_temperature -> ${value} (ZoneDeroga tot ${expiresOn}, zone ${zone})`);
    } else {
      const currentItem = findItem(this._lastData || {}, 'ZoneComfortTemp', zone);
      const currentValue = currentItem ? currentItem.value : null;
      await this._client.setProperty(this._gw, this._features, 'ZoneComfortTemp', value, currentValue, zone);
      this._updateLastData('ZoneComfortTemp', zone, value);
      this.log(`target_temperature -> ${value} (ZoneComfortTemp, zone ${zone})`);
    }

    // Snel opnieuw pollen: een {"success":true} van deze cloud garandeert niet
    // dat de waarde is overgenomen, dus de tegel moet binnen seconden de echte
    // stand tonen in plaats van na een hele pollronde.
    this._schedulePoll(10000);
  }

  async _onSetThermostatMode(value) {
    if (!this._writeEnabled()) {
      throw new Error(
        "Schrijven naar de ketel staat uit. Zet 'Schrijven toestaan' aan in de "
        + 'app-instellingen om de modus te wijzigen.',
      );
    }
    const modeValue = CAPABILITY_TO_ZONE_MODE[value];
    if (modeValue === undefined) {
      throw new Error(`Onbekende thermostat_mode: ${value}`);
    }

    const zone = this._zoneNum();
    const currentItem = findItem(this._lastData || {}, 'ZoneMode', zone);
    const currentValue = currentItem ? currentItem.value : null;

    if (!this._client.isAuthenticated) {
      await this._client.login();
    }
    await this._client.setProperty(this._gw, this._features, 'ZoneMode', modeValue, currentValue, zone);
    this._updateLastData('ZoneMode', zone, modeValue);
    this.log(`thermostat_mode -> ${value} (ZoneMode=${modeValue}, zone ${zone})`);
    this._schedulePoll(10000);
  }

  // Zonder underscore: de flowkaart in app.js gebruikt dezelfde weg als de tegel.
  async setPlantMode(value) {
    if (!this._writeEnabled()) {
      throw new Error(
        "Schrijven naar de ketel staat uit. Zet 'Schrijven toestaan' aan in de "
        + 'app-instellingen om de systeemstand te wijzigen.',
      );
    }
    const code = plantModeCode(this._lastData, value);
    const currentValue = findItem(this._lastData, 'PlantMode').value;

    if (!this._client.isAuthenticated) {
      await this._client.login();
    }
    await this._client.setProperty(this._gw, this._features, 'PlantMode', code, currentValue, 0);
    this._updateLastData('PlantMode', 0, code);
    this.log(`plant_mode -> ${value} (PlantMode=${code})`);
    this._schedulePoll(10000);
    // Bij een flowkaart zet Homey de waarde niet zelf.
    await this.setCapabilityValue('plant_mode', value);
  }

  // Zonder underscore: de flowkaart in app.js gebruikt dezelfde weg als de tegel.
  // which: target (de gewenste temperatuur), comfort of economy (tijdprogramma).
  async setDhwTemperature(value, which = 'target') {
    if (!this._writeEnabled()) {
      throw new Error(
        "Schrijven naar de ketel staat uit. Zet 'Schrijven toestaan' aan in de "
        + 'app-instellingen om de warmwatertemperatuur te wijzigen.',
      );
    }
    const wanted = dhwTargetValue(this._lastData, value, which);
    const itemId = DHW_TARGETS[which];
    const capability = DHW_TARGET_CAPABILITIES[which];
    const currentItem = findItem(this._lastData || {}, itemId);
    const currentValue = currentItem ? currentItem.value : null;

    if (!this._client.isAuthenticated) {
      await this._client.login();
    }
    await this._client.setProperty(this._gw, this._features, itemId, wanted, currentValue, 0);
    this._updateLastData(itemId, 0, wanted);
    this.log(`${capability} -> ${wanted} (${itemId})`);
    this._schedulePoll(10000);
    // Bij een flowkaart zet Homey de waarde niet zelf.
    if (this.hasCapability(capability)) await this.setCapabilityValue(capability, wanted);
  }

  async setDhwMode(value) {
    if (!this._writeEnabled()) {
      throw new Error(
        "Schrijven naar de ketel staat uit. Zet 'Schrijven toestaan' aan in de "
        + 'app-instellingen om de warmwatermodus te wijzigen.',
      );
    }
    const code = dhwModeCode(this._lastData, value);
    const currentItem = findItem(this._lastData || {}, 'DhwMode');
    const currentValue = currentItem ? currentItem.value : null;

    if (!this._client.isAuthenticated) {
      await this._client.login();
    }
    await this._client.setProperty(this._gw, this._features, 'DhwMode', code, currentValue, 0);
    this._updateLastData('DhwMode', 0, code);
    this._dhwMode = value;
    this.log(`dhw_mode -> ${value} (DhwMode=${code})`);
    this._schedulePoll(10000);
    // Bij een flowkaart zet Homey de waarde niet zelf.
    if (this.hasCapability(DHW_MODE)) await this.setCapabilityValue(DHW_MODE, value);
  }

  async onDeleted() {
    if (this._pollTimer) {
      clearTimeout(this._pollTimer);
      this._pollTimer = null;
    }
    this.log(`Device verwijderd: ${this.getName()}`);
  }
}

module.exports = AristonThermostatDevice;
