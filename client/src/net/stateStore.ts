/**
 * Client side of WebSocket protocol v2 (FEAT-007 R9–R11): keeps the static
 * network from `init`, applies sequenced deltas, and on a sequence gap asks
 * for a resync and ignores deltas until the new `init` arrives.
 */
import type { DynamicState, SimulationState, StaticNetwork, WsMessage } from '../../../shared/types';
import { applyPatch, composeState, WS_PROTOCOL_VERSION } from '../../../shared/wsProtocol';

export { WS_PROTOCOL_VERSION };

export interface StateStoreOptions {
  /** Sends a message to the server (the socket's `send`). */
  send(data: string): void;
  /** Called with the full state after every applied message. */
  onState(state: SimulationState): void;
}

export interface StateStoreStats {
  inits: number;
  deltas: number;
  resyncRequests: number;
  ignored: number;
}

export class StateStore {
  private network?: StaticNetwork;
  private dynamic?: DynamicState;
  private expectedSeq = 0;
  private awaitingInit = true;
  private current: SimulationState | null = null;
  readonly stats: StateStoreStats = { inits: 0, deltas: 0, resyncRequests: 0, ignored: 0 };

  constructor(private readonly opts: StateStoreOptions) {}

  get state(): SimulationState | null {
    return this.current;
  }

  /** True between a detected gap (or the connection) and the next `init`. */
  get waitingForInit(): boolean {
    return this.awaitingInit;
  }

  /** Handles one raw WebSocket message. Malformed or unknown messages are ignored. */
  handleMessage(raw: string): void {
    let msg: WsMessage;
    try {
      msg = JSON.parse(raw) as WsMessage;
    } catch {
      this.stats.ignored++;
      return;
    }
    switch (msg.type) {
      case 'init':
        this.network = msg.network;
        this.dynamic = msg.state;
        this.expectedSeq = msg.seq + 1;
        this.awaitingInit = false;
        this.stats.inits++;
        this.emit();
        return;
      case 'delta':
        if (this.awaitingInit || !this.dynamic) {
          this.stats.ignored++;
          return;
        }
        if (msg.seq !== this.expectedSeq) {
          // R11: a gap means the base is unknown; wait for a fresh init.
          this.requestResync();
          this.stats.ignored++;
          return;
        }
        this.dynamic = applyPatch(this.dynamic, msg.patch);
        this.expectedSeq = msg.seq + 1;
        this.stats.deltas++;
        this.emit();
        return;
      case 'state':
        // Legacy server (no v2): full state every time.
        this.current = msg.data;
        this.opts.onState(msg.data);
        return;
      default:
        this.stats.ignored++;
    }
  }

  /** Asks the server for a fresh `init` and ignores deltas until it arrives. */
  requestResync(): void {
    this.awaitingInit = true;
    this.stats.resyncRequests++;
    this.opts.send(JSON.stringify({ type: 'resync' } satisfies WsMessage));
  }

  /** A new connection: everything before its `init` is unknown. */
  reset(): void {
    this.awaitingInit = true;
    this.network = undefined;
    this.dynamic = undefined;
  }

  private emit(): void {
    if (!this.network || !this.dynamic) return;
    this.current = composeState(this.network, this.dynamic);
    this.opts.onState(this.current);
  }
}
