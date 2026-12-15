/** What differs between robot models of the Xiaomi Miot integration. */
import type { RvcOperationalState } from 'matterbridge/matter/clusters';

/** What the robot is doing, independent of the words its status sensor uses. */
export type Activity = 'cleaning' | 'stationWork' | 'paused' | 'returning' | 'charging' | 'charged' | 'idle';

export interface ErrorInfo {
  errorStateId: RvcOperationalState.ErrorState;
  errorStateDetails: string;
}

export type ErrorCodes = Readonly<Record<number, ErrorInfo>>;

/** One Matter clean mode and what it means for the robot. */
export interface CleanModeDef {
  /** Keep the number once published: controllers remember it */
  mode: number;
  label: string;
  tags: number[];
  /** Option of the clean mode select */
  cleanMode: string;
  /** Option of the suction select, undefined = leave suction as it is */
  fanMode?: string;
  /** Only offered when suctionModes is enabled */
  suction?: boolean;
}

/** Home Assistant entities the plugin reads or controls. */
export interface Entities {
  vacuum: string;
  status: string;
  error: string;
  battery: string;
  cleanMode: string;
  fanMode: string;
  setCleanMode: string;
  setFanMode: string;
  stopClean: string;
  locate: string;
  /** Optional input_text with the rooms of the running task as JSON list, empty = not used */
  task: string;
}

export interface ModelProfile {
  /** Entity ids for the prefix of the user's robot */
  entities(prefix: string): Entities;
  /** State of the status sensor -> activity */
  status: Readonly<Record<string, Activity>>;
  /** First entry = default. Put the plain variant of a clean mode before its suction variants. */
  cleanModes: readonly CleanModeDef[];
  /** Options the robot can report that have no Matter mode of their own -> closest offered option */
  cleanModeAliases: Readonly<Record<string, string>>;
  fanModeAliases: Readonly<Record<string, string>>;
  errorCodes: ErrorCodes;
}
