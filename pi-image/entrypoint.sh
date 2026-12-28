#!/bin/sh
set -eu

DATA_DIR="${MEKI_DATA_DIR:-/data}"
UNIT_DIR="$DATA_DIR/unit"
PI_WEB_DIR="$DATA_DIR/pi-web"
LISTEN_ADDR="${MEKI_LISTEN:-:8080}"
RELAY_LISTEN="${MEKI_RELAY_LISTEN:-127.0.0.1:18080}"
GATEWAY_LISTEN="${MEKI_GATEWAY_LISTEN:-127.0.0.1:18082}"
ENABLE_PI_WEB="${MEKI_ENABLE_PI_WEB:-1}"
PI_WEB_PORT="${MEKI_PI_WEB_PORT:-18504}"
PI_WEB_URL="${MEKI_PI_WEB_URL:-http://127.0.0.1:$PI_WEB_PORT}"
MOCK_UART="${MEKI_ENABLE_MOCK_UART:-0}"
MOCK_TCP_ADDR="${MEKI_MOCK_TCP_ADDR:-127.0.0.1:18081}"
RUNTIME_MODE="${MEKI_RUNTIME:-auto}"
RELAY_BIN="${MEKI_RELAY_BIN:-fde-relay}"
UNITD_BIN="${MEKI_UNITD_BIN:-meki-unitd}"
PUBLIC_URL="${MEKI_PUBLIC_URL:-}"
PI_BIN="${MEKI_PI_BIN:-}"
LOCK_BRAIN_MODE="${MEKI_LOCK_BRAIN_MODE:-}"
HOST_PI_AGENT_DIR="${MEKI_HOST_PI_AGENT_DIR:-/host-pi-agent}"
PLUGIN_DIR="${MEKI_PI_WEB_PLUGIN_DIR:-/usr/local/share/meki-pi-web-plugin}"
RUN_CTL_DIR="/run/meki-ctl"
VIEWER_TOKEN_CTL_FILE="$RUN_CTL_DIR/plugin_viewer.token"
VIEWER_TOKEN_MEKI_FILE="/tmp/meki-plugin-viewer.token"
CTL_HOME="/tmp/meki-ctl-home"

is_dir_writable() {
  _probe="$1/.meki-wprobe-$$"
  if (umask 077 && : > "$_probe") 2>/dev/null; then
    rm -f "$_probe"
    return 0
  fi
  return 1
}

check_rw_dir() {
  _d="$1"
  if [ ! -d "$_d" ] || [ ! -r "$_d" ] || ! is_dir_writable "$_d"; then
    echo "ERROR: directory '$_d' is missing or not readable/writable by uid:gid $(id -u):$(id -g)." >&2
    echo "If reusing an older named volume created with UID 10001, either keep MEKI_UID=10001 MEKI_GID=10001 or migrate ownership first:" >&2
    echo "  docker run --rm -v <volume_name>:/data alpine chown -R $(id -u):$(id -g) /data" >&2
    exit 1
  fi
}

gen_token() {
  if command -v openssl >/dev/null 2>&1; then
    openssl rand -hex 24
  else
    od -An -tx1 -N24 /dev/urandom | tr -d ' \n'
  fi
}

ensure_secret_file() {
  var_val="$1"
  target="$2"
  if [ -n "$var_val" ]; then
    return 0
  fi
  if [ ! -s "$target" ]; then
    umask 077
    gen_token > "$target"
    chmod 600 "$target"
  fi
}

DUAL_UID=0
if [ "$(id -u)" = "0" ] && command -v gosu >/dev/null 2>&1 && id meki-ctl >/dev/null 2>&1 && id meki >/dev/null 2>&1; then
  DUAL_UID=1
fi

USE_PI_WEB=0
if { [ "$ENABLE_PI_WEB" = "1" ] || [ "$ENABLE_PI_WEB" = "true" ]; } && [ "$UNITD_BIN" != "true" ] && command -v pi-web-server >/dev/null 2>&1 && command -v pi-web-sessiond >/dev/null 2>&1; then
  USE_PI_WEB=1
