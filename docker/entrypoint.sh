#!/bin/sh
# Image entrypoint (docs/14-deployment.md#image). The container starts as root only to make DATA_DIR
# writable by the unprivileged `node` user, then runs the server as `node`. Compose creates a missing
# bind-mounted ./data owned by root, and the server would otherwise fail on its first upload.
set -e

if [ "$(id -u)" = "0" ]; then
  mkdir -p "$DATA_DIR"
  if ! su-exec node test -w "$DATA_DIR"; then
    chown node:node "$DATA_DIR" ||
      echo "entrypoint: $DATA_DIR is not writable by node (uid 1000) and chown failed; uploads will fail" >&2
  fi
  exec su-exec node "$@"
fi

# Started with an explicit user (compose `user:`): run as that user and leave ownership alone.
exec "$@"
