/**
 * Plugin configuration: turns whatever Matterbridge hands over into a complete, typed config.
 * Nothing about a specific home is hard-coded; entities follow from a prefix and can be set one by one.
 */
import type { PlatformConfig } from 'matterbridge';
import { RvcOperationalState } from 'matterbridge/matter/clusters';

import { DEFAULT_MODEL, models } from './models/index.ts';
import type { Entities, ErrorCodes, ErrorInfo, ModelProfile } from './models/profile.ts';

export interface RoomConfig {
  /** room_id of the robot, also used as Matter areaId */
  id: number;
  name: string;
  /** Name of a CommonAreaNamespaceTag, e.g. Kitchen. Leave empty for Apple Home. */
  type?: string;
}

export interface VacuumConfig {
  host: string;
  token: string;
  deviceName: string;
  serialNumber: string;
  vendorName: string;
  productName: string;
  profile: ModelProfile;
  entities: Entities;
  roomScript: string;
  mapName: string;
  rooms: RoomConfig[];
  suctionModes: boolean;
  reportStationErrors: boolean;
  /** Xiaomi cloud map object (obj_name), empty = no current room */
  mapObject: string;
  mapIntervalSeconds: number;
}

/**
 * The only place that reads credentials: the plugin configuration wins, else the environment
 * (for Docker or if the token should not be in a file Matterbridge writes).
 */
export function resolveConnection(c: Record<string, unknown>, env: NodeJS.ProcessEnv = process.env): { host: string; token: string } {
  return { host: text(c.host) || text(env.HA_URL), token: text(c.token) || text(env.HA_TOKEN) };
}

/** Completes the raw config and lists every problem the user has to fix. */
export function resolveConfig(raw: PlatformConfig | Record<string, unknown>, env: NodeJS.ProcessEnv = process.env): { config: VacuumConfig; problems: string[] } {
  const c = raw as Record<string, unknown>;
  const problems: string[] = [];

  const model = text(c.model) || DEFAULT_MODEL;
  if (!(model in models)) problems.push(`model "${model}" is unknown, using ${DEFAULT_MODEL} (known: ${Object.keys(models).join(', ')})`);
  const base = models[model] ?? models[DEFAULT_MODEL];
  const profile: ModelProfile = { ...base, errorCodes: { ...base.errorCodes, ...parseErrorCodes(c.errorCodes, problems) } };

  const entities = profile.entities(text(c.entityPrefix));
  const overrides = isRecord(c.entities) ? c.entities : {};
  for (const key of Object.keys(entities) as (keyof Entities)[]) {
    const id = text(overrides[key]);
    if (id) entities[key] = id;
  }
  if (!text(c.entityPrefix) && !text(overrides.vacuum)) problems.push('entityPrefix or entities.vacuum is missing');
  const { host, token } = resolveConnection(c, env);
  if (!host) problems.push('host is missing (or HA_URL)');
  if (!token) problems.push('token is missing (or HA_TOKEN)');

  const deviceName = text(c.deviceName) || 'Saugroboter';
  return {
    problems,
    config: {
      host,
      token,
      deviceName,
      serialNumber: text(c.serialNumber) || 'MIOT-VACUUM-1',
      vendorName: text(c.vendorName) || 'Home Assistant',
      productName: text(c.productName) || 'Robot Vacuum',
      profile,
      entities,
      roomScript: text(c.roomScript),
      mapName: (text(c.mapName) || 'Wohnung').slice(0, 64),
      rooms: parseRooms(c.rooms, problems),
      suctionModes: c.suctionModes !== false,
      reportStationErrors: c.reportStationErrors === true,
      mapObject: text(c.mapObject),
      mapIntervalSeconds: typeof c.mapIntervalSeconds === 'number' && c.mapIntervalSeconds >= 1 ? c.mapIntervalSeconds : 15,
    },
  };
}

function parseRooms(raw: unknown, problems: string[]): RoomConfig[] {
  const rooms: RoomConfig[] = [];
  for (const entry of Array.isArray(raw) ? (raw as unknown[]) : []) {
    const room = isRecord(entry) ? entry : {};
    const name = text(room.name);
    if (!Number.isInteger(room.id) || (room.id as number) < 0 || !name) problems.push(`room ${JSON.stringify(entry)} needs an integer id and a name`);
    else if (rooms.some((r) => r.id === room.id || r.name === name)) problems.push(`room ${JSON.stringify(entry)} is listed twice`);
    else rooms.push({ id: room.id as number, name, type: text(room.type) || undefined });
  }
  return rooms;
}

function parseErrorCodes(raw: unknown, problems: string[]): ErrorCodes {
  const codes: Record<number, ErrorInfo> = {};
  const states = RvcOperationalState.ErrorState as unknown as Record<string, RvcOperationalState.ErrorState | undefined>;
  for (const entry of Array.isArray(raw) ? (raw as unknown[]) : []) {
    const e = isRecord(entry) ? entry : {};
    const state = states[text(e.state)];
    if (!Number.isInteger(e.code) || state === undefined) problems.push(`error code ${JSON.stringify(entry)} needs an integer code and a Matter error state`);
    // Matter allows 64 characters for the details
    else codes[e.code as number] = { errorStateId: state, errorStateDetails: (text(e.text) || text(e.state)).slice(0, 64) };
  }
  return codes;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function text(value: unknown): string {
  return typeof value === 'string' ? value.trim() : '';
}