fi

SANDBOX_TOOLS=0
STAGED_HOST_AUTH_DIR=""
if [ "$DUAL_UID" = "1" ]; then
  mkdir -p "$RUN_CTL_DIR" 2>/dev/null || true
  if [ ! -d "$RUN_CTL_DIR" ] || ! is_dir_writable "$RUN_CTL_DIR"; then
    echo "INFO: '$RUN_CTL_DIR' is not writable; using fallback '/tmp/meki-ctl'." >&2
    RUN_CTL_DIR="/tmp/meki-ctl"
    rm -rf "$RUN_CTL_DIR" 2>/dev/null || true
    mkdir -p "$RUN_CTL_DIR"
    VIEWER_TOKEN_CTL_FILE="$RUN_CTL_DIR/plugin_viewer.token"
  fi
  mkdir -p "$DATA_DIR" "$UNIT_DIR" "$DATA_DIR/workspace" "$CTL_HOME" 2>/dev/null || true
  if [ ! -e "$DATA_DIR/pi-agent" ]; then
    mkdir -p "$DATA_DIR/pi-agent" 2>/dev/null || true
  fi
  chmod 711 "$DATA_DIR" 2>/dev/null || true
  chown -R meki-ctl:meki-ctl "$UNIT_DIR" "$RUN_CTL_DIR" "$CTL_HOME" 2>/dev/null || true
  chmod 700 "$UNIT_DIR" "$RUN_CTL_DIR" "$CTL_HOME" 2>/dev/null || true

  # Stage host 0600 auth.json as root into a meki-ctl-only path so LAN deployments keep working after dropping root.
  # Degrade gracefully with a warning if root cannot read the host mount (e.g. NFS root_squash).
  if [ -f "$HOST_PI_AGENT_DIR/auth.json" ]; then
    CANDIDATE_STAGED_DIR="$RUN_CTL_DIR/host-auth"
    if mkdir -p "$CANDIDATE_STAGED_DIR" && \
       cp "$HOST_PI_AGENT_DIR/auth.json" "$CANDIDATE_STAGED_DIR/auth.json" && \
       chown -R meki-ctl:meki-ctl "$CANDIDATE_STAGED_DIR" && \
       chmod 700 "$CANDIDATE_STAGED_DIR" && \
       chmod 400 "$CANDIDATE_STAGED_DIR/auth.json"; then
      STAGED_HOST_AUTH_DIR="$CANDIDATE_STAGED_DIR"
    else
      echo "WARN: failed to pre-stage '$HOST_PI_AGENT_DIR/auth.json' (unreadable mount or root_squash); continuing without staged snapshot." >&2
      rm -rf "$CANDIDATE_STAGED_DIR" 2>/dev/null || true
      STAGED_HOST_AUTH_DIR=""
    fi
  fi

  # Ensure fallback dirs live outside /data/unit so meki never gains access to control-plane files.
  EFFECTIVE_AGENT_DIR="$DATA_DIR/pi-agent"
  if [ -d "$DATA_DIR/pi-agent" ] && is_dir_writable "$DATA_DIR/pi-agent"; then
    chown -R meki:meki "$EFFECTIVE_AGENT_DIR" 2>/dev/null || true
  else
    echo "INFO: '$DATA_DIR/pi-agent' is read-only; leaving it untouched and using fallback '/tmp/meki-pi-agent-rw'." >&2
    EFFECTIVE_AGENT_DIR="/tmp/meki-pi-agent-rw"
    mkdir -p "$EFFECTIVE_AGENT_DIR"
    chown -R meki:meki "$EFFECTIVE_AGENT_DIR"
  fi
  mkdir -p "$EFFECTIVE_AGENT_DIR/sessions"
  chown -R meki:meki "$EFFECTIVE_AGENT_DIR/sessions"
  # Pre-create auth.json with 0660 so pi's AuthStorage preserves shared-group access across updates (P1-1).
  if [ ! -e "$EFFECTIVE_AGENT_DIR/auth.json" ]; then
    printf '{}\n' > "$EFFECTIVE_AGENT_DIR/auth.json"
  fi
  chmod 2770 "$EFFECTIVE_AGENT_DIR" "$EFFECTIVE_AGENT_DIR/sessions" 2>/dev/null || true
  find "$EFFECTIVE_AGENT_DIR" -maxdepth 1 -type f -name '*.json' -exec chown meki:meki {} + -exec chmod 660 {} + 2>/dev/null || true

  chown -R meki:meki "$DATA_DIR/workspace" 2>/dev/null || true
  chmod 700 "$DATA_DIR/workspace" 2>/dev/null || true

  if [ "$USE_PI_WEB" = "1" ]; then
    mkdir -p "$PI_WEB_DIR" 2>/dev/null || true
    if [ ! -d "$PI_WEB_DIR" ] || ! is_dir_writable "$PI_WEB_DIR"; then
      echo "INFO: '$PI_WEB_DIR' is not writable; using fallback '/tmp/meki-pi-web-rw'." >&2
      PI_WEB_DIR="/tmp/meki-pi-web-rw"
      mkdir -p "$PI_WEB_DIR"
    fi
    chown -R meki:meki "$PI_WEB_DIR" 2>/dev/null || true
    chmod 700 "$PI_WEB_DIR" 2>/dev/null || true
  fi

  # Probe whether host filesystem enforces dual-UID separation (VirtioFS on macOS squashes UIDs).
  if gosu meki sh -c "ls '$UNIT_DIR' >/dev/null 2>&1"; then
    SANDBOX_TOOLS=1
    echo "WARN: '$UNIT_DIR' is readable by uid meki (e.g. VirtioFS UID-squashing); enabling MEKI_SANDBOX_CONTAINER_TOOLS=1" >&2
  fi

  # Ephemeral least-privilege viewer token (read-only + disengage only).
  umask 077
  gen_token > "$VIEWER_TOKEN_CTL_FILE"
  chown meki-ctl:meki-ctl "$VIEWER_TOKEN_CTL_FILE"
  chmod 600 "$VIEWER_TOKEN_CTL_FILE"
  cp "$VIEWER_TOKEN_CTL_FILE" "$VIEWER_TOKEN_MEKI_FILE"
  chown meki:meki "$VIEWER_TOKEN_MEKI_FILE"
  chmod 400 "$VIEWER_TOKEN_MEKI_FILE"
