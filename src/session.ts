import { PassThrough, Writable } from 'node:stream';
import { Exec, type V1EphemeralContainer, type V1Pod, type V1SecurityContext, type V1Status } from '@kubernetes/client-node';
import { type Kube, type Target, errorMessage, podHealthy } from 'k2ools-commons';

/** Where the diagnostics run: next to an existing pod's containers, or in a pod of their own. */
export type Mode = { kind: 'ephemeral'; target: Target } | { kind: 'standalone'; namespace: string };

const HEARTBEAT_MS = 30_000;
const START_TIMEOUT_MS = 180_000;
const POLL_MS = 1000;
/** The standalone pod is deleted by kdiag; this is the backstop if kdiag never gets to. */
const MAX_POD_SECONDS = 8 * 3600;

/** Settings the "restricted" Pod Security Standard requires; used when the namespace rejects the defaults. */
export const RESTRICTED: V1SecurityContext = {
  runAsNonRoot: true,
  runAsUser: 65534,
  runAsGroup: 65534,
  allowPrivilegeEscalation: false,
  capabilities: { drop: ['ALL'] },
  seccompProfile: { type: 'RuntimeDefault' },
};

export const violatesPodSecurity = (err: unknown) => /violates PodSecurity/i.test(errorMessage(err));

/** Image pull and start-up failures that won't fix themselves while kdiag waits. */
const FATAL_WAITING = new Set(['ErrImagePull', 'ImagePullBackOff', 'InvalidImageName', 'CreateContainerConfigError', 'CreateContainerError', 'RunContainerError']);

export const uniqueName = () => `kdiag-${Math.random().toString(36).slice(2, 7)}`;

export function ephemeralContainer(name: string, image: string, restricted: boolean): V1EphemeralContainer {
  return {
    name,
    image,
    imagePullPolicy: 'IfNotPresent',
    command: ['kdiag-idle'],
    terminationMessagePolicy: 'FallbackToLogsOnError',
    ...(restricted ? { securityContext: RESTRICTED } : {}),
  };
}

export function standalonePod(name: string, namespace: string, image: string, restricted: boolean): V1Pod {
  return {
    metadata: { name, namespace, labels: { 'app.kubernetes.io/name': 'kdiag', 'app.kubernetes.io/managed-by': 'kdiag' } },
    spec: {
      restartPolicy: 'Never',
      activeDeadlineSeconds: MAX_POD_SECONDS,
      terminationGracePeriodSeconds: 0,
      automountServiceAccountToken: false,
      ...(restricted ? { securityContext: { runAsNonRoot: true, seccompProfile: { type: 'RuntimeDefault' } } } : {}),
      containers: [
        {
          name: 'kdiag',
          image,
          imagePullPolicy: 'IfNotPresent',
          command: ['kdiag-idle'],
          resources: { requests: { cpu: '10m', memory: '16Mi' }, limits: { memory: '128Mi' } },
          ...(restricted ? { securityContext: RESTRICTED } : {}),
        },
      ],
    },
  };
}

/** The exit code in an exec's final status: 0 on success, the command's code, or -1 if there is none. */
export function exitCode(status: V1Status): number {
  if (status.status === 'Success') return 0;
  const code = status.details?.causes?.find((c) => c.reason === 'ExitCode')?.message;
  return code === undefined ? -1 : Number(code);
}

/** A pod of a workload to attach to: a healthy one if there is one. */
export async function resolvePod(kube: Kube, target: Target): Promise<string> {
  if (target.kind === 'pod') return target.name;
  const pods = (await kube.core.listNamespacedPod({ namespace: target.namespace, labelSelector: target.selector })).items;
  const pod = pods.find(podHealthy) ?? pods.find((p) => p.status?.phase === 'Running');
  if (!pod) throw new Error(`${target.kind} ${target.name} has no running pod to attach to`);
  return pod.metadata!.name!;
}

export type Output = (text: string, stream: 'out' | 'err') => void;

