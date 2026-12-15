import type { V1Pod, V1Service } from '@kubernetes/client-node';
import { type Kube, errorMessage } from 'k2ools-commons';
import { type Check, type Result, builtinChecks, runChecks } from './checks.ts';
import { selects } from './policy.ts';
import { Explainer } from './explain.ts';
import { type Mode, Session } from './session.ts';

export interface Options {
  image: string;
  custom: Check[];
  /** Also check that other pods can reach the pod's ports, from a temporary pod (pod mode only). */
  reverse: boolean;
  /** Told what is happening while the diagnostics container starts. */
  progress: (text: string) => void;
  /** Told about each session once it runs, so it is stopped however kdiag exits. */
  onSession: (session: Session) => void;
}

/**
 * Checks into a pod: TCP to each port its containers declare or a Service of its namespace sends to,
 * at its own address, from another pod.
 */
export function reverseChecks(pod: V1Pod, services: V1Service[]): Check[] {
  const ip = pod.status?.podIP;
  if (!ip) return [];
  const namespace = pod.metadata!.namespace!;
  const declared = (pod.spec?.containers ?? []).flatMap((c) => c.ports ?? []).filter((p) => (p.protocol ?? 'TCP') === 'TCP');
  const ports = new Map<number, string | undefined>(declared.map((p) => [p.containerPort, p.name]));
  for (const svc of services) {
    if (!svc.spec?.selector || !selects({ matchLabels: svc.spec.selector }, pod.metadata?.labels ?? {})) continue;
    for (const p of svc.spec.ports ?? []) {
      if ((p.protocol ?? 'TCP') !== 'TCP') continue;
      const target = p.targetPort ?? p.port;
      const number = typeof target === 'number' || /^\d+$/.test(target) ? Number(target) : declared.find((d) => d.name === target)?.containerPort;
      if (number !== undefined && !ports.has(number)) ports.set(number, undefined);
    }
  }
  return [...ports]
    .sort(([a], [b]) => a - b)
    .map(([port, name]) => {
      const label = `port ${port}${name ? ` (${name})` : ''}`;
      return { id: `reverse:${port}`, group: 'reverse', name: label, run: `kdiag-check tcp ${ip} ${port}`, to: { pod: { namespace, name: pod.metadata!.name! }, port } };
    });
}

/** The diagnostics containers and the checks run from them: everything but the screen. */
export class Diagnosis {
  readonly session: Session;
  readonly checks: Check[];
  private kube: Kube;
  /** The temporary pod the reverse checks run from, or why it didn't start. */
  private from?: Promise<Session | Error>;

  private constructor(kube: Kube, session: Session, checks: Check[], from?: Promise<Session | Error>) {
    this.kube = kube;
    this.session = session;
    this.checks = checks;
    this.from = from;
  }

  static async start(kube: Kube, mode: Mode, opts: Options): Promise<Diagnosis> {
    const namespace = mode.kind === 'ephemeral' ? mode.target.namespace : mode.namespace;
    const reverse = mode.kind === 'ephemeral' && opts.reverse;
    // Both containers start at once; a reverse pod that can't start only leaves its checks unknown.
    const from = reverse
      ? Session.start(kube, { kind: 'standalone', namespace }, opts.image, () => {}).then(
          (s) => (opts.onSession(s), s),
          (err) => new Error(errorMessage(err)),
        )
      : undefined;
    let session: Session;
    try {
      session = await Session.start(kube, mode, opts.image, opts.progress);
    } catch (err) {
      await from?.then((s) => (s instanceof Session ? s.stop() : undefined));
      throw err;
    }
    opts.onSession(session);
    const [local, others, pod] = await Promise.all([
      kube.core.listNamespacedService({ namespace }).then((l) => l.items, () => []),
      kube.core.listServiceForAllNamespaces().then((l) => l.items, () => []),
      reverse ? kube.core.readNamespacedPod({ namespace, name: session.pod }) : undefined,
    ]);
    const checks = [...builtinChecks(namespace, local, others), ...(pod ? reverseChecks(pod, local) : []), ...opts.custom];
    return new Diagnosis(kube, session, checks, from);
  }

  /** Run every check, reporting each result as it comes; each failure says why, as far as the cluster tells. */
  async run(report: (id: string, result: Result) => void): Promise<void> {
    for (const c of this.checks) report(c.id, { state: 'waiting', detail: '' });
    const reverse = this.checks.filter((c) => c.group === 'reverse');
    const forward = this.checks.filter((c) => c.group !== 'reverse');
    await Promise.all([this.runFrom(this.session, forward, report), reverse.length && this.runReverse(reverse, report)]);
  }

  private async runReverse(checks: Check[], report: (id: string, result: Result) => void) {
    const from = await this.from!;
    if (from instanceof Session) return this.runFrom(from, checks, report);
    for (const c of checks) report(c.id, { state: 'unknown', detail: `can't start a pod to check from: ${from.message.split('\n')[0]}` });
  }

  private runFrom(session: Session, checks: Check[], report: (id: string, result: Result) => void) {
    const explainer = new Explainer(this.kube, { namespace: session.namespace, name: session.pod });
    return runChecks(checks, (command, output, signal) => session.run(command, output, signal), report, { explain: (c, r) => explainer.explain(c, r) });
  }

  stop(): Promise<unknown> {
    return Promise.all([this.session.stop(), this.from?.then((s) => (s instanceof Session ? s.stop() : undefined))]);
  }
}