else
  # Fail closed on single-UID pi-web launch (e.g. legacy user: 10001 override) unless explicitly sandboxed.
  if [ "$USE_PI_WEB" = "1" ]; then
    if [ "${MEKI_ALLOW_SINGLE_UID_SANDBOX:-0}" != "1" ]; then
      echo "ERROR: pi-web mode requires dual-UID isolation (container must start as root and drop privileges via gosu)." >&2
      echo "Remove 'user:' / '--user' from compose/docker run so meki-ctl (10002) and meki (10001) remain isolated." >&2
      echo "If you must run single-UID for debugging, set MEKI_ALLOW_SINGLE_UID_SANDBOX=1 (forces MEKI_SANDBOX_CONTAINER_TOOLS=1)." >&2
      exit 1
    fi
    SANDBOX_TOOLS=1
    echo "WARN: running pi-web single-UID with MEKI_ALLOW_SINGLE_UID_SANDBOX=1; forcing MEKI_SANDBOX_CONTAINER_TOOLS=1" >&2
  fi
  # Non-root compatibility path (e.g. unit tests verifying legacy read-only volume fallback).
  mkdir -p "$UNIT_DIR" "$DATA_DIR/workspace" 2>/dev/null || true
  if [ ! -e "$DATA_DIR/pi-agent" ]; then
    mkdir -p "$DATA_DIR/pi-agent" 2>/dev/null || true
  fi
  check_rw_dir "$UNIT_DIR"
  check_rw_dir "$DATA_DIR/workspace"
  chmod 700 "$UNIT_DIR" "$DATA_DIR/workspace" 2>/dev/null || true

  EFFECTIVE_AGENT_DIR="$DATA_DIR/pi-agent"
  if [ -d "$DATA_DIR/pi-agent" ] && [ -r "$DATA_DIR/pi-agent" ] && is_dir_writable "$DATA_DIR/pi-agent"; then
    chmod 700 "$DATA_DIR/pi-agent" 2>/dev/null || true
  elif [ -d "$DATA_DIR/pi-agent" ]; then
    echo "INFO: '$DATA_DIR/pi-agent' is read-only; leaving it untouched and using fallback '$UNIT_DIR/pi-agent-rw'." >&2
    EFFECTIVE_AGENT_DIR="$UNIT_DIR/pi-agent-rw"
    mkdir -p "$EFFECTIVE_AGENT_DIR" 2>/dev/null || true
    check_rw_dir "$EFFECTIVE_AGENT_DIR"
    chmod 700 "$EFFECTIVE_AGENT_DIR" 2>/dev/null || true
  else
    check_rw_dir "$DATA_DIR/pi-agent"
  fi
  if [ -z "${HOME:-}" ] || [ ! -d "$HOME" ] || [ ! -w "$HOME" ]; then
    export HOME="$UNIT_DIR/home"
    mkdir -p "$HOME" && chmod 700 "$HOME"
  fi
  if [ "$USE_PI_WEB" = "1" ]; then
    mkdir -p "$PI_WEB_DIR" 2>/dev/null || true
    if [ ! -d "$PI_WEB_DIR" ] || ! is_dir_writable "$PI_WEB_DIR"; then
      echo "INFO: '$PI_WEB_DIR' is not writable; using fallback '$UNIT_DIR/pi-web'." >&2
      PI_WEB_DIR="$UNIT_DIR/pi-web"
      mkdir -p "$PI_WEB_DIR" 2>/dev/null || true
    fi
    check_rw_dir "$PI_WEB_DIR"
    chmod 700 "$PI_WEB_DIR" 2>/dev/null || true
  fi