/** A running diagnostics container, and the commands run in it. */
export class Session {
  private heartbeat?: NodeJS.Timeout;
  private stopped = false;
  private kube: Kube;
  readonly kind: Mode['kind'];
  readonly namespace: string;
  readonly pod: string;
  readonly container: string;
  /** Started with the restricted security settings: ping isn't available. */
  readonly restricted: boolean;

  private constructor(kube: Kube, kind: Mode['kind'], namespace: string, pod: string, container: string, restricted: boolean) {
    this.kube = kube;
    this.kind = kind;
    this.namespace = namespace;
    this.pod = pod;
    this.container = container;
    this.restricted = restricted;
  }

  /** Start the container and wait until it runs; `progress` is told what is happening meanwhile. */
  static async start(kube: Kube, mode: Mode, image: string, progress: (text: string) => void): Promise<Session> {
    const name = uniqueName();
    const namespace = mode.kind === 'ephemeral' ? mode.target.namespace : mode.namespace;
    let pod = name;
    let container = 'kdiag';
    if (mode.kind === 'ephemeral') {
      if (mode.target.kind !== 'pod') progress(`finding a pod of ${mode.target.kind} ${mode.target.name}`);
      pod = await resolvePod(kube, mode.target);
      container = name;
    }
    const create = async (restricted: boolean) => {
      if (mode.kind === 'ephemeral') {
        progress(`adding ephemeral container ${name} to pod ${pod}`);
        await addEphemeral(kube, namespace, pod, ephemeralContainer(name, image, restricted));
      } else {
        progress(`creating pod ${name} in ${namespace}`);
        await kube.core.createNamespacedPod({ namespace, body: standalonePod(name, namespace, image, restricted) });
      }
    };
    let restricted = false;
    try {
      await create(false);
    } catch (err) {
      if (!violatesPodSecurity(err)) throw explain(err, mode.kind);
      restricted = true;
      progress('the namespace enforces the restricted Pod Security Standard: retrying with its settings (no ping)');
      await create(true).catch((e) => {
        throw explain(e, mode.kind);
      });
    }
    const session = new Session(kube, mode.kind, namespace, pod, container, restricted);
    try {
      await session.waitRunning(image, progress);
    } catch (err) {
      await session.stop();
      throw err;
    }
    session.heartbeat = setInterval(() => void session.run('touch /tmp/kdiag-alive').catch(() => {}), HEARTBEAT_MS);
    return session;
  }

  private async waitRunning(image: string, progress: (text: string) => void) {
    const deadline = Date.now() + START_TIMEOUT_MS;
    while (Date.now() < deadline) {
      const pod = await this.kube.core.readNamespacedPod({ namespace: this.namespace, name: this.pod });
      const statuses = this.kind === 'ephemeral' ? pod.status?.ephemeralContainerStatuses : pod.status?.containerStatuses;
      const state = statuses?.find((s) => s.name === this.container)?.state;
      if (state?.running) return;
      if (state?.terminated) throw new Error(`the diagnostics container stopped: ${state.terminated.reason ?? ''} ${state.terminated.message ?? ''}`.trim());
      const waiting = state?.waiting;
      if (waiting?.reason && FATAL_WAITING.has(waiting.reason)) {
        throw new Error(`can't start the diagnostics container (${waiting.reason}): ${waiting.message ?? ''}\nkdiag needs ${image}: allow pulls from ghcr.io, or mirror it and pass --image`);
      }
      const unscheduled = pod.status?.conditions?.find((c) => c.type === 'PodScheduled' && c.status === 'False');
      progress(unscheduled ? `waiting to be scheduled: ${unscheduled.message}` : `starting the diagnostics container${waiting?.reason ? ` (${waiting.reason})` : ''}`);
      await new Promise((r) => setTimeout(r, POLL_MS));
    }
    throw new Error(`the diagnostics container didn't start within ${START_TIMEOUT_MS / 1000}s`);
  }

