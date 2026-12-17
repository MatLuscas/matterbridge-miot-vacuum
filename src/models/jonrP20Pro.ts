/** JONR P20 Pro, observed on a real robot. */
import { RvcCleanMode, RvcOperationalState } from 'matterbridge/matter/clusters';

import type { ModelProfile } from './profile.ts';

const Tag = RvcCleanMode.ModeTag;
const Err = RvcOperationalState.ErrorState;

export const jonrP20Pro: ModelProfile = {
  entities: (prefix) => ({
    vacuum: `vacuum.${prefix}_robot_cleaner`,
    status: `sensor.${prefix}_status`,
    error: `sensor.${prefix}_error`,
    battery: `sensor.${prefix}_battery_level`,
    cleanMode: `select.${prefix}_clean_mode`,
    fanMode: `select.${prefix}_fan_mode`,
    setCleanMode: `select.${prefix}_set_clean_mode`,
    setFanMode: `select.${prefix}_set_fan_mode`,
    stopClean: `button.${prefix}_stop_clean`,
    locate: `button.${prefix}_seek_robot`,
    task: '',
  }),
  status: {
    sweeping: 'cleaning',
    relocation: 'cleaning',
    gowash: 'cleaning',
    stationworking: 'stationWork',
    paused: 'paused',
    'go charging': 'returning',
    charging: 'charging',
    charged: 'charged',
    idle: 'idle',
    sleeping: 'idle',
  },
  cleanModes: [
    { mode: 1, label: 'Saugen', tags: [Tag.Vacuum, Tag.Auto], cleanMode: 'OnlySweep', fanMode: 'Auto' },
    { mode: 2, label: 'Saugen leise', tags: [Tag.Vacuum, Tag.Quiet], cleanMode: 'OnlySweep', fanMode: 'Quiet', suction: true },
    { mode: 3, label: 'Saugen max', tags: [Tag.Vacuum, Tag.Max], cleanMode: 'OnlySweep', fanMode: 'Max', suction: true },
    { mode: 4, label: 'Wischen', tags: [Tag.Mop], cleanMode: 'OnlyMop' },
    { mode: 5, label: 'Saugen & Wischen', tags: [Tag.Vacuum, Tag.Mop], cleanMode: 'BothWork', fanMode: 'Auto' },
    { mode: 6, label: 'Saugen max & Wischen', tags: [Tag.Vacuum, Tag.Mop, Tag.Max], cleanMode: 'BothWork', fanMode: 'Max', suction: true },
  ],
  cleanModeAliases: { SweepFirst: 'BothWork', Custom: 'BothWork' },
  fanModeAliases: { Strong: 'Max' },
  // Code table of the robot's Xiaomi Home plugin
  errorCodes: {
    4001: { errorStateId: Err.DustBinMissing, errorStateDetails: 'Staubbehälter fehlt' },
    4003: { errorStateId: Err.BrushJammed, errorStateDetails: 'Hauptbürste verheddert' },
    4004: { errorStateId: Err.BrushJammed, errorStateDetails: 'Seitenbürste verheddert' },
    4005: { errorStateId: Err.WheelsJammed, errorStateDetails: 'Antriebsrad blockiert' },
    4006: { errorStateId: Err.UnableToCompleteOperation, errorStateDetails: 'Absturzsensor verschmutzt' },
    4007: { errorStateId: Err.NavigationSensorObscured, errorStateDetails: 'Lasersensor verdeckt' },
    4008: { errorStateId: Err.NavigationSensorObscured, errorStateDetails: 'Lasersensor blockiert' },
    4009: { errorStateId: Err.Stuck, errorStateDetails: 'Antriebsrad rutscht durch' },
    4011: { errorStateId: Err.NavigationSensorObscured, errorStateDetails: 'Laserabdeckung klemmt' },
    4012: { errorStateId: Err.Stuck, errorStateDetails: 'Roboter steckt fest' },
    4013: { errorStateId: Err.UnableToCompleteOperation, errorStateDetails: 'Stoßsensor klemmt' },
    4014: { errorStateId: Err.Stuck, errorStateDetails: 'Roboter hängt in der Luft' },
    4016: { errorStateId: Err.Stuck, errorStateDetails: 'Roboter steht schief' },
    4017: { errorStateId: Err.UnableToStartOrResume, errorStateDetails: 'Start in Sperrzone nicht möglich' },
    4018: { errorStateId: Err.UnableToStartOrResume, errorStateDetails: 'Start auf Teppich nicht möglich' },
    4020: { errorStateId: Err.UnableToCompleteOperation, errorStateDetails: 'Mopphalter verheddert' },
    4021: { errorStateId: Err.MopCleaningPadMissing, errorStateDetails: 'Mopphalter fehlt' },
    4501: { errorStateId: Err.DustBinMissing, errorStateDetails: 'Staubbeutel fehlt' },
    // One code for both; seen with the tank in place but empty
    4502: { errorStateId: Err.WaterTankEmpty, errorStateDetails: 'Frischwassertank leer oder fehlt' },
    4503: { errorStateId: Err.DirtyWaterTankFull, errorStateDetails: 'Schmutzwassertank voll oder fehlt' },
    4506: { errorStateId: Err.UnableToCompleteOperation, errorStateDetails: 'Wischpad-Fach voll oder fehlt' },
    4507: { errorStateId: Err.UnableToCompleteOperation, errorStateDetails: 'Wischpad-Fach voll oder fehlt' },
    4901: { errorStateId: Err.UnableToCompleteOperation, errorStateDetails: 'Wasser nachfüllen fehlgeschlagen' },
    4902: { errorStateId: Err.UnableToCompleteOperation, errorStateDetails: 'Abpumpen fehlgeschlagen' },
    4903: { errorStateId: Err.UnableToCompleteOperation, errorStateDetails: 'Reinigungsmittel leer' },
  },
};
