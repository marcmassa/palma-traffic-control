import type { Actor, AuditLog, AuditRecord } from './audit.js';
import { AuditUnavailableError } from './audit.js';

/**
 * FEAT-010 R1, R2, R4: the only way control actions reach a target.
 *
 * Today the simulation is the only target: every action runs on the engine and is
 * written to the audit trail. A connector to real equipment (signal controllers,
 * PMV) must register with a valid `Authorisation` from the competent authority, or
 * the gateway refuses it; even then it only receives actions on the devices and in
 * the dates the authorisation covers.
 *
 * Contexts: an outer action (a REST command, an autopilot cycle) opens a context;
 * actions nested in it (the plan applier inside a plan approval) run without a
 * separate record, so one command produces one audit record. A control change seen
 * by the engine outside any context is "unmediated": it is audited as such, or
 * throws in strict mode (tests).
 */

export const AUTHORITIES = ['Ajuntament de Palma', 'Consell de Mallorca', 'DGT', 'Ports de Balears'] as const;
export type Authority = (typeof AUTHORITIES)[number];

export interface Authorisation {
  authority: Authority;
  deviceIds: string[];
  resolutionRef: string;
  validFrom: string;
  validTo: string;
}

export interface ControlAction<R = unknown> {
  /** Dotted action name, e.g. `signal.timing`, `pmv.set`, `plan.apply`. */
  action: string;
  params: unknown;
  /** Values of the affected settings before the action. */
  previous?: unknown;
  reason: string;
  /** Devices the action touches (signal node ids, panel ids); used for connector scope. */
  deviceIds?: string[];
  /** The simulation effect. */
  execute: () => R;
}

export interface ActuationTarget {
  id: 'simulation' | string;
  requiresAuthorisation: boolean;
  apply(a: ControlAction): unknown;
}

export class ActuationRefusedError extends Error {}

/** R2: reasons an authorisation is not usable now (empty = valid). */
export function authorisationProblems(auth: Partial<Authorisation> | undefined, now: Date = new Date()): string[] {
  if (!auth) return ['sin autorización registrada'];
  const problems: string[] = [];
  if (!auth.authority || !(AUTHORITIES as readonly string[]).includes(auth.authority)) {
    problems.push('autoridad competente desconocida o ausente');
  }
  if (!Array.isArray(auth.deviceIds) || auth.deviceIds.length === 0 || auth.deviceIds.some((d) => typeof d !== 'string' || !d)) {
    problems.push('alcance de dispositivos vacío');
  }
  if (typeof auth.resolutionRef !== 'string' || !auth.resolutionRef.trim()) {
    problems.push('falta la referencia de la resolución');
  }
  const from = Date.parse(auth.validFrom ?? '');
  const to = Date.parse(auth.validTo ?? '');
  if (!Number.isFinite(from) || !Number.isFinite(to) || to <= from) {
    problems.push('fechas de validez ausentes o inválidas');
  } else if (now.getTime() < from || now.getTime() > to) {
    problems.push('autorización fuera de su periodo de validez');
  }
  return problems;
}

/** Simulation target: runs the action's effect on the engine. */
export const simulationTarget: ActuationTarget = {
  id: 'simulation',
  requiresAuthorisation: false,
  apply: (a) => a.execute(),
};

interface Context {
  actor: Actor;
  /** Records of nested actions are folded into the outer record. */
  covered: boolean;
}

export interface GatewayOptions {
  audit: AuditLog;
  /** Throw on unmediated control changes instead of auditing them (tests). */
  strict?: boolean;
  now?: () => Date;
  log?: (message: string) => void;
}

export class ActuationGateway {
  private readonly targets = new Map<string, { target: ActuationTarget; auth?: Authorisation }>();
  private readonly stack: Context[] = [];
  readonly audit: AuditLog;
  private readonly strict: boolean;
  private readonly now: () => Date;
  private readonly log: (message: string) => void;
  /** Control changes seen outside any gateway context. */
  unmediated = 0;
  private authorisations: Array<Authorisation & { connector?: string }> = [];

  constructor(opts: GatewayOptions) {
    this.audit = opts.audit;
    this.strict = opts.strict ?? false;
    this.now = opts.now ?? (() => new Date());
    this.log = opts.log ?? ((m) => console.error(m));
    this.targets.set(simulationTarget.id, { target: simulationTarget });
  }

  /** R2: registers a target; a hardware target without a valid authorisation throws. */
  register(target: ActuationTarget, auth?: Authorisation): void {
    if (target.requiresAuthorisation) {
      const problems = authorisationProblems(auth, this.now());
      if (problems.length > 0) {
        throw new ActuationRefusedError(`Conector "${target.id}" rechazado: ${problems.join('; ')}`);
      }
    }
    this.targets.set(target.id, { target, auth });
  }

  /**
   * Starts configured connectors to real equipment: each needs an authorisation
   * whose resolution names it (`connector` field) or covers its devices. A refused
   * connector is logged and not registered (R2). Returns the ids started.
   */
  startConnectors(connectors: ActuationTarget[], authorisations: Array<Authorisation & { connector?: string }>): string[] {
    const started: string[] = [];
    for (const c of connectors) {
      const auth = authorisations.find((a) => a.connector === c.id) ?? (authorisations.length === 1 ? authorisations[0] : undefined);
      try {
        this.register(c, auth);
        started.push(c.id);
      } catch (err) {
        this.log(`[actuation] ${(err as Error).message}`);
      }
    }
    return started;
  }

