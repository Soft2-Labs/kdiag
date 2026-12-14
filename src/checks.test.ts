import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { V1Service } from '@kubernetes/client-node';
import { builtinChecks, interpret, parseChecks, pickOthers, runChecks } from './checks.ts';

const svc = (namespace: string, name: string, ports: [number, string?][] = [[80]], spec: V1Service['spec'] = {}): V1Service => ({
  metadata: { namespace, name },
  spec: { ports: ports.map(([port, protocol]) => ({ port, protocol })), ...spec },
});

test('builtinChecks: one TCP check per Service port, then cluster and internet', () => {
  const local = [svc('prod', 'web', [[80], [443]]), svc('prod', 'db', [[5432]]), svc('prod', 'dns', [[53, 'UDP']]), svc('prod', 'ext', [], { type: 'ExternalName', externalName: 'api.example.org' })];
  const checks = builtinChecks('prod', local, [svc('monitoring', 'prometheus', [[9090]])]);
  const ns = checks.filter((c) => c.group === 'namespace');
  assert.deepEqual(ns.map((c) => [c.name, c.run]), [
    ['db:5432', 'kdiag-check tcp db 5432'],
    ['dns', 'kdiag-check dns dns'],
    ['ext → api.example.org', 'kdiag-check dns ext'],
    ['web:80', 'kdiag-check tcp web 80'],
    ['web:443', 'kdiag-check tcp web 443'],
  ]);
  const cluster = checks.filter((c) => c.group === 'cluster').map((c) => c.run);
  assert.ok(cluster.includes('kdiag-check resolver'));
  assert.ok(cluster.includes('kdiag-check http -k https://kubernetes.default.svc/version'));
  assert.ok(cluster.includes('kdiag-check tcp prometheus.monitoring.svc 9090'));
  assert.deepEqual(checks.filter((c) => c.group === 'internet').map((c) => c.name), ['DNS example.com', 'ping 1.1.1.1', 'TCP 1.1.1.1:443', 'HTTPS example.com']);
  assert.equal(new Set(checks.map((c) => c.id)).size, checks.length);
});

test('pickOthers: one Service per other namespace, applications before the system', () => {
  const picked = pickOthers(
    [svc('prod', 'self'), svc('kube-system', 'kube-dns', [[53]]), svc('default', 'kubernetes', [[443]]), svc('shop', 'cart'), svc('shop', 'api'), svc('mon', 'grafana'), svc('udp', 'x', [[1, 'UDP']])],
    'prod',
  );
  assert.deepEqual(picked.map((s) => `${s.metadata!.namespace}/${s.metadata!.name}`), ['mon/grafana', 'shop/api', 'kube-system/kube-dns']);
});

test('interpret maps exit codes to states and keeps the last line', () => {
  assert.deepEqual(interpret(0, '10.0.0.1:80 open 3ms\n'), { state: 'ok', detail: '10.0.0.1:80 open 3ms' });
  assert.deepEqual(interpret(1, 'x\n10.0.0.1:80 connection refused\n'), { state: 'fail', detail: '10.0.0.1:80 connection refused' });
  assert.deepEqual(interpret(2, "ping isn't permitted here"), { state: 'unknown', detail: "ping isn't permitted here" });
  assert.deepEqual(interpret(1, ''), { state: 'fail', detail: 'exit 1' });
  assert.match(interpret(127, 'sh: kdiag-check: not found').detail, /must be a kdiag image/);
});

test('parseChecks reads your own checks and validates them', () => {
  const [c] = parseChecks('- name: payments\n  run: kdiag-check http https://payments/health');
  assert.deepEqual(c, { id: 'custom:payments', group: 'custom', name: 'payments', run: 'kdiag-check http https://payments/health' });
  assert.equal(parseChecks('- name: a\n  run: b\n  group: internet')[0]!.group, 'internet');
  assert.throws(() => parseChecks('- name: a'), /"name" and "run"/);
  assert.throws(() => parseChecks('- name: a\n  run: b\n  group: moon'), /group must be one of/);
  assert.throws(() => parseChecks('name: a'), /list/);
});

test('runChecks reports running, then each result, and times out slow checks', async () => {
  const checks = [{ id: 'a', group: 'custom' as const, name: 'a', run: 'ok' }, { id: 'b', group: 'custom' as const, name: 'b', run: 'hang' }];
  const seen: string[] = [];
  await runChecks(
    checks,
    (command, output, signal) =>
      command === 'ok'
        ? (output('fine\n'), Promise.resolve(0))
        : new Promise((resolve) => signal.addEventListener('abort', () => resolve(130))),
    (id, r) => seen.push(`${id}:${r.state}:${r.detail}`),
    { timeoutMs: 50 },
  );
  assert.deepEqual(seen.sort(), ['a:ok:fine', 'a:running:', 'b:fail:no result in 0.05s', 'b:running:']);
});
