import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { V1Pod } from '@kubernetes/client-node';
import { notReadyReason } from './explain.ts';

test('notReadyReason: the first container that explains it, else the pod condition', () => {
  const pod = (status: V1Pod['status']): V1Pod => ({ metadata: { name: 'p' }, status });
  assert.equal(
    notReadyReason(pod({ containerStatuses: [{ name: 'app', image: 'x', imageID: '', ready: false, restartCount: 0, state: { waiting: { reason: 'ImagePullBackOff' } } }] })),
    'container app is waiting: ImagePullBackOff',
  );
  assert.equal(
    notReadyReason(pod({ containerStatuses: [{ name: 'app', image: 'x', imageID: '', ready: false, restartCount: 2, state: { running: {} } }] })),
    "container app runs but isn't ready: its readiness probe fails (2 restarts)",
  );
  assert.equal(notReadyReason(pod({ phase: 'Pending', conditions: [{ type: 'PodScheduled', status: 'False', message: '0/3 nodes are available' }] })), 'PodScheduled: 0/3 nodes are available');
});
