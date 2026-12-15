/**
 * Simulated robot vacuum: drives through an invented flat and reports the same entities
 * as a real one in Home Assistant. One step() is one tick of the simulation.
 */
import { EventEmitter } from 'node:events';

import type { HassState } from '../../src/homeAssistant.ts';

export const PREFIX = 'test_robot';
export const ROOM_SCRIPT = 'script.test_clean_rooms';
export const TASK_ENTITY = 'input_text.test_task';
export const MAP_OBJECT = 'test/map/0';

/** Invented flat: room id, name and floor polygon [x, y, x, y, ...] */
export const ROOMS = [
  { id: 1, name: 'Wohnzimmer', polygon: [0, 0, 60, 0, 60, 50, 0, 50] },
  { id: 2, name: 'Küche', polygon: [60, 0, 100, 0, 100, 50, 60, 50] },
  { id: 3, name: 'Flur', polygon: [0, 50, 100, 50, 100, 65, 0, 65] },
  { id: 4, name: 'Schlafzimmer', polygon: [0, 65, 50, 65, 50, 110, 0, 110] },
  { id: 5, name: 'Arbeitszimmer', polygon: [50, 65, 100, 65, 100, 110, 50, 110] },
];

type Status = 'charged' | 'charging' | 'stationworking' | 'relocation' | 'sweeping' | 'gowash' | 'paused' | 'go charging' | 'idle';

interface Step {
  status: Status;
  room?: number;
}

const VACUUM_STATE: Record<Status, string> = {
  charged: 'docked',
  charging: 'docked',
  stationworking: 'docked',
  relocation: 'cleaning',
  sweeping: 'cleaning',
  gowash: 'cleaning',
  paused: 'paused',
  'go charging': 'returning',
  idle: 'idle',
};

/** Emits 'state' (HassState) for every entity that changes. */
export class SimulatedRobot extends EventEmitter {
  status: Status = 'charged';
  room: number | undefined;
  private battery = 100;
  private cleanMode = 'OnlySweep';
  private fanMode = 'Auto';
  private error = 0;
  private stationError = 0;
  private task: number[] = [];
  private plan: Step[] = [];
  private located = 0;
  private known = new Map<string, HassState>();

  constructor() {
    super();
    this.publish();
  }

  get states(): HassState[] {
    return [...this.known.values()];
  }

  /** Position as the cloud map reports it: axes swapped against the polygons, 0/0 = unknown. */
  get map(): unknown {
    const polygon = this.status === 'sweeping' || this.status === 'paused' ? ROOMS.find((r) => r.id === this.room)?.polygon : undefined;
    const position = polygon ? { x: (polygon[1] + polygon[5]) / 2, y: (polygon[0] + polygon[4]) / 2 } : { x: 0, y: 0 };
    return { fields: ['', '', JSON.stringify(position), '[]', ROOMS.map((r) => ({ id: r.id, data: r.polygon }))] };
  }

  /** Executes a Home Assistant service; throws for anything the mock does not know. */
  callService(domain: string, service: string, data: Record<string, unknown>, entityId: string): void {
    const call = `${domain}.${service} ${entityId}`;
    switch (call) {
      case `script.turn_on ${ROOM_SCRIPT}`:
        return this.start(((data.variables as { rooms?: number[] } | undefined)?.rooms ?? []).map(Number));
      case `vacuum.start vacuum.${PREFIX}_robot_cleaner`:
        return this.status === 'paused' ? this.resume() : this.start([]);
      case `vacuum.pause vacuum.${PREFIX}_robot_cleaner`:
        return this.pause();
      case `vacuum.return_to_base vacuum.${PREFIX}_robot_cleaner`:
      case `button.press button.${PREFIX}_stop_clean`:
        return this.goHome();
      case `button.press button.${PREFIX}_seek_robot`:
        this.located++;
        return this.publish();
      case `select.select_option select.${PREFIX}_set_clean_mode`:
        this.cleanMode = String(data.option);
        return this.publish();
      case `select.select_option select.${PREFIX}_set_fan_mode`:
        this.fanMode = String(data.option);
        return this.publish();
      default:
        throw new Error(`Unknown service or entity: ${call}`);
    }
  }

