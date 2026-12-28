import { existsSync, mkdirSync, readFileSync, writeFileSync, chmodSync, statSync } from "node:fs";
import { join } from "node:path";

function ensureSharedAuthGroupPerm() {
  const agentDir = process.env.PI_CODING_AGENT_DIR || join(process.env.HOME || "", ".pi", "agent");
  const authPath = join(agentDir, "auth.json");
  try {
    if (!existsSync(authPath)) return;
    const mode = statSync(authPath).mode & 0o777;
    if (mode === 0o600) {
      chmodSync(authPath, 0o660);
    }
  } catch {
    // ignore permission errors if owned by another uid or non-POSIX fs
  }
}

function readJSONSafe(p) {
  try {
    if (!existsSync(p)) return null;
    return JSON.parse(readFileSync(p, "utf8"));
  } catch {
    return null;
  }
}

function readSecretFileSafe(p) {
  try {
    if (!p || !existsSync(p)) return "";
    return readFileSync(p, "utf8").trim();
  } catch {
    return "";
  }
}

function maskToken(tok) {
  const s = typeof tok === "string" ? tok.trim() : "";
  if (!s) return "";
  if (s.length <= 4) return "****";
  return "****" + s.slice(-4);
}

function trimSlash(u) {
  return String(u || "").trim().replace(/\/+$/, "");
}

const VIEWER_READ_ONLY_TOOLS = new Set([
  "meki_status",
  "meki_cua_list_tools",
  "meki_endpoint_list",
  "meki_wifi_list",
  "meki_bt_status",
]);

function isViewerReadOnlyTool(tool, args) {
  if (VIEWER_READ_ONLY_TOOLS.has(tool)) return true;
  if (tool === "meki_bridge_privileges") {
    const act = String(args?.action || "get").trim().toLowerCase();
    return act === "" || act === "get";
  }
  return false;
}

function resolveConnection(dataDir) {
  const connPath = join(dataDir, "connection.json");
  const saved = readJSONSafe(connPath);
  if (saved && typeof saved === "object") {
    if (saved.mode === "relay" && saved.relayUrl) {
      return {
        mode: "relay",
        relayUrl: trimSlash(saved.relayUrl),
        mcpToken: String(saved.mcpToken || "").trim(),
        operatorToken: String(saved.operatorToken || "").trim(),
        source: "plugin_config",
      };
    }
    if (saved.mode === "unitd" && saved.unitdUrl && saved.adminToken) {
      return {
        mode: "unitd",
        unitdUrl: trimSlash(saved.unitdUrl),
        adminToken: String(saved.adminToken || "").trim(),
        source: "plugin_config",
      };
    }
  }

  // P0-1: Never read /data/unit/config.json or MEKI_ADMIN_TOKEN inside pi-web-server.
  // Use only the least-privilege viewer token (read-only + disengage).
  const unitdUrl = trimSlash(process.env.MEKI_UNITD_INTERNAL_URL || "http://127.0.0.1:8080");
  let viewerToken = String(process.env.MEKI_PLUGIN_VIEWER_TOKEN || "").trim();
  if (!viewerToken) {
    viewerToken = readSecretFileSafe(process.env.MEKI_PLUGIN_VIEWER_TOKEN_FILE || "");
  }
  if (viewerToken) {
    return {
      mode: "unitd_viewer",
      unitdUrl,
      viewerToken,
      source: "local_unitd_viewer",
    };
  }
  return {
    mode: "unconfigured",
    unitdUrl,
    source: "none",
  };
}

function publicConnInfo(conn) {
  if (conn.mode === "relay") {
    return {
      mode: "relay",
      source: conn.source,
      relay_url: conn.relayUrl,
      has_token: Boolean(conn.mcpToken),
      token_mask: maskToken(conn.mcpToken),
    };
  }
  if (conn.mode === "unitd") {
    return {
      mode: "unitd",
      source: conn.source,
      unitd_url: conn.unitdUrl,
      has_token: Boolean(conn.adminToken),
      token_mask: maskToken(conn.adminToken),
    };
  }
  if (conn.mode === "unitd_viewer") {
    return {
      mode: "unitd_viewer",
      source: conn.source,
      unitd_url: conn.unitdUrl,
      has_token: Boolean(conn.viewerToken),
      token_mask: maskToken(conn.viewerToken),
    };
  }
  return {
    mode: "unconfigured",
    source: "none",
    has_token: false,
  };
}

