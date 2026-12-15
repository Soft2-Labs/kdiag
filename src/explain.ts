import { DiscoveryV1Api, NetworkingV1Api, type V1NetworkPolicy, type V1Pod } from '@kubernetes/client-node';
import { type Kube, errorMessage } from 'k2ools-commons';
import { type Check, type Dest, type Result, DNS } from './checks.ts';
import { type Peer, type Port, allowed, describeVerdict, verdict } from './policy.ts';

/** A pod or address behind a destination, and the port it receives the connection on. */
export interface Endpoint {
  /** "pod api-7d9f-x2kqp" or the address. */
  label: string;
  ip?: string;
  pod?: { namespace: string; name: string };
  port: number;
  protocol: string;
  ready: boolean;
}

/** kdiag-check's words for a connection that got no answer at all (curl's too). */
const DROPPED = /no answer|timed out|timeout/i;
/** kdiag-check's and curl's words for a failed name lookup. */
const DNS_FAILED = /^DNS:|DNS server|resolve host|Resolving timed out/;
/** kdiag-check's and curl's words for a refused connection. */
const REFUSED = /refused: no endpoint or listener|Connection refused|Couldn't connect to server/;
/** Ready endpoints whose policies are read: a blocked one is reported, else the first. */
const MAX_ENDPOINTS = 3;

/**
 * Explains failed checks from what the cluster says: the NetworkPolicies on both ends of a dropped
 * connection. Reads each object at most once, so make one per round of checks.
 */
export class Explainer {
  private cache = new Map<string, Promise<unknown>>();
  private kube: Kube;
  private net: NetworkingV1Api;
  private discovery: DiscoveryV1Api;
  /** The pod the checks run from. */
  private source: { namespace: string; name: string };

  constructor(kube: Kube, source: { namespace: string; name: string }) {
    this.kube = kube;
    this.source = source;
    this.net = kube.kc.makeApiClient(NetworkingV1Api);
    this.discovery = kube.kc.makeApiClient(DiscoveryV1Api);
  }

  private once<T>(key: string, load: () => Promise<T>): Promise<T> {
    if (!this.cache.has(key)) this.cache.set(key, load());
    return this.cache.get(key) as Promise<T>;
  }

  private policies(namespace: string): Promise<V1NetworkPolicy[]> {
    return this.once(`policies/${namespace}`, async () => (await this.net.listNamespacedNetworkPolicy({ namespace })).items);
  }

  private pod(namespace: string, name: string): Promise<{ peer: Peer; pod: V1Pod }> {
    return this.once(`pod/${namespace}/${name}`, async () => {
      const [pod, namespaceLabels] = await Promise.all([
        this.kube.core.readNamespacedPod({ namespace, name }),
        // Every namespace has this label; reading the namespace may not be allowed.
        this.kube.core.readNamespace({ name: namespace }).then(
          (ns) => ns.metadata?.labels ?? {},
          () => ({}),
        ),
      ]);
      const label = namespace === this.source.namespace ? `pod ${name}` : `pod ${namespace}/${name}`;
      const peer: Peer = { label, ip: pod.status?.podIP, pod: { namespace, labels: pod.metadata?.labels ?? {}, namespaceLabels: { 'kubernetes.io/metadata.name': namespace, ...namespaceLabels } } };
      return { peer, pod };
    });
  }

  /** The port a pod receives on, with the name its container gives it. */
  private static podPort(pod: V1Pod, port: number, protocol: string): Port {
    const named = pod.spec?.containers.flatMap((c) => c.ports ?? []).find((p) => p.containerPort === port && (p.protocol ?? 'TCP') === protocol);
    return { port, name: named?.name, protocol };
  }

