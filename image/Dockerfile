# The diagnostics image kdiag runs as an ephemeral container or a temporary pod:
#   ghcr.io/soft2-labs/kdiag:<kdiag version>
# Network tools, plus kdiag-check (one connectivity check, one line of result) and kdiag-idle
# (keeps the container alive while kdiag is connected). Runs as nobody; ping works through its
# file capability where the pod allows it (not under the "restricted" Pod Security Standard).
FROM alpine:3.23

RUN apk add --no-cache \
      bind-tools \
      busybox-extras \
      ca-certificates \
      curl \
      iproute2 \
      iputils \
      jq \
      libcap \
      netcat-openbsd \
      openssl \
      socat \
      traceroute \
    && setcap cap_net_raw+ep "$(readlink -f /bin/ping)" \
    && apk del libcap

COPY --chmod=0755 kdiag-check kdiag-idle /usr/local/bin/

USER 65534:65534
WORKDIR /tmp
HEALTHCHECK NONE
CMD ["kdiag-idle"]
