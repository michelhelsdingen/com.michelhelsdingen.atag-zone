'use strict';

// Ariston NET / ATAG Zone -- Homey App: bedien je cv-ketel en kamerthermostaat.

const Homey = require('homey');
const { boilerStateMatches } = require('./lib/boiler');
const { dhwBelow } = require('./lib/dhw');

class AristonApp extends Homey.App {
  async onInit() {
    this.log('Ariston NET / ATAG Zone starting...');

    await this._registerFlowCards();

    this.log('Ariston NET / ATAG Zone ready.');
  }

  // Wordt aangeroepen door device.js als IsFlameOn van waarde wisselt.
  async fireBoilerStatusChanged(device, isOn) {
    if (!this._boilerStatusTrigger) return;
    try {
      // App-level kaart zonder device-arg: getTriggerCard, trigger(tokens, state).
      await this._boilerStatusTrigger.trigger(
        { is_flame_on: isOn },
        { state: isOn ? 'on' : 'off' },
      );
    } catch (err) {
      this.log(`Boiler status trigger error: ${err.message}`);
    }
  }

  // Wordt aangeroepen door device.js als de warmwatertemperatuur verandert.
  async fireDhwTemperatureChanged(device, temperature) {
    if (!this._dhwTemperatureTrigger) return;
    try {
      // Kaart met device-arg: getDeviceTriggerCard, trigger(device, tokens).
      await this._dhwTemperatureTrigger.trigger(device, { temperature });
    } catch (err) {
      this.log(`Hot water temperature trigger error: ${err.message}`);
    }
  }

  // Wordt aangeroepen door device.js als de stand van de warmtepomp verandert.
  async fireHeatPumpStateChanged(device, state) {
    if (!this._heatPumpStateTrigger) return;
    try {
      // Kaart met device-arg: getDeviceTriggerCard, trigger(device, tokens).
      await this._heatPumpStateTrigger.trigger(device, { state });
    } catch (err) {
      this.log(`Heat pump state trigger error: ${err.message}`);
    }
  }

  // -- Flow card registratie --

  async _registerFlowCards() {
    this._boilerStatusTrigger = this.homey.flow.getTriggerCard(
      'ariston_boiler_status_changed',
    );
    this._boilerStatusTrigger.registerRunListener((args, state) => boilerStateMatches(args, state));

    const pressureBelow = this.homey.flow.getConditionCard('ariston_pressure_below');
    pressureBelow.registerRunListener((args) => this._checkPressureBelow(args));

    const setPlantMode = this.homey.flow.getActionCard('ariston_set_plant_mode');
    setPlantMode.registerRunListener(({ device, mode }) => device.setPlantMode(mode));

    const plantModeIs = this.homey.flow.getConditionCard('ariston_plant_mode_is');
    plantModeIs.registerRunListener(({ device, mode }) => device.getCapabilityValue('plant_mode') === mode);

    this._dhwTemperatureTrigger = this.homey.flow.getDeviceTriggerCard(
      'ariston_dhw_temperature_changed',
    );

    this._heatPumpStateTrigger = this.homey.flow.getDeviceTriggerCard(
      'ariston_heat_pump_state_changed',
    );

    const dhwTemperatureBelow = this.homey.flow.getConditionCard('ariston_dhw_temperature_below');
    dhwTemperatureBelow.registerRunListener(
      ({ device, temperature }) => dhwBelow(device.getDhwTemperature(), temperature),
    );

    const setDhwTemperature = this.homey.flow.getActionCard('ariston_set_dhw_temperature');
    setDhwTemperature.registerRunListener(({ device, temperature }) => device.setDhwTemperature(temperature));

    const setDhwProgramTemperature = this.homey.flow.getActionCard('ariston_set_dhw_program_temperature');
    setDhwProgramTemperature.registerRunListener(
      ({ device, program, temperature }) => device.setDhwTemperature(temperature, program),
    );

    const setDhwMode = this.homey.flow.getActionCard('ariston_set_dhw_mode');
    setDhwMode.registerRunListener(({ device, mode }) => device.setDhwMode(mode));

    const dhwModeIs = this.homey.flow.getConditionCard('ariston_dhw_mode_is');
    dhwModeIs.registerRunListener(({ device, mode }) => device.getDhwMode() === mode);
  }

  async _checkPressureBelow(args) {
    const { device, pressure } = args;
    const threshold = Number(pressure);
    let current;
    try {
      current = device.getCapabilityValue('measure_pressure');
    } catch (err) {
      this.log(`Pressure condition read error: ${err.message}`);
      return false;
    }
    if (current === null || current === undefined) return false;
    return Number(current) < threshold;
  }
}

module.exports = AristonApp;
