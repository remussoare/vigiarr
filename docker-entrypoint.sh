#!/bin/sh
# Starts Vigiarr as the "node" user (not root), giving it the group of the Docker socket
# that has been mounted, whatever its number is on this server.
set -e
SOCK=/var/run/docker.sock
mkdir -p "${VIGIARR_DATA_DIR:-/data}" 2>/dev/null || true
if [ "$(id -u)" != "0" ]; then
  exec "$@"
fi
chown -h node:node "${VIGIARR_DATA_DIR:-/data}"
# Compose projects: the folder is created automatically if it does not exist (Docker would
# also create it on mount, but as root, and Vigiarr could not write to it).
STACKS="${VIGIARR_STACKS_DIR:-/opt/stacks}"
if [ -e "$STACKS" ] && [ ! -d "$STACKS" ]; then
  echo "aviso: $STACKS existe pero no es un directorio; Proyectos quedará como no disponible" >&2
elif ! mkdir -p "$STACKS" 2>/dev/null || ! chown -h node:node "$STACKS" 2>/dev/null; then
  echo "aviso: no se pudo preparar $STACKS; Proyectos quedará como no disponible" >&2
fi
if [ -S "$SOCK" ]; then
  GID="$(stat -c %g "$SOCK")"
  exec setpriv --reuid=node --regid=node --groups="$GID" --inh-caps=-all -- "$@"
fi
exec setpriv --reuid=node --regid=node --clear-groups --inh-caps=-all -- "$@"
