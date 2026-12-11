'use strict';

// Ariston NET / ATAG Zone boiler/thermostaat device.
//
// Polt de cloud op een instelbaar interval (standaard 3 minuten) en zet de
// waarden op de Homey-capabilities. Schrijven (target_temperature,
// thermostat_mode, plant_mode) is standaard uitgeschakeld via de app-brede
// instelling "Schrijven toestaan" en gooit een duidelijke fout als iemand het toch
// probeert terwijl die instelling uit staat.

const Homey = require('homey');
const { resolveZoneNum } = require('../../lib/zones');
const { boilerActiveFromData, featuresNeedRefresh } = require('../../lib/boiler');
const { offeredPlantModes, plantModeCode, plantModeFromData } = require('../../lib/plantMode');
const { EXTRA_TITLES, extraValuesFromData, extraValuesFromMenu } = require('../../lib/boilerValues');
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
// Retourtemperatuur en wifi-signaal komen uit een aparte menuItems-call: niet bij
// elke poll, met de standaard van 3 minuten is dat eens per kwartier.
const MENU_EVERY_N_POLLS = 5;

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
    this._pollCount = 0;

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

    // Diagnostiek mag een poll nooit laten mislukken.
    if (this._pollCount % MENU_EVERY_N_POLLS === 0) {
      try {
        const menu = await this._client.getMenuItems(this._gw);
        await this._applyExtras(extraValuesFromMenu(menu));
      } catch (err) {
        this.log(`menuItems niet opgehaald: ${err.message}`);
      }
    }
    this._pollCount += 1;

    await this.setAvailable();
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

    // Aanvoer, aanvoer-setpoint, warm water en warmtevraag, alleen als het toestel ze heeft.
    const extras = extraValuesFromData(data, zone);
    const flowBefore = this.hasCapability('measure_temperature.flow')
      ? this.getCapabilityValue('measure_temperature.flow') : null;
    await this._applyExtras(extras);
    const flowNow = extras['measure_temperature.flow'];
    if (flowNow !== undefined && flowBefore !== null && flowBefore !== undefined && flowBefore !== flowNow
      && this.homey.app && typeof this.homey.app.fireFlowTempChanged === 'function') {
      await this.homey.app.fireFlowTempChanged(this, flowNow);
    }
  }

  // Zet de extra waarden. Een capability die er nog niet is komt er pas bij als
  // het toestel er een waarde voor geeft. Fouten hier laten de rest doorwerken.
  async _applyExtras(values) {
    for (const [capability, value] of Object.entries(values)) {
      try {
        if (!this.hasCapability(capability)) {
          await this.addCapability(capability);
          if (EXTRA_TITLES[capability]) {
            await this.setCapabilityOptions(capability, { title: EXTRA_TITLES[capability] });
          }
          this.log(`Capability toegevoegd: ${capability}`);
        }
        await this.setCapabilityValue(capability, value);
      } catch (err) {
        this.log(`${capability} niet bijgewerkt: ${err.message}`);
      }
    }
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

  async onDeleted() {
    if (this._pollTimer) {
      clearTimeout(this._pollTimer);
      this._pollTimer = null;
    }
    this.log(`Device verwijderd: ${this.getName()}`);
  }
}

module.exports = AristonThermostatDevice;
