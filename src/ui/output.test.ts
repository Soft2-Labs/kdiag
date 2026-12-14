import { test } from 'node:test';
import assert from 'node:assert/strict';
import { OutputBuffer } from './output.ts';
import { checkRows } from './rows.ts';

test('output chunks become lines, holding a partial line until it ends', () => {
  const out = new OutputBuffer();
  out.chunk('PING 1.1.1.1\n64 bytes', 'out');
  assert.deepEqual(out.lines.map((l) => l.text), ['PING 1.1.1.1']);
  out.chunk(' from 1.1.1.1\r\npartial', 'out');
  out.chunk('oops\n', 'err');
  out.flush();
  assert.deepEqual(out.lines.map((l) => [l.text, l.kind]), [['PING 1.1.1.1', 'out'], ['64 bytes from 1.1.1.1', 'out'], ['oops', 'err'], ['partial', 'out']]);
});

test('checkRows: no rows before the checks are known', () => {
  assert.deepEqual(checkRows([], {}), []);
});

test('checkRows groups checks under headings, and says when a namespace has no Services', () => {
  const rows = checkRows([{ id: 'internet:x', group: 'internet', name: 'x', run: 'r' }], {});
  assert.deepEqual(rows.map((r) => (r.kind === 'group' ? r.title : r.check.name)), ['inside the namespace', 'no Services', 'internet', 'x']);
});

test('terminal output: escape sequences dropped, carriage returns overwrite', () => {
  const out = new OutputBuffer();
  out.chunk('\x1b[1;32mok\x1b[0m\r\n 10%\r 55%\r100%\r\n^C\r\n', 'out');
  assert.deepEqual(out.lines.map((l) => l.text), ['ok', '100%', '^C']);
});
