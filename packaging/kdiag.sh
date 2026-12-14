#!/bin/sh
# Runs kdiag with the Node.js runtime shipped in the package, so no system Node.js is needed.
exec /usr/lib/kdiag/node /usr/lib/kdiag/kdiag.mjs "$@"