async function fetchJSON(url, opts = {}, signal) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), opts.timeoutMs || 15000);
  const onAbort = () => controller.abort();
  if (signal) signal.addEventListener("abort", onAbort, { once: true });
  try {
    const resp = await fetch(url, {
      method: opts.method || "GET",
      headers: opts.headers || {},
      body: opts.body !== undefined ? JSON.stringify(opts.body) : undefined,
      signal: controller.signal,
    });
    const text = await resp.text();
    let data = null;
    try {
      data = text ? JSON.parse(text) : {};
    } catch {
      data = { raw: text };
    }
    return { ok: resp.ok, status: resp.status, data };
  } finally {
    clearTimeout(timer);
    if (signal) signal.removeEventListener("abort", onAbort);
  }
}

async function callUnitd(conn, path, opts = {}, signal) {
  const bearer = conn.mode === "unitd_viewer" ? conn.viewerToken : conn.adminToken;
  const headers = {
    Authorization: `Bearer ${bearer}`,
    ...(opts.body !== undefined ? { "Content-Type": "application/json" } : {}),
  };
  return fetchJSON(`${conn.unitdUrl}${path}`, { ...opts, headers }, signal);
}

async function callRelayMCP(conn, tool, args, signal) {
  const res = await fetchJSON(
    `${conn.relayUrl}/mcp`,
    {
      method: "POST",
      headers: {
        Authorization: `Bearer ${conn.mcpToken}`,
        "Content-Type": "application/json",
      },
      body: {
        jsonrpc: "2.0",
        id: `pw-${Date.now()}`,
        method: "tools/call",
        params: { name: tool, arguments: args || {} },
      },
      timeoutMs: 25000,
    },
    signal
  );
  if (!res.ok) {
    return { ok: false, error: `relay HTTP ${res.status}` };
  }
  const rpc = res.data || {};
  if (rpc.error) {
    return { ok: false, error: rpc.error.message || "relay rpc error" };
  }
  const sc = rpc.result && rpc.result.structuredContent;
  return {
    ok: !(rpc.result && rpc.result.isError),
    result: sc !== undefined ? sc : rpc.result,
  };
}

async function callToolGeneric(conn, tool, args, signal) {
  if (conn.mode === "unitd_viewer" && !isViewerReadOnlyTool(tool, args)) {
    return { ok: false, error: "viewer token allows read-only relay tools only; use browser session cookie" };
  }
  if (conn.mode === "unitd" || conn.mode === "unitd_viewer") {
    const res = await callUnitd(conn, "/api/meki/relay-tool", { method: "POST", body: { tool, arguments: args || {} }, timeoutMs: 25000 }, signal);
    if (!res.ok) {
      return { ok: false, error: (res.data && (res.data.error || res.data.result?.error)) || `HTTP ${res.status}`, result: res.data?.result };
    }
    return { ok: Boolean(res.data?.ok), result: res.data?.result };
  }
  if (conn.mode === "relay") {
    return callRelayMCP(conn, tool, args, signal);
  }
  return { ok: false, error: "MEKI connection is not configured" };
}

function saveConnection(dataDir, input) {
  const mode = input && input.mode === "relay" ? "relay" : "unitd";
  const connPath = join(dataDir, "connection.json");
  const existing = readJSONSafe(connPath) || {};
  let next;
  if (mode === "relay") {
    const relayUrl = trimSlash(input.relayUrl || "");
    if (!relayUrl || !/^https?:\/\//i.test(relayUrl)) {
      throw new Error("relayUrl must start with http:// or https://");
    }
    const mcpToken = String(input.mcpToken || "").trim() || (existing.mode === "relay" ? String(existing.mcpToken || "") : "");
    const operatorToken = String(input.operatorToken || "").trim() || (existing.mode === "relay" ? String(existing.operatorToken || "") : "");
    next = { mode: "relay", relayUrl, mcpToken, operatorToken };
  } else {
    const unitdUrl = trimSlash(input.unitdUrl || "http://127.0.0.1:8080");
    if (!/^https?:\/\//i.test(unitdUrl)) {
      throw new Error("unitdUrl must start with http:// or https://");
    }
    const adminToken = String(input.adminToken || "").trim() || (existing.mode === "unitd" ? String(existing.adminToken || "") : "");
    next = { mode: "unitd", unitdUrl, adminToken };
  }
  mkdirSync(dataDir, { recursive: true, mode: 0o700 });
  writeFileSync(connPath, JSON.stringify(next, null, 2) + "\n", { mode: 0o600 });
  try {
    chmodSync(connPath, 0o600);
  } catch {
    // ignore chmod failures on non-POSIX filesystems
  }
  return publicConnInfo({ ...next, source: "plugin_config" });
}

