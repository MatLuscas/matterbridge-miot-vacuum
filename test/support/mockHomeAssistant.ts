/**
 * Small stand-in for Home Assistant: speaks the part of its WebSocket API that the plugin uses,
 * backed by the simulated robot. The plugin itself contains no test code, it just connects here.
 */
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';

import { type WebSocket, WebSocketServer } from 'ws';

import type { HassState } from '../../src/homeAssistant.ts';
import { MAP_OBJECT, SimulatedRobot } from './robot.ts';

/** Not a secret: only this mock accepts it. */
export const MOCK_TOKEN = 'mock-token';

export interface ServiceCall {
  domain: string;
  service: string;
  entityId: string;
  data: Record<string, unknown>;
}

interface Request {
  id: number;
  type: string;
  access_token?: string;
  domain?: string;
  service?: string;
  service_data?: Record<string, unknown>;
  target?: { entity_id?: string };
}

export class MockHomeAssistant {
  readonly robot = new SimulatedRobot();
  /** Every service call received, for the tests */
  readonly calls: ServiceCall[] = [];
  onCall: ((call: ServiceCall) => void) | undefined;
  private readonly http: Server;
  private readonly wss: WebSocketServer;
  private port = 0;

  constructor() {
    this.http = createServer((req, res) => {
      if (req.url !== '/mock-map') {
        res.writeHead(404).end();
        return;
      }
      res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify(this.robot.map));
    });
    this.wss = new WebSocketServer({ server: this.http, path: '/api/websocket' });
    this.wss.on('connection', (ws) => this.onConnection(ws));
  }

  get url(): string {
    return `ws://localhost:${this.port}`;
  }

  async listen(port = 0): Promise<void> {
    await new Promise<void>((resolve, reject) => this.http.once('error', reject).listen(port, 'localhost', resolve));
    this.port = (this.http.address() as AddressInfo).port;
  }

  async close(): Promise<void> {
    this.dropConnections();
    await new Promise((resolve) => this.http.close(resolve));
  }

  /** Cuts all connections, like a restart of Home Assistant. */
  dropConnections(): void {
    for (const client of this.wss.clients) client.terminate();
  }

  private onConnection(ws: WebSocket): void {
    let authenticated = false;
    const send = (message: unknown) => ws.send(JSON.stringify(message));
    ws.on('message', (raw: Buffer) => {
      const msg = JSON.parse(raw.toString()) as Request;
      if (!authenticated) {
        authenticated = msg.type === 'auth' && msg.access_token === MOCK_TOKEN;
        send(authenticated ? { type: 'auth_ok', ha_version: 'mock' } : { type: 'auth_invalid', message: 'Invalid access token' });
        if (!authenticated) ws.close();
        return;
      }
      const result = (value: unknown = null) => send({ id: msg.id, type: 'result', success: true, result: value });
      switch (msg.type) {
        case 'ping':
          return send({ id: msg.id, type: 'pong' });
        case 'get_states':
          return result(this.robot.states);
        case 'subscribe_events': {
          const forward = (state: HassState) => send({ id: msg.id, type: 'event', event: { event_type: 'state_changed', data: { entity_id: state.entity_id, new_state: state } } });
          this.robot.on('state', forward);
          ws.on('close', () => this.robot.off('state', forward));
          return result();
        }
        case 'call_service':
          try {
            return result(this.callService(msg));
          } catch (error) {
            return send({ id: msg.id, type: 'result', success: false, error: { code: 'not_found', message: (error as Error).message } });
          }
        default:
          return send({ id: msg.id, type: 'result', success: false, error: { code: 'unknown_command', message: msg.type } });
      }
    });
    send({ type: 'auth_required', ha_version: 'mock' });
  }

  private callService(msg: Request): unknown {
    const { domain = '', service = '', service_data: data = {} } = msg;
    if (domain === 'xiaomi_miot' && service === 'request_xiaomi_api') {
      const objName = (data.data as { obj_name?: string } | undefined)?.obj_name;
      return { response: { result: objName === MAP_OBJECT ? { url: `http://localhost:${this.port}/mock-map` } : {} } };
    }
    const call: ServiceCall = { domain, service, entityId: msg.target?.entity_id ?? '', data };
    this.calls.push(call);
    this.onCall?.(call);
    this.robot.callService(domain, service, data, call.entityId);
    return null;
  }
}
