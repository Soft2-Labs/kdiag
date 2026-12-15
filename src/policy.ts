import type { V1LabelSelector, V1NetworkPolicy, V1NetworkPolicyPeer, V1NetworkPolicyPort } from '@kubernetes/client-node';

export type Labels = Record<string, string>;

/** One end of a connection: a pod (with its labels and its namespace's), or an address outside the pods. */
export interface Peer {
  /** For messages: "pod web-1", "1.1.1.1". */
  label: string;
  ip?: string;
  /** Set for pods only. */
  pod?: { namespace: string; labels: Labels; namespaceLabels: Labels };
}

/** The port on the receiving pod (a Service's targetPort, resolved), as NetworkPolicies see it. */
export interface Port {
  port: number;
  /** The container port's name, which policies may use instead of the number. */
  name?: string;
  protocol: string;
}

/** What the NetworkPolicies on one side of a connection decide. */
export interface Verdict {
  direction: 'egress' | 'ingress';
  /** The pod the policies apply to. */
  pod: Peer;
  /** Policies that select the pod for this direction; none means nothing is filtered. */
  selecting: string[];
  /** A selecting policy with a rule that lets the connection through. */
  allowedBy?: string;
}

export const allowed = (v: Verdict) => !v.selecting.length || !!v.allowedBy;

export function selects(selector: V1LabelSelector | undefined, labels: Labels): boolean {
  if (!selector) return true;
  const labelsOk = Object.entries(selector.matchLabels ?? {}).every(([k, v]) => labels[k] === v);
  return (
    labelsOk &&
    (selector.matchExpressions ?? []).every(({ key, operator, values = [] }) => {
      const has = key in labels;
      if (operator === 'In') return has && values.includes(labels[key]!);
      if (operator === 'NotIn') return !has || !values.includes(labels[key]!);
      if (operator === 'Exists') return has;
      if (operator === 'DoesNotExist') return !has;
      return false;
    })
  );
}

/** An IPv4 or IPv6 address as a number, with its width in bits. */
function parseIp(ip: string): [bigint, number] | undefined {
  if (ip.includes('.') && !ip.includes(':')) {
    const parts = ip.split('.').map(Number);
    if (parts.length !== 4 || parts.some((p) => !(p >= 0 && p <= 255))) return undefined;
    return [parts.reduce((n, p) => (n << 8n) | BigInt(p), 0n), 32];
  }
  const [head = '', tail] = ip.split('::');
  const groups = (s: string) => (s ? s.split(':') : []);
  const missing = 8 - groups(head).length - groups(tail ?? '').length;
  const all = tail === undefined ? groups(head) : [...groups(head), ...Array(missing).fill('0'), ...groups(tail)];
  if (all.length !== 8 || all.some((g) => !/^[0-9a-f]{1,4}$/i.test(g))) return undefined;
  return [all.reduce((n, g) => (n << 16n) | BigInt(parseInt(g, 16)), 0n), 128];
}

export function inCidr(ip: string, cidr: string): boolean {
  const [base = '', bits] = cidr.split('/');
  const a = parseIp(ip);
  const b = parseIp(base);
  if (!a || !b || a[1] !== b[1]) return false;
  const shift = BigInt(a[1] - Number(bits ?? a[1]));
  return a[0] >> shift === b[0] >> shift;
}

function peerMatches(peer: V1NetworkPolicyPeer, policyNamespace: string, other: Peer): boolean {
  if (peer.ipBlock) {
    const { cidr, except = [] } = peer.ipBlock;
    return !!other.ip && inCidr(other.ip, cidr) && !except.some((c) => inCidr(other.ip!, c));
  }
  const pod = other.pod;
  if (!pod) return false;
  if (peer.namespaceSelector ? !selects(peer.namespaceSelector, pod.namespaceLabels) : pod.namespace !== policyNamespace) return false;
  return selects(peer.podSelector, pod.labels);
}

function portMatches(ports: V1NetworkPolicyPort[] | undefined, port: Port): boolean {
  if (!ports?.length) return true;
  return ports.some((p) => {
    if ((p.protocol ?? 'TCP') !== port.protocol) return false;
    if (p.port === undefined) return true;
    if (typeof p.port === 'string' && !/^\d+$/.test(p.port)) return p.port === port.name;
    const from = Number(p.port);
    return port.port >= from && port.port <= (p.endPort ?? from);
  });
}

const policyTypes = (p: V1NetworkPolicy) => p.spec?.policyTypes ?? ['Ingress', ...(p.spec?.egress ? ['Egress'] : [])];

/**
 * What the policies of the pod at one end decide about a connection to (egress) or from (ingress)
 * `other`. `port` is always the receiving pod's port. `policies` may hold any namespace's.
 */
export function verdict(direction: Verdict['direction'], policies: V1NetworkPolicy[], pod: Peer, other: Peer, port: Port): Verdict {
  const own = pod.pod!;
  const type = direction === 'egress' ? 'Egress' : 'Ingress';
  const selecting = policies.filter((p) => p.metadata?.namespace === own.namespace && policyTypes(p).includes(type) && selects(p.spec?.podSelector, own.labels));
  const allows = (p: V1NetworkPolicy) =>
    (direction === 'egress' ? (p.spec?.egress ?? []).map((r) => [r.ports, r.to] as const) : (p.spec?.ingress ?? []).map((r) => [r.ports, r._from] as const)).some(
      ([ports, peers]) => portMatches(ports, port) && (!peers?.length || peers.some((peer) => peerMatches(peer, own.namespace, other))),
    );
  return { direction, pod, selecting: selecting.map((p) => p.metadata!.name!), allowedBy: selecting.find(allows)?.metadata?.name };
}

/** One line about a verdict of policies selecting the pod, e.g. "egress from pod web-1: blocked, NetworkPolicy deny-all selects it and …". */
export function describeVerdict(v: Verdict, other: Peer, port: Port): string {
  const side = v.direction === 'egress' ? `egress from ${v.pod.label}` : `ingress to ${v.pod.label}`;
  if (v.allowedBy) return `${side}: allowed by NetworkPolicy ${v.allowedBy}`;
  const names = v.selecting.join(', ');
  const what = `${v.direction === 'egress' ? 'to' : 'from'} ${other.label}${v.direction === 'egress' ? ` port ${port.port}/${port.protocol}` : ` on port ${port.port}/${port.protocol}`}`;
  return `${side}: blocked, ${v.selecting.length > 1 ? `NetworkPolicies ${names} select it; none allows` : `NetworkPolicy ${names} selects it and doesn't allow`} traffic ${what}`;
}
