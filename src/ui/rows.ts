import { type Check, type Group, type Result, GROUP_TITLES } from '../checks.ts';

const GROUPS: Group[] = ['namespace', 'cluster', 'internet', 'reverse', 'custom'];

export type CheckRow =
  | { kind: 'group'; title: string; first: boolean }
  | { kind: 'check'; check: Check; result: Result; index: number }
  | { kind: 'why'; text: string; index: number; /** A wrapped explanation's next row. */ more?: boolean };

/** The checks panel's rows: a heading per group, then its checks, each followed by why it fails. */
export function checkRows(checks: Check[], results: Record<string, Result>): CheckRow[] {
  const rows: CheckRow[] = [];
  if (!checks.length) return rows;
  for (const group of GROUPS) {
    const inGroup = checks.map((check, index) => ({ check, index })).filter(({ check }) => check.group === group);
    if (!inGroup.length && group !== 'namespace') continue;
    rows.push({ kind: 'group', title: GROUP_TITLES[group], first: rows.length === 0 });
    if (!inGroup.length) rows.push({ kind: 'check', check: { id: '-', group, name: 'no Services', run: '' }, result: { state: 'waiting', detail: 'nothing to check in this namespace' }, index: -1 });
    for (const { check, index } of inGroup) {
      const result = results[check.id] ?? { state: 'waiting', detail: '' };
      rows.push({ kind: 'check', check, result, index });
      for (const text of result.why ?? []) rows.push({ kind: 'why', text, index });
    }
  }
  return rows;
}