  /** The pods or addresses that receive a connection to `dest`. */
  async endpoints(dest: Dest): Promise<Endpoint[]> {
    const protocol = dest.protocol ?? 'TCP';
    const { port } = dest;
    if (dest.ip) return [{ label: dest.ip, ip: dest.ip, port, protocol, ready: true }];
    if (dest.pod) return [{ label: `pod ${dest.pod.name}`, pod: dest.pod, port, protocol, ready: true }];
    const { namespace, name } = dest.service!;
    const [svc, slices] = await Promise.all([
      this.once(`service/${namespace}/${name}`, () => this.kube.core.readNamespacedService({ namespace, name })),
      this.once(`slices/${namespace}/${name}`, async () => (await this.discovery.listNamespacedEndpointSlice({ namespace, labelSelector: `kubernetes.io/service-name=${name}` })).items),
    ]);
    const svcPort = svc.spec?.ports?.find((p) => p.port === port && (p.protocol ?? 'TCP') === protocol);
    return slices.flatMap((slice) => {
      // The Service port's targetPort, resolved for this slice's pods.
      const target = slice.ports?.find((p) => (p.name ?? '') === (svcPort?.name ?? '') && (p.protocol ?? 'TCP') === protocol)?.port;
      if (target == null) return [];
      return (slice.endpoints ?? []).map((ep): Endpoint => {
        const ip = ep.addresses[0];
        const pod = ep.targetRef?.kind === 'Pod' && ep.targetRef.name ? { namespace: ep.targetRef.namespace ?? namespace, name: ep.targetRef.name } : undefined;
        return { label: pod ? `pod ${pod.name}` : ip!, ip, pod, port: target, protocol, ready: ep.conditions?.ready !== false };
      });
    });
  }

  /** An endpoint as NetworkPolicies see it. */
  private async peer(end: Endpoint): Promise<[Peer, Port]> {
    if (!end.pod) return [{ label: end.label, ip: end.ip }, { port: end.port, protocol: end.protocol }];
    const { peer, pod } = await this.pod(end.pod.namespace, end.pod.name);
    return [peer, Explainer.podPort(pod, end.port, end.protocol)];
  }

  /** A failed check's result with the reason added, as far as the cluster tells; any other result as is. */
  async explain(check: Check, result: Result): Promise<Result> {
    if (result.state !== 'fail') return result;
    // A check that fails looking up a name never got to its destination: the DNS server is the one to explain.
    const to = DNS_FAILED.test(result.detail) ? DNS : check.to;
    if (!to) return result;
    const dropped = DROPPED.test(result.detail);
    const refused = !dropped && REFUSED.test(result.detail);
    if (!refused && !dropped) return result;
    try {
      const ends = await this.endpoints(to);
      if (to.service && !ends.some((e) => e.ready)) return await this.noEndpoints(to, ends, result);
      if (refused) return await this.notListening(ends, result, !!to.service);
      return await this.dropped(ends, result);
    } catch (err) {
      return { ...result, why: [`can't tell why: ${errorMessage(err)}`] };
    }
    return result;
  }

  /** A Service without a ready endpoint: no pod matches it, or none of them is ready, and why. */
  private async noEndpoints(dest: Dest, ends: Endpoint[], result: Result): Promise<Result> {
    const { namespace, name } = dest.service!;
    const svc = await this.once(`service/${namespace}/${name}`, () => this.kube.core.readNamespacedService({ namespace, name }));
    const service = namespace === this.source.namespace ? `Service ${name}` : `Service ${namespace}/${name}`;
    const selector = Object.entries(svc.spec?.selector ?? {})
      .map(([k, v]) => `${k}=${v}`)
      .join(',');
    if (ends.length) {
      const pods = [...new Set(ends.map((e) => e.pod?.name ?? e.label))];
      const first = ends.find((e) => e.pod)?.pod;
      const found = first && (await this.pod(first.namespace, first.name));
      const reason = found && notReadyReason(found.pod);
      return withDetail(result, 'no ready endpoint', [
        pods.length === 1
          ? `${service}'s only endpoint isn't ready: ${pods[0]}`
          : `${service} has ${pods.length} endpoints, none ready: ${pods.slice(0, 3).join(', ')}${pods.length > 3 ? ', …' : ''}`,
        ...(reason && found ? [`${found.peer.label}: ${reason}`] : []),
      ]);
    }
    if (!selector) return withDetail(result, 'no endpoints', [`${service} has no selector and no endpoints: they are managed by hand or by another controller`]);
    const pods = (await this.kube.core.listNamespacedPod({ namespace, labelSelector: selector })).items;
    if (!pods.length) return withDetail(result, 'no pod behind the Service', [`no pod matches ${service}'s selector ${selector}`]);
    const target = svc.spec?.ports?.find((p) => p.port === dest.port)?.targetPort;
    const hasPort = (pod: V1Pod) => typeof target !== 'string' || pod.spec?.containers.some((c) => c.ports?.some((p) => p.name === target));
    if (!pods.some(hasPort)) return withDetail(result, `no pod has port "${target}"`, [`${pods.length} pod${pods.length > 1 ? 's match' : ' matches'} ${selector}, but no container declares a port named "${target}", the Service's targetPort`]);
    return withDetail(result, 'no endpoint', [`${pods.length} pod${pods.length > 1 ? 's match' : ' matches'} ${selector} but none is an endpoint: ${pods.slice(0, 3).map((p) => `${p.metadata!.name} (${p.status?.phase ?? 'unknown'})`).join(', ')}`]);
  }