fi
export PI_CODING_AGENT_DIR="$EFFECTIVE_AGENT_DIR"

# P2-3: Do NOT raw-copy host auth.json over container auth.json; meki-unitd merges per-provider
# in SyncHostAuth(false) without overwriting container-only logins.

MCP_TOKEN_FILE="$UNIT_DIR/mcp.token"
DEVICE_TOKEN_FILE="$UNIT_DIR/device.token"
INTERNAL_TOKEN_FILE="$UNIT_DIR/internal.token"

ensure_secret_file "${MEKI_FDE_MCP_TOKEN:-}" "$MCP_TOKEN_FILE"
ensure_secret_file "${MEKI_FDE_DEVICE_TOKEN:-}" "$DEVICE_TOKEN_FILE"
ensure_secret_file "${MEKI_FDE_INTERNAL_TOKEN:-}" "$INTERNAL_TOKEN_FILE"
if [ "$DUAL_UID" = "1" ]; then
  chown meki-ctl:meki-ctl "$MCP_TOKEN_FILE" "$DEVICE_TOKEN_FILE" "$INTERNAL_TOKEN_FILE" 2>/dev/null || true
  chmod 600 "$MCP_TOKEN_FILE" "$DEVICE_TOKEN_FILE" "$INTERNAL_TOKEN_FILE" 2>/dev/null || true
fi

if [ -z "${MEKI_FDE_MCP_TOKEN:-}" ]; then
  export MEKI_FDE_MCP_TOKEN="$(cat "$MCP_TOKEN_FILE")"
fi
if [ -z "${MEKI_FDE_DEVICE_TOKEN:-}" ]; then
  export MEKI_FDE_DEVICE_TOKEN="$(cat "$DEVICE_TOKEN_FILE")"
