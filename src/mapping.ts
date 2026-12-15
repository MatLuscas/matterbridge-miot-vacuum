/**
 * Pure mapping between Home Assistant state and Matter RVC attributes.
 * Model specific values come from the profile (src/models); without a usable status sensor the
 * standard vacuum entity is enough for the basics.
 * No I/O here, so it can be unit tested without Matterbridge or Home Assistant.
 */
import { PowerSource, type RvcCleanMode, RvcOperationalState, RvcRunMode } from 'matterbridge/matter/clusters';

import type { Activity, CleanModeDef, ErrorCodes, ErrorInfo, ModelProfile } from './models/profile.ts';

const OpState = RvcOperationalState.OperationalState;
const ErrState = RvcOperationalState.ErrorState;

export const RUN_MODE_IDLE = 1;
export const RUN_MODE_CLEANING = 2;

export const supportedRunModes: RvcRunMode.ModeOption[] = [
  { label: 'Bereit', mode: RUN_MODE_IDLE, modeTags: [{ value: RvcRunMode.ModeTag.Idle }] },
  { label: 'Reinigen', mode: RUN_MODE_CLEANING, modeTags: [{ value: RvcRunMode.ModeTag.Cleaning }] },
];

export const operationalStateList: RvcOperationalState.OperationalStateStruct[] = [
  { operationalStateId: OpState.Stopped },
  { operationalStateId: OpState.Running },
  { operationalStateId: OpState.Paused },
  { operationalStateId: OpState.Error },
  { operationalStateId: OpState.SeekingCharger },
  { operationalStateId: OpState.Charging },
  { operationalStateId: OpState.Docked },
];

export function getCleanModes(profile: ModelProfile, suctionModes: boolean): CleanModeDef[] {
  return profile.cleanModes.filter((def) => suctionModes || !def.suction);
}

export function toMatterCleanModes(defs: CleanModeDef[]): RvcCleanMode.ModeOption[] {
  return defs.map((def) => ({ label: def.label, mode: def.mode, modeTags: def.tags.map((value) => ({ value })) }));
}

/** Matter clean mode for the current robot settings, undefined if unknown. */
export function cleanModeFromHa(profile: ModelProfile, cleanMode: string | undefined, fanMode: string | undefined, suctionModes: boolean): number | undefined {
  if (!cleanMode) return undefined;
  const clean = profile.cleanModeAliases[cleanMode] ?? cleanMode;
  const fan = fanMode && (profile.fanModeAliases[fanMode] ?? fanMode);
  const candidates = getCleanModes(profile, suctionModes).filter((def) => def.cleanMode === clean);
  return (candidates.find((def) => def.fanMode === fan) ?? candidates[0])?.mode;
}

/** Everything the plugin reads from Home Assistant. */
export interface RobotSnapshot {
  /** From the status sensor, else from the vacuum entity (activityFromVacuum) */
  activity?: Activity;
  /** vacuum.*: cleaning, docked, idle, paused, returning */
  vacuumState?: string;
  /** sensor.*_error, 0 = ok */
  error?: number;
  /** vacuum attribute robotic_vacuum.station_error, 0 = ok */
  stationError?: number;
  battery?: number;
  cleanMode?: string;
  fanMode?: string;
  /** A cleaning task is open (see nextTaskActive); the mop wash in the station belongs to it */
  taskActive?: boolean;
}

/** Coarse activity for robots without a status sensor the profile knows. */
export function activityFromVacuum(vacuumState: string | undefined): Activity | undefined {
  switch (vacuumState) {
    case 'cleaning':
    case 'paused':
    case 'returning':
    case 'idle':
      return vacuumState;
    case 'docked':
      // Docked says nothing about charging; the battery level decides about that.
      return 'idle';
    default:
      return undefined;
  }
}

/**
 * The robot reports no task flag we can trust, so the plugin follows the status:
 * a task starts when the robot cleans and ends when it heads home for good or rests.
 * The mid-task mop wash (cleaning -> stationWork -> cleaning) keeps the task open.
 */
export function nextTaskActive(previous: boolean, activity: Activity | undefined): boolean {
  switch (activity) {
    case 'cleaning':
    case 'paused':
      return true;
    case 'returning':
    case 'charged':
    case 'idle':
      return false;
    default:
      // stationWork, charging, unknown: unchanged
      return previous;
  }
}

export const NO_ERROR: ErrorInfo = { errorStateId: ErrState.NoError, errorStateDetails: 'Fully operational' };

