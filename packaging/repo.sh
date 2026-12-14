#!/usr/bin/env bash
# Build signed apt and rpm repositories from build/packages/ into build/site/ (served by GitHub Pages).
# Needs gpg with the signing key imported, apt-ftparchive (apt-utils) and createrepo_c.
# GPG_PASSPHRASE: the signing key's passphrase. REPO_URL: where the site is served.
set -euo pipefail
cd "$(dirname "$0")/.."

url=${REPO_URL:-https://kdiag.soft2.ai}
site=build/site
rm -rf "$site" && mkdir -p "$site/deb" "$site/rpm"
sign() { gpg --batch --yes --pinentry-mode loopback --passphrase "${GPG_PASSPHRASE:-}" "$@"; }

# Public key that users import to trust the repositories.
gpg --armor --export > "$site/gpg.key"

# apt: a flat repository ("deb <url>/deb ./") with a signed Release file.
cp build/packages/*.deb "$site/deb/"
(
  cd "$site/deb"
  apt-ftparchive packages . > Packages
  gzip -9k Packages
  apt-ftparchive -o APT::FTPArchive::Release::Origin=kdiag -o APT::FTPArchive::Release::Label=kdiag release . > Release
)
sign --clearsign --output "$site/deb/InRelease" "$site/deb/Release"
sign --armor --detach-sign --output "$site/deb/Release.gpg" "$site/deb/Release"

# rpm: signed packages (build.sh) plus signed repository metadata.
cp build/packages/*.rpm "$site/rpm/"
createrepo_c --quiet "$site/rpm"
sign --armor --detach-sign --output "$site/rpm/repodata/repomd.xml.asc" "$site/rpm/repodata/repomd.xml"
cat > "$site/kdiag.repo" <<EOF
[kdiag]
name=kdiag
baseurl=$url/rpm
enabled=1
gpgcheck=1
repo_gpgcheck=1
gpgkey=$url/gpg.key
EOF

echo '<!doctype html><meta charset="utf-8"><title>kdiag packages</title><p>Package repositories for <a href="https://github.com/Soft2-Labs/kdiag">kdiag</a>. See the README for how to install.</p>' > "$site/index.html"
find "$site" -type f | sort
