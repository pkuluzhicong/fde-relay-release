# meki-pi thin assembly image (MIT)
# Downloads only the host-arch prebuilt fde-relay & meki-unitd binaries verified
# against the Git-pinned pi-image/SHA256SUMS, while pulling OS/npm layers from
# standard or regional mirrors. Build context MUST be the root of fde-relay-release:
#   docker build -f pi-image/Dockerfile -t meki-pi:fde-v0.1.1 -t meki-pi:local .

ARG NODE_BASE_IMAGE=node:22-bookworm-slim@sha256:c88745c2d38bc82ba20d2bdfdb18423b1d2b8968dbcfc6dbae140044ed14b31e
FROM ${NODE_BASE_IMAGE}

ARG TARGETARCH
ARG MEKI_VERSION=fde-v0.1.1
ARG APT_MIRROR=""
ARG NPM_REGISTRY=https://registry.npmjs.org
ARG NODE_DISTURL=""
ARG RELEASE_BASE_URL=https://github.com/pkuluzhicong/fde-relay-release/releases/download
ARG LOCAL_BIN_DIR=pi-image/local-bins
ARG INCLUDE_BOOTSTRAP=0
ARG BOOTSTRAP_PLATFORMS="linux-amd64 linux-arm64 darwin-arm64 darwin-amd64 windows-amd64.exe windows-arm64.exe"
ARG MEKI_UID=10001
ARG MEKI_GID=10001
ARG MEKI_CTL_UID=10002
ARG MEKI_CTL_GID=10002

