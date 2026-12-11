'use strict';

// Ariston NET / ATAG Zone -- Homey App: bedien je cv-ketel en kamerthermostaat.

const Homey = require('homey');
const { boilerStateMatches } = require('./lib/boiler');
const { flowAbove } = require('./lib/boilerValues');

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

  // Wordt aangeroepen door device.js als ChFlowTemp van waarde wisselt.
  async fireFlowTempChanged(device, flowTemp) {
    if (!this._flowTempTrigger) return;
    try {
      // App-level kaart met device-arg: de run listener kiest het juiste apparaat.
      await this._flowTempTrigger.trigger(
        { flow_temp: Number(flowTemp) },
        { gw: device.getData().id },
      );
    } catch (err) {
      this.log(`Flow temp trigger error: ${err.message}`);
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

    this._flowTempTrigger = this.homey.flow.getTriggerCard('ariston_flow_temp_changed');
    this._flowTempTrigger.registerRunListener((args, state) => args.device.getData().id === state.gw);

    const burnerOn = this.homey.flow.getConditionCard('ariston_burner_on');
    burnerOn.registerRunListener(({ device }) => device.getCapabilityValue('boiler_active') === true);

    const flowAboveCard = this.homey.flow.getConditionCard('ariston_flow_above');
    flowAboveCard.registerRunListener(({ device, temperature }) => (
      device.hasCapability('measure_temperature.flow')
        && flowAbove(device.getCapabilityValue('measure_temperature.flow'), temperature)
    ));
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
