#!/bin/sh
set -eu

mkdir -p /app/data

if [ -z "${INTERNAL_AGENT_API_TOKEN:-}" ]; then
    INTERNAL_AGENT_API_TOKEN="$(node -e 'process.stdout.write(require("node:crypto").randomBytes(32).toString("hex"))')"
    export INTERNAL_AGENT_API_TOKEN
fi

reload_caddy_config() {
    if [ ! -S /var/run/docker.sock ] || ! command -v docker >/dev/null 2>&1; then
        return 0
    fi
    caddy_container="$(docker ps -q --filter label=com.docker.compose.service=caddy | head -n 1)"
    if [ -n "$caddy_container" ]; then
        docker exec "$caddy_container" caddy reload --config /etc/caddy/Caddyfile --adapter caddyfile >/dev/null 2>&1 || true
    fi
}

reload_caddy_config
if [ "$(id -u)" = "0" ]; then
    exec dumb-init -- su-exec node "$@"
fi
exec dumb-init -- "$@"