fi
if [ -z "${MEKI_FDE_INTERNAL_TOKEN:-}" ]; then
  export MEKI_FDE_INTERNAL_TOKEN="$(cat "$INTERNAL_TOKEN_FILE")"
fi

RELAY_ARGS="--listen $RELAY_LISTEN --state-file $UNIT_DIR/relay_state.json --require-control-mode"
BOOTSTRAP_DIR="${MEKI_BOOTSTRAP_DIR:-/usr/local/share/meki-bootstrap}"
if [ -d "$BOOTSTRAP_DIR" ]; then
  RELAY_ARGS="$RELAY_ARGS --bootstrap-dir $BOOTSTRAP_DIR"
fi
if [ -n "$PUBLIC_URL" ]; then
  RELAY_ARGS="$RELAY_ARGS --public-base-url ${PUBLIC_URL%/}/bootstrap"
fi

UNIT_ARGS="--listen $LISTEN_ADDR --data-dir $DATA_DIR --relay-url http://$RELAY_LISTEN"
if [ "$USE_PI_WEB" = "1" ]; then
  UNIT_ARGS="$UNIT_ARGS --runtime mock --gateway-listen $GATEWAY_LISTEN --pi-web-url $PI_WEB_URL"
else
  UNIT_ARGS="$UNIT_ARGS --runtime $RUNTIME_MODE"
fi
if [ "$DUAL_UID" = "1" ]; then
  UNIT_ARGS="$UNIT_ARGS --plugin-viewer-token-file $VIEWER_TOKEN_CTL_FILE"
fi
if [ "$MOCK_UART" = "1" ] || [ "$MOCK_UART" = "true" ]; then
  RELAY_ARGS="$RELAY_ARGS --enable-mock-uart --mock-tcp-addr $MOCK_TCP_ADDR"
  UNIT_ARGS="$UNIT_ARGS --proxy-mock-uart"
fi
if [ -n "$PUBLIC_URL" ]; then
  UNIT_ARGS="$UNIT_ARGS --public-url $PUBLIC_URL"
fi
if [ -n "$PI_BIN" ]; then
  UNIT_ARGS="$UNIT_ARGS --pi-bin $PI_BIN"
fi
if [ -n "$LOCK_BRAIN_MODE" ]; then
  UNIT_ARGS="$UNIT_ARGS --lock-brain-mode $LOCK_BRAIN_MODE"
fi

if [ "$USE_PI_WEB" = "1" ]; then
  if [ "$DUAL_UID" = "1" ]; then
    if [ ! -d "$DATA_DIR/workspace/.git" ]; then
      gosu meki git init -q "$DATA_DIR/workspace" 2>/dev/null || true
    fi
    gosu meki env \
      MEKI_CFG_DIR="$PI_WEB_DIR" \
      MEKI_AGENT_DIR="$EFFECTIVE_AGENT_DIR" \
      MEKI_WS_DIR="$DATA_DIR/workspace" \
      MEKI_PW_PORT="$PI_WEB_PORT" \
      MEKI_PLUGIN_PATH="$PLUGIN_DIR" \
      node -e '
const fs = require("node:fs");
const path = require("node:path");
const crypto = require("node:crypto");

const dataDir = process.env.MEKI_CFG_DIR;
const agentDir = process.env.MEKI_AGENT_DIR;
const wsDir = process.env.MEKI_WS_DIR;
const port = Number(process.env.MEKI_PW_PORT || 18504);
const pluginPath = process.env.MEKI_PLUGIN_PATH;

const cfgPath = path.join(dataDir, "config.json");
let cfg = {};
try { cfg = JSON.parse(fs.readFileSync(cfgPath, "utf8")); } catch {}
cfg.host = "127.0.0.1";
cfg.port = port;
if (!cfg.installationName) cfg.installationName = "MEKI FDE Unit";
cfg.hostAccess = { mode: "any" };
cfg.plugins = cfg.plugins || {};
cfg.plugins["meki-fde"] = Object.assign({ enabled: true }, cfg.plugins["meki-fde"] || {});
fs.writeFileSync(cfgPath, JSON.stringify(cfg, null, 2) + "\n", { mode: 0o600 });

