# Minimal SSH tunnel sidecar (autossh). No published ports; joins the sentinel network.
FROM alpine:3.20
RUN apk add --no-cache autossh openssh-client
RUN addgroup -S tun && adduser -S -G tun tun
COPY entrypoint.sh /usr/local/bin/entrypoint.sh
RUN chmod +x /usr/local/bin/entrypoint.sh
USER tun
# healthcheck: local forwarded SHIP port must accept a TCP connection
HEALTHCHECK --interval=30s --timeout=5s --start-period=20s --retries=3 \
  CMD nc -z 127.0.0.1 18080 || exit 1
ENTRYPOINT ["/usr/local/bin/entrypoint.sh"]
