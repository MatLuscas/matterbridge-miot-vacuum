/**
 * Matterbridge dynamic platform that exposes a robot vacuum from Home Assistant
 * as a Matter Robotic Vacuum Cleaner in server mode (own Matter node, as Apple Home requires).
 */
import { MatterbridgeDynamicPlatform, type PlatformConfig, type PlatformMatterbridge } from 'matterbridge';
import { RoboticVacuumCleaner } from 'matterbridge/devices';
import type { AnsiLogger } from 'matterbridge/logger';
import { CommonAreaNamespaceTag } from 'matterbridge/matter';
import { PowerSource, RvcCleanMode, RvcOperationalState, RvcRunMode, ServiceArea } from 'matterbridge/matter/clusters';

import { roomFromMap } from './cloudMap.ts';
import { resolveConfig, type VacuumConfig } from './config.ts';
import { type HassState, HomeAssistantClient } from './homeAssistant.ts';
import {
  activityFromVacuum,
  cleanModeFromHa,
  getCleanModes,
  nextTaskActive,
  operationalStateList,
  parseNumber,
  parseString,
  RUN_MODE_CLEANING,
  RUN_MODE_IDLE,
  type RobotSnapshot,
  supportedRunModes,
  toBatteryState,
  toMatterCleanModes,
  toRvcState,
} from './mapping.ts';
import type { Activity, CleanModeDef } from './models/profile.ts';
import { enterRoom, finishProgress, startProgress, taskRooms } from './progress.ts';

const MAP_ID = 1;

/** How long a command's optimistic Matter state may stand before Home Assistant has to confirm it. */
const OPTIMISTIC_MS = 90_000;

/** Entities that change within this time are written to Matter together. */
const SETTLE_MS = 50;

export default function initializePlugin(matterbridge: PlatformMatterbridge, log: AnsiLogger, config: PlatformConfig): VacuumPlatform {
  return new VacuumPlatform(matterbridge, log, config);
}

export class VacuumPlatform extends MatterbridgeDynamicPlatform {
  private readonly settings: VacuumConfig;
  private readonly problems: string[];
  rvc: RoboticVacuumCleaner | undefined;
  private hass: HomeAssistantClient | undefined;
  private states = new Map<string, HassState>();
  private readonly cleanModes: CleanModeDef[];
  /** Rooms offered in Matter: without a room script the robot can only clean everything */
  private readonly roomIds: number[];
  private optimisticTimer: NodeJS.Timeout | undefined;
  private optimistic = false;
  private readonly unknownStatus = new Set<string>();
  private applying = false;
  private applyPending = false;
  private mapTimer: NodeJS.Timeout | undefined;
  private mapBusy = false;
  private taskActive = false;
  /** The task was started from Matter, so its rooms are certain */
  private roomsKnown = false;
  /** Areas of the running task for ServiceArea.progress */
  private progress: ServiceArea.Progress[] = [];

  constructor(matterbridge: PlatformMatterbridge, log: AnsiLogger, config: PlatformConfig) {
    super(matterbridge, log, config);
    if (typeof this.verifyMatterbridgeVersion !== 'function' || !this.verifyMatterbridgeVersion('3.11.0')) {
      throw new Error(`This plugin requires Matterbridge version >= "3.11.0". Please update Matterbridge from ${this.matterbridge.matterbridgeVersion}.`);
    }
    const { config: settings, problems } = resolveConfig(config);
    this.settings = settings;
    this.problems = problems;
    this.cleanModes = getCleanModes(settings.profile, settings.suctionModes);
    this.roomIds = settings.roomScript ? settings.rooms.map((r) => r.id) : [];
    this.log.info(`Initializing platform ${this.config.name} for ${settings.deviceName}`);
  }

