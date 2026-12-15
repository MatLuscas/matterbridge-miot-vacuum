/**
 * Minimal Home Assistant WebSocket client on top of the WebSocket global of Node >= 22.
 * Keeps the connection alive, reconnects with backoff and re-subscribes after every reconnect.
 */
import { EventEmitter } from 'node:events';

export interface HassState {
  entity_id: string;
  state: string;
  attributes: Record<string, unknown>;
  last_changed?: string;
  last_updated?: string;
}

export interface HassLogger {
  debug(message: string): void;
  info(message: string): void;
  warn(message: string): void;
  error(message: string): void;
}

type Pending = { resolve: (value: unknown) => void; reject: (error: Error) => void; timer: NodeJS.Timeout };

interface HassMessage {
  id?: number;
  type: string;
  success?: boolean;
  result?: unknown;
  error?: { code: string; message: string };
  event?: { event_type: string; data: { entity_id: string; new_state: HassState | null } };
  ha_version?: string;
  message?: string;
}

/**
 * Events:
 * - 'connected' (states: HassState[]) after auth, subscription and a fresh get_states
 * - 'state' (state: HassState) for every state_changed of a watched entity
 * - 'disconnected'
 */
export class HomeAssistantClient extends EventEmitter {
  private ws: WebSocket | undefined;
  private nextId = 1;
  private pending = new Map<number, Pending>();
  private reconnectTimer: NodeJS.Timeout | undefined;
  private pingTimer: NodeJS.Timeout | undefined;
  private reconnectDelay = 2_000;
  private closed = false;
  private _connected = false;

  private readonly url: string;
  private readonly token: string;
  private readonly entityIds: ReadonlySet<string>;
  private readonly log: HassLogger;
  private readonly requestTimeoutMs: number;

  constructor(url: string, token: string, entityIds: ReadonlySet<string>, log: HassLogger, requestTimeoutMs = 10_000) {
    super();
    this.url = url;
    this.token = token;
    this.entityIds = entityIds;
    this.log = log;
    this.requestTimeoutMs = requestTimeoutMs;
  }

  get connected(): boolean {
    return this._connected;
  }

  start(): void {
    this.closed = false;
    this.open();
  }

  stop(): void {
    this.closed = true;
    clearTimeout(this.reconnectTimer);
    clearInterval(this.pingTimer);
    this.rejectAll(new Error('Client stopped'));
    try {
      this.ws?.close();
    } catch {
      // already closed
    }
    this.ws = undefined;
    this._connected = false;
  }

  async callService(domain: string, service: string, serviceData: Record<string, unknown> = {}, entityId?: string): Promise<void> {
    await this.request({
      type: 'call_service',
      domain,
      service,
      service_data: serviceData,
      ...(entityId ? { target: { entity_id: entityId } } : {}),
    });
  }

  /** Calls a service that returns data (return_response) and resolves with that response. */
  async callServiceWithResponse(domain: string, service: string, serviceData: Record<string, unknown> = {}): Promise<unknown> {
    const result = (await this.request({ type: 'call_service', domain, service, service_data: serviceData, return_response: true })) as { response?: unknown } | undefined;
    return result?.response;
  }

  private open(): void {
    const wsUrl = websocketUrl(this.url);
    this.log.debug(`Connecting to Home Assistant at ${wsUrl}`);
    let ws: WebSocket;
    try {
      ws = new WebSocket(wsUrl);
    } catch (error) {
      this.log.error(`Cannot open WebSocket ${wsUrl}: ${(error as Error).message}`);
      this.scheduleReconnect();
      return;
    }
    this.ws = ws;
    ws.addEventListener('message', (event) => this.onMessage(ws, String(event.data)));
    ws.addEventListener('close', () => this.onClose(ws));
    ws.addEventListener('error', () => {
      // 'close' follows and handles the reconnect
      this.log.debug('Home Assistant WebSocket error');
    });
  }

  private onClose(ws: WebSocket): void {
    if (ws !== this.ws) return;
    const wasConnected = this._connected;
    this._connected = false;
    clearInterval(this.pingTimer);
    this.rejectAll(new Error('Connection closed'));
    this.ws = undefined;
    if (wasConnected) {
      this.log.warn('Connection to Home Assistant lost');
      this.emit('disconnected');
    }
    this.scheduleReconnect();
  }