  /**
   * Run a shell command in the container, passing its output to `output` as it arrives.
   * Resolves with the exit code; aborting `signal` interrupts the command.
   * With `tty`, the command gets a terminal, so programs like ping stream their output instead of
   * buffering it, and an interrupt is a ^C; its errors then arrive on the "out" stream.
   */
  run(command: string, output?: Output, signal?: AbortSignal, { tty = false } = {}): Promise<number> {
    const id = Math.random().toString(36).slice(2, 10);
    // Record the shell's pid so the command can also be interrupted from another exec.
    const script = `echo $$ > /tmp/kdiag-${id}.pid; exec sh -c "$0"`;
    const sink = (stream: 'out' | 'err') =>
      new Writable({
        write(chunk: Buffer, _enc, done) {
          output?.(chunk.toString('utf8'), stream);
          done();
        },
      });
    const stdin = tty ? new PassThrough() : null;
    return new Promise<number>((resolve, reject) => {
      let code: number | undefined;
      new Exec(this.kube.kc)
        .exec(this.namespace, this.pod, this.container, ['sh', '-c', script, command], sink('out'), sink('err'), stdin, tty, (status) => {
          code = exitCode(status);
          if (code === -1 && status.message) output?.(`${status.message}\n`, 'err');
        })
        .then((ws) => {
          ws.on('close', () => {
            stdin?.end();
            resolve(code ?? (signal?.aborted ? 130 : -1));
          });
          signal?.addEventListener('abort', () => {
            stdin?.write('\x03');
            // Without a terminal, or if ^C is ignored: interrupt the process, then give up on it.
            setTimeout(() => {
              const pid = `$(cat /tmp/kdiag-${id}.pid)`;
              void this.run(`pkill -INT -P ${pid}; kill -INT ${pid}`).catch(() => {});
            }, tty ? 1500 : 0).unref();
            setTimeout(() => ws.close(), 3000).unref();
          });
        })
        .catch(reject);
    });
  }

  /** Leave nothing behind: the ephemeral container exits, the standalone pod is deleted. */
  async stop(): Promise<void> {
    if (this.stopped) return;
    this.stopped = true;
    clearInterval(this.heartbeat);
    const timeout = <T>(p: Promise<T>) => Promise.race([p, new Promise((r) => setTimeout(r, 5000).unref())]);
    if (this.kind === 'standalone') {
      await timeout(this.kube.core.deleteNamespacedPod({ namespace: this.namespace, name: this.pod, gracePeriodSeconds: 0 }).catch(() => {}));
    } else {
      await timeout(this.run('touch /tmp/kdiag-stop').catch(() => {}));
    }
  }
}

/** Add an ephemeral container, reading the pod again if it changed in between. */
async function addEphemeral(kube: Kube, namespace: string, name: string, container: V1EphemeralContainer) {
  for (let attempt = 0; ; attempt++) {
    const pod = await kube.core.readNamespacedPod({ namespace, name });
    pod.spec!.ephemeralContainers = [...(pod.spec!.ephemeralContainers ?? []), container];
    try {
      await kube.core.replaceNamespacedPodEphemeralcontainers({ namespace, name, body: pod });
      return;
    } catch (err) {
      if ((err as { code?: number }).code !== 409 || attempt >= 2) throw err;
    }
  }
}

/** Say what to do about the errors people actually hit. */
function explain(err: unknown, kind: Mode['kind']): Error {
  const code = (err as { code?: number }).code;
  const msg = errorMessage(err);
  if (code === 403) {
    const needs = kind === 'ephemeral' ? 'update on pods/ephemeralcontainers and create on pods/exec' : 'create and delete on pods, and create on pods/exec';
    return new Error(`not allowed: ${msg}\nkdiag needs ${needs} in this namespace${kind === 'ephemeral' ? ' (or run kdiag -n <namespace> without a pod for a standalone pod)' : ''}`);
  }
  if (code === 404 && kind === 'ephemeral') return new Error(`the pod is gone, or this cluster doesn't support ephemeral containers: ${msg}`);
  return err instanceof Error ? err : new Error(msg);
}