  /** Refused although there are ready endpoints: nothing listens on the port in the pod. */
  private async notListening(ends: Endpoint[], result: Result, service: boolean): Promise<Result> {
    const end = ends.find((e) => e.ready && e.pod) ?? ends.find((e) => e.ready);
    if (!end) return result;
    if (!end.pod) return withDetail(result, `nothing listens on ${end.ip}:${end.port}`, []);
    const { pod, peer } = await this.pod(end.pod.namespace, end.pod.name);
    const declared = [...new Set((pod.spec?.containers ?? []).flatMap((c) => c.ports ?? []).filter((p) => (p.protocol ?? 'TCP') === end.protocol).map((p) => p.containerPort))];
    const why = [service ? `${peer.label} is ready, but nothing listens on its port ${end.port}/${end.protocol}` : `nothing listens on port ${end.port}/${end.protocol} in ${peer.label}`];
    if (service && declared.length && !declared.includes(end.port)) why.push(`its containers declare port${declared.length > 1 ? 's' : ''} ${declared.join(', ')}: is the Service's targetPort right?`);
    return withDetail(result, `nothing listens on port ${end.port} in the pod${service ? 's' : ''}`, why);
  }

  /** No answer: what the NetworkPolicies of the pods at both ends decide. */
  private async dropped(ends: Endpoint[], result: Result): Promise<Result> {
    const ready = ends.filter((e) => e.ready).slice(0, MAX_ENDPOINTS);
    if (!ready.length) return result;
    const { peer: source } = await this.pod(this.source.namespace, this.source.name);
    let chosen: string[] = [];
    let blocked: string[] = [];
    for (const end of ready) {
      const [peer, port] = await this.peer(end);
      const verdicts = [verdict('egress', await this.policies(this.source.namespace), source, peer, port)];
      if (peer.pod) verdicts.push(verdict('ingress', await this.policies(peer.pod.namespace), peer, source, port));
      const filtered = verdicts.filter((v) => v.selecting.length);
      const why = filtered.length
        ? filtered.map((v) => describeVerdict(v, v.direction === 'egress' ? peer : source, port))
        : [`no NetworkPolicy applies: none selects ${source.label} for egress${peer.pod ? ` or ${peer.label} for ingress` : ''}`];
      blocked = verdicts.filter((v) => !allowed(v)).flatMap((v) => v.selecting);
      if (!chosen.length || blocked.length) chosen = why;
      if (blocked.length) break;
    }
    const unique = [...new Set(blocked)];
    return withDetail(result, unique.length ? `blocked by NetworkPolic${unique.length > 1 ? 'ies' : 'y'} ${unique.join(', ')}` : 'NetworkPolicies allow it, so it is dropped elsewhere (firewall?)', chosen);
  }
}

/** The result with kdiag-check's guess ("no endpoint or listener", "dropped (…)") replaced by what kdiag found. */
function withDetail(result: Result, found: string, why: string[]): Result {
  const base = result.detail.replace(/:? *(dropped \(NetworkPolicy, firewall\?\)|no endpoint or listener)$/, '');
  return { ...result, detail: `${base}: ${found}`, why };
}

/** Why a pod isn't ready: a container waiting or not ready, or the pod's own condition. */
export function notReadyReason(pod: V1Pod): string | undefined {
  if (pod.metadata?.deletionTimestamp) return 'terminating';
  const statuses = pod.status?.containerStatuses ?? [];
  for (const s of statuses) {
    const waiting = s.state?.waiting;
    if (waiting?.reason) return `container ${s.name} is waiting: ${waiting.reason}${waiting.message ? ` (${waiting.message})` : ''}`;
    if (s.state?.terminated) return `container ${s.name} terminated: ${s.state.terminated.reason ?? `exit ${s.state.terminated.exitCode}`}`;
    if (!s.ready) return `container ${s.name} runs but isn't ready: its readiness probe fails${s.restartCount ? ` (${s.restartCount} restarts)` : ''}`;
  }
  const condition = pod.status?.conditions?.find((c) => c.status === 'False' && c.message);
  return condition ? `${condition.type}: ${condition.message}` : pod.status?.phase;
}
