// Write the Krew plugin manifest for a release, for the Soft2-Labs/krew-index custom index:
//   node scripts/krew.ts <tag> <dir>     e.g. node scripts/krew.ts v1.2.3 build/bin > plugins/kdiag.yaml
// <dir> holds the release's .sha256 files (see compile.ts); every archive found there becomes a platform.
import { existsSync, readFileSync } from 'node:fs';

const [tag, dir] = process.argv.slice(2);
if (!/^v\d/.test(tag ?? '') || !dir) throw new Error('usage: node scripts/krew.ts <tag> <dir>');
const version = tag.slice(1);

const PLATFORMS: Record<string, { os: string; arch: string }> = {
  'linux-x64': { os: 'linux', arch: 'amd64' },
  'linux-arm64': { os: 'linux', arch: 'arm64' },
  'darwin-x64': { os: 'darwin', arch: 'amd64' },
  'darwin-arm64': { os: 'darwin', arch: 'arm64' },
  'windows-x64': { os: 'windows', arch: 'amd64' },
};

const platforms = Object.entries(PLATFORMS).flatMap(([target, { os, arch }]) => {
  const name = `kdiag-${version}-${target}`;
  const archive = `${name}.${os === 'windows' ? 'zip' : 'tar.gz'}`;
  const sumFile = `${dir}/${archive}.sha256`;
  if (!existsSync(sumFile)) return [];
  const sha256 = readFileSync(sumFile, 'utf8').split(/\s/)[0];
  const exe = os === 'windows' ? 'kdiag.exe' : 'kdiag';
  return [
    `  - selector:
      matchLabels:
        os: ${os}
        arch: ${arch}
    uri: https://github.com/Soft2-Labs/kdiag/releases/download/${tag}/${archive}
    sha256: ${sha256}
    files:
    - from: ${name}/${exe}
      to: .
    - from: ${name}/LICENSE
      to: .
    bin: ${exe}`,
  ];
});
if (!platforms.length) throw new Error(`no kdiag-${version}-*.sha256 files in ${dir}`);

console.log(`apiVersion: krew.googlecontainertools.github.com/v1alpha2
kind: Plugin
metadata:
  name: kdiag
spec:
  version: ${tag}
  homepage: https://kdiag.soft2.ai
  shortDescription: Network diagnostics from inside a pod
  description: |
    kdiag adds an ephemeral container with network tools to a pod (or starts
    a temporary pod) and checks what the pod can reach: the Services of its
    namespace, the cluster's DNS and API, Services in other namespaces, and
    the internet (DNS, ping, TCP, HTTPS). Then run curl, dig, nc, ping or
    wget from the pod's own network, in the same screen.
  platforms:
${platforms.join('\n')}`);
