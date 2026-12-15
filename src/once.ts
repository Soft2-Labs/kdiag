import type { Kube } from 'k2ools-commons';
import { type Group, type Result, GROUP_TITLES } from './checks.ts';
import { Diagnosis, type Options } from './diagnosis.ts';
import type { Mode } from './session.ts';

export type Output = 'text' | 'json';

/** Everything --once prints, as JSON with -o json. */
export interface Report {
  context: string;
  namespace: string;
  /** Where the checks ran from: the pod (ephemeral container) or the standalone pod. */
  from: { kind: Mode['kind']; pod: string };
  /** No check fails; unknown ones don't count. */
  ok: boolean;
  summary: { ok: number; fail: number; unknown: number };
  checks: { group: Group; name: string; run: string; state: Result['state']; detail: string; why?: string[] }[];
}

const GROUPS: Group[] = ['namespace', 'cluster', 'internet', 'reverse', 'custom'];
const ICONS: Record<string, [string, number]> = { ok: ['✔', 32], fail: ['✖', 31], unknown: ['⚠', 33] };

export function report(kube: Kube, d: Diagnosis, results: Record<string, Result>): Report {
  const checks = d.checks.map((c) => ({ group: c.group, name: c.name, run: c.run, ...(results[c.id] ?? { state: 'unknown' as const, detail: 'not run' }) }));
  const count = (state: Result['state']) => checks.filter((c) => c.state === state).length;
  const summary = { ok: count('ok'), fail: count('fail'), unknown: count('unknown') };
  return { context: kube.context, namespace: d.session.namespace, from: { kind: d.session.kind, pod: d.session.pod }, ok: !summary.fail, summary, checks };
}

/** The report as lines for a terminal or a CI log: checks by group, why each fails, then OK or NOK. */
export function formatText(r: Report, color: boolean): string {
  const paint = (code: number, text: string) => (color ? `\x1b[${code}m${text}\x1b[0m` : text);
  const width = Math.min(34, Math.max(8, ...r.checks.map((c) => c.name.length)) + 2);
  const from = r.from.kind === 'ephemeral' ? `pod ${r.namespace}/${r.from.pod}` : `a temporary pod in ${r.namespace}`;
  const lines = [paint(1, `kdiag from ${from} · ctx ${r.context}`)];
  for (const group of GROUPS) {
    const checks = r.checks.filter((c) => c.group === group);
    if (!checks.length) continue;
    lines.push(paint(36, GROUP_TITLES[group]));
    for (const c of checks) {
      const [icon, code] = ICONS[c.state] ?? ['·', 2];
      lines.push(` ${paint(code, icon)} ${c.name.padEnd(width)}${c.state === 'ok' ? paint(2, c.detail) : c.detail}`);
      for (const why of c.why ?? []) lines.push(`     ↳ ${why}`);
    }
  }
  const counts = [`${r.summary.ok} ok`, r.summary.fail && `${r.summary.fail} failing`, r.summary.unknown && `${r.summary.unknown} unknown`].filter(Boolean).join(' · ');
  lines.push('', `${r.ok ? paint(32, 'OK') : paint(31, 'NOK')}  ${counts}`);
  return lines.join('\n');
}

/** Run the checks once without the screen, print the report, and return the exit code: 0 OK, 1 NOK. */
export async function runOnce(kube: Kube, mode: Mode, opts: Omit<Options, 'progress'>, output: Output): Promise<number> {
  // Progress on stderr, on one line, only for a person watching.
  const status = (text: string) => process.stderr.isTTY && process.stderr.write(`\r\x1b[2K${text.slice(0, (process.stderr.columns || 80) - 1)}`);
  const d = await Diagnosis.start(kube, mode, { ...opts, progress: (text) => status(`kdiag: ${text}`) });
  const results: Record<string, Result> = {};
  try {
    let done = 0;
    await d.run((id, result) => {
      results[id] = result;
      if (result.state !== 'waiting' && result.state !== 'running') status(`kdiag: checking… ${++done}/${d.checks.length}`);
    });
  } finally {
    status('kdiag: cleaning up…');
    await d.stop();
    status('');
  }
  const r = report(kube, d, results);
  const color = output === 'text' && !!process.stdout.isTTY && !process.env.NO_COLOR;
  console.log(output === 'json' ? JSON.stringify(r, null, 2) : formatText(r, color));
  return r.ok ? 0 : 1;
}
