# Minimal SSH tunnel sidecar (autossh). No published ports; joins the sentinel network.
# The tun user's uid/gid are set at build time to match the host `sentinel` account so it
# can read the read-only-mounted key/known_hosts (0600) and has a valid passwd entry for ssh.
FROM alpine:3.20
ARG TUN_UID=997
ARG TUN_GID=986
RUN apk add --no-cache autossh openssh-client \
 && addgroup -S -g ${TUN_GID} tun \
 && adduser -S -G tun -u ${TUN_UID} -h /home/tun tun
COPY entrypoint.sh /usr/local/bin/entrypoint.sh
RUN chmod +x /usr/local/bin/entrypoint.sh
USER tun
ENV HOME=/home/tun
HEALTHCHECK --interval=30s --timeout=5s --start-period=20s --retries=3 \
  CMD nc -z 127.0.0.1 18080 || exit 1
ENTRYPOINT ["/usr/local/bin/entrypoint.sh"]