export function errorFromCode(code: number | undefined, errorCodes: ErrorCodes): ErrorInfo | undefined {
  if (code === undefined || !Number.isFinite(code) || code === 0) return undefined;
  return errorCodes[code] ?? { errorStateId: ErrState.UnableToCompleteOperation, errorStateDetails: `Fehler ${code}` };
}

export interface RvcState {
  runMode: number;
  operationalState: RvcOperationalState.OperationalState;
  operationalError: ErrorInfo;
}

function baseState(snap: RobotSnapshot): { runMode: number; operationalState: RvcOperationalState.OperationalState } {
  const docked = snap.vacuumState === 'docked';
  const cleaningTask = snap.taskActive === true || snap.vacuumState === 'cleaning' || snap.vacuumState === 'paused';
  switch (snap.activity) {
    case 'cleaning':
      return { runMode: RUN_MODE_CLEANING, operationalState: OpState.Running };
    case 'paused':
      return { runMode: RUN_MODE_CLEANING, operationalState: OpState.Paused };
    case 'returning':
      return { runMode: RUN_MODE_IDLE, operationalState: OpState.SeekingCharger };
    case 'charging':
      // Recharging in the middle of a task: the cleaning run continues afterwards.
      return { runMode: cleaningTask ? RUN_MODE_CLEANING : RUN_MODE_IDLE, operationalState: OpState.Charging };
    case 'charged':
      return { runMode: RUN_MODE_IDLE, operationalState: OpState.Docked };
    case 'stationWork':
      // Washing or drying the mop in the station: mid-task it belongs to the cleaning run.
      return cleaningTask
        ? { runMode: RUN_MODE_CLEANING, operationalState: OpState.Running }
        : { runMode: RUN_MODE_IDLE, operationalState: OpState.Docked };
    case 'idle':
      return { runMode: RUN_MODE_IDLE, operationalState: docked ? OpState.Docked : OpState.Stopped };
    default:
      return { runMode: RUN_MODE_IDLE, operationalState: OpState.Stopped };
  }
}

/**
 * Apple Home refuses to start a robot in the Error state, so errors must only show while they block it:
 * robot errors only while it stands or pauses outside the station (in the station or while moving the code is stale),
 * station errors only on request (reportStationErrors) and only while it rests.
 */
export function toRvcState(snap: RobotSnapshot, reportStationErrors: boolean, errorCodes: ErrorCodes): RvcState {
  const base = baseState(snap);
  const outside = base.operationalState === OpState.Stopped || base.operationalState === OpState.Paused;
  const atRest = base.operationalState === OpState.Docked || base.operationalState === OpState.Charging || base.operationalState === OpState.Stopped;
  const robotError = outside ? errorFromCode(snap.error, errorCodes) : undefined;
  const stationError = reportStationErrors && atRest ? errorFromCode(snap.stationError, errorCodes) : undefined;
  const error = robotError ?? stationError;
  if (error) return { runMode: RUN_MODE_IDLE, operationalState: OpState.Error, operationalError: error };
  return { ...base, operationalError: NO_ERROR };
}

export interface BatteryState {
  batPercentRemaining: number | null;
  batChargeLevel: number;
  batChargeState: number;
}

export function toBatteryState(snap: RobotSnapshot): BatteryState {
  const pct = snap.battery !== undefined && Number.isFinite(snap.battery) ? Math.max(0, Math.min(100, Math.round(snap.battery))) : undefined;
  let chargeState: number = PowerSource.BatChargeState.IsNotCharging;
  if (snap.activity === 'charging') chargeState = PowerSource.BatChargeState.IsCharging;
  else if (snap.activity === 'charged' || (snap.vacuumState === 'docked' && pct === 100)) chargeState = PowerSource.BatChargeState.IsAtFullCharge;
  let level: number = PowerSource.BatChargeLevel.Ok;
  if (pct !== undefined && pct < 15) level = PowerSource.BatChargeLevel.Critical;
  else if (pct !== undefined && pct < 30) level = PowerSource.BatChargeLevel.Warning;
  return { batPercentRemaining: pct === undefined ? null : pct * 2, batChargeLevel: level, batChargeState: chargeState };
}

export function parseNumber(value: unknown): number | undefined {
  if (value === null || value === undefined || value === '' || value === 'unknown' || value === 'unavailable') return undefined;
  const n = typeof value === 'number' ? value : Number(value);
  return Number.isFinite(n) ? n : undefined;
}

export function parseString(value: unknown): string | undefined {
  if (typeof value !== 'string' || value === '' || value === 'unknown' || value === 'unavailable') return undefined;
  return value;
}
