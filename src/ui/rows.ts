import { type Check, type Group, type Result, GROUP_TITLES } from '../checks.ts';

const GROUPS: Group[] = ['namespace', 'cluster', 'internet', 'custom'];

export type CheckRow = { kind: 'group'; title: string; first: boolean } | { kind: 'check'; check: Check; result: Result; index: number };

/** The checks panel's rows: a heading per group, then its checks. */
export function checkRows(checks: Check[], results: Record<string, Result>): CheckRow[] {
  const rows: CheckRow[] = [];
  if (!checks.length) return rows;
  for (const group of GROUPS) {
    const inGroup = checks.map((check, index) => ({ check, index })).filter(({ check }) => check.group === group);
    if (!inGroup.length && group !== 'namespace') continue;
    rows.push({ kind: 'group', title: GROUP_TITLES[group], first: rows.length === 0 });
    if (!inGroup.length) rows.push({ kind: 'check', check: { id: '-', group, name: 'no Services', run: '' }, result: { state: 'waiting', detail: 'nothing to check in this namespace' }, index: -1 });
    for (const { check, index } of inGroup) rows.push({ kind: 'check', check, result: results[check.id] ?? { state: 'waiting', detail: '' }, index });
  }
  return rows;
}
