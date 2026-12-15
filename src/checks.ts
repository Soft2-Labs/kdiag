import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import type { V1Service } from '@kubernetes/client-node';
import { parse } from 'yaml';

export type Group = 'namespace' | 'cluster' | 'internet' | 'reverse' | 'custom';

export const GROUP_TITLES: Record<Group, string> = {
  namespace: 'inside the namespace',
  cluster: 'outside the namespace',
  internet: 'internet',
  reverse: 'into this pod, from another pod',
  custom: 'your checks',
};

/** Where a check connects to, so a failure can be explained; `port` is the Service's port for a Service. */
export interface Dest {
  service?: { namespace: string; name: string };
  pod?: { namespace: string; name: string };
  ip?: string;
  port: number;
  protocol?: 'TCP' | 'UDP';
}

/** Name lookups go to the cluster's DNS Service. */
export const DNS: Dest = { service: { namespace: 'kube-system', name: 'kube-dns' }, port: 53, protocol: 'UDP' };

/** One connectivity check: a shell command run in the diagnostics container. */
export interface Check {
  id: string;
  group: Group;
  name: string;
  run: string;
  to?: Dest;
}

/** ok: exit 0; fail: any other exit; unknown: exit 2 (kdiag-check can't tell, e.g. ping not permitted). */
export type State = 'waiting' | 'running' | 'ok' | 'fail' | 'unknown';

export interface Result {
  state: State;
  detail: string;
  /** Why it fails, from what the cluster says: a line per reason. */
  why?: string[];
}

/** Services checked inside the namespace, at most; a busy namespace would otherwise drown the screen. */
const MAX_NAMESPACE_PORTS = 40;
/** Services in other namespaces checked: one per namespace, at most this many. */
const MAX_OTHER = 3;
const SYSTEM_NAMESPACES = new Set(['kube-system', 'kube-public', 'kube-node-lease']);
/** Names and addresses on the internet that answer from anywhere. */
export const INTERNET = { name: 'example.com', ip: '1.1.1.1' };

const tcpPorts = (svc: V1Service) => (svc.spec?.ports ?? []).filter((p) => (p.protocol ?? 'TCP') === 'TCP');

/**
 * The built-in checks: each TCP port of the namespace's Services; the cluster's DNS, the Kubernetes
 * API and a few Services in other namespaces; DNS, ICMP, TCP and HTTPS to the internet.
 */
export function builtinChecks(namespace: string, services: V1Service[], others: V1Service[]): Check[] {
  const checks: Check[] = [];
  const add = (group: Group, name: string, run: string, to?: Dest) => checks.push({ id: `${group}:${name}`, group, name, run, ...(to ? { to } : {}) });

  const local = [...services].sort((a, b) => a.metadata!.name!.localeCompare(b.metadata!.name!));
  for (const svc of local) {
    const name = svc.metadata!.name!;
    if (svc.spec?.type === 'ExternalName' || !tcpPorts(svc).length) add('namespace', name, `kdiag-check dns ${name}`, DNS);
    for (const port of svc.spec?.type === 'ExternalName' ? [] : tcpPorts(svc)) {
      add('namespace', `${name}:${port.port}`, `kdiag-check tcp ${name} ${port.port}`, { service: { namespace, name }, port: port.port });
    }
  }
  checks.splice(MAX_NAMESPACE_PORTS);

  add('cluster', 'cluster DNS server', 'kdiag-check resolver', DNS);
  add('cluster', 'DNS kubernetes.default', 'kdiag-check dns kubernetes.default.svc', DNS);
  add('cluster', 'Kubernetes API', 'kdiag-check http -k https://kubernetes.default.svc/version', { service: { namespace: 'default', name: 'kubernetes' }, port: 443 });
  for (const svc of pickOthers(others, namespace)) {
    const [ns, name, port] = [svc.metadata!.namespace!, svc.metadata!.name!, tcpPorts(svc)[0]!.port];
    add('cluster', `${ns}/${name}:${port}`, `kdiag-check tcp ${name}.${ns}.svc ${port}`, { service: { namespace: ns, name }, port });
  }

  add('internet', `DNS ${INTERNET.name}`, `kdiag-check dns ${INTERNET.name}`, DNS);
  add('internet', `ping ${INTERNET.ip}`, `kdiag-check ping ${INTERNET.ip}`);
  add('internet', `TCP ${INTERNET.ip}:443`, `kdiag-check tcp ${INTERNET.ip} 443`, { ip: INTERNET.ip, port: 443 });
  add('internet', `HTTPS ${INTERNET.name}`, `kdiag-check http https://${INTERNET.name}`);
  return checks;
}

