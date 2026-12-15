import { test } from 'node:test';
import assert from 'node:assert/strict';
import { type Report, formatText } from './once.ts';

test('formatText: checks by group, why each fails, then NOK with the counts', () => {
  const r: Report = {
    context: 'prod',
    namespace: 'shop',
    from: { kind: 'ephemeral', pod: 'web-1' },
    ok: false,
    summary: { ok: 1, fail: 1, unknown: 1 },
    checks: [
      { group: 'internet', name: 'ping 1.1.1.1', run: 'kdiag-check ping 1.1.1.1', state: 'unknown', detail: "ping isn't permitted here" },
      { group: 'namespace', name: 'db:5432', run: 'kdiag-check tcp db 5432', state: 'fail', detail: '10.0.0.3:5432 refused: no pod behind the Service', why: ['no pod matches Service db\'s selector app=pg'] },
      { group: 'namespace', name: 'web:80', run: 'kdiag-check tcp web 80', state: 'ok', detail: '10.0.0.2:80 open 3ms' },
    ],
  };
  assert.equal(
    formatText(r, false),
    [
      'kdiag from pod shop/web-1 · ctx prod',
      'inside the namespace',
      ' ✖ db:5432       10.0.0.3:5432 refused: no pod behind the Service',
      "     ↳ no pod matches Service db's selector app=pg",
      ' ✔ web:80        10.0.0.2:80 open 3ms',
      'internet',
      " ⚠ ping 1.1.1.1  ping isn't permitted here",
      '',
      'NOK  1 ok · 1 failing · 1 unknown',
    ].join('\n'),
  );
  assert.match(formatText({ ...r, ok: true, summary: { ok: 3, fail: 0, unknown: 0 } }, false), /\nOK  3 ok$/);
});