const projPath = path.join(dataDir, "projects.json");
let proj = { projects: [] };
try { proj = JSON.parse(fs.readFileSync(projPath, "utf8")); } catch {}
if (!Array.isArray(proj.projects)) proj.projects = [];
if (!proj.projects.some((p) => p && p.path === wsDir)) {
  proj.projects.push({
    id: crypto.randomUUID(),
    name: "MEKI Field Ops",
    path: wsDir,
    createdAt: new Date().toISOString(),
  });
  fs.writeFileSync(projPath, JSON.stringify(proj, null, 2) + "\n", { mode: 0o600 });
}

const trustPath = path.join(agentDir, "trust.json");
let trust = {};
try { trust = JSON.parse(fs.readFileSync(trustPath, "utf8")); } catch {}
trust[wsDir] = true;
fs.writeFileSync(trustPath, JSON.stringify(trust, null, 2) + "\n", { mode: 0o660 });
fs.chmodSync(trustPath, 0o660);

const settingsPath = path.join(agentDir, "settings.json");
let settings = {};
try { settings = JSON.parse(fs.readFileSync(settingsPath, "utf8")); } catch {}
if (!Array.isArray(settings.packages)) settings.packages = [];
const wanted = [];
if (pluginPath && fs.existsSync(pluginPath)) wanted.push(pluginPath);
const npmRoot = require("node:child_process").execSync("npm root -g", { encoding: "utf8" }).trim();
for (const pkg of ["mcp-manager", "session-naming"]) {
  const p = path.join(npmRoot, "@jmfederico", "pi-web", "dist", "pi-packages", pkg);
  if (fs.existsSync(p)) wanted.push(p);
}
for (const w of wanted) {
  if (!settings.packages.includes(w)) settings.packages.push(w);
}
fs.writeFileSync(settingsPath, JSON.stringify(settings, null, 2) + "\n", { mode: 0o660 });
fs.chmodSync(settingsPath, 0o660);
'
  else
    if [ ! -d "$DATA_DIR/workspace/.git" ]; then
      git init -q "$DATA_DIR/workspace" 2>/dev/null || true
    fi
    MEKI_CFG_DIR="$PI_WEB_DIR" MEKI_AGENT_DIR="$EFFECTIVE_AGENT_DIR" MEKI_WS_DIR="$DATA_DIR/workspace" MEKI_PW_PORT="$PI_WEB_PORT" MEKI_PLUGIN_PATH="$PLUGIN_DIR" node -e '
const fs = require("node:fs");
const path = require("node:path");
const crypto = require("node:crypto");

const dataDir = process.env.MEKI_CFG_DIR;
const agentDir = process.env.MEKI_AGENT_DIR;
const wsDir = process.env.MEKI_WS_DIR;
const port = Number(process.env.MEKI_PW_PORT || 18504);
const pluginPath = process.env.MEKI_PLUGIN_PATH;

const cfgPath = path.join(dataDir, "config.json");
let cfg = {};
try { cfg = JSON.parse(fs.readFileSync(cfgPath, "utf8")); } catch {}
cfg.host = "127.0.0.1";
cfg.port = port;
if (!cfg.installationName) cfg.installationName = "MEKI FDE Unit";
cfg.hostAccess = { mode: "any" };
cfg.plugins = cfg.plugins || {};
cfg.plugins["meki-fde"] = Object.assign({ enabled: true }, cfg.plugins["meki-fde"] || {});
fs.writeFileSync(cfgPath, JSON.stringify(cfg, null, 2) + "\n", { mode: 0o600 });

