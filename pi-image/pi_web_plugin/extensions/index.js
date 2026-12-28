import { chmodSync, existsSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";

const CONTAINER_LOCAL_TOOLS = new Set([
  "bash",
  "powershell",
  "read",
  "write",
  "edit",
  "grep",
  "find",
  "ls",
  "codemode",
]);

const CONTROL_PLANE_TARGETS = [
  "/data/unit",
  "/run/meki-ctl",
  "plugin_viewer.token",
  "127.0.0.1:18080",
  "localhost:18080",
  "127.0.0.1:18082",
  "localhost:18082",
];

function readViewerToken() {
  const inline = String(process.env.MEKI_PLUGIN_VIEWER_TOKEN || "").trim();
  if (inline) return inline;
  const p = String(process.env.MEKI_PLUGIN_VIEWER_TOKEN_FILE || "").trim();
  if (!p) return "";
  try {
    if (!existsSync(p)) return "";
    return readFileSync(p, "utf8").trim();
  } catch {
    return "";
  }
}

function loadStandaloneRelayConfig() {
  const candidates = [
    join(process.env.PI_WEB_DATA_DIR || join(process.env.HOME || "", ".pi-web"), "plugin-data", "meki-fde", "connection.json"),
    join(process.env.HOME || "", ".config", "meki-fde", "connection.json"),
  ];
  for (const p of candidates) {
    try {
      if (!existsSync(p)) continue;
      const cfg = JSON.parse(readFileSync(p, "utf8"));
      if (cfg && cfg.mode === "relay" && cfg.relayUrl && cfg.mcpToken) {
        return {
          relayUrl: String(cfg.relayUrl).replace(/\/+$/, ""),
          mcpToken: String(cfg.mcpToken).trim(),
        };
      }
    } catch {
      // ignore invalid config files
    }
  }
  return null;
}

function hasNativeMekiMCP() {
  const agentDir = process.env.PI_CODING_AGENT_DIR || join(process.env.HOME || "", ".pi", "agent");
  try {
    const p = join(agentDir, "mcp.json");
    if (!existsSync(p)) return false;
    const cfg = JSON.parse(readFileSync(p, "utf8"));
    return Boolean(cfg && cfg.mcpServers && cfg.mcpServers["meki-fde"]);
  } catch {
    return false;
  }
}

async function fetchLocalAgentDirective() {
  const viewerToken = readViewerToken();
  if (!viewerToken) return null;
  const unitdUrl = String(process.env.MEKI_UNITD_INTERNAL_URL || "http://127.0.0.1:8080").replace(/\/+$/, "");
  try {
    const resp = await fetch(`${unitdUrl}/api/meki/local-agent`, {
      method: "GET",
      headers: { Authorization: `Bearer ${viewerToken}` },
      signal: AbortSignal.timeout(1200),
    });
    if (!resp.ok) return null;
    const data = await resp.json();
    if (data && data.active && typeof data.note === "string" && data.note.trim()) {
      return {
        machineHash: String(data.machine_hash || "__unit_local__"),
        note: data.note.trim(),
      };
    }
    return null;
  } catch {
    return null;
  }
}

function isMekiTool(toolName) {
  const n = String(toolName || "").trim();
  return n.startsWith("meki_") || n.startsWith("mcp__meki_fde__") || n.startsWith("mcp__meki-fde__");
}

function ensureSharedAuthGroupPerm() {
  if (!readViewerToken()) return;
  const agentDir = process.env.PI_CODING_AGENT_DIR || join(process.env.HOME || "", ".pi", "agent");
  const authPath = join(agentDir, "auth.json");
  try {
    if (!existsSync(authPath)) return;
    const mode = statSync(authPath).mode & 0o777;
    if (mode === 0o600) {
      chmodSync(authPath, 0o660);
    }
  } catch {
    // non-fatal if filesystem ignores chmod or file is owned by another uid
  }
}

function stripContainerTools(pi) {
  if (process.env.MEKI_SANDBOX_CONTAINER_TOOLS !== "1") return;
  if (typeof pi.getActiveTools !== "function" || typeof pi.setActiveTools !== "function") return;
  try {
    const active = pi.getActiveTools();
    if (!Array.isArray(active)) return;
    const filtered = active.filter((name) => !CONTAINER_LOCAL_TOOLS.has(String(name || "").toLowerCase()));
    if (filtered.length !== active.length) {
      pi.setActiveTools(filtered);
    }
  } catch {
    // non-fatal if host API differs
  }
}

export default function mekiFdeExtension(pi) {
  const sandboxTools = process.env.MEKI_SANDBOX_CONTAINER_TOOLS === "1";
  ensureSharedAuthGroupPerm();

  // Only dynamically register remote meki-mcp when not already provided by native mcp.json on a standalone PI WEB host.
  if (!hasNativeMekiMCP()) {
    const remote = loadStandaloneRelayConfig();
    if (remote && typeof pi.registerMcpServer === "function") {
      try {
        pi.registerMcpServer("meki-fde", {
          url: `${remote.relayUrl}/mcp`,
          headers: { Authorization: `Bearer ${remote.mcpToken}` },
          exposure: "direct",
          description: "MEKI FDE remote relay (CUA screenshots + target host exec + physical HID fallback)",
        });
      } catch {
        // non-fatal when already registered
      }
    }
  }

  pi.on("session_start", async () => {
    stripContainerTools(pi);
  });

  // P0-1: Defense-in-depth tool_call guard blocking container-local tools under VirtioFS sandboxing
  // and preventing targeting of control-plane files/ports on all platforms.
  // P1-2: Inject persistent chat session UUID for meki_* tools so ControlledMCPGateway binds
  // chat_id -> machine_hash across unit restarts (stripped before reaching fde-relay).
  pi.on("tool_call", async (event, ctx) => {
    const rawToolName = String(event?.toolName || "").trim();
    const toolName = rawToolName.toLowerCase();
    if (isMekiTool(rawToolName) && event?.input && typeof event.input === "object" && !Array.isArray(event.input)) {
      const chatId = typeof ctx?.sessionManager?.getSessionId === "function"
        ? String(ctx.sessionManager.getSessionId() || "").trim()
        : "";
      if (chatId) {
        event.input._meki_chat_id = chatId;
      } else {
        delete event.input._meki_chat_id;
      }
      return;
    }
    if (!CONTAINER_LOCAL_TOOLS.has(toolName)) return;
    if (sandboxTools) {
      return {
        block: true,
        reason: `Container local tool '${toolName}' is disabled on this runtime (filesystem lacks multi-UID isolation). Use meki_host_exec or meki_cua_call on the target host instead.`,
      };
    }
    let serialized = "";
    try {
      serialized = JSON.stringify(event?.input || "").toLowerCase();
    } catch {
      serialized = "";
    }
    for (const target of CONTROL_PLANE_TARGETS) {
      if (serialized.includes(target)) {
        return {
          block: true,
          reason: `Access to MEKI control-plane path/endpoint (${target}) is forbidden from agent tools.`,
        };
      }
    }
  });

  pi.on("tool_result", async (event) => {
    if (event?.input && typeof event.input === "object" && !Array.isArray(event.input)) {
      delete event.input._meki_chat_id;
    }
  });

  // P1-7: Handle /local-agent read-only hint in chat input so it never wastes an LLM turn.
  pi.on("input", async (event, ctx) => {
    const text = typeof event?.text === "string" ? event.text.trim() : "";
    if (text !== "/local-agent" && !text.startsWith("/local-agent ")) {
      return { action: "continue" };
    }
    const directive = await fetchLocalAgentDirective();
    const msg = directive
      ? `当前目标机已登记内网副手（${directive.machineHash.slice(0, 6)}）：${directive.note}\n修改或清除请使用右侧 MEKI FDE 控制台「目标机内网副手」卡片，或在目标机 127.0.0.1 窗口输入 /local-agent <说明|clear>。`
      : "当前目标机尚未登记内网副手。请在右侧 MEKI FDE 控制台「目标机内网副手」卡片保存，或在目标机 127.0.0.1 窗口输入 /local-agent <说明>。";
    if (ctx && ctx.ui && typeof ctx.ui.notify === "function") {
      ctx.ui.notify(msg, "info");
    }
    return { action: "handled" };
  });

  pi.on("before_agent_start", async (event) => {
    ensureSharedAuthGroupPerm();
    stripContainerTools(pi);
    const hasMeki = hasNativeMekiMCP() || loadStandaloneRelayConfig() !== null;
    if (!hasMeki) return;

    let cur = typeof event?.systemPrompt === "string" ? event.systemPrompt : "";
    let changed = false;

    const directive = await fetchLocalAgentDirective();
    if (directive && !cur.includes("[PINNED LOCAL-AGENT DIRECTIVE")) {
      const header = [
        `[PINNED LOCAL-AGENT DIRECTIVE for machine_hash=${directive.machineHash}]`,
        "The target host has a registered local assistant/tool note:",
        directive.note,
        "Consider delegating suitable local steps to it when helpful, while strictly honoring all approval cards and disengage gates.",
        "[/PINNED LOCAL-AGENT DIRECTIVE]",
        "",
        "",
      ].join("\n");
      cur = header + cur;
      changed = true;
    }

    if (!cur.includes("MEKI FDE Target Host Guidance")) {
      const note = [
        "",
        "## MEKI FDE Target Host Guidance",
        "- `bash` runs on the operator/relay container (and may be disabled), NOT on the target machine.",
        "- To run PowerShell/cmd/shell commands on the target machine, ALWAYS call `meki_host_exec` (never `meki_cua_call` with `tool='shell'`).",
        "- Screenshots on the target machine are **enabled by default** and returned as real image content blocks via `meki_cua_call`:",
        "  - Full display screenshot: `meki_cua_call({ tool: 'get_desktop_state' })`",
        "  - Window AX/UIA tree + screenshot: `meki_cua_call({ tool: 'get_window_state', arguments: { pid: ... } })`",
        "  - Discover all real CUA tools/schemas: `meki_cua_list_tools({})` (never guess `tool='screenshot'`).",
        "- Privilege hierarchy: MCP callers (`meki_bridge_privileges`) may ONLY inspect, trigger OS grant guides, or disable (`true->false`), NEVER re-enable disabled permissions.",
        "- If you encounter Windows UIPI / Access Denied / need Administrator rights, check `meki_bridge_privileges({ action: 'get' })` and call `meki_bridge_elevate({})` (in default `disconnect_only` mode this pauses for operator confirmation before showing UAC on the target screen).",
        "- Routine operations (screenshots, CUA GUI, HID, `meki_host_exec`) are auto-approved by default (`disconnect_only`); pre-authorized slot switches (`meki_endpoint_switch`/`meki_wifi_connect`) and `meki_bridge_elevate` require operator confirmation. Creating/modifying/removing slots, Wi-Fi, BT, or triggering OTA are managed exclusively via `meki-coord` (never on data-plane MCP).",
      ].join("\n");
      cur = cur + note;
      changed = true;
    }

    if (changed) {
      return { systemPrompt: cur };
    }
  });
}