  start(rooms: number[]): void {
    this.error = 0;
    this.task = rooms;
    const targets = rooms.length ? rooms : ROOMS.map((r) => r.id);
    const mop = this.cleanMode !== 'OnlySweep';
    this.plan = [];
    if (mop) this.plan.push({ status: 'stationworking' });
    targets.forEach((room, index) => {
      // With the mop the robot returns to the station between rooms to wash it.
      if (mop && index > 0) this.plan.push({ status: 'gowash' }, { status: 'stationworking' });
      this.plan.push({ status: 'relocation' }, { status: 'sweeping', room }, { status: 'sweeping', room });
    });
    this.planWayHome(mop);
    this.step();
  }

  pause(): void {
    if (VACUUM_STATE[this.status] !== 'cleaning') return;
    this.plan.unshift({ status: this.status, room: this.room });
    this.status = 'paused';
    this.publish();
  }

  resume(): void {
    this.error = 0;
    this.step();
  }

  goHome(): void {
    if (VACUUM_STATE[this.status] === 'docked') return;
    this.plan = [];
    this.planWayHome(false);
    this.step();
  }

  /** Robot error (0 = solved): the robot stops where it is. */
  fail(code: number): void {
    if (code !== 0) this.pause();
    this.error = code;
    this.publish();
  }

  failStation(code: number): void {
    this.stationError = code;
    this.publish();
  }

  /** Next step of the plan; does nothing while paused or without a plan. */
  tick(): void {
    if (this.status !== 'paused') this.step();
  }

  private planWayHome(mop: boolean): void {
    this.plan.push({ status: 'go charging' });
    if (mop) this.plan.push({ status: 'stationworking' });
    this.plan.push({ status: 'charging' }, { status: 'charged' });
  }

  private step(): void {
    const next = this.plan.shift();
    if (!next) return;
    this.status = next.status;
    this.room = next.room;
    if (next.status === 'sweeping') this.battery = Math.max(5, this.battery - 3);
    if (next.status === 'charged') this.battery = 100;
    this.publish();
  }

  private publish(): void {
    const vacuum = VACUUM_STATE[this.status];
    this.set(`vacuum.${PREFIX}_robot_cleaner`, vacuum, {
      friendly_name: 'Test-Roboter',
      battery_level: this.battery,
      'robotic_vacuum.error': this.error,
      'robotic_vacuum.station_error': this.stationError,
    });
    this.set(`sensor.${PREFIX}_status`, this.status);
    this.set(`sensor.${PREFIX}_error`, String(this.error));
    this.set(`sensor.${PREFIX}_battery_level`, String(this.battery), { unit_of_measurement: '%' });
    this.set(`select.${PREFIX}_clean_mode`, this.cleanMode);
    this.set(`select.${PREFIX}_fan_mode`, this.fanMode);
    this.set(`select.${PREFIX}_set_clean_mode`, this.cleanMode);
    this.set(`select.${PREFIX}_set_fan_mode`, this.fanMode);
    this.set(`button.${PREFIX}_stop_clean`, 'unknown');
    this.set(`button.${PREFIX}_seek_robot`, this.located ? String(this.located) : 'unknown');
    this.set(TASK_ENTITY, JSON.stringify(this.task));
  }

  private set(entityId: string, state: string, attributes: Record<string, unknown> = {}): void {
    const old = this.known.get(entityId);
    if (old && old.state === state && JSON.stringify(old.attributes) === JSON.stringify(attributes)) return;
    const next: HassState = { entity_id: entityId, state, attributes };
    this.known.set(entityId, next);
    this.emit('state', next);
  }
}
