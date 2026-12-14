// Build settings shared by bundle.ts (the .deb/.rpm bundle) and compile.ts (standalone executables).
import { dirname, join } from 'node:path';

const pkg = await Bun.file('package.json').json();
export const version: string = pkg.version;


export const define = { 'process.env.NODE_ENV': '"production"', KDIAG_VERSION: JSON.stringify(version) };

// Ink loads its React devtools integration only in development; leave that package out.
export const noDevtools: Bun.BunPlugin = {
  name: 'no-react-devtools',
  setup(build) {
    build.onResolve({ filter: /^react-devtools-core$/ }, () => ({ path: 'react-devtools-core', namespace: 'stub' }));
    build.onLoad({ filter: /.*/, namespace: 'stub' }, () => ({ contents: 'export default {};', loader: 'js' }));
  },
};

// Bun replaces the undici package with its own partial version, whose Agent ignores TLS options:
// the kubeconfig's CA and client certificate would be dropped. Bun resolves "undici" as a built-in
// before any plugin sees it, so point the Kubernetes client's imports at the real package instead.
// (Bun's plugin filters don't support character classes like [\\/]; `.` matches either separator.)
// require.resolve('undici') would return Bun's built-in; find the package's own entry file.
const undiciPkg = require.resolve('undici/package.json');
const UNDICI = join(dirname(undiciPkg), (await Bun.file(undiciPkg).json()).main);
export const undiciRewrites = { count: 0 };
export const realUndici: Bun.BunPlugin = {
  name: 'real-undici',
  setup(build) {
    build.onLoad({ filter: /@kubernetes.client-node.dist.*\.js$/ }, async ({ path }) => ({
      contents: (await Bun.file(path).text()).replace(/from (['"])undici\1/g, () => {
        undiciRewrites.count++;
        return `from ${JSON.stringify(UNDICI)}`;
      }),
      loader: 'js',
    }));
  },
};

export function failOn(result: Bun.BuildOutput) {
  if (result.success) return;
  for (const log of result.logs) console.error(log);
  process.exit(1);
}