  override async onStart(reason?: string): Promise<void> {
    this.log.info(`Starting platform ${this.config.name}: ${reason ?? ''}`);
    await this.ready;
    await this.clearSelect();

    this.rvc = this.createDevice();
    this.setSelectDevice(this.settings.serialNumber, this.settings.deviceName, undefined, 'hub');
    await this.registerDevice(this.rvc);
    this.log.notice(`${this.settings.deviceName} runs as its own Matter node: pair it with the QR code in the Devices panel`);

    if (this.problems.length) {
      for (const problem of this.problems) this.log.error(`Configuration: ${problem}`);
      if (!this.settings.host || !this.settings.token) return;
    }
    if (this.settings.rooms.length && !this.settings.roomScript) this.log.warn('Rooms are configured without roomScript: the robot can only clean everything');
    this.hass = new HomeAssistantClient(this.settings.host, this.settings.token, new Set(this.watched()), this.log);
    this.hass.on('connected', (states: HassState[]) => {
      this.states.clear();
      for (const s of states) this.states.set(s.entity_id, s);
      // After a (re)connect a task may already run: start the progress list for it.
      this.taskActive = false;
      this.onTaskChange(this.taskRunning());
      const missing = this.watched().filter((id) => !this.states.has(id));
      if (missing.length) this.log.warn(`Entities not found in Home Assistant: ${missing.join(', ')}`);
      this.clearOptimistic();
      void this.applyState();
    });
    this.hass.on('state', (state: HassState) => this.onHassState(state));
    this.hass.start();
  }

  override async onConfigure(): Promise<void> {
    await super.onConfigure();
    await this.applyState();
  }

  override async onShutdown(reason?: string): Promise<void> {
    clearTimeout(this.optimisticTimer);
    clearInterval(this.mapTimer);
    this.hass?.stop();
    // A state update may still be waiting; without the device it does nothing.
    this.rvc = undefined;
    await super.onShutdown(reason);
    this.log.info(`Shut down platform ${this.config.name}: ${reason ?? ''}`);
    if (this.config.unregisterOnShutdown) await this.unregisterAllDevices();
  }

  private createDevice(): RoboticVacuumCleaner {
    const { deviceName, serialNumber, vendorName, productName, mapName } = this.settings;
    const supportedAreas: ServiceArea.Area[] = (this.settings.roomScript ? this.settings.rooms : []).map((room) => ({
      areaId: room.id,
      mapId: MAP_ID,
      areaInfo: {
        locationInfo: { locationName: room.name, floorNumber: 0, areaType: areaTag(room.type) },
        landmarkInfo: null,
      },
    }));
    const rvc = new RoboticVacuumCleaner(deviceName, serialNumber, {
      mode: 'server',
      id: 'vacuum',
      currentRunMode: RUN_MODE_IDLE,
      supportedRunModes,
      currentCleanMode: this.cleanModes[0].mode,
      supportedCleanModes: toMatterCleanModes(this.cleanModes),
      currentPhase: null,
      phaseList: null,
      operationalState: RvcOperationalState.OperationalState.Docked,
      operationalStateList,
      supportedAreas,
      selectedAreas: [],
      currentArea: null,
      progress: [],
      supportedMaps: [{ mapId: MAP_ID, name: mapName }],
    });
    rvc.createDefaultBasicInformationClusterServer(deviceName, serialNumber, 0xfff1, vendorName.slice(0, 32), 0x8000, productName.slice(0, 32), 1, this.version || '1.0.0');

    // Handlers return at once (Matter controllers time out quickly); Home Assistant is called in the background.
    rvc.addCommandHandler('Identify.identify', () => {
      this.background(() => this.pressOr(this.settings.entities.locate, 'locate', 'Locate'));
    });
    rvc.addCommandHandler('ServiceArea.selectAreas', ({ request }) => {
      this.log.info(`Selected areas: ${this.roomNames(request.newAreas)}`);
    });
    rvc.addCommandHandler('RvcRunMode.changeToMode', ({ request }) => {
      if (request.newMode === RUN_MODE_CLEANING) {
        if (this.snapshot().activity === 'paused') {
          this.background(() => this.call('vacuum', 'start', this.settings.entities.vacuum, 'Resume'));
        } else {
          const rooms = this.selectedAreas();
          this.background(
            () => this.startCleaning(rooms),
            () => this.onTaskChange(this.taskRunning()),
          );
          // The robot may first wash the mop in the station before it leaves: already the task.
          this.onTaskChange(true, rooms);
        }
      } else if (request.newMode === RUN_MODE_IDLE) {
        this.background(() => this.pressOr(this.settings.entities.stopClean, 'stop', 'Stop'));
      }
      this.setOptimistic();
    });
    rvc.addCommandHandler('RvcCleanMode.changeToMode', ({ request }) => {
      const def = this.cleanModes.find((d) => d.mode === request.newMode);
      if (!def) return;
      this.background(async () => {
        await this.call('select', 'select_option', this.settings.entities.setCleanMode, `Mode ${def.label}`, { option: def.cleanMode });
        if (this.settings.suctionModes && def.fanMode) {
          await this.call('select', 'select_option', this.settings.entities.setFanMode, `Suction ${def.fanMode}`, { option: def.fanMode });
        }
      });
    });
    rvc.addCommandHandler('RvcOperationalState.pause', () => {
      this.background(() => this.call('vacuum', 'pause', this.settings.entities.vacuum, 'Pause'));
      this.setOptimistic();
    });
    rvc.addCommandHandler('RvcOperationalState.resume', () => {
      this.background(() => this.call('vacuum', 'start', this.settings.entities.vacuum, 'Resume'));
      this.setOptimistic();
    });
    rvc.addCommandHandler('RvcOperationalState.goHome', () => {
      const { activity } = this.snapshot();
      if (activity === 'charging' || activity === 'charged') {
        this.log.info('Go home: the robot is already in the station');
        // Matterbridge sets SeekingCharger after this handler; put the real state back right away.
        this.clearOptimistic();
        setTimeout(() => void this.applyState(), 500);
        return;
      }
      this.background(() => this.call('vacuum', 'return_to_base', this.settings.entities.vacuum, 'Go home'));
      this.setOptimistic();
    });
    return rvc;
  }