  /**
   * R2 at startup (D10-4): validates every configured authorisation and logs which are
   * valid and which are refused (with the reasons). Only valid ones are returned and kept
   * for connectors; an invalid one can never be used.
   */
  validateAuthorisations(authorisations: Array<Partial<Authorisation> & { connector?: string }>): Array<Authorisation & { connector?: string }> {
    const valid: Array<Authorisation & { connector?: string }> = [];
    authorisations.forEach((auth, i) => {
      const problems = authorisationProblems(auth, this.now());
      const label = `Autorización ${i + 1}${typeof auth?.resolutionRef === 'string' && auth.resolutionRef.trim() ? ` (${auth.resolutionRef.trim()})` : ''}`;
      if (problems.length > 0) {
        this.log(`[actuation] ${label} rechazada: ${problems.join('; ')}`);
      } else {
        this.log(`[actuation] ${label} válida: ${auth.authority}, ${auth.deviceIds!.length} dispositivos, hasta ${auth.validTo}`);
        valid.push(auth as Authorisation & { connector?: string });
      }
    });
    this.authorisations = valid;
    return valid;
  }

  /** Authorisations that passed `validateAuthorisations`. */
  validAuthorisations(): Array<Authorisation & { connector?: string }> {
    return [...this.authorisations];
  }

  targetIds(): string[] {
    return [...this.targets.keys()];
  }

  /** True while an action or a context is running (the engine's control hook asks this). */
  get mediating(): boolean {
    return this.stack.length > 0;
  }

  /**
   * Runs `fn` as `actor` without a record of its own: actions inside it record
   * themselves (autopilot cycle, scheduled plans in the simulation tick).
   */
  run<T>(actor: Actor, fn: () => T): T {
    this.stack.push({ actor, covered: false });
    try {
      return fn();
    } finally {
      this.stack.pop();
    }
  }

  /**
   * Opens a context whose single record is written by `commit` (REST commands: the
   * record is written when the response is known to be a success).
   */
  begin(actor: Actor): { exit(): void; commit(a: Omit<ControlAction, 'execute'>): AuditRecord | undefined } {
    const ctx: Context = { actor, covered: true };
    this.stack.push(ctx);
    let open = true;
    return {
      exit: () => {
        if (!open) return;
        open = false;
        const i = this.stack.lastIndexOf(ctx);
        if (i >= 0) this.stack.splice(i, 1);
      },
      commit: (a) => this.record(actor, a),
    };
  }

  /** The actor of the innermost context, if any. */
  currentActor(): Actor | undefined {
    return this.stack.at(-1)?.actor;
  }

  /**
   * R1, R4: applies an action on the simulation (and on authorised connectors whose
   * scope covers its devices) and appends one audit record — unless it is nested in
   * a context that writes its own record.
   */
  apply<R>(a: ControlAction<R>, actor: Actor): R {
    if (!this.audit.healthy()) throw new AuditUnavailableError();
    const covered = this.stack.some((c) => c.covered);
    this.stack.push({ actor, covered: true });
    let result: R;
    try {
      result = simulationTarget.apply(a) as R;
      this.forwardToConnectors(a);
    } finally {
      this.stack.pop();
    }
    if (!covered) this.record(actor, a);
    return result;
  }

  /**
   * Records an action that already happened inside the simulation's own step
   * (PMV auto-balance) or in a nested service (plan applier hooks). Skipped when a
   * covering context writes the record.
   */
  note(actor: Actor, a: Omit<ControlAction, 'execute'>): AuditRecord | undefined {
    if (this.stack.some((c) => c.covered)) return undefined;
    return this.record(actor, a);
  }

  /** Engine hook: a control setting changed. Outside any context it is unmediated. */
  observeControlChange(key: string): void {
    if (this.mediating) return;
    this.unmediated++;
    const message = `Cambio de control fuera del gateway de actuación: ${key}`;
    if (this.strict) throw new ActuationRefusedError(message);
    this.log(`[actuation] ${message}`);
    this.record({ kind: 'system' }, { action: 'control.unmediated', params: { key }, reason: message });
  }

  private record(actor: Actor, a: Omit<ControlAction, 'execute'>): AuditRecord | undefined {
    try {
      return this.audit.append({
        atIso: this.now().toISOString(),
        actor,
        action: a.action,
        params: a.params ?? null,
        previous: a.previous ?? null,
        reason: a.reason,
      });
    } catch (err) {
      this.log(`[audit] ${(err as Error).message}`);
      return undefined;
    }
  }

  private forwardToConnectors(a: ControlAction): void {
    const now = this.now();
    for (const { target, auth } of this.targets.values()) {
      if (target.id === simulationTarget.id) continue;
      if (!auth || authorisationProblems(auth, now).length > 0) continue;
      const devices = a.deviceIds ?? [];
      if (devices.length === 0 || !devices.every((d) => auth.deviceIds.includes(d))) continue;
      target.apply(a);
    }
  }
}

/** Reads `ACTUATION_AUTHORISATIONS` (a JSON file of `Authorisation`s); invalid entries are logged. */
export function loadAuthorisations(
  json: string | undefined,
  log: (message: string) => void = (m) => console.error(m)
): Array<Authorisation & { connector?: string }> {
  if (!json) return [];
  try {
    const parsed = JSON.parse(json) as unknown;
    const list = Array.isArray(parsed) ? parsed : [parsed];
    return list.filter((a): a is Authorisation & { connector?: string } => typeof a === 'object' && a !== null);
  } catch (err) {
    log(`[actuation] ACTUATION_AUTHORISATIONS ilegible: ${(err as Error).message}`);
    return [];
  }
}