const projPath = path.join(dataDir, "projects.json");
let proj = { projects: [] };
try { proj = JSON.parse(fs.readFileSync(projPath, "utf8")); } catch {}
if (!Array.isArray(proj.projects)) proj.projects = [];
if (!proj.projects.some((p) => p && p.path === wsDir)) {
  proj.projects.push({
    id: crypto.randomUUID(),
    name: "MEKI Field Ops",
    path: wsDir,
    createdAt: new Date().toISOString(),
  });
  fs.writeFileSync(projPath, JSON.stringify(proj, null, 2) + "\n", { mode: 0o600 });
}

const trustPath = path.join(agentDir, "trust.json");
let trust = {};
try { trust = JSON.parse(fs.readFileSync(trustPath, "utf8")); } catch {}
trust[wsDir] = true;
fs.writeFileSync(trustPath, JSON.stringify(trust, null, 2) + "\n", { mode: 0o600 });

const settingsPath = path.join(agentDir, "settings.json");
let settings = {};
try { settings = JSON.parse(fs.readFileSync(settingsPath, "utf8")); } catch {}
if (!Array.isArray(settings.packages)) settings.packages = [];
const wanted = [];
if (pluginPath && fs.existsSync(pluginPath)) wanted.push(pluginPath);
const npmRoot = require("node:child_process").execSync("npm root -g", { encoding: "utf8" }).trim();
for (const pkg of ["mcp-manager", "session-naming"]) {
  const p = path.join(npmRoot, "@jmfederico", "pi-web", "dist", "pi-packages", pkg);
  if (fs.existsSync(p)) wanted.push(p);
}
for (const w of wanted) {
  if (!settings.packages.includes(w)) settings.packages.push(w);
}
fs.writeFileSync(settingsPath, JSON.stringify(settings, null, 2) + "\n", { mode: 0o600 });
'
  fi
fi

RELAY_PID=""
UNIT_PID=""
SESSIOND_PID=""
PIWEB_PID=""

cleanup() {
  trap - INT TERM
  for pid in "$PIWEB_PID" "$SESSIOND_PID" "$UNIT_PID" "$RELAY_PID"; do
    if [ -n "$pid" ]; then
      kill -TERM "$pid" 2>/dev/null || true
    fi
  done
  for pid in "$PIWEB_PID" "$SESSIOND_PID" "$UNIT_PID" "$RELAY_PID"; do
    if [ -n "$pid" ]; then
      wait "$pid" 2>/dev/null || true
    fi
  done
  exit 0
}
trap cleanup INT TERM

# 1. Start fde-relay
if [ "$DUAL_UID" = "1" ]; then
  # shellcheck disable=SC2086
  HOME="$CTL_HOME" gosu meki-ctl "$RELAY_BIN" $RELAY_ARGS &
else
  # shellcheck disable=SC2086
  "$RELAY_BIN" $RELAY_ARGS &
fi
RELAY_PID=$!

i=0
while [ "$i" -lt 40 ]; do
  if command -v curl >/dev/null 2>&1; then
    if curl -fsS "http://$RELAY_LISTEN/healthz" >/dev/null 2>&1; then
      break
    fi
  else
    break
  fi
  i=$((i + 1))
  sleep 0.1
done

# 2. Start meki-unitd (writes $EFFECTIVE_AGENT_DIR/mcp.json for pi-web-sessiond before step 3)
if [ "$DUAL_UID" = "1" ]; then
  # shellcheck disable=SC2086
  HOME="$CTL_HOME" MEKI_AGENT_SHARED_GROUP=1 MEKI_STAGED_HOST_PI_AGENT_DIR="$STAGED_HOST_AUTH_DIR" gosu meki-ctl "$UNITD_BIN" $UNIT_ARGS &
else
  # shellcheck disable=SC2086
  "$UNITD_BIN" $UNIT_ARGS &
fi
UNIT_PID=$!

