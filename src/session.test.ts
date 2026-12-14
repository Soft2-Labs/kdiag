import { test } from 'node:test';
import assert from 'node:assert/strict';
import { RESTRICTED, ephemeralContainer, exitCode, standalonePod, uniqueName, violatesPodSecurity } from './session.ts';

test('the ephemeral container idles and only asks for restricted settings when needed', () => {
  const c = ephemeralContainer('kdiag-x', 'img:1', false);
  assert.deepEqual(c.command, ['kdiag-idle']);
  assert.equal(c.securityContext, undefined);
  assert.deepEqual(ephemeralContainer('kdiag-x', 'img:1', true).securityContext, RESTRICTED);
});

test('the standalone pod cleans up after itself and has no API token', () => {
  const pod = standalonePod('kdiag-x', 'prod', 'img:1', false);
  assert.equal(pod.spec!.restartPolicy, 'Never');
  assert.ok(pod.spec!.activeDeadlineSeconds! > 0);
  assert.equal(pod.spec!.automountServiceAccountToken, false);
  assert.equal(pod.metadata!.labels!['app.kubernetes.io/managed-by'], 'kdiag');
  assert.deepEqual(standalonePod('kdiag-x', 'prod', 'img:1', true).spec!.containers[0]!.securityContext, RESTRICTED);
});

test('exitCode reads the exec status', () => {
  assert.equal(exitCode({ status: 'Success' }), 0);
  assert.equal(exitCode({ status: 'Failure', details: { causes: [{ reason: 'ExitCode', message: '7' }] } }), 7);
  assert.equal(exitCode({ status: 'Failure', message: 'container not found' }), -1);
});

test('Pod Security rejections are recognised', () => {
  const err = Object.assign(new Error('x'), { code: 403, body: JSON.stringify({ message: 'pods "kdiag-x" is forbidden: violates PodSecurity "restricted:latest": allowPrivilegeEscalation != false' }) });
  assert.ok(violatesPodSecurity(err));
  assert.ok(!violatesPodSecurity(Object.assign(new Error('x'), { code: 403, body: '{"message":"forbidden"}' })));
});

test('names are unique and valid', () => {
  assert.match(uniqueName(), /^kdiag-[a-z0-9]{1,5}$/);
  assert.notEqual(uniqueName(), uniqueName());
});