const plugin = {
  apiVersion: 5,
  name: "MEKI FDE",
  activate(context) {
    const dataDir = context.dataDirectory;

    return {
      peer: {
        async request(req) {
          const op = String(req.operation || "");
          const input = (req.input && typeof req.input === "object" && !Array.isArray(req.input)) ? req.input : {};
          const signal = req.signal;
          const conn = resolveConnection(dataDir);

          try {
            if (op === "saveConnectionConfig") {
              const saved = saveConnection(dataDir, input);
              return { ok: true, connection: saved };
            }

            if (op === "getOverview") {
              if (conn.mode === "unitd_viewer") {
                ensureSharedAuthGroupPerm();
              }
              const info = { ok: true, connection: publicConnInfo(conn) };
              if (conn.mode === "unconfigured") {
                return info;
              }
              if (conn.mode === "unitd" || conn.mode === "unitd_viewer") {
                const stRes = await callUnitd(conn, "/api/meki/status", {}, signal);
                if (!stRes.ok) {
                  return { ok: false, connection: info.connection, error: stRes.data?.error || `unitd HTTP ${stRes.status}` };
                }
                info.status = stRes.data;
                if (conn.mode === "unitd") {
                  const setRes = await callUnitd(conn, "/api/settings", {}, signal);
                  if (setRes.ok) {
                    info.settings = {
                      approval_mode: setRes.data.approval_mode,
                      agent_dir: setRes.data.agent_dir,
                      agent_dir_writable: setRes.data.agent_dir_writable,
                      host_agent_dir: setRes.data.host_agent_dir,
                      host_auth_available: setRes.data.host_auth_available,
                      host_auth_error: setRes.data.host_auth_error,
                      oauth_accounts: setRes.data.oauth_accounts || [],
                      oauth_providers: setRes.data.oauth_providers || [],
                    };
                  }
                }
                if (input.includeSlots !== false) {
                  const [ep, wf, priv] = await Promise.all([
                    callToolGeneric(conn, "meki_endpoint_list", {}, signal).catch((e) => ({ ok: false, error: String(e) })),
                    callToolGeneric(conn, "meki_wifi_list", {}, signal).catch((e) => ({ ok: false, error: String(e) })),
                    callToolGeneric(conn, "meki_bridge_privileges", { action: "get" }, signal).catch((e) => ({ ok: false, error: String(e) })),
                  ]);
                  if (ep.ok) info.endpoints = ep.result?.data || ep.result;
                  else info.endpoints_error = ep.error || ep.result?.error;
                  if (wf.ok) info.wifis = wf.result?.data || wf.result;
                  else info.wifis_error = wf.error || wf.result?.error;
                  if (priv.ok) info.privileges = priv.result;
                }
                return info;
              }

              // Standalone relay mode (e.g. standalone PI WEB host -> meki-mcp)
              const stTool = await callRelayMCP(conn, "meki_status", {}, signal);
              if (!stTool.ok) {
                return { ok: false, connection: info.connection, error: stTool.error || "relay unreachable" };
              }
              info.status = {
                relay: stTool.result,
                bridge: stTool.result?.bridge || {},
                approval_mode: "external_mcp",
                pending_approvals: [],
              };
              if (input.includeSlots !== false) {
                const [ep, wf, priv] = await Promise.all([
                  callRelayMCP(conn, "meki_endpoint_list", {}, signal).catch((e) => ({ ok: false, error: String(e) })),
                  callRelayMCP(conn, "meki_wifi_list", {}, signal).catch((e) => ({ ok: false, error: String(e) })),
                  callRelayMCP(conn, "meki_bridge_privileges", { action: "get" }, signal).catch((e) => ({ ok: false, error: String(e) })),
                ]);
                if (ep.ok) info.endpoints = ep.result?.data || ep.result;
                if (wf.ok) info.wifis = wf.result?.data || wf.result;
                if (priv.ok) info.privileges = priv.result;
              }
              return info;
            }

            if (op === "disengage") {
              if (conn.mode === "unitd" || conn.mode === "unitd_viewer") {
                const r = await callUnitd(conn, "/api/meki/disengage", { method: "POST", body: { reason: String(input.reason || "pi_web_plugin") } }, signal);
                return { ok: r.ok && r.data?.ok !== false, ...(r.data || {}) };
              }
              return callToolGeneric(conn, "meki_hid_release_all", { disengage: true }, signal);
            }

            if (op === "resume") {
              if (conn.mode === "unitd") {
                const r = await callUnitd(conn, "/api/meki/resume", { method: "POST", body: { reason: String(input.reason || "pi_web_plugin") } }, signal);
                return { ok: r.ok && r.data?.ok !== false, ...(r.data || {}) };
              }
              return { ok: false, error: "resume requires browser session cookie or relay operator endpoint" };
            }

            if (op === "setApprovalMode") {
              if (conn.mode !== "unitd") {
                return { ok: false, error: "approval_mode requires browser session cookie on meki-unitd" };
              }
              const r = await callUnitd(conn, "/api/meki/approval-mode", { method: "POST", body: { approval_mode: String(input.approval_mode || "disconnect_only") } }, signal);
              return { ok: r.ok && r.data?.ok !== false, ...(r.data || {}) };
            }

            if (op === "resolveApproval") {
              if (conn.mode !== "unitd") {
                return { ok: false, error: "approvals require browser session cookie on meki-unitd" };
              }
              const id = encodeURIComponent(String(input.confirm_id || ""));
              const r = await callUnitd(conn, `/api/meki/approvals/${id}`, { method: "POST", body: { approved: Boolean(input.approved) } }, signal);
              return { ok: r.ok && r.data?.ok !== false, ...(r.data || {}) };
            }

            if (op === "relayTool") {
              const tool = String(input.tool || "");
              const allowUnmanagedAdmin = process.env.MEKI_ALLOW_UNMANAGED_DEVICE_ADMIN === "1" || process.env.MEKI_ALLOW_UNMANAGED_DEVICE_ADMIN === "true";
              const allowed = new Set([
                "meki_status",
                "meki_cua_list_tools",
                "meki_endpoint_list",
                "meki_endpoint_switch",
                "meki_wifi_list",
                "meki_wifi_connect",
                "meki_bt_status",
                "meki_bridge_privileges",
                "meki_bridge_elevate",
              ]);
              if (allowUnmanagedAdmin) {
                for (const t of ["meki_endpoint_upsert", "meki_endpoint_remove", "meki_wifi_upsert", "meki_wifi_remove", "meki_bt_pair_window", "meki_bt_forget"]) {
                  allowed.add(t);
                }
              }
              if (!allowed.has(tool)) {
                return { ok: false, error: `disallowed tool: ${tool}` };
              }
              const args = (input.arguments && typeof input.arguments === "object") ? input.arguments : {};
              return callToolGeneric(conn, tool, args, signal);
            }

            if (op === "oauthAction") {
              if (conn.mode !== "unitd") {
                return { ok: false, error: "oauthAction requires browser session cookie on meki-unitd" };
              }
              const action = String(input.action || "");
              if (action === "import_host") {
                const r = await callUnitd(conn, "/api/auth/import-host", { method: "POST" }, signal);
                return { ok: r.ok, ...(r.data || {}) };
              }
              if (action === "start") {
                const r = await callUnitd(conn, "/api/auth/oauth/start", { method: "POST", body: { provider: String(input.provider || "") } }, signal);
                return { ok: r.ok, ...(r.data || {}) };
              }
              if (action === "status") {
                const r = await callUnitd(conn, "/api/auth/oauth/status", {}, signal);
                return { ok: r.ok, ...(r.data || {}) };
              }
              if (action === "callback") {
                const r = await callUnitd(conn, "/api/auth/oauth/callback", { method: "POST", body: { flow_id: String(input.flow_id || ""), callback_url: String(input.callback_url || "") } }, signal);
                return { ok: r.ok, ...(r.data || {}) };
              }
              if (action === "cancel") {
                const r = await callUnitd(conn, "/api/auth/oauth/cancel", { method: "POST", body: { flow_id: String(input.flow_id || "") } }, signal);
                return { ok: r.ok, ...(r.data || {}) };
              }
              return { ok: false, error: `unknown oauthAction: ${action}` };
            }

            return { ok: false, error: `unknown operation: ${op}` };
          } catch (err) {
            return { ok: false, error: err instanceof Error ? err.message : String(err) };
          }
        },
      },
    };
  },
};

export default plugin;