  /**
   * Answer the Matter command at once and let Home Assistant work in the background.
   * If that fails, the optimistic state is wrong: go back to what the robot really does.
   */
  private background(task: () => Promise<void>, onFailure?: () => void): void {
    task().catch((error: unknown) => {
      this.log.error((error as Error).message);
      this.clearOptimistic();
      onFailure?.();
      void this.applyState();
    });
  }

  private selectedAreas(): number[] {
    const selected = this.rvc?.getAttribute(ServiceArea.id, 'selectedAreas', this.log) as number[] | undefined;
    return (selected ?? []).filter((id) => this.roomIds.includes(id));
  }

  private async startCleaning(rooms: number[]): Promise<void> {
    const { roomScript, entities } = this.settings;
    if (!roomScript) return this.call('vacuum', 'start', entities.vacuum, 'Start');
    // script.turn_on returns at once; calling the script service directly would wait for it to finish.
    await this.call('script', 'turn_on', roomScript, `Start ${this.roomNames(rooms)}`, { variables: { rooms } });
  }

  /** Press the robot's own button if it exists, else use the standard vacuum service. */
  private async pressOr(button: string, service: string, what: string): Promise<void> {
    if (this.states.has(button)) await this.call('button', 'press', button, what);
    else await this.call('vacuum', service, this.settings.entities.vacuum, what);
  }

  private async call(domain: string, service: string, entityId: string | undefined, what: string, data: Record<string, unknown> = {}): Promise<void> {
    if (!this.hass?.connected) throw new Error(`${what}: not connected to Home Assistant`);
    this.log.info(`${what} -> ${domain}.${service}${entityId ? ` ${entityId}` : ''}${Object.keys(data).length ? ` ${JSON.stringify(data)}` : ''}`);
    try {
      await this.hass.callService(domain, service, data, entityId);
    } catch (error) {
      throw new Error(`${what} failed: ${(error as Error).message}`, { cause: error });
    }
  }

  /**
   * Matterbridge sets an optimistic state after a command (e.g. Running after Start).
   * Keep it until the robot reports a relevant change, so Home Assistant's polling delay
   * does not flip the tile back and forth; give up after OPTIMISTIC_MS.
   */
  private setOptimistic(): void {
    this.optimistic = true;
    clearTimeout(this.optimisticTimer);
    this.optimisticTimer = setTimeout(() => {
      this.optimistic = false;
      void this.applyState();
    }, OPTIMISTIC_MS);
  }

  private clearOptimistic(): void {
    this.optimistic = false;
    clearTimeout(this.optimisticTimer);
  }

  /** Whether a cleaning task is open, judged only by the current state. */
  private taskRunning(): boolean {
    const { activity, vacuumState } = this.snapshot();
    if (activity === 'stationWork' || activity === 'charging') return vacuumState === 'cleaning' || vacuumState === 'paused';
    return nextTaskActive(false, activity);
  }

