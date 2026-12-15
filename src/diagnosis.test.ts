import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { V1Pod, V1Service } from '@kubernetes/client-node';
import { reverseChecks } from './diagnosis.ts';

test('reverseChecks: declared ports and the ports Services send to, at the pod address', () => {
  const pod: V1Pod = {
    metadata: { namespace: 'prod', name: 'api-1', labels: { app: 'api' } },
    spec: { containers: [{ name: 'api', ports: [{ name: 'http', containerPort: 8080 }, { containerPort: 53, protocol: 'UDP' }] }] },
    status: { podIP: '10.0.0.7' },
  };
  const svc = (name: string, selector: Record<string, string>, targetPort: number | string): V1Service => ({ metadata: { name }, spec: { selector, ports: [{ port: 80, targetPort }] } });
  const checks = reverseChecks(pod, [svc('api', { app: 'api' }, 'http'), svc('metrics', { app: 'api' }, 9090), svc('other', { app: 'web' }, 7000)]);
  assert.deepEqual(checks.map((c) => [c.name, c.run]), [
    ['port 8080 (http)', 'kdiag-check tcp 10.0.0.7 8080'],
    ['port 9090', 'kdiag-check tcp 10.0.0.7 9090'],
  ]);
  assert.deepEqual(checks[0]!.to, { pod: { namespace: 'prod', name: 'api-1' }, port: 8080 });
  assert.deepEqual(reverseChecks({ ...pod, status: {} }, []), []);
});
