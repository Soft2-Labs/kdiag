import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { Key } from 'ink';
import { type LineState, editLine, emptyLine, submitLine } from './line.ts';

const key = (k: Partial<Key> = {}) => k as Key;
const type = (s: LineState, text: string) => [...text].reduce((st, ch) => editLine(st, ch, key())!, s);

test('typing, moving the cursor and deleting', () => {
  let s = type(emptyLine(), 'curl db');
  s = editLine(s, '', key({ leftArrow: true }))!;
  s = editLine(s, '', key({ leftArrow: true }))!;
  s = type(s, 'http://');
  assert.equal(s.text, 'curl http://db');
  s = editLine(s, '', key({ delete: true }))!;
  assert.equal(s.text, 'curl http:/db');
  s = editLine(s, 'w', key({ ctrl: true }))!;
  assert.equal(s.text, 'curl db');
  assert.equal(editLine(s, 'u', key({ ctrl: true }))!.text, 'db');
  assert.equal(editLine(s, 'x', key({ ctrl: true })), undefined);
});

test('history: up goes back, down returns to the line being typed', () => {
  let s = emptyLine(['dig db', 'nc -zv db 5432']);
  s = type(s, 'pi');
  s = editLine(s, '', key({ upArrow: true }))!;
  assert.equal(s.text, 'nc -zv db 5432');
  s = editLine(s, '', key({ upArrow: true }))!;
  assert.equal(s.text, 'dig db');
  assert.equal(editLine(s, '', key({ upArrow: true }))!.text, 'dig db');
  s = editLine(editLine(s, '', key({ downArrow: true }))!, '', key({ downArrow: true }))!;
  assert.equal(s.text, 'pi');
});

test('submitLine records each command once and empties the line', () => {
  const s = submitLine(submitLine(type(emptyLine(), 'dig db')));
  assert.deepEqual(submitLine(type(s, 'dig db')).history, ['dig db']);
  assert.equal(submitLine(type(s, 'x')).text, '');
});
