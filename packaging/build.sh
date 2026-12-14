#!/usr/bin/env bash
# Build .deb and .rpm packages for amd64 and arm64 into build/packages/.
# Needs bun (bundles the code), curl and docker (runs nfpm).
# To sign the .rpm files: RPM_SIGNING_KEY=<armored private key file> NFPM_RPM_PASSPHRASE=<passphrase>.
set -euo pipefail
cd "$(dirname "$0")/.."

NODE_VERSION=24.24.0 # Node.js runtime shipped inside the packages
NFPM_IMAGE=goreleaser/nfpm:v2.49.0@sha256:9ea46a59c4d055ef7071b22f3520b53e8dad98e18043b2f881b53bd7ffec634e
VERSION=$(node -p 'require("./package.json").version')

# Mount the RPM signing key into the nfpm container, if one is given.
signing=(-e RPM_SIGNING_KEY=)
if [ -n "${RPM_SIGNING_KEY:-}" ]; then
  signing=(-v "$(realpath "$RPM_SIGNING_KEY"):/signing.asc:ro" -e RPM_SIGNING_KEY=/signing.asc -e NFPM_RPM_PASSPHRASE="${NFPM_RPM_PASSPHRASE:-}")
fi

rm -rf build && mkdir -p build/packages
bun scripts/bundle.ts
curl -fsSLo build/SHASUMS256.txt "https://nodejs.org/dist/v$NODE_VERSION/SHASUMS256.txt"

for arch in amd64 arm64; do
  node_arch=$([ "$arch" = amd64 ] && echo x64 || echo arm64)
  tarball="node-v$NODE_VERSION-linux-$node_arch.tar.xz"
  curl -fsSLo "build/$tarball" "https://nodejs.org/dist/v$NODE_VERSION/$tarball"
  (cd build && grep " $tarball\$" SHASUMS256.txt | sha256sum --check --quiet)
  rm -rf build/node && mkdir build/node
  tar -xJf "build/$tarball" -C build/node --strip-components=2 "node-v$NODE_VERSION-linux-$node_arch/bin/node"

  for packager in deb rpm; do
    docker run --rm --user "$(id -u):$(id -g)" -v "$PWD:/src" -w /src "${signing[@]}" \
      -e ARCH="$arch" -e VERSION="$VERSION" "$NFPM_IMAGE" package --config packaging/nfpm.yaml --packager "$packager" --target build/packages/
  done
done
ls -l build/packages
