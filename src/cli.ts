#!/usr/bin/env node
import { readFileSync } from 'node:fs';
import { parseArgs } from 'node:util';
import { type Where, completer, connect, connectionHelp, errorMessage, expandHome, findTargets, kubeconfigSource, spin } from 'k2ools-commons';
import { loadChecks } from './checks.ts';
import { type Output, runOnce } from './once.ts';
import type { Mode, Session } from './session.ts';

/** Set when bundled for the Linux packages and executables, which have no package.json. */
declare const KDIAG_VERSION: string | undefined;

const IMAGE = 'ghcr.io/soft2-labs/kdiag';

const USAGE = `kdiag: network diagnostics from inside a Kubernetes pod

Usage
  kdiag [flags] <query>      diagnose from a pod: adds an ephemeral container to it, so the
                             checks see exactly what the pod sees (its network and policies)
  kdiag [flags] -n <ns>      diagnose from a new standalone pod in the namespace, deleted on exit
  kdiag --once [-o json] …   run the checks, print the results and exit: for scripts and CI
  kdiag completion bash|zsh  print shell completion
  kdiag completion kubectl   add pod completion for kubectl kdiag

  <query> is part of a pod name, or deploy/<name> or sts/<name> (one of its pods is used).
  Without -n every namespace is searched. Several matches open a picker.

  kdiag checks DNS and TCP to the namespace's Services, the cluster's DNS, the Kubernetes API
  and Services in other namespaces, and DNS, ping, TCP and HTTPS to the internet. From a pod,
  it also checks from a temporary pod that the pod's ports can be reached. Then type
  commands (curl, dig, nslookup, nc, ping, wget, traceroute, …) to run in the container.

Examples
  kdiag api                   from the pod whose name contains "api", in any namespace
  kdiag -n prod deploy/web    from a pod of deployment web in namespace prod
  kdiag -n prod               from a temporary pod in namespace prod
  kdiag --once -n prod web    print the checks; exit 0 if none fails, 1 if one does, 2 on error
  kdiag -o json -n prod web   the same, as JSON

Flags
  -n, --namespace <ns>     namespace (default: all for a query; the context's, then default, without one)
      --context <name>     kubeconfig context to use
      --kubeconfig <path>  kubeconfig file (default: $KUBECONFIG, then ~/.kube/config)
      --image <image>      diagnostics image (default: ${IMAGE}:<kdiag version>)
      --checks <dir>       extra checks (*.yaml); can be repeated
      --no-reverse         don't check from a temporary pod that the pod's ports can be reached
      --once               run the checks once without the screen, print them and exit
  -o, --output text|json   how --once prints the checks (implies --once; default text)
  -h, --help               show this help
  -v, --version            show the version

Your own checks also go in ~/.config/kdiag/checks/*.yaml:
  - name: payments API
    run: kdiag-check http https://payments.internal/health`;

const { completeWithin, completion } = completer({
  name: 'kdiag',
  flags: ['--namespace', '--context', '--kubeconfig', '--image', '--checks', '--no-reverse', '--once', '--output', '--help', '--version'],
  kinds: ['deploy/', 'sts/'],
});

function version(): string {
  if (typeof KDIAG_VERSION === 'string') return KDIAG_VERSION;
  return JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')).version;
}

/** Connection details, filled in as they become known, for error messages. */
const where: Where = {};
/** Set with --once: errors exit 2, and with JSON output are printed as JSON too. */
let once: Output | undefined;
/** Stopped on the way out, however kdiag exits. */
const sessions = new Set<Session>();
const stopAll = () => Promise.all([...sessions].map((s) => s.stop()));

async function main() {
  const [command, ...words] = process.argv.slice(2);
  if (command === '__complete') return process.stdout.write(await completeWithin(words));
  if (command === 'completion') return console.log(completion(words[0]));

  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: {
      namespace: { type: 'string', short: 'n' },
      context: { type: 'string' },
      kubeconfig: { type: 'string' },
      image: { type: 'string' },
      checks: { type: 'string', multiple: true, default: [] },
      'no-reverse': { type: 'boolean' },
      once: { type: 'boolean' },
      output: { type: 'string', short: 'o' },
      help: { type: 'boolean', short: 'h' },
      version: { type: 'boolean', short: 'v' },
    },
  });
  if (values.version) return console.log(version());
  if (values.help || positionals.length > 1) return console.log(USAGE);
  if (values.once || values.output) once = values.output === 'json' ? 'json' : 'text';
  if (values.output !== undefined && values.output !== 'text' && values.output !== 'json') throw new Error(`--output must be text or json, not "${values.output}"`);

  const query = positionals[0];
  const image = values.image ?? `${IMAGE}:${version()}`;
  const custom = loadChecks(values.checks);
  const kubeconfig = values.kubeconfig && expandHome(values.kubeconfig);
  Object.assign(where, { source: kubeconfigSource(kubeconfig), context: values.context });
  const kube = connect({ kubeconfig, context: values.context });
  Object.assign(where, { context: kube.context, server: kube.server });
  const namespace = values.namespace ?? kube.defaultNamespace ?? 'default';

  let targets: Awaited<ReturnType<typeof findTargets>> = [];
  if (query) {
    targets = await spin(`connecting to ${kube.context}`, findTargets(kube, query, values.namespace));
    if (targets.length === 0) {
      const scope = values.namespace ? `namespace "${values.namespace}"` : 'any namespace';
      throw new Error(`nothing matching "${query}" in ${scope} (context ${kube.context})`);
    }
  }

  const reverse = !values['no-reverse'];
  if (once) {
    if (targets.length > 1) {
      const names = targets.slice(0, 5).map((t) => `${t.namespace}/${t.name}`).join(', ');
      throw new Error(`"${query}" matches ${targets.length} pods or workloads (${names}${targets.length > 5 ? ', …' : ''}): be more specific${values.namespace ? '' : ', or pass -n'}`);
    }
    for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP'] as const) process.on(signal, () => void stopAll().finally(() => process.exit(2)));
    const mode: Mode = targets[0] ? { kind: 'ephemeral', target: targets[0] } : { kind: 'standalone', namespace };
    process.exit(await runOnce(kube, mode, { image, custom, reverse, onSession: (s) => void sessions.add(s) }, once));
  }

  for (const signal of ['SIGTERM', 'SIGHUP'] as const) process.on(signal, () => void stopAll().finally(() => process.exit(1)));
  process.env.NODE_ENV ??= 'production';
  const [{ createElement }, { render }, { App }] = await Promise.all([import('react'), import('ink'), import('./ui/App.tsx')]);
  const props = { kube, query, targets, namespace, image, custom, reverse, onSession: (s: Session) => void sessions.add(s) };
  const app = render(createElement(App, props), { alternateScreen: true, exitOnCtrlC: false });
  await app.waitUntilExit();
  if (sessions.size) {
    process.stderr.write('kdiag: cleaning up…');
    await stopAll();
    process.stderr.write('\r\x1b[2K');
  }
  process.exit(0);
}

main().catch(async (err) => {
  await stopAll();
  const message = connectionHelp(err, where, 'kdiag') ?? `kdiag: ${errorMessage(err)}`;
  if (once === 'json') console.log(JSON.stringify({ ok: false, error: errorMessage(err) }, null, 2));
  console.error(message);
  process.exit(once ? 2 : 1);
});
