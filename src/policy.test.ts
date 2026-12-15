import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { V1NetworkPolicy } from '@kubernetes/client-node';
import { type Peer, allowed, describeVerdict, inCidr, selects, verdict } from './policy.ts';

const pod = (namespace: string, name: string, labels: Record<string, string>, ip = '10.0.0.1'): Peer => ({
  label: `pod ${name}`,
  ip,
  pod: { namespace, labels, namespaceLabels: { 'kubernetes.io/metadata.name': namespace } },
});
const policy = (namespace: string, name: string, spec: V1NetworkPolicy['spec']): V1NetworkPolicy => ({ metadata: { namespace, name }, spec });

const web = pod('prod', 'web-1', { app: 'web' }, '10.0.0.2');
const db = pod('prod', 'db-0', { app: 'db' }, '10.0.0.3');
const port = { port: 5432, name: 'pg', protocol: 'TCP' };

test('selects: labels and expressions; no selector means every pod', () => {
  assert.ok(selects(undefined, {}));
  assert.ok(selects({}, { a: '1' }));
  assert.ok(selects({ matchLabels: { app: 'web' } }, { app: 'web', x: 'y' }));
  assert.ok(!selects({ matchLabels: { app: 'web' } }, { app: 'db' }));
  assert.ok(selects({ matchExpressions: [{ key: 'tier', operator: 'In', values: ['a', 'b'] }] }, { tier: 'b' }));
  assert.ok(!selects({ matchExpressions: [{ key: 'tier', operator: 'NotIn', values: ['b'] }] }, { tier: 'b' }));
  assert.ok(selects({ matchExpressions: [{ key: 'tier', operator: 'DoesNotExist' }] }, {}));
});

test('inCidr: IPv4 and IPv6', () => {
  assert.ok(inCidr('10.1.2.3', '10.0.0.0/8'));
  assert.ok(!inCidr('11.1.2.3', '10.0.0.0/8'));
  assert.ok(inCidr('1.1.1.1', '0.0.0.0/0'));
  assert.ok(inCidr('1.1.1.1', '1.1.1.1/32'));
  assert.ok(inCidr('fd00::5', 'fd00::/8'));
  assert.ok(!inCidr('1.1.1.1', '::/0'));
});

test('verdict: no policy selecting the pod lets everything through', () => {
  const v = verdict('egress', [policy('prod', 'only-db', { podSelector: { matchLabels: { app: 'db' } }, policyTypes: ['Egress'] })], web, db, port);
  assert.ok(allowed(v));
  assert.deepEqual(v.selecting, []);
});

test('verdict: a default deny blocks; a rule for the peer and port allows', () => {
  const deny = policy('prod', 'deny-all', { podSelector: {}, policyTypes: ['Ingress', 'Egress'] });
  const blocked = verdict('ingress', [deny], db, web, port);
  assert.ok(!allowed(blocked));
  assert.equal(describeVerdict(blocked, web, port), 'ingress to pod db-0: blocked, NetworkPolicy deny-all selects it and doesn\'t allow traffic from pod web-1 on port 5432/TCP');

  const fromWeb = policy('prod', 'db-from-web', {
    podSelector: { matchLabels: { app: 'db' } },
    ingress: [{ _from: [{ podSelector: { matchLabels: { app: 'web' } } }], ports: [{ port: 'pg' }] }],
  });
  const ok = verdict('ingress', [deny, fromWeb], db, web, port);
  assert.equal(ok.allowedBy, 'db-from-web');
  assert.equal(describeVerdict(ok, web, port), 'ingress to pod db-0: allowed by NetworkPolicy db-from-web');
  // Wrong port, or a pod of another namespace with the same labels: still blocked.
  assert.ok(!allowed(verdict('ingress', [deny, fromWeb], db, web, { port: 5433, protocol: 'TCP' })));
  assert.ok(!allowed(verdict('ingress', [deny, fromWeb], db, pod('dev', 'web-9', { app: 'web' }), port)));
});

test('verdict: egress rules with namespace selectors, port ranges and ipBlocks', () => {
  const egress = policy('prod', 'egress', {
    podSelector: { matchLabels: { app: 'web' } },
    policyTypes: ['Egress'],
    egress: [
      { to: [{ namespaceSelector: { matchLabels: { 'kubernetes.io/metadata.name': 'kube-system' } } }], ports: [{ port: 53, protocol: 'UDP' }] },
      { to: [{ ipBlock: { cidr: '0.0.0.0/0', except: ['10.0.0.0/8'] } }], ports: [{ port: 400, endPort: 500 }] },
    ],
  });
  const dns = pod('kube-system', 'coredns-1', { 'k8s-app': 'kube-dns' }, '10.0.9.9');
  assert.ok(allowed(verdict('egress', [egress], web, dns, { port: 53, protocol: 'UDP' })));
  assert.ok(!allowed(verdict('egress', [egress], web, dns, { port: 53, protocol: 'TCP' })));
  const internet: Peer = { label: '1.1.1.1', ip: '1.1.1.1' };
  assert.ok(allowed(verdict('egress', [egress], web, internet, { port: 443, protocol: 'TCP' })));
  assert.ok(!allowed(verdict('egress', [egress], web, internet, { port: 80, protocol: 'TCP' })));
  assert.ok(!allowed(verdict('egress', [egress], web, db, { port: 443, protocol: 'TCP' })), 'pod address in the except range');
});

test('verdict: a policy with egress rules but no policyTypes covers egress too', () => {
  const p = policy('prod', 'implicit', { podSelector: {}, egress: [] });
  assert.ok(!allowed(verdict('egress', [p], web, db, port)));
  assert.ok(!allowed(verdict('ingress', [p], db, web, port)));
});