if [ "$USE_PI_WEB" = "1" ]; then
  i=0
  while [ "$i" -lt 50 ]; do
    if [ -s "$EFFECTIVE_AGENT_DIR/mcp.json" ] && curl -fsS "http://127.0.0.1:${LISTEN_ADDR##*:}/healthz" >/dev/null 2>&1; then
      break
    fi
    i=$((i + 1))
    sleep 0.1
  done

  export PI_WEB_DATA_DIR="$PI_WEB_DIR"
  export PI_WEB_CONFIG="$PI_WEB_DIR/config.json"
  export PI_WEB_SESSIOND_SOCKET="/tmp/meki-pi-web-sessiond.sock"
  export PI_WEB_HOST="127.0.0.1"
  export PI_WEB_PORT="$PI_WEB_PORT"
  export MEKI_UNITD_INTERNAL_URL="http://127.0.0.1:${LISTEN_ADDR##*:}"
  export MEKI_DATA_DIR="$DATA_DIR"
  NPM_GLOBAL_ROOT="$(npm root -g)"
  export PI_WEB_PI_PACKAGE_DIR="$NPM_GLOBAL_ROOT/@earendil-works/pi-coding-agent"

  rm -f "$PI_WEB_SESSIOND_SOCKET"

  # 3. Start pi-web-sessiond (zero control-plane tokens in env; dual-UID isolated)
  if [ "$DUAL_UID" = "1" ]; then
    env -u MEKI_FDE_MCP_TOKEN -u MEKI_FDE_DEVICE_TOKEN -u MEKI_FDE_INTERNAL_TOKEN -u MEKI_ADMIN_TOKEN \
      HOME=/home/meki \
      PI_CODING_AGENT_DIR="$EFFECTIVE_AGENT_DIR" \
      MEKI_PLUGIN_VIEWER_TOKEN_FILE="$VIEWER_TOKEN_MEKI_FILE" \
      MEKI_SANDBOX_CONTAINER_TOOLS="$SANDBOX_TOOLS" \
      MEKI_UNITD_INTERNAL_URL="http://127.0.0.1:${LISTEN_ADDR##*:}" \
      gosu meki pi-web-sessiond &
  else
    MEKI_SANDBOX_CONTAINER_TOOLS="$SANDBOX_TOOLS" pi-web-sessiond &
  fi
  SESSIOND_PID=$!

  i=0
  while [ "$i" -lt 100 ]; do
    if [ -S "$PI_WEB_SESSIOND_SOCKET" ]; then
      break
    fi
    i=$((i + 1))
    sleep 0.1
  done

  # 4. Start pi-web-server (zero control-plane tokens in env; least-privilege viewer token only)
  if [ "$DUAL_UID" = "1" ]; then
    env -u MEKI_FDE_MCP_TOKEN -u MEKI_FDE_DEVICE_TOKEN -u MEKI_FDE_INTERNAL_TOKEN -u MEKI_ADMIN_TOKEN \
      HOME=/home/meki \
      PI_CODING_AGENT_DIR="$EFFECTIVE_AGENT_DIR" \
      MEKI_PLUGIN_VIEWER_TOKEN_FILE="$VIEWER_TOKEN_MEKI_FILE" \
      MEKI_SANDBOX_CONTAINER_TOOLS="$SANDBOX_TOOLS" \
      MEKI_UNITD_INTERNAL_URL="http://127.0.0.1:${LISTEN_ADDR##*:}" \
      gosu meki pi-web-server &
  else
    MEKI_SANDBOX_CONTAINER_TOOLS="$SANDBOX_TOOLS" pi-web-server &
  fi
  PIWEB_PID=$!

  i=0
  while [ "$i" -lt 100 ]; do
    if curl -fsS "$PI_WEB_URL/api/pi-web/health" >/dev/null 2>&1; then
      break
    fi
    i=$((i + 1))
    sleep 0.1
  done

  while kill -0 "$RELAY_PID" 2>/dev/null && kill -0 "$UNIT_PID" 2>/dev/null && kill -0 "$SESSIOND_PID" 2>/dev/null && kill -0 "$PIWEB_PID" 2>/dev/null; do
    sleep 1
  done
else
  while kill -0 "$RELAY_PID" 2>/dev/null && kill -0 "$UNIT_PID" 2>/dev/null; do
    sleep 1
  done
fi

cleanup
