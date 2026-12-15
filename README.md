# kdiag

[![npm version](https://img.shields.io/npm/v/@soft2labs/kdiag)](https://www.npmjs.com/package/@soft2labs/kdiag)
[![CI](https://github.com/Soft2-Labs/kdiag/actions/workflows/ci.yml/badge.svg)](https://github.com/Soft2-Labs/kdiag/actions/workflows/ci.yml)
[![License: Apache 2.0](https://img.shields.io/badge/license-Apache%202.0-blue)](LICENSE)

**Network diagnostics from inside a Kubernetes pod.** Point kdiag at a pod and it shows what that pod
can reach: the Services of its namespace, the cluster's DNS and API, Services in other namespaces, and
the internet. It also gives you a command line in the pod's own network, with curl, dig, nc, ping and
wget at hand.

![kdiag checking a pod's connectivity, then running wget, nc, dig and ping from inside it](docs/kdiag-demo.gif)

kdiag is part of [k2ools](https://soft2.ai), the Soft2Labs Kubernetes tools, with
[unklog](https://github.com/Soft2-Labs/unklog).

```
╭────────────────────────────────────────────────────────────────────────────────────────╮
│  kdiag  › kdiag-demo/client · ephemeral container kdiag-mtvhs · ctx unklog-test        │
╰────────────────────────────────────────────────────────────────────────────────────────╯
┌────────────────────────────────────────────────────────────────────────────────────────┐
│ inside the namespace  9 ok · 2 failing                                                 │
│  ✖ cache                    redis.internal.invalid: no address for the name            │
│  ✖ db:5432                  10.108.173.18:5432 refused: no endpoint or listener        │
│  ✔ web:80                   10.109.4.188:80 open 10ms                                  │
│ outside the namespace                                                                  │
│  ✔ cluster DNS server       10.96.0.10 answers 20ms                                    │
│  ✔ DNS kubernetes.default   10.96.0.1 20ms                                             │
│  ✔ Kubernetes API           HTTP 200 40ms                                              │
│  ✔ kube-system/kube-dns:53  10.96.0.10:53 open <10ms                                   │
│ internet                                                                               │
│  ✔ DNS example.com          172.66.147.243 104.20.23.154 20ms                          │
│  ✔ ping 1.1.1.1             reply in 2.91ms                                            │
│  ✔ TCP 1.1.1.1:443          1.1.1.1:443 open 10ms                                      │
│  ✔ HTTPS example.com        HTTP 200 70ms                                              │
└────────────────────────────────────────────────────────────────────────────────────────┘
┌────────────────────────────────────────────────────────────────────────────────────────┐
│ kdiag uses ghcr.io/soft2-labs/kdiag:0.1.0                                              │
│ adding ephemeral container kdiag-mtvhs to pod client                                   │
│ starting the diagnostics container (ContainerCreating)                                 │
│ ready: ephemeral container kdiag-mtvhs in pod client                                   │
│ type a command (curl, dig, nc, ping, wget, …) and press enter; ctrl+c stops it         │
│ $ wget -qO- http://web                                                                 │
│ ok                                                                                     │
│ $ nc -zv db 5432                                                                       │
│ nc: connect to db (10.108.173.18) port 5432 (tcp) failed: Connection refused           │
│ exit 1                                                                                 │
│ client/kdiag-mtvhs $                                                                   │
└────────────────────────────────────────────────────────────────────────────────────────┘
 enter run  ↑ ↓ history  pgup pgdn scroll  tab checks  ctrl+r check again  ctrl+c quit
```

## Install

With [Krew](https://krew.sigs.k8s.io):

```sh
kubectl krew index add soft2 https://github.com/Soft2-Labs/krew-index.git
kubectl krew install soft2/kdiag
kubectl kdiag <pod>
```

With npm (Node.js 22 or later):

```sh
npm install -g @soft2labs/kdiag
```

On Debian and Ubuntu:

```sh
sudo install -d /etc/apt/keyrings
curl -fsSL https://kdiag.soft2.ai/gpg.key | sudo gpg --dearmor -o /etc/apt/keyrings/kdiag.gpg
echo "deb [signed-by=/etc/apt/keyrings/kdiag.gpg] https://kdiag.soft2.ai/deb ./" | sudo tee /etc/apt/sources.list.d/kdiag.list
sudo apt update && sudo apt install kdiag
```

On Fedora, RHEL and openSUSE:

```sh
sudo curl -fsSLo /etc/yum.repos.d/kdiag.repo https://kdiag.soft2.ai/kdiag.repo
sudo dnf install kdiag
```

Or download a standalone executable for Linux, macOS or Windows from the
[latest release](https://github.com/Soft2-Labs/kdiag/releases/latest), unpack it and put `kdiag` on your `PATH`.

## Use

```sh
kdiag api                  # from the pod whose name contains "api", in any namespace
kdiag -n prod deploy/web   # from a pod of deployment web
kdiag -n prod              # from a temporary pod in namespace prod
kdiag --once -n prod web   # print the checks and exit: 0 if none fails, 1 if one does
```

| | |
| --- | --- |
| `kdiag <query>` | adds an **ephemeral container** with the tools to the pod. It shares the pod's network, so the checks see exactly what the pod sees, through its NetworkPolicies. When kdiag quits, the container exits; Kubernetes keeps its entry in the pod until the pod is replaced, as with `kubectl debug`. |
| `kdiag -n <ns>` | starts a **standalone pod** in the namespace, deleted when kdiag quits. It has no service account token and an 8-hour deadline in case kdiag never gets to delete it. |

`<query>` is part of a pod name, or `deploy/<name>` or `sts/<name>`. Without `-n` every namespace is
searched, and several matches open a picker. kdiag uses your kubeconfig like kubectl
(`--context`, `--kubeconfig`, `$KUBECONFIG`).

In namespaces that enforce the *restricted* Pod Security Standard, kdiag retries with the settings it
requires. Everything works except ping, which needs the `NET_RAW` capability.

### The checks

| Group | Checks |
| --- | --- |
| inside the namespace | TCP to every port of every Service (DNS included); DNS for ExternalName Services |
| outside the namespace | the pod's DNS server, `kubernetes.default`, the Kubernetes API, and one Service in each of up to three other namespaces |
| internet | DNS for example.com, ping 1.1.1.1, TCP to 1.1.1.1:443 (without DNS), HTTPS to example.com |
| into this pod, from another pod | TCP to each port the pod's containers declare and each port a Service of the namespace sends to it, at the pod's address, from a temporary pod in the namespace (pod mode only; `--no-reverse` leaves them out) |

The temporary pod for the checks into the pod starts next to the ephemeral container and is deleted
when kdiag quits. If it can't start, for example without the permission to create pods, those checks
show as unknown.

Each check says why it fails, for example *refused: no endpoint or listener* or *DNS server failed
(SERVFAIL)*. When a connection gets no answer, kdiag reads the NetworkPolicies on both ends: the ones
that select the pod for egress, and the ones that select the receiving pod for ingress. It says which
policies block the connection, or that they allow it and something else drops it:

```
 ✖ api:80                   10.104.7.31:80 no answer in 3s: blocked by NetworkPolicy api-from-web
     ↳ ingress to pod api-6d4f9c7b8-k2x7q: NetworkPolicy api-from-web selects it and doesn't let pod client in on port 8080/TCP
```

Failed DNS lookups are checked the same way, against the cluster's DNS Service (`kube-system/kube-dns`).

For a Service, kdiag reads its EndpointSlices, to tell a Service with nothing behind it from one whose
pods don't listen:

```
 ✖ db:5432                  10.101.252.149:5432 refused: no pod behind the Service
     ↳ no pod matches Service db's selector app=postgres
 ✖ slow:80                  10.107.12.57:80 refused: no ready endpoint
     ↳ Service slow's only endpoint isn't ready: pod slow-7bf58bd5f6-2vr6g
     ↳ pod slow-7bf58bd5f6-2vr6g: container slow runs but isn't ready: its readiness probe fails
 ✖ admin:9090               10.103.219.38:9090 refused: nothing listens on port 9090 in the pods
     ↳ pod web-d6dd4f578-hx6dz is ready, but nothing listens on its port 9090/TCP
     ↳ its containers declare port 8080: is the Service's targetPort right?
```

Add your own in `~/.config/kdiag/checks/*.yaml`, or in a directory passed with `--checks`:

```yaml
- name: payments API
  run: kdiag-check http https://payments.internal/health
- name: database
  group: namespace          # namespace, cluster, internet or custom (the default)
  run: kdiag-check tcp postgres 5432
```

`run` is any shell command run in the container. Exit status 0 means it works, 2 means it can't tell, and
anything else means it fails. The last line of output is shown. The image's `kdiag-check` helper does the
work of the built-in checks:

```
kdiag-check dns <name>                 resolve a name, with the pod's DNS search domains
kdiag-check resolver                   the pod's DNS server answers
kdiag-check tcp <host> <port>          open a TCP connection
kdiag-check http [curl options] <url>  any HTTP answer counts; shows the status
kdiag-check ping <host>                ICMP echo
```

### In scripts and CI

`--once` runs the checks without the screen, prints them and exits; `-o json` prints them as JSON
(and implies `--once`). Progress goes to stderr, only when it is a terminal.

```sh
kdiag --once -n prod deploy/web
kdiag -o json -n prod deploy/web | jq '.checks[] | select(.state == "fail")'
```

```
kdiag from pod kdiag-demo/web-d6dd4f578-hx6dz · ctx kdiag-np
inside the namespace
 ✖ db:5432                  10.101.252.149:5432 refused: no pod behind the Service
     ↳ no pod matches Service db's selector app=postgres
 ✔ web:80                   10.100.156.141:80 open <10ms
…

NOK  11 ok · 1 failing
```

| Exit status | |
| --- | --- |
| 0 | OK: no check fails (checks that can't tell, such as ping without `NET_RAW`, don't count) |
| 1 | NOK: at least one check fails |
| 2 | kdiag couldn't run the checks: no such pod, several matches (there is no picker), no permission, … With `-o json` the error is also printed as `{"ok": false, "error": "…"}` |

The JSON has `context`, `namespace`, `from` (`kind` and `pod`), `ok`, `summary` (`ok`, `fail`,
`unknown` counts) and `checks`, each with `group`, `name`, `run`, `state` (`ok`, `fail` or `unknown`),
`detail` and, when it fails, `why`.

### Keys

| Key | |
| --- | --- |
| `enter` | run the command typed, with `sh -c` in a terminal, so output streams as it comes |
| `↑` `↓` | command history; in the checks panel, choose a check |
| `pgup` `pgdn` | scroll the output |
| `tab` | switch between the terminal and the checks panel; `enter` on a check puts its command in the terminal to edit |
| `ctrl+r` (`r` in the checks) | run the checks again |
| `ctrl+c` | stop the running command; quit when none runs |
| `ctrl+d`, `exit` | quit |

`ctrl+a` `ctrl+e` `ctrl+u` `ctrl+k` `ctrl+w` edit the line as in a shell, and `ctrl+l` or `clear` clears the output.

## The image

`ghcr.io/soft2-labs/kdiag:<version>`, built from [`image/`](image) for amd64 and arm64: Alpine with curl,
wget, dig, nslookup, host, nc, ping, traceroute, telnet, ss, ip, openssl, socat and jq. It runs as
`nobody`. kdiag uses the image of its own version; pass `--image` to use a mirror in clusters that can't
pull from ghcr.io.

## Permissions

| Mode | RBAC in the namespace |
| --- | --- |
| ephemeral container | `get` pods, `update` pods/ephemeralcontainers, `create` pods/exec; for the checks into the pod, also those of a standalone pod |
| standalone pod | `get`, `create`, `delete` pods, `create` pods/exec |

Listing Services (here and in other namespaces) is optional; checks that need what you can't list are left out.
To explain failures, kdiag also reads Services, EndpointSlices, NetworkPolicies, pods and namespaces; without
those permissions the explanations are left out.

## Try it

[`examples/network.yaml`](examples/network.yaml) creates namespaces with a working Service, a Service
without endpoints, one whose pod is never ready, one on a port nothing listens on, an API that a
NetworkPolicy closes to all but web, an ExternalName that doesn't resolve, a pod whose egress a NetworkPolicy drops, and
a namespace that enforces the restricted Pod Security Standard:

```sh
kubectl apply -f examples/network.yaml
kdiag -n kdiag-demo client
```

## Development

```sh
npm install
npm test
npm run build && node dist/cli.js -n kdiag-demo client
docker build -t kdiag:dev image && kdiag --image kdiag:dev …   # load kdiag:dev into your cluster first
```

kdiag shares its Kubernetes connection, pod lookup, picker and completion with unklog through
[k2ools-commons](https://github.com/Soft2-Labs/k2ools-commons). Commit messages follow
[Conventional Commits](https://www.conventionalcommits.org); releases are made by release-please.

## License

Apache-2.0