RUN set -eu; \
    if [ -n "${APT_MIRROR}" ]; then \
      for f in /etc/apt/sources.list /etc/apt/sources.list.d/*.list /etc/apt/sources.list.d/*.sources; do \
        [ -f "$f" ] || continue; \
        sed -i -E "s#https?://(deb|security)\.debian\.org#http://${APT_MIRROR}#g" "$f"; \
      done; \
    fi; \
    apt-get update; \
    apt-get install -y --no-install-recommends ca-certificates curl git gosu tini python3 make g++; \
    if [ -n "${NODE_DISTURL}" ]; then \
      npm_config_registry="${NPM_REGISTRY}" npm_config_disturl="${NODE_DISTURL}" \
        npm install -g @earendil-works/pi-coding-agent@1.11.0 @jmfederico/pi-web@1.202612.6; \
    else \
      npm_config_registry="${NPM_REGISTRY}" \
        npm install -g @earendil-works/pi-coding-agent@1.11.0 @jmfederico/pi-web@1.202612.6; \
    fi; \
    pi-web-server --check-runtime; \
    pi-web-sessiond --check-runtime; \
    node -e 'const p=require("path"), root=require("child_process").execSync("npm root -g").toString().trim(); const r=require.resolve("node-pty",{paths:[root,p.join(root,"@jmfederico/pi-web"),p.join(root,"@earendil-works/pi-coding-agent")]}); const m=require(r); if (typeof m.spawn !== "function") { throw new Error("node-pty spawn missing"); } console.log("NODE_PTY_OK:", r);'; \
    find "$(npm root -g)/@jmfederico/pi-web" "$(npm root -g)/@earendil-works" -name "*.map" -delete; \
    npm cache clean --force; \
    apt-get purge -y --auto-remove python3 make g++; \
    rm -rf /var/lib/apt/lists/* /root/.npm /root/.cache /tmp/*; \
    groupadd -o -g "${MEKI_GID}" meki; \
    useradd -o -m -u "${MEKI_UID}" -g "${MEKI_GID}" -s /bin/sh meki; \
    groupadd -o -g "${MEKI_CTL_GID}" meki-ctl; \
    useradd -o -m -u "${MEKI_CTL_UID}" -g "${MEKI_CTL_GID}" -G meki -s /bin/sh meki-ctl; \
    mkdir -p /data/unit /data/pi-agent /data/pi-web /data/workspace /run/meki-ctl; \
    chmod 711 /data; \
    chmod 700 /data/unit /run/meki-ctl /data/pi-web /data/workspace; \
    chmod 2770 /data/pi-agent; \
    chown -R "${MEKI_CTL_UID}:${MEKI_CTL_GID}" /data/unit /run/meki-ctl; \
    chown -R "${MEKI_UID}:${MEKI_GID}" /data/pi-agent /data/pi-web /data/workspace

COPY pi-image/SHA256SUMS /tmp/SHA256SUMS
COPY ${LOCAL_BIN_DIR} /tmp/local-bins
RUN set -eu; \
    arch="${TARGETARCH:-$(dpkg --print-architecture)}"; \
    case "${arch}" in \
      amd64|arm64) ;; \
      *) echo "ERROR: unsupported arch ${arch}" >&2; exit 1 ;; \
    esac; \
    mkdir -p /tmp/bins /usr/local/share/meki-bootstrap; \
    fetch_and_verify() { \
      fname="$1"; \
      dest="$2"; \
      if [ -f "/tmp/local-bins/${fname}" ]; then \
        cp "/tmp/local-bins/${fname}" "/tmp/bins/${fname}"; \
      else \
        curl -fsSL --retry 3 "${RELEASE_BASE_URL}/${MEKI_VERSION}/${fname}" -o "/tmp/bins/${fname}"; \
      fi; \
      line="$(awk -v f="${fname}" '($2 == f || $2 == "*" f) { print; c++ } END { if (c != 1) exit 1 }' /tmp/SHA256SUMS)"; \
      printf '%s\n' "${line}" | (cd /tmp/bins && sha256sum -c -); \
      install -m 0755 "/tmp/bins/${fname}" "${dest}"; \
    }; \
    fetch_and_verify "fde-relay-linux-${arch}" /usr/local/bin/fde-relay; \
    fetch_and_verify "meki-unitd-linux-${arch}" /usr/local/bin/meki-unitd; \
    if [ "${INCLUDE_BOOTSTRAP}" = "1" ]; then \
      for plat in ${BOOTSTRAP_PLATFORMS}; do \
        fetch_and_verify "fde-bridge-${plat}" "/usr/local/share/meki-bootstrap/fde-bridge-${plat}"; \
      done; \
    fi; \
    rm -rf /tmp/bins /tmp/local-bins /tmp/SHA256SUMS

COPY pi-image/pi_web_plugin /usr/local/share/meki-pi-web-plugin
COPY pi-image/entrypoint.sh /usr/local/bin/entrypoint.sh
RUN chmod 0755 /usr/local/bin/entrypoint.sh && \
    chmod -R a+rX /usr/local/share/meki-pi-web-plugin

ENV MEKI_DATA_DIR=/data \
    MEKI_LISTEN=:8080 \
    MEKI_RELAY_LISTEN=127.0.0.1:18080 \
    MEKI_GATEWAY_LISTEN=127.0.0.1:18082 \
    MEKI_ENABLE_PI_WEB=1 \
    MEKI_PI_WEB_URL=http://127.0.0.1:18504 \
    MEKI_RUNTIME=auto \
    MEKI_LOCK_BRAIN_MODE=builtin_pi \
    MEKI_BOOTSTRAP_DIR=/usr/local/share/meki-bootstrap \
    MEKI_PI_WEB_PLUGIN_DIR=/usr/local/share/meki-pi-web-plugin \
    HOME=/home/meki \
    PI_CODING_AGENT_DIR=/data/pi-agent \
    PI_OAUTH_CALLBACK_HOST=0.0.0.0

VOLUME ["/data"]
EXPOSE 8080 1455

HEALTHCHECK --interval=30s --timeout=5s --start-period=15s --retries=3 \
  CMD curl -fsS http://127.0.0.1:8080/healthz >/dev/null || exit 1

ENTRYPOINT ["/usr/bin/tini", "--", "/usr/local/bin/entrypoint.sh"]