/** Services in other namespaces to try: one per namespace, application namespaces before system ones. */
export function pickOthers(services: V1Service[], namespace: string): V1Service[] {
  const seen = new Set<string>();
  const ns = (s: V1Service) => s.metadata!.namespace!;
  return services
    .filter((s) => ns(s) !== namespace && tcpPorts(s).length && s.spec?.type !== 'ExternalName')
    .filter((s) => !(ns(s) === 'default' && s.metadata!.name === 'kubernetes'))
    .sort((a, b) => Number(SYSTEM_NAMESPACES.has(ns(a))) - Number(SYSTEM_NAMESPACES.has(ns(b))) || ns(a).localeCompare(ns(b)) || a.metadata!.name!.localeCompare(b.metadata!.name!))
    .filter((s) => !seen.has(ns(s)) && seen.add(ns(s)))
    .slice(0, MAX_OTHER);
}

/** What a check's exit code and output mean. */
export function interpret(code: number, output: string): Result {
  const detail = output.trim().split('\n').filter(Boolean).at(-1)?.trim() ?? '';
  if (code === 127 && /kdiag-check/.test(output)) return { state: 'fail', detail: 'kdiag-check is missing: --image must be a kdiag image' };
  if (code === 0) return { state: 'ok', detail };
  if (code === 2) return { state: 'unknown', detail };
  return { state: 'fail', detail: detail || `exit ${code}` };
}

const USER_DIR = join(process.env.XDG_CONFIG_HOME ?? join(homedir(), '.config'), 'kdiag', 'checks');

/** Your own checks: ~/.config/kdiag/checks/*.yaml, then every --checks directory. */
export function loadChecks(extraDirs: string[] = []): Check[] {
  for (const dir of extraDirs) if (!existsSync(dir)) throw new Error(`--checks: no directory "${dir}"`);
  return [USER_DIR, ...extraDirs].flatMap((dir) =>
    existsSync(dir)
      ? readdirSync(dir)
          .filter((f) => /\.ya?ml$/.test(f))
          .sort()
          .flatMap((f) => parseChecks(readFileSync(join(dir, f), 'utf8'), join(dir, f)))
      : [],
  );
}

export function parseChecks(text: string, origin = 'checks'): Check[] {
  const docs: unknown = parse(text) ?? [];
  if (!Array.isArray(docs)) throw new Error(`${origin}: expected a list of checks`);
  return docs.map((raw, i) => {
    const c = raw as Record<string, unknown>;
    const where = `${origin}[${i}]`;
    if (typeof c.name !== 'string' || typeof c.run !== 'string') throw new Error(`${where}: "name" and "run" are required`);
    const group = (c.group ?? 'custom') as Group;
    const groups = Object.keys(GROUP_TITLES).filter((g) => g !== 'reverse');
    if (!groups.includes(group)) throw new Error(`${where}: group must be one of ${groups.join(', ')}`);
    return { id: `${group}:${c.name}`, group, name: c.name, run: c.run };
  });
}

/** Run checks a few at a time, reporting each result as it comes; `explain` may add why a check fails. */
export async function runChecks(
  checks: Check[],
  run: (command: string, output: (text: string) => void, signal: AbortSignal) => Promise<number>,
  report: (id: string, result: Result) => void,
  { concurrency = 6, timeoutMs = 15_000, explain = async (_c: Check, r: Result) => r } = {},
): Promise<void> {
  const queue = [...checks];
  const worker = async () => {
    for (let check = queue.shift(); check; check = queue.shift()) {
      report(check.id, { state: 'running', detail: '' });
      let output = '';
      const abort = new AbortController();
      const timer = setTimeout(() => abort.abort(), timeoutMs);
      try {
        const code = await run(check.run, (text) => (output += text), abort.signal);
        const result: Result = abort.signal.aborted ? { state: 'fail', detail: `no result in ${timeoutMs / 1000}s` } : interpret(code, output);
        report(check.id, await explain(check, result).catch(() => result));
      } catch (err) {
        report(check.id, { state: 'fail', detail: (err as Error).message });
      } finally {
        clearTimeout(timer);
      }
    }
  };
  await Promise.all(Array.from({ length: Math.min(concurrency, checks.length) }, worker));
}