  /** Start or finish the progress list when a task begins or ends. */
  private onTaskChange(active: boolean, requested?: number[]): void {
    if (active === this.taskActive) return;
    this.taskActive = active;
    if (active) {
      const stored = this.states.get(this.settings.entities.task)?.state;
      // A start from Matter knows its rooms; the stored list may still be the one of the last task.
      const areas = requested ? taskRooms(undefined, requested, this.roomIds) : taskRooms(stored, this.selectedAreas(), this.roomIds);
      this.roomsKnown = requested !== undefined;
      this.progress = startProgress(areas);
      this.log.info(`Task started: ${this.roomNames(areas)}`);
    } else {
      this.progress = finishProgress(this.progress);
      this.log.info('Task finished');
    }
    void this.writeProgress();
  }

  /** currentArea plus progress: the room the robot is in is Operating, a room it left is Completed. */
  private async setCurrentArea(room: number | null): Promise<void> {
    const rvc = this.rvc;
    if (!rvc) return;
    const previous = rvc.getAttribute(ServiceArea.id, 'currentArea', this.log) as number | null | undefined;
    await rvc.updateAttribute(ServiceArea.id, 'currentArea', room, this.log);
    if (room === previous || !this.taskActive || room === null) return;
    this.progress = enterRoom(this.progress, room, this.roomIds, this.roomsKnown);
    await this.writeProgress();
  }

  private async writeProgress(): Promise<void> {
    try {
      await this.rvc?.setAttribute(ServiceArea.id, 'progress', this.progress, this.log);
    } catch (error) {
      this.log.debug(`Writing progress failed: ${(error as Error).message}`);
    }
  }

  private roomNames(ids: number[]): string {
    return ids.length ? ids.map((id) => this.settings.rooms.find((r) => r.id === id)?.name ?? id).join(', ') : 'everything';
  }

  private watched(): string[] {
    return Object.values(this.settings.entities).filter(Boolean) as string[];
  }

  private onHassState(state: HassState): void {
    const before = this.snapshot();
    this.states.set(state.entity_id, state);
    const after = this.snapshot();
    if (after.activity !== before.activity) this.onTaskChange(nextTaskActive(this.taskActive, after.activity));
    if (this.optimistic && (before.activity !== after.activity || before.vacuumState !== after.vacuumState || before.error !== after.error)) {
      this.clearOptimistic();
    }
    void this.applyState();
  }

  /**
   * Without currentArea Apple Home cannot name the room being cleaned, so while the robot is out
   * the current room comes from the cloud map. In the station currentArea is null.
   */
  private followMap(operationalState: RvcOperationalState.OperationalState): void {
    const Op = RvcOperationalState.OperationalState;
    const out = operationalState === Op.Running || operationalState === Op.Paused || operationalState === Op.SeekingCharger;
    if (!this.settings.mapObject || !out) {
      if (this.mapTimer) {
        clearInterval(this.mapTimer);
        this.mapTimer = undefined;
      }
      void this.setCurrentArea(null);
      return;
    }
    if (this.mapTimer) return;
    this.mapTimer = setInterval(() => void this.readMap(), this.settings.mapIntervalSeconds * 1000);
    void this.readMap();
  }

  private async readMap(): Promise<void> {
    if (this.mapBusy || !this.hass?.connected || !this.rvc) return;
    this.mapBusy = true;
    try {
      const response = (await this.hass.callServiceWithResponse('xiaomi_miot', 'request_xiaomi_api', {
        entity_id: this.settings.entities.vacuum,
        api: 'v2/home/get_interim_file_url_pro',
        data: { obj_name: this.settings.mapObject },
      })) as { result?: { url?: string } } | undefined;
      const url = response?.result?.url;
      if (!url) return;
      const res = await fetch(url, { signal: AbortSignal.timeout(10_000) });
      const room = roomFromMap(await res.json());
      if (!this.mapTimer) return; // back in the station meanwhile
      const known = room !== undefined && this.roomIds.includes(room);
      await this.setCurrentArea(known ? room : null);
    } catch (error) {
      this.log.debug(`Reading the cloud map failed: ${(error as Error).message}`);
    } finally {
      this.mapBusy = false;
    }
  }