  private scheduleReconnect(): void {
    if (this.closed) return;
    clearTimeout(this.reconnectTimer);
    const delay = this.reconnectDelay;
    this.reconnectDelay = Math.min(this.reconnectDelay * 2, 60_000);
    this.log.debug(`Reconnecting to Home Assistant in ${delay / 1000}s`);
    this.reconnectTimer = setTimeout(() => this.open(), delay);
  }

  private onMessage(ws: WebSocket, raw: string): void {
    let msg: HassMessage;
    try {
      msg = JSON.parse(raw) as HassMessage;
    } catch {
      return;
    }
    switch (msg.type) {
      case 'auth_required':
        ws.send(JSON.stringify({ type: 'auth', access_token: this.token }));
        return;
      case 'auth_invalid':
        this.log.error(`Home Assistant rejected the token: ${msg.message ?? ''}`);
        ws.close();
        return;
      case 'auth_ok':
        this.log.info(`Connected to Home Assistant ${msg.ha_version ?? ''}`);
        void this.onAuthenticated();
        return;
      case 'event':
        if (msg.event?.event_type === 'state_changed') {
          const { entity_id: entityId, new_state: newState } = msg.event.data;
          if (newState && this.entityIds.has(entityId)) this.emit('state', newState);
        }
        return;
      case 'result':
      case 'pong': {
        const pending = msg.id !== undefined ? this.pending.get(msg.id) : undefined;
        if (!pending || msg.id === undefined) return;
        this.pending.delete(msg.id);
        clearTimeout(pending.timer);
        if (msg.type === 'pong' || msg.success) pending.resolve(msg.result);
        else pending.reject(new Error(msg.error ? `${msg.error.code}: ${msg.error.message}` : 'Request failed'));
        return;
      }
    }
  }

  private async onAuthenticated(): Promise<void> {
    try {
      await this.request({ type: 'subscribe_events', event_type: 'state_changed' }, true);
      const states = (await this.request({ type: 'get_states' }, true)) as HassState[];
      this._connected = true;
      this.reconnectDelay = 2_000;
      this.startPing();
      this.emit(
        'connected',
        states.filter((s) => this.entityIds.has(s.entity_id)),
      );
    } catch (error) {
      if (!this.ws) return;
      this.log.error(`Home Assistant setup failed: ${(error as Error).message}`);
      this.drop();
    }
  }

  /** Closes without waiting for 'close': a dead peer never completes the closing handshake. */
  private drop(): void {
    const ws = this.ws;
    if (!ws) return;
    ws.close();
    this.onClose(ws);
  }

  private startPing(): void {
    clearInterval(this.pingTimer);
    this.pingTimer = setInterval(() => {
      this.request({ type: 'ping' }).catch(() => {
        if (!this.ws) return; // closed meanwhile, the reconnect is on its way
        this.log.warn('Home Assistant does not answer ping, reconnecting');
        this.drop();
      });
    }, 30_000);
  }

  private request(payload: Record<string, unknown>, duringSetup = false): Promise<unknown> {
    const ws = this.ws;
    if (!ws || ws.readyState !== WebSocket.OPEN || (!duringSetup && !this._connected)) {
      return Promise.reject(new Error('Not connected to Home Assistant'));
    }
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`Timeout waiting for ${String(payload.type)}`));
      }, this.requestTimeoutMs);
      this.pending.set(id, { resolve, reject, timer });
      ws.send(JSON.stringify({ id, ...payload }));
    });
  }

  private rejectAll(error: Error): void {
    for (const [id, pending] of this.pending) {
      clearTimeout(pending.timer);
      pending.reject(error);
      this.pending.delete(id);
    }
  }
}

/** Accepts http(s) and ws(s) URLs, with or without the API path. */
export function websocketUrl(url: string): string {
  const base = url.replace(/^http/, 'ws').replace(/\/+$/, '');
  return base.endsWith('/api/websocket') ? base : `${base}/api/websocket`;
}
