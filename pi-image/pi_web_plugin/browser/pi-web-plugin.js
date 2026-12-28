const PANEL_ID = "workspace.meki-fde";
const APP_PANEL_ID = "app.meki-fde";

function esc(s) {
  return String(s ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function getPeer(backend) {
  if (!backend || typeof backend.forScope !== "function") return null;
  try {
    return backend.forScope({ kind: "machine" });
  } catch {
    return null;
  }
}

async function callPeer(backend, op, input = {}) {
  const peer = getPeer(backend);
  if (!peer || typeof peer.request !== "function") {
    throw new Error("MEKI server plugin backend unavailable");
  }
  return peer.request(op, input);
}

let cachedSameOriginMode = null; // null | true | false

async function directFetchJSON(path, opts = {}) {
  const init = {
    method: opts.method || "GET",
    credentials: "same-origin",
    headers: {},
  };
  if (opts.body !== undefined) {
    init.headers["Content-Type"] = "application/json";
    init.body = JSON.stringify(opts.body);
  } else if (init.method !== "GET" && init.method !== "HEAD") {
    init.headers["Content-Type"] = "application/json";
    init.body = "{}";
  }
  const resp = await fetch(path, init);
  const text = await resp.text();
  let data = null;
  try {
    data = text ? JSON.parse(text) : {};
  } catch {
    data = { raw: text };
  }
  return { ok: resp.ok, status: resp.status, data };
}

async function detectDirectUnitd() {
  if (cachedSameOriginMode !== null) return cachedSameOriginMode;
  try {
    const r = await directFetchJSON("/api/meki/status");
    if (r.ok && r.data && typeof r.data === "object" && "brain_mode" in r.data) {
      cachedSameOriginMode = true;
      return true;
    }
    if (r.status === 404) {
      cachedSameOriginMode = false;
      return false;
    }
  } catch {
    // fallback below
  }
  cachedSameOriginMode = false;
  return false;
}

async function mekiRelayTool(backend, tool, args) {
  if (await detectDirectUnitd()) {
    const r = await directFetchJSON("/api/meki/relay-tool", {
      method: "POST",
      body: { tool, arguments: args || {} },
    });
    if (!r.ok) {
      return { ok: false, error: (r.data && (r.data.error || r.data.result?.error)) || `HTTP ${r.status}`, result: r.data?.result };
    }
    return { ok: Boolean(r.data?.ok), result: r.data?.result };
  }
  return callPeer(backend, "relayTool", { tool, arguments: args || {} });
}

async function mekiGetOverview(backend, includeSlots) {
  if (await detectDirectUnitd()) {
    const stRes = await directFetchJSON("/api/meki/status");
    if (!stRes.ok) {
      return { ok: false, connection: { mode: "unitd", source: "same_origin_cookie" }, error: stRes.data?.error || `HTTP ${stRes.status}` };
    }
    const info = {
      ok: true,
      connection: { mode: "unitd", source: "same_origin_cookie", unitd_url: window.location.origin, has_token: true },
      status: stRes.data,
    };
    const setRes = await directFetchJSON("/api/settings");
    if (setRes.ok && setRes.data) {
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
    if (includeSlots) {
      const [ep, wf, priv, la] = await Promise.all([
        mekiRelayTool(backend, "meki_endpoint_list", {}).catch((e) => ({ ok: false, error: String(e) })),
        mekiRelayTool(backend, "meki_wifi_list", {}).catch((e) => ({ ok: false, error: String(e) })),
        mekiRelayTool(backend, "meki_bridge_privileges", { action: "get" }).catch((e) => ({ ok: false, error: String(e) })),
        directFetchJSON("/api/meki/local-agent").catch((e) => ({ ok: false, data: { error: String(e) } })),
      ]);
      if (ep.ok) info.endpoints = ep.result?.data || ep.result;
      else info.endpoints_error = ep.error || ep.result?.error;
      if (wf.ok) info.wifis = wf.result?.data || wf.result;
      else info.wifis_error = wf.error || wf.result?.error;
      if (priv.ok) info.privileges = priv.result;
      if (la.ok) info.local_agent = la.data;
    }
    return info;
  }
  return callPeer(backend, "getOverview", { includeSlots });
}

async function mekiAction(backend, op, payload = {}) {
  if (await detectDirectUnitd()) {
    if (op === "disengage") {
      const r = await directFetchJSON("/api/meki/disengage", { method: "POST", body: { reason: String(payload.reason || "pi_web_plugin") } });
      return { ok: r.ok && r.data?.ok !== false, ...(r.data || {}) };
    }
    if (op === "resume") {
      const r = await directFetchJSON("/api/meki/resume", { method: "POST", body: { reason: String(payload.reason || "pi_web_plugin") } });
      return { ok: r.ok && r.data?.ok !== false, ...(r.data || {}) };
    }
    if (op === "setApprovalMode") {
      const r = await directFetchJSON("/api/meki/approval-mode", { method: "POST", body: { approval_mode: String(payload.approval_mode || "disconnect_only") } });
      return { ok: r.ok && r.data?.ok !== false, ...(r.data || {}) };
    }
    if (op === "resolveApproval") {
      const id = encodeURIComponent(String(payload.confirm_id || ""));
      const r = await directFetchJSON(`/api/meki/approvals/${id}`, { method: "POST", body: { approved: Boolean(payload.approved) } });
      return { ok: r.ok && r.data?.ok !== false, ...(r.data || {}) };
    }
    if (op === "confirmHost") {
      const r = await directFetchJSON("/api/meki/confirm-host", { method: "POST", body: { chat_id: String(payload.chat_id || "") } });
      return { ok: r.ok && r.data?.ok !== false, ...(r.data || {}) };
    }
    if (op === "setLocalAgent") {
      const r = await directFetchJSON("/api/meki/local-agent", { method: "POST", body: { note: String(payload.note || "") } });
      return { ok: r.ok && r.data?.ok !== false, ...(r.data || {}) };
    }
    if (op === "oauthAction") {
      const action = String(payload.action || "");
      if (action === "import_host") {
        const r = await directFetchJSON("/api/auth/import-host", { method: "POST", body: {} });
        return { ok: r.ok, ...(r.data || {}) };
      }
      if (action === "start") {
        const r = await directFetchJSON("/api/auth/oauth/start", { method: "POST", body: { provider: String(payload.provider || "") } });
        return { ok: r.ok, ...(r.data || {}) };
      }
      if (action === "callback") {
        const r = await directFetchJSON("/api/auth/oauth/callback", { method: "POST", body: { flow_id: String(payload.flow_id || ""), callback_url: String(payload.callback_url || "") } });
        return { ok: r.ok, ...(r.data || {}) };
      }
      if (action === "cancel") {
        const r = await directFetchJSON("/api/auth/oauth/cancel", { method: "POST", body: { flow_id: String(payload.flow_id || "") } });
        return { ok: r.ok, ...(r.data || {}) };
      }
    }
  }
  return callPeer(backend, op, payload);
}

class MekiFdeStatusBar extends HTMLElement {
  constructor() {
    super();
    this.attachShadow({ mode: "open" });
    this._backend = null;
    this._onOpenPanel = null;
    this._overview = null;
    this._timer = null;
    this._busy = false;
    this._err = "";
  }

  set backend(v) {
    if (this._backend === v) return;
    this._backend = v;
    if (this.isConnected) this._refresh();
  }

  get backend() {
    return this._backend;
  }

  set openPanel(fn) {
    this._onOpenPanel = fn;
  }

  connectedCallback() {
    this.shadowRoot.addEventListener("click", (ev) => {
      const btn = ev.target.closest("button[data-act]");
      if (!btn || btn.disabled) return;
      ev.stopPropagation();
      this._handleAction(btn.dataset.act, btn.dataset);
    });
    this._render();
    this._refresh();
    this._timer = setInterval(() => this._refresh(), 3000);
  }

  disconnectedCallback() {
    if (this._timer) {
      clearInterval(this._timer);
      this._timer = null;
    }
  }

  async _refresh() {
    if (!this._backend || this._busy) return;
    try {
      const ov = await mekiGetOverview(this._backend, false);
      this._overview = ov;
      this._err = ov && ov.ok === false ? String(ov.error || "") : "";
    } catch (e) {
      this._err = e instanceof Error ? e.message : String(e);
    }
    this._render();
  }

  async _handleAction(act, ds) {
    if (act === "open-panel") {
      if (typeof this._onOpenPanel === "function") this._onOpenPanel();
      return;
    }
    this._busy = true;
    this._render();
    try {
      if (act === "disengage") {
        await mekiAction(this._backend, "disengage", { reason: "pi_web_statusbar" });
      } else if (act === "resume") {
        await mekiAction(this._backend, "resume", { reason: "pi_web_statusbar" });
      } else if (act === "toggle-ss") {
        const cur = this._overview?.status?.bridge?.screenshots_enabled;
        await mekiRelayTool(this._backend, "meki_bridge_privileges", {
          action: "set",
          screenshots_enabled: cur === false ? true : false,
          scope: "global",
        });
      } else if (act === "elevate") {
        await mekiRelayTool(this._backend, "meki_bridge_elevate", {});
      } else if (act === "approve" || act === "reject") {
        await mekiAction(this._backend, "resolveApproval", {
          confirm_id: ds.cid || "",
          approved: act === "approve",
        });
      } else if (act === "confirm-host") {
        const chatId = ds.chatId || this._overview?.status?.host_rebind_chat_id || "";
        await mekiAction(this._backend, "confirmHost", { chat_id: chatId });
      }
    } catch (e) {
      this._err = e instanceof Error ? e.message : String(e);
    } finally {
      this._busy = false;
      await this._refresh();
    }
  }

  _render() {
    const st = this._overview?.status || {};
    const relay = st.relay || {};
    const br = st.bridge || {};
    const online = Boolean(relay.device_online || relay.mock_uart_online);
    const dis = Boolean(relay.disengaged);
    const rtt = typeof relay.rtt_ms === "number" && relay.rtt_ms > 0 ? ` ${relay.rtt_ms.toFixed(0)}ms` : "";
    const slotTxt = relay.slot_info_present && relay.active_slot >= 0 ? ` · #${relay.active_slot}${relay.slot_label ? " " + relay.slot_label : ""}` : "";
    const isAdmin = br.os_privilege === "admin";
    const ssOn = br.screenshots_enabled !== false;
    const ssLocalLock = !ssOn && br.screenshots_disabled_by === "target_local";
    const hostLabel = br.machine_label || st.machine_label || "";
    const pending = Array.isArray(st.pending_approvals) ? st.pending_approvals : [];
    const firstPending = pending[0];
    const rebindReq = Boolean(st.host_rebind_required);
    const localAgentActive = Boolean(st.local_agent_active);

    this.shadowRoot.innerHTML = `
      <style>
        :host { display: inline-flex; align-items: center; gap: 5px; font-size: 11px; flex-wrap: wrap; }
        .pill { display: inline-flex; align-items: center; gap: 4px; padding: 2px 7px; border-radius: 999px; border: 1px solid var(--pi-border, #30363d); color: var(--pi-text, #e6edf3); background: var(--pi-surface-2, #161b22); white-space: nowrap; }
        .ok { border-color: #2ea043; color: #7ee787; }
        .warn { border-color: #d29922; color: #f2cc60; }
        .bad { border-color: #f85149; color: #ff7b72; }
        button { font: inherit; font-size: 11px; border-radius: 6px; padding: 2px 7px; cursor: pointer; border: 1px solid var(--pi-border, #30363d); background: var(--pi-surface-2, #21262d); color: var(--pi-text, #e6edf3); white-space: nowrap; }
        button:hover:not(:disabled) { filter: brightness(1.12); }
        button:disabled { opacity: 0.5; cursor: not-allowed; }
        .btn-red { background: #da3633; border-color: #f85149; color: #fff; font-weight: 600; }
        .btn-green { background: #238636; border-color: #2ea043; color: #fff; font-weight: 600; }
        .btn-amber { border-color: #d29922; color: #f2cc60; }
      </style>
      <span class="pill ${online ? "ok" : "bad"}">${online ? "S31 在线" + esc(rtt) : "S31 离线"}${esc(slotTxt)}</span>
      ${hostLabel ? `<span class="pill ${isAdmin ? "ok" : ""}">${esc(hostLabel)} · ${isAdmin ? "Admin" : (br.elevating ? "提权中…" : "User")}</span>` : ""}
      ${localAgentActive ? `<span class="pill ok" title="${esc(st.local_agent_note || "")}">内网副手</span>` : ""}
      ${rebindReq ? `<button class="btn-amber" data-act="confirm-host" data-chat-id="${esc(st.host_rebind_chat_id || "")}">确认绑定此会话</button>` : ""}
      ${online ? `<button data-act="toggle-ss" ${ssLocalLock ? "disabled title='已在目标机127.0.0.1窗口锁定关闭，仅可在目标机恢复'" : "title='截图默认开启，点击可全局关闭/开启'"}>截图:${ssOn ? "开" : (ssLocalLock ? "本机锁" : "关")}</button>` : ""}
      ${online && !isAdmin ? `<button class="btn-amber" data-act="elevate" ${br.elevating ? "disabled" : ""}>提权Admin</button>` : ""}
      ${firstPending ? `<span class="pill warn">待确认:${esc(firstPending.title || "改配")}</span><button class="btn-green" data-act="approve" data-cid="${esc(firstPending.confirm_id)}">批准</button><button data-act="reject" data-cid="${esc(firstPending.confirm_id)}">拒绝</button>` : ""}
      ${dis
        ? `<button class="btn-green" data-act="resume">解除急停</button>`
        : `<button class="btn-red" data-act="disengage">急停</button>`}
      <button data-act="open-panel">MEKI</button>
    `;
  }
}

class MekiFdePanel extends HTMLElement {
  constructor() {
    super();
    this.attachShadow({ mode: "open" });
    this._backend = null;
    this._overview = null;
    this._notice = "";
    this._error = "";
    this._oauthFlowId = "";
    this._oauthInfo = "";
    this._timer = null;
    this._loading = false;
    this._shellBuilt = false;
    this._connSeeded = false;
    this._scopeDirty = false;
    this._oauthProvsKey = "";
  }

  set backend(v) {
    if (this._backend === v) return;
    this._backend = v;
    if (this.isConnected) this._load(true);
  }

  get backend() {
    return this._backend;
  }

  connectedCallback() {
    this._ensureShell();
    this.shadowRoot.addEventListener("click", (ev) => {
      const btn = ev.target.closest("button[data-act]");
      if (!btn || btn.disabled) return;
      this._handleClick(btn.dataset.act, btn.dataset);
    });
    this.shadowRoot.addEventListener("change", (ev) => {
      const el = ev.target;
      if (el && el.id === "meki-approval-mode") {
        this._setApprovalMode(el.value);
      } else if (el && el.id === "meki-priv-scope") {
        this._scopeDirty = true;
      }
    });
    this._renderDynamic();
    this._load(true);
    this._timer = setInterval(() => this._load(false), 5000);
  }

  disconnectedCallback() {
    if (this._timer) {
      clearInterval(this._timer);
      this._timer = null;
    }
  }

  // P1-5: Build static shell & input controls ONCE so 5s polling never destroys active inputs.
  _ensureShell() {
    if (this._shellBuilt) return;
    this._shellBuilt = true;
    this.shadowRoot.innerHTML = `
      <style>
        :host { display: block; padding: 14px; color: var(--pi-text, #e6edf3); font-family: inherit; font-size: 13px; overflow-y: auto; max-height: 100%; box-sizing: border-box; }
        .grid { display: grid; gap: 12px; max-width: 980px; }
        .card { border: 1px solid var(--pi-border, #30363d); border-radius: 10px; padding: 12px 14px; background: var(--pi-surface, #161b22); }
        h2 { margin: 0 0 8px; font-size: 15px; display: flex; align-items: center; gap: 8px; justify-content: space-between; }
        h3 { margin: 0 0 8px; font-size: 13px; }
        .row { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; }
        .pill { padding: 2px 8px; border-radius: 999px; font-size: 11px; border: 1px solid var(--pi-border, #30363d); }
        .ok { border-color: #2ea043; color: #7ee787; }
        .warn { border-color: #d29922; color: #f2cc60; }
        .bad { border-color: #f85149; color: #ff7b72; }
        button { font: inherit; font-size: 12px; border-radius: 6px; padding: 5px 10px; border: 1px solid var(--pi-border, #30363d); background: var(--pi-surface-2, #21262d); color: var(--pi-text, #e6edf3); cursor: pointer; }
        button:hover:not(:disabled) { filter: brightness(1.1); }
        button:disabled { opacity: 0.5; cursor: not-allowed; }
        .btn-red { background: #da3633; border-color: #f85149; color: #fff; font-weight: 600; }
        .btn-green { background: #238636; border-color: #2ea043; color: #fff; font-weight: 600; }
        .btn-primary { background: #1f6feb; border-color: #388bfd; color: #fff; }
        input, select { background: var(--pi-bg, #0d1117); color: var(--pi-text, #e6edf3); border: 1px solid var(--pi-border, #30363d); border-radius: 6px; padding: 5px 8px; font-size: 12px; }
        table { width: 100%; border-collapse: collapse; font-size: 12px; margin-top: 6px; }
        th, td { text-align: left; padding: 5px 6px; border-bottom: 1px solid var(--pi-border, #30363d); }
        .msg { padding: 7px 10px; border-radius: 6px; font-size: 12px; }
        .msg.err { background: rgba(248,81,73,0.15); border: 1px solid #f85149; color: #ffb3ad; }
        .msg.ok { background: rgba(46,160,67,0.15); border: 1px solid #2ea043; color: #9be9a8; }
        .muted { color: var(--pi-muted, #8b949e); font-size: 12px; }
      </style>
      <div class="grid">
        <div class="card">
          <h2>
            <span>MEKI FDE 硬件控制台</span>
            <span class="row">
              <button data-act="refresh">刷新</button>
              <span id="dyn-disengage-btn"></span>
            </span>
          </h2>
          <div id="dyn-header-pills" class="row"></div>
          <div id="dyn-alerts"></div>
        </div>

        <div id="dyn-rebind"></div>
        <div id="dyn-pending"></div>

        <div class="card">
          <h3>工具审批粒度 & 目标机权限提权（默认全局开启截图与本机命令）</h3>
          <div class="row" style="margin-bottom:10px;">
            <label for="meki-approval-mode">审批模式：</label>
            <select id="meki-approval-mode">
              <option value="disconnect_only">常规操作免审批 · 仅断联改配与提权确认（默认）</option>
              <option value="off">全部免审批（仅保留急停）</option>
              <option value="strict">严格模式（全部受保护操作逐项确认）</option>
            </select>
          </div>
          <div class="row">
            <span id="dyn-priv-pill" class="pill warn">目标机 OS 权限: 检测中</span>
            <label for="meki-priv-scope">作用范围:</label>
            <select id="meki-priv-scope">
              <option value="global">全局（推荐）</option>
              <option value="session">仅当前会话</option>
            </select>
            <span id="dyn-priv-buttons" class="row"></span>
          </div>
          <div class="muted" style="margin-top:6px;">
            提示：目标机 127.0.0.1 窗口关闭的权限锁仅可在目标机本机恢复；MCP Agent 只能收紧不能放开权限；Windows 提权（meki_bridge_elevate）在默认 disconnect_only 模式下会先弹确认卡再触发 UAC。
          </div>
        </div>

        <div class="card" id="local-agent-card">
          <h3>目标机内网副手（/local-agent · 仅存 meki-pi，零目标机落盘）</h3>
          <div id="dyn-local-agent-status" class="muted" style="margin-bottom:6px;">当前未登记</div>
          <div class="row">
            <input id="meki-local-agent-input" placeholder="例如：本机 D:\\tools\\ops.exe 可查询内网工单..." style="flex:1;min-width:240px;" />
            <button class="btn-primary" data-act="local-agent-save">保存内网副手</button>
            <button data-act="local-agent-clear">清除</button>
          </div>
        </div>

        <div class="card">
          <h3>S31 端点槽位（16 槽 · 白名单切换）</h3>
          <div id="dyn-coord-banner-ep" class="muted" style="margin-bottom:6px;"></div>
          <table>
            <thead><tr><th>槽位</th><th>标签</th><th>类型</th><th>URL</th><th>OS</th><th>操作</th></tr></thead>
            <tbody id="dyn-ep-tbody"></tbody>
          </table>
          <div id="ep-admin-form" class="row" style="margin-top:8px;display:none;">
            <input id="ep-slot" type="number" min="0" max="15" value="0" style="width:60px;" placeholder="槽位" />
            <input id="ep-label" placeholder="标签" style="width:110px;" />
            <select id="ep-kind"><option value="pi">pi</option><option value="mcp">mcp</option><option value="k1_audio">k1_audio</option><option value="webkvm">webkvm</option></select>
            <input id="ep-url" placeholder="ws://.../ws/device" style="flex:1;min-width:180px;" />
            <select id="ep-os"><option value="ps">ps (Windows)</option><option value="win">win</option><option value="posix">posix</option></select>
            <input id="ep-token" type="password" placeholder="Device Token（留空保留）" style="width:140px;" />
            <button data-act="ep-save">保存槽位</button>
          </div>
        </div>

        <div class="card">
          <h3>S31 Wi-Fi 槽位（8 槽 · 白名单连接）</h3>
          <div id="dyn-coord-banner-wf" class="muted" style="margin-bottom:6px;"></div>
          <table>
            <thead><tr><th>槽位</th><th>SSID</th><th>状态</th><th>操作</th></tr></thead>
            <tbody id="dyn-wf-tbody"></tbody>
          </table>
          <div id="wf-admin-form" class="row" style="margin-top:8px;display:none;">
            <input id="wf-slot" type="number" min="0" max="7" value="0" style="width:60px;" />
            <input id="wf-ssid" placeholder="SSID" style="width:180px;" />
            <input id="wf-pw" type="password" placeholder="密码（留空保留）" style="width:160px;" />
            <button data-act="wifi-save">保存 Wi-Fi</button>
          </div>
        </div>

        <div class="card" id="oauth-card">
          <h3>凭据与无头 Docker OAuth（复用本机 Pi 凭据）</h3>
          <div id="dyn-oauth-meta" class="row" style="margin-bottom:8px;"></div>
          <div class="row">
            <select id="meki-oauth-prov"></select>
            <button data-act="oauth-start">1. 生成授权链接</button>
            <input id="meki-oauth-cb" placeholder="2. 粘贴回调 URL" style="flex:1;min-width:200px;" />
            <button data-act="oauth-submit">提交回调</button>
          </div>
          <div id="dyn-oauth-info" class="muted" style="margin-top:6px;word-break:break-all;"></div>
        </div>

        <div class="card">
          <h3>插件后端连接（用于独立 PI WEB 宿主机接入 meki-mcp）</h3>
          <div class="row">
            <select id="conn-mode">
              <option value="unitd">unitd (meki-pi 本机托管)</option>
              <option value="relay">relay (远程 meki-mcp 直连)</option>
            </select>
            <input id="conn-url" placeholder="http://127.0.0.1:8080 或 http://192.0.2.10:18181" style="flex:1;min-width:220px;" />
            <input id="conn-token" type="password" placeholder="Token（留空保留）" style="width:180px;" />
            <button data-act="save-conn">保存连接</button>
          </div>
        </div>
      </div>
    `;
  }

  async _load(includeSlots) {
    if (!this._backend || this._loading) return;
    this._loading = true;
    try {
      const ov = await mekiGetOverview(this._backend, includeSlots);
      if (includeSlots || !this._overview) {
        this._overview = ov;
      } else {
        const freshBridge = ov?.status?.bridge;
        this._overview = {
          ...this._overview,
          ...ov,
          endpoints: ov.endpoints || this._overview.endpoints,
          wifis: ov.wifis || this._overview.wifis,
          privileges: freshBridge
            ? { ...(this._overview.privileges || {}), ...freshBridge }
            : (ov.privileges || this._overview.privileges),
          local_agent: ov.local_agent || this._overview.local_agent,
        };
      }
      if (ov && ov.ok === false) this._error = String(ov.error || "连接失败");
      else this._error = "";
    } catch (e) {
      this._error = e instanceof Error ? e.message : String(e);
    } finally {
      this._loading = false;
      this._renderDynamic();
    }
  }

  _val(id) {
    const el = this.shadowRoot.getElementById(id);
    return el ? String(el.value || "").trim() : "";
  }

  async _setApprovalMode(mode) {
    try {
      const r = await mekiAction(this._backend, "setApprovalMode", { approval_mode: mode });
      if (!r.ok) throw new Error(r.error || "修改失败");
      this._notice = `审批策略已更新为：${mode}`;
      await this._load(false);
    } catch (e) {
      this._error = e instanceof Error ? e.message : String(e);
      this._renderDynamic();
    }
  }

  async _handleClick(act, ds) {
    this._error = "";
    this._notice = "";
    try {
      if (act === "refresh") {
        await this._load(true);
        return;
      }
      if (act === "disengage") {
        const r = await mekiAction(this._backend, "disengage", { reason: "pi_web_panel" });
        this._notice = r.ok ? "已触发硬件/软件急停锁止" : `急停返回异常：${r.error || ""}`;
      } else if (act === "resume") {
        const r = await mekiAction(this._backend, "resume", { reason: "pi_web_panel" });
        this._notice = r.ok ? "已解除急停" : `解除失败：${r.error || ""}`;
      } else if (act === "confirm-host") {
        const chatId = ds.chatId || this._overview?.status?.host_rebind_chat_id || "";
        const r = await mekiAction(this._backend, "confirmHost", { chat_id: chatId });
        this._notice = r.ok ? "已仅将当前被拦截会话绑定到新目标机" : `确认失败：${r.error || ""}`;
      } else if (act === "local-agent-save") {
        const note = this._val("meki-local-agent-input");
        const r = await mekiAction(this._backend, "setLocalAgent", { note });
        this._notice = r.ok ? "已保存内网副手说明（仅保存在 meki-pi）" : `保存失败：${r.error || ""}`;
      } else if (act === "local-agent-clear") {
        const r = await mekiAction(this._backend, "setLocalAgent", { note: "" });
        if (r.ok) {
          const inp = this.shadowRoot.getElementById("meki-local-agent-input");
          if (inp) inp.value = "";
        }
        this._notice = r.ok ? "已清除内网副手登记" : `清除失败：${r.error || ""}`;
      } else if (act === "approve" || act === "reject") {
        const r = await mekiAction(this._backend, "resolveApproval", {
          confirm_id: ds.cid || "",
          approved: act === "approve",
        });
        this._notice = r.ok ? (act === "approve" ? "已批准" : "已拒绝") : `操作失败：${r.error || ""}`;
      } else if (act === "priv-toggle") {
        const field = ds.field;
        const val = ds.val === "true";
        const scope = this._val("meki-priv-scope") || "global";
        const r = await mekiRelayTool(this._backend, "meki_bridge_privileges", {
          action: "set",
          [field]: val,
          scope,
        });
        if (!r.ok) this._error = r.error || r.result?.error || "更新失败";
        else {
          this._scopeDirty = false;
          this._notice = `权限已更新（范围: ${scope}）`;
        }
      } else if (act === "grant-os-perms") {
        const r = await mekiRelayTool(this._backend, "meki_bridge_privileges", {
          action: "grant_os_permissions",
          scope: "global",
        });
        this._notice = r.ok ? (r.result?.grant_os_permissions_note || "已触发系统录屏/辅助功能权限引导") : `引导失败：${r.error || ""}`;
      } else if (act === "elevate") {
        const r = await mekiRelayTool(this._backend, "meki_bridge_elevate", {});
        this._notice = r.ok ? (r.result?.message || "已在目标机弹出管理员提权确认框") : `提权失败：${r.error || ""}`;
      } else if (act === "ep-switch") {
        const slot = Number(ds.slot);
        const r = await mekiRelayTool(this._backend, "meki_endpoint_switch", { slot });
        this._notice = r.ok ? `已切换到端点槽位 #${slot}` : `切换失败：${r.error || ""}`;
      } else if (act === "ep-save") {
        const args = {
          slot: Number(this._val("ep-slot")),
          label: this._val("ep-label"),
          kind: this._val("ep-kind") || "pi",
          url: this._val("ep-url"),
          bootstrap_os: this._val("ep-os") || "ps",
          enabled: true,
        };
        const tok = this._val("ep-token");
        if (tok) args.token = tok;
        const r = await mekiRelayTool(this._backend, "meki_endpoint_upsert", args);
        this._notice = r.ok ? `已保存端点槽位 #${args.slot}` : `保存失败：${r.error || ""}`;
      } else if (act === "wifi-connect") {
        const slot = Number(ds.slot);
        const r = await mekiRelayTool(this._backend, "meki_wifi_connect", { slot });
        this._notice = r.ok ? `已触发 Wi-Fi 槽位 #${slot} 重连` : `连接失败：${r.error || ""}`;
      } else if (act === "wifi-save") {
        const args = { slot: Number(this._val("wf-slot")), ssid: this._val("wf-ssid"), enabled: true };
        const pw = this._val("wf-pw");
        if (pw) args.password = pw;
        const r = await mekiRelayTool(this._backend, "meki_wifi_upsert", args);
        this._notice = r.ok ? `已保存 Wi-Fi 槽位 #${args.slot}` : `保存失败：${r.error || ""}`;
      } else if (act === "oauth-import-host") {
        const r = await mekiAction(this._backend, "oauthAction", { action: "import_host" });
        if (r.ok) {
          const extra = r.notice ? `；${r.notice}` : "";
          this._notice = `已导入 ${r.imported || 0} 个宿主凭据（重启 sessiond 后生效）${extra}`;
        } else {
          this._notice = `导入失败：${r.error || ""}`;
        }
      } else if (act === "oauth-start") {
        const prov = this._val("meki-oauth-prov");
        const r = await mekiAction(this._backend, "oauthAction", { action: "start", provider: prov });
        this._oauthFlowId = r.flow_id || "";
        this._oauthInfo = r.auth_url ? `授权链接：${r.auth_url}` : (r.error || r.status || "");
      } else if (act === "oauth-submit") {
        const r = await mekiAction(this._backend, "oauthAction", {
          action: "callback",
          flow_id: this._oauthFlowId,
          callback_url: this._val("meki-oauth-cb"),
        });
        this._oauthInfo = `状态：${r.status || (r.ok ? "ok" : "failed")} ${r.error || ""}`;
      } else if (act === "save-conn") {
        const mode = this._val("conn-mode");
        const payload = mode === "relay"
          ? { mode: "relay", relayUrl: this._val("conn-url"), mcpToken: this._val("conn-token") }
          : { mode: "unitd", unitdUrl: this._val("conn-url"), adminToken: this._val("conn-token") };
        const r = await callPeer(this._backend, "saveConnectionConfig", payload);
        this._notice = r.ok ? "连接配置已保存（0600）" : `保存失败：${r.error || ""}`;
      }
      await this._load(true);
    } catch (e) {
      this._error = e instanceof Error ? e.message : String(e);
      this._renderDynamic();
    }
  }

  _renderDynamic() {
    this._ensureShell();
    const ov = this._overview || {};
    const conn = ov.connection || {};
    const st = ov.status || {};
    const relay = st.relay || {};
    const br = { ...(ov.privileges || {}), ...(st.bridge || {}) };
    const settings = ov.settings || {};
    const approvalMode = st.approval_mode || settings.approval_mode || "disconnect_only";
    const pending = Array.isArray(st.pending_approvals) ? st.pending_approvals : [];
    const eps = (ov.endpoints && Array.isArray(ov.endpoints.slots)) ? ov.endpoints.slots : [];
    const wfs = (ov.wifis && Array.isArray(ov.wifis.slots)) ? ov.wifis.slots : [];
    const online = Boolean(relay.device_online || relay.mock_uart_online);
    const dis = Boolean(relay.disengaged);
    const isAdmin = br.os_privilege === "admin";
    const ssOn = br.screenshots_enabled !== false;
    const execOn = br.host_exec_enabled !== false;
    const ssLock = br.screenshots_disabled_by || "";
    const heLock = br.host_exec_disabled_by || "";
    const scope = br.privilege_scope || "global";
    const activeEl = this.shadowRoot.activeElement;

    const disBtnEl = this.shadowRoot.getElementById("dyn-disengage-btn");
    if (disBtnEl) {
      disBtnEl.innerHTML = dis
        ? `<button class="btn-green" data-act="resume">解除急停 (Resume)</button>`
        : `<button class="btn-red" data-act="disengage">急停 (Disengage)</button>`;
    }

    const pillsEl = this.shadowRoot.getElementById("dyn-header-pills");
    if (pillsEl) {
      const partInfo = relay.device_running_partition ? ` · ${relay.device_running_partition}` : "";
      const fwInfo = relay.device_fw ? ` (${relay.device_fw}${partInfo})` : "";
      const ip6Pill = relay.device_ip6 ? `<span class="pill ${relay.device_ip6_global ? "ok" : ""}">IPv6: ${esc(relay.device_ip6)}${relay.device_ip6_global ? "" : " (LL)"}</span>` : "";
      const mngPill = relay.device_managed_mode ? `<span class="pill ok">受管: meki-coord</span>` : `<span class="pill">数据面极简模式</span>`;
      pillsEl.innerHTML = `
        <span class="pill ${online ? "ok" : "bad"}">S31: ${online ? "在线" : "离线"}${typeof relay.rtt_ms === "number" && relay.rtt_ms > 0 ? ` (${relay.rtt_ms.toFixed(1)} ms)` : ""}${esc(fwInfo)}</span>
        ${mngPill}
        ${ip6Pill}
        <span class="pill">连接模式: ${esc(conn.mode || "unconfigured")}</span>
        <span class="pill ${dis ? "bad" : "ok"}">${dis ? "已急停锁止" : "正常运行"}</span>
        <span class="pill">租约: ${esc(relay.lease_owner || "无")}</span>
        <span class="pill">${esc(br.machine_label || st.machine_label || "未连接目标机")}</span>
      `;
    }

    const alertsEl = this.shadowRoot.getElementById("dyn-alerts");
    if (alertsEl) {
      alertsEl.innerHTML = `
        ${this._error ? `<div class="msg err" style="margin-top:8px;">${esc(this._error)}</div>` : ""}
        ${this._notice ? `<div class="msg ok" style="margin-top:8px;">${esc(this._notice)}</div>` : ""}
      `;
    }

    const rebindEl = this.shadowRoot.getElementById("dyn-rebind");
    if (rebindEl) {
      if (st.host_rebind_required) {
        const fromS = String(st.host_rebind_from || "").slice(0, 6) || "旧设备";
        const toS = String(st.host_rebind_to || "").slice(0, 6) || "新设备";
        const chatId = String(st.host_rebind_chat_id || "");
        const chatS = chatId ? `会话 <code>${esc(chatId.slice(0, 8))}</code>` : "当前会话";
        rebindEl.innerHTML = `
          <div class="card" style="border-color:#d29922;">
            <h3>检测到跨目标机调用已拦截（按会话隔离）</h3>
            <div class="row" style="justify-content:space-between;">
              <span class="muted">${chatS} 先前绑定在 <code>${esc(fromS)}</code>，本次尝试在 <code>${esc(toS)}</code> 上执行受保护工具已被拦截。确认后仅改绑该会话。</span>
              <button class="btn-primary" data-act="confirm-host" data-chat-id="${esc(chatId)}">仅将此会话绑定到新目标机</button>
            </div>
          </div>`;
      } else {
        rebindEl.innerHTML = "";
      }
    }

    const pendingEl = this.shadowRoot.getElementById("dyn-pending");
    if (pendingEl) {
      pendingEl.innerHTML = pending.length > 0 ? `
        <div class="card" style="border-color:#d29922;">
          <h3>待确认操作（防断联/提权保护 · ${pending.length}）</h3>
          ${pending.map((p) => `
            <div class="row" style="justify-content:space-between;padding:6px 0;border-bottom:1px solid var(--pi-border,#30363d);">
              <div>
                <strong>${esc(p.title)}</strong>
                <div class="muted">${esc(p.summary)}</div>
              </div>
              <span class="row">
                <button class="btn-green" data-act="approve" data-cid="${esc(p.confirm_id)}">批准</button>
                <button data-act="reject" data-cid="${esc(p.confirm_id)}">拒绝</button>
              </span>
            </div>`).join("")}
        </div>` : "";
    }

    const modeSel = this.shadowRoot.getElementById("meki-approval-mode");
    if (modeSel) {
      modeSel.disabled = conn.mode !== "unitd";
      if (activeEl !== modeSel) modeSel.value = approvalMode;
    }

    const scopeSel = this.shadowRoot.getElementById("meki-priv-scope");
    if (scopeSel && !this._scopeDirty && activeEl !== scopeSel) {
      scopeSel.value = scope;
    }

    const privPill = this.shadowRoot.getElementById("dyn-priv-pill");
    if (privPill) {
      privPill.className = `pill ${isAdmin ? "ok" : "warn"}`;
      privPill.textContent = `目标机 OS 权限: ${isAdmin ? "Administrator / root" : (br.elevating ? "提权中…" : "普通用户")}`;
    }

    const privBtns = this.shadowRoot.getElementById("dyn-priv-buttons");
    if (privBtns) {
      const ssLockedLocal = !ssOn && ssLock === "target_local";
      const heLockedLocal = !execOn && heLock === "target_local";
      const ssTxt = ssOn ? "截图: 已开启 (点此关闭)" : (ssLockedLocal ? "截图: 已关闭 (目标机本机锁定)" : "截图: 已关闭 (远端锁·点此开启)");
      const heTxt = execOn ? "本机命令: 已开启 (点此关闭)" : (heLockedLocal ? "本机命令: 已关闭 (目标机本机锁定)" : "本机命令: 已关闭 (远端锁·点此开启)");
      privBtns.innerHTML = `
        <button data-act="priv-toggle" data-field="screenshots_enabled" data-val="${ssOn ? "false" : "true"}" ${ssLockedLocal ? "disabled title='已在目标机 127.0.0.1 窗口关闭，仅可在目标机本机恢复'" : ""}>${ssTxt}</button>
        <button data-act="priv-toggle" data-field="host_exec_enabled" data-val="${execOn ? "false" : "true"}" ${heLockedLocal ? "disabled title='已在目标机 127.0.0.1 窗口关闭，仅可在目标机本机恢复'" : ""}>${heTxt}</button>
        <button data-act="grant-os-perms">macOS/Wayland 系统授权引导</button>
        ${!isAdmin ? `<button class="btn-primary" data-act="elevate" ${br.elevating ? "disabled" : ""}>以管理员身份提权重启 (UAC/Admin)</button>` : ""}
      `;
    }

    const laCard = this.shadowRoot.getElementById("local-agent-card");
    if (laCard) {
      laCard.style.display = conn.mode === "unitd" ? "" : "none";
    }
    const laStatus = this.shadowRoot.getElementById("dyn-local-agent-status");
    if (laStatus) {
      const laNote = (ov.local_agent && ov.local_agent.note) || st.local_agent_note || "";
      const laActive = Boolean((ov.local_agent && ov.local_agent.active) || st.local_agent_active);
      laStatus.textContent = laActive ? `已登记（每轮自动注入）：${laNote}` : "当前目标机尚未登记内网副手";
    }

    const canDeviceAdmin = Boolean(st.can_device_admin && !relay.device_managed_mode);
    const coordUrl = String(st.device_coord_url || relay.device_coord_url || "").trim();
    const coordHint = coordUrl
      ? `受管隔离模式：新增、修改或删除槽位及签名 OTA 请前往中心控制面 meki-coord 管理（<a href="${esc(coordUrl)}" target="_blank" rel="noopener noreferrer" style="color:#58a6ff;">${esc(coordUrl)}</a>）；本数据面仅允许在已授权槽位间切换。`
      : `受管隔离模式：新增、修改或删除槽位、Wi-Fi 及签名 OTA 请前往中心控制面 meki-coord 管理（离线可经 S31 本地串口救生艇维护）；本数据面仅允许在已授权槽位间切换。`;
    const epForm = this.shadowRoot.getElementById("ep-admin-form");
    if (epForm) epForm.style.display = canDeviceAdmin ? "" : "none";
    const wfForm = this.shadowRoot.getElementById("wf-admin-form");
    if (wfForm) wfForm.style.display = canDeviceAdmin ? "" : "none";
    const epBanner = this.shadowRoot.getElementById("dyn-coord-banner-ep");
    if (epBanner) epBanner.innerHTML = canDeviceAdmin ? "⚠️ 未托管实验室直管模式（仅当 S31 未绑定 meki-coord 且显式开启逃生开关时可见）" : coordHint;
    const wfBanner = this.shadowRoot.getElementById("dyn-coord-banner-wf");
    if (wfBanner) wfBanner.innerHTML = canDeviceAdmin ? "⚠️ 未托管实验室直管模式" : "仅允许连接到控制面或本地救生艇已预置保存的 Wi-Fi 槽位。";

    const epBody = this.shadowRoot.getElementById("dyn-ep-tbody");
    if (epBody) {
      epBody.innerHTML = eps.length === 0
        ? `<tr><td colspan="6" class="muted">${esc(ov.endpoints_error || "暂无数据（确认 S31 在线后刷新）")}</td></tr>`
        : eps.filter((s) => s.enabled || s.url).map((s) => `
            <tr>
              <td>#${esc(s.slot)}${s.slot === ov.endpoints?.effective_active ? " ★" : ""}</td>
              <td>${esc(s.label)}</td>
              <td>${esc(s.kind)}</td>
              <td><code>${esc(s.url)}</code></td>
              <td>${esc(s.bootstrap_os)}</td>
              <td><button data-act="ep-switch" data-slot="${esc(s.slot)}">切换</button></td>
            </tr>`).join("");
    }

    const wfBody = this.shadowRoot.getElementById("dyn-wf-tbody");
    if (wfBody) {
      wfBody.innerHTML = wfs.length === 0
        ? `<tr><td colspan="4" class="muted">${esc(ov.wifis_error || "暂无数据")}</td></tr>`
        : wfs.filter((w) => w.enabled || w.ssid).map((w) => `
            <tr>
              <td>#${esc(w.slot)}</td>
              <td>${esc(w.ssid)}</td>
              <td>${w.enabled ? "启用" : "禁用"}</td>
              <td><button data-act="wifi-connect" data-slot="${esc(w.slot)}">连接</button></td>
            </tr>`).join("");
    }

    const oauthCard = this.shadowRoot.getElementById("oauth-card");
    if (oauthCard) oauthCard.style.display = conn.mode === "unitd" ? "" : "none";
    const oauthMeta = this.shadowRoot.getElementById("dyn-oauth-meta");
    if (oauthMeta) {
      const accts = (settings.oauth_accounts || []).map((a) => esc(a.provider)).join(", ") || "无";
      oauthMeta.innerHTML = `
        <span class="muted">已识别账号：${accts}</span>
        ${settings.host_auth_available ? `<button data-act="oauth-import-host">从宿主只读目录重新导入</button>` : ""}
      `;
    }
    const provSel = this.shadowRoot.getElementById("meki-oauth-prov");
    const provs = settings.oauth_providers || ["openai-codex", "google-ai-ultra", "anthropic", "openrouter"];
    const provsKey = provs.join(",");
    if (provSel && this._oauthProvsKey !== provsKey) {
      this._oauthProvsKey = provsKey;
      provSel.innerHTML = provs.map((p) => `<option value="${esc(p)}">${esc(p)}</option>`).join("");
    }
    const oauthInfo = this.shadowRoot.getElementById("dyn-oauth-info");
    if (oauthInfo) oauthInfo.textContent = this._oauthInfo || "";

    if (!this._connSeeded && conn.mode) {
      this._connSeeded = true;
      const cm = this.shadowRoot.getElementById("conn-mode");
      const cu = this.shadowRoot.getElementById("conn-url");
      const ct = this.shadowRoot.getElementById("conn-token");
      if (cm && activeEl !== cm) cm.value = conn.mode === "relay" ? "relay" : "unitd";
      if (cu && activeEl !== cu && !cu.value) cu.value = conn.relay_url || conn.unitd_url || "";
      if (ct && conn.token_mask) ct.placeholder = conn.token_mask;
    }
  }
}

function ensureElements() {
  if (!customElements.get("meki-fde-status-bar")) {
    customElements.define("meki-fde-status-bar", MekiFdeStatusBar);
  }
  if (!customElements.get("meki-fde-panel")) {
    customElements.define("meki-fde-panel", MekiFdePanel);
  }
}

const plugin = {
  apiVersion: 5,
  name: "MEKI FDE",
  activate({ runtimePluginId, html, svg }) {
    ensureElements();
    const qualifiedWorkspacePanel = `${runtimePluginId}:${PANEL_ID}`;
    const icon = svg`
      <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
        <rect x="4" y="4" width="16" height="16" rx="3"></rect>
        <path d="M9 12h6M12 9v6"></path>
      </svg>
    `;

    return {
      contributions: {
        actions: [
          {
            id: "meki.open-panel",
            title: "打开 MEKI FDE 控制台",
            description: "硬件状态、目标机提权、截图开关、多槽位与急停",
            group: "MEKI FDE",
            run: (ctx) => {
              if (ctx.state.selectedWorkspace && typeof ctx.selectWorkspaceTool === "function") {
                ctx.selectWorkspaceTool(qualifiedWorkspacePanel);
              } else if (typeof ctx.navigate === "function") {
                ctx.navigate({ view: "workspace", tool: qualifiedWorkspacePanel }, { mode: "patch" });
              }
            },
          },
          {
            id: "meki.disengage",
            title: "MEKI 一键急停 (Disengage)",
            description: "立即释放物理 HID 并锁止目标机操控",
            group: "MEKI FDE",
            run: (ctx) => mekiAction(ctx.backend, "disengage", { reason: "palette_panic" }),
          },
          {
            id: "meki.resume",
            title: "MEKI 解除急停 (Resume)",
            description: "解除硬件/软件急停锁止",
            group: "MEKI FDE",
            run: (ctx) => mekiAction(ctx.backend, "resume", { reason: "palette_resume" }),
          },
          {
            id: "meki.elevate",
            title: "MEKI 提权目标机为管理员",
            description: "触发目标机 UAC/Admin 提权重启",
            group: "MEKI FDE",
            run: (ctx) => mekiRelayTool(ctx.backend, "meki_bridge_elevate", {}),
          },
        ],
        workspaceLabels: [
          {
            id: "workspace.meki-status",
            items: (ctx) => [
              {
                type: "render",
                render: () => html`<meki-fde-status-bar
                  .backend=${ctx.backend}
                  .openPanel=${() => ctx.selectWorkspaceTool(qualifiedWorkspacePanel)}
                ></meki-fde-status-bar>`,
              },
            ],
          },
        ],
        workspacePanels: [
          {
            id: PANEL_ID,
            title: "MEKI FDE",
            icon,
            order: 15,
            render: (ctx) => html`<meki-fde-panel .backend=${ctx.backend}></meki-fde-panel>`,
          },
        ],
        applicationPanels: [
          {
            id: APP_PANEL_ID,
            title: "MEKI FDE",
            icon,
            order: 15,
            render: (ctx) => html`<meki-fde-panel .backend=${ctx.backend}></meki-fde-panel>`,
          },
        ],
      },
    };
  },
};

export default plugin;