  private activity(status: string | undefined): Activity | undefined {
    if (status === undefined) return undefined;
    const activity = this.settings.profile.status[status];
    if (!activity && !this.unknownStatus.has(status)) {
      this.unknownStatus.add(status);
      this.log.warn(`Status "${status}" is not in the model profile, using the vacuum entity instead`);
    }
    return activity;
  }

  snapshot(): RobotSnapshot {
    const get = (id: string) => this.states.get(id);
    const vacuum = get(this.settings.entities.vacuum);
    const vacuumState = parseString(vacuum?.state);
    return {
      activity: this.activity(parseString(get(this.settings.entities.status)?.state)) ?? activityFromVacuum(vacuumState),
      vacuumState,
      error: parseNumber(get(this.settings.entities.error)?.state) ?? parseNumber(vacuum?.attributes['robotic_vacuum.error']),
      stationError: parseNumber(vacuum?.attributes['robotic_vacuum.station_error']),
      battery: parseNumber(get(this.settings.entities.battery)?.state) ?? parseNumber(vacuum?.attributes['battery_level']),
      taskActive: this.taskActive,
      cleanMode: parseString(get(this.settings.entities.cleanMode)?.state),
      fanMode: parseString(get(this.settings.entities.fanMode)?.state),
    };
  }

  /**
   * Writes the current state to Matter, one run at a time: Home Assistant reports entities one by one, and
   * with parallel runs an older snapshot could be written last. The short wait collects entities that change
   * together (vacuum.* and sensor.*_status), otherwise the tile would jump between two states.
   */
  private async applyState(): Promise<void> {
    this.applyPending = true;
    if (this.applying) return;
    this.applying = true;
    try {
      while (this.applyPending) {
        await new Promise((resolve) => setTimeout(resolve, SETTLE_MS));
        this.applyPending = false;
        await this.writeState();
      }
    } finally {
      this.applying = false;
    }
  }

  private async writeState(): Promise<void> {
    const rvc = this.rvc;
    if (!rvc || this.states.size === 0) return;
    const snap = this.snapshot();
    try {
      const battery = toBatteryState(snap);
      await rvc.updateAttribute(PowerSource.id, 'batPercentRemaining', battery.batPercentRemaining, this.log);
      await rvc.updateAttribute(PowerSource.id, 'batChargeLevel', battery.batChargeLevel, this.log);
      await rvc.updateAttribute(PowerSource.id, 'batChargeState', battery.batChargeState, this.log);

      const cleanMode = cleanModeFromHa(this.settings.profile, snap.cleanMode, snap.fanMode, this.settings.suctionModes);
      if (cleanMode !== undefined) await rvc.updateAttribute(RvcCleanMode.id, 'currentMode', cleanMode, this.log);

      if (this.optimistic) return;
      const state = toRvcState(snap, this.settings.reportStationErrors, this.settings.profile.errorCodes);
      this.followMap(state.operationalState);
      await rvc.updateAttribute(RvcRunMode.id, 'currentMode', state.runMode, this.log);
      await rvc.updateAttribute(RvcOperationalState.id, 'operationalState', state.operationalState, this.log);
      const currentError = rvc.getAttribute(RvcOperationalState.id, 'operationalError', this.log) as { errorStateId?: number; errorStateDetails?: string } | undefined;
      if (currentError?.errorStateId !== state.operationalError.errorStateId || currentError?.errorStateDetails !== state.operationalError.errorStateDetails) {
        await rvc.setAttribute(RvcOperationalState.id, 'operationalError', state.operationalError, this.log);
        if (state.operationalError.errorStateId !== RvcOperationalState.ErrorState.NoError) {
          this.log.warn(`The robot reports an error: ${state.operationalError.errorStateDetails}`);
        }
      }
      this.log.debug(`Status ${snap.activity}/${snap.vacuumState} -> run ${state.runMode}, op ${state.operationalState}, battery ${snap.battery}%`);
    } catch (error) {
      this.log.error(`Updating Matter attributes failed: ${(error as Error).message}`);
    }
  }
}

function areaTag(type: string | undefined): number | null {
  const tags = CommonAreaNamespaceTag as unknown as Record<string, { tag: number }>;
  return type && tags[type] ? tags[type].tag : null;
}
