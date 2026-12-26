# FDE 运维棒：家里主控 Agent 主机部署与零中继 P2P 接入指南

> **角色方向约定（务必分清）**
> - **被操控目标**：插着 **Meki 硬件棒**的那台远程电脑（现场待运维设备）。
> - **主控 Agent 主机（家里电脑）**：运行 **`fde-relay`（本地 MCP 转发网关）** 与你常用 **AI Agent**（Claude Code / Codex / Cursor / Antigravity / Pi 等）的电脑。
>
> 硬件棒插在目标电脑上后会主动加密回连家里电脑的 `fde-relay`，你的 AI Agent 通过本地 `http://127.0.0.1:<PORT>/mcp` 即可安全操控目标电脑。整个数据面 **零中继**——协调服务仅负责一次性打洞信令与设备管理，不转发任何键鼠/画面流量。

---

## 1. 整体流程总览

1. **绑定硬件与本地配网**：在控制台通过 USB（WebHID / WebSerial）完成 15 秒物理按键激活绑定，并在「USB 本地配网抽屉」写入现场 Wi-Fi / 热点（Wi-Fi 密码零字节上云）。
2. **添加主控 Agent 主机**：进入「应用 → FDE 运维棒」，点击「+ 添加 Agent 主机」，只需填写主机名称（默认本地 MCP 转发网关、自动分配槽位、默认家庭零中继 UDP P2P 模式），保存后自动弹出**一次性 15 分钟接入 Prompt**。
3. **在家里电脑一键部署 `fde-relay`**：把 Prompt 发给家里电脑的 AI Agent（或手动执行 `fde-relay setup`），自动领证、`0600` 落盘、安装开机自启服务、校验 `/healthz` 并等待 P2P 握手。
4. **接入 MCP 客户端**：将输出 JSON 中的 `mcp_url`（与 `mcp_token_file` 内的 Bearer Token）配进常用 AI Agent，即刻开用。

---

## 2. 推荐方式：发 Prompt 给家里电脑的 AI Agent

控制台保存后生成的 Prompt 只包含**一次性 15 分钟领证码**（`mkbs_...`），**绝不包含**长期设备 `device_token`，可放心发给家里电脑的 AI Agent。

AI Agent 会参照公开仓库中的 [SKILL.md](https://github.com/pkuluzhicong/fde-relay-release/blob/main/SKILL.md) 自动完成：
1. 从公开仓库 `https://github.com/pkuluzhicong/fde-relay-release/releases/latest` 下载当前平台原生静态 `fde-relay` 并校验 `SHA256SUMS`（macOS / Windows **必用原生二进制**，避开 Docker Desktop / Colima 虚拟机双层 NAT；Linux 亦直接使用原生静态二进制）；
2. 运行确定性单命令 `fde-relay setup --claim-url "..." --code "..."`；
3. 按输出 JSON 为本机 AI Agent 配置名为 `meki-fde` 的 Streamable HTTP MCP；
4. 脱敏汇报状态（严禁在终端或聊天记录打印任何 Token）。

---

## 3. 手动部署：`fde-relay setup`（全平台统一）

### 3.1 下载预编译二进制并校验

从 `https://github.com/pkuluzhicong/fde-relay-release/releases/latest` 下载对应平台文件及 `SHA256SUMS`：

| 系统与架构 | 文件名 |
| --- | --- |
| macOS Apple Silicon | `fde-relay-darwin-arm64` |
| macOS Intel | `fde-relay-darwin-amd64` |
| Linux x86_64 | `fde-relay-linux-amd64` |
| Linux ARM64 | `fde-relay-linux-arm64` |
| Windows x86_64 | `fde-relay-windows-amd64.exe` |

macOS / Linux 校验并安装到 `~/.local/bin/fde-relay`：

```sh
mkdir -p ~/.local/bin
# 以 darwin-arm64 为例；请将 FILE 替换为你的平台文件名
FILE="fde-relay-darwin-arm64"
grep " ${FILE}$" SHA256SUMS | shasum -a 256 -c -   # Linux 可用 sha256sum -c -
install -m 0755 "$FILE" ~/.local/bin/fde-relay
# macOS 如遇浏览器下载带隔离属性，校验 SHA-256 无误后可移除：
# xattr -d com.apple.quarantine ~/.local/bin/fde-relay
```

### 3.2 一键领证、配置常驻与 P2P 自检

```sh
fde-relay setup \
  --claim-url "https://<你的控制台域名>/api/v2/agent-bootstrap/claim" \
  --code "<控制台签发的 mkbs_ 一次性领证码>"
```

执行后会自动完成：
- **先校验参数、目录与监听地址，再消耗一次性领证码**（避免填错参数白废领证码）；
- 带显式 `User-Agent: fde-relay/<version>` 请求领证（绕过 Cloudflare Error `1010`）；
- 以 `0600` 权限原子写入 `~/.config/meki/`：
  - `slot-<slot>.device.token`（该棒派生子令牌）
  - `slot-<slot>.mcp.token`（本地 MCP Bearer Token，重跑时会**保留**既有值避免客户端失效）
  - `slot-<slot>.json`（非敏感元数据，不含任何密钥）
- 若重跑同一槽位，会**先停止旧服务再选端口**，优先复用原端口（`18180..18199`）并重启进程；
- 安装并启动仅引用 `--device-token-file` / `--mcp-token-file` 的开机自启服务（`ps` 与服务文件均零明文令牌）：
  - **macOS**：`~/Library/LaunchAgents/com.meki.fde-relay.slot-<slot>.plist`（`bootout` 等退出 → `bootstrap` → `kickstart -k`）
  - **Linux**：`~/.config/systemd/user/meki-fde-relay-slot-<slot>.service`（`enable` + `restart`；自动尝试 `loginctl enable-linger`，若权限不足会在 `service_note` 提示手动执行 `sudo loginctl enable-linger $USER`）
  - **Windows**：通过任务 XML（`schtasks /Create /F /TN MekiFdeRelay-slot-<slot> /XML ...`）注册（无 261 字符上限、取消 72 小时自动停止、电池模式可用、崩溃自动重启）
- 探测 `/healthz` 就绪，并在 `p2p_only` 模式下最多等待 `75s`（覆盖硬件棒 `15s → 30s → 60s` 最大退避），最后打印**全脱敏 JSON 摘要**。

常用可选参数：
- `--port <N>` / `--listen 127.0.0.1:<N>`：指定监听端口或地址
- `--install-service=false`：仅领证写配置（手动进程托管场景）
- `--no-start`：仅领证并生成配置与服务文件，不启动和探测
- `--wait-p2p 0`：仅检查 `/healthz`，不等待硬件棒首次打洞
- `--config-dir <DIR>`：自定义配置目录

如需手动调试领证接口，请务必带上显式 `User-Agent`（避免 Cloudflare Error `1010` 拦截 Python `urllib` 默认 UA）：

```sh
curl -fsS -X POST "https://<你的控制台域名>/api/v2/agent-bootstrap/claim" \
  -H "Content-Type: application/json" \
  -H "User-Agent: fde-relay/1.0" \
  -d '{"code":"<mkbs_领证码>"}'
```

---

## 4. 接入 MCP 客户端

使用 `fde-relay setup` 输出 JSON 中的 `mcp_url`（例如 `http://127.0.0.1:18180/mcp`）和 `mcp_token_file`（例如 `~/.config/meki/slot-0.mcp.token`）配置 **Streamable HTTP MCP**：
- 服务名：`meki-fde`
- URL：`http://127.0.0.1:<PORT>/mcp`
- 请求头：`Authorization: Bearer <从 slot-<slot>.mcp.token 读取>`

> **安全提醒**：读取 `slot-<slot>.mcp.token` 时直接写入本机客户端私有配置，勿将文件内容粘贴进公共聊天或提交到 Git。

---

## 5. 状态验证与常见故障排查

| 现象 | 原因与处理 |
| --- | --- |
| 领证报 `HTTP 403` / `error code: 1010` | Cloudflare 拦截了 Python `urllib` 默认 `User-Agent`。改用 `fde-relay setup`，或手动调试时显式加 `User-Agent: fde-relay/1.0`。 |
| 领证报 `HTTP 410` | `mkbs_...` 领证码已过期（15 分钟）或已被使用 1 次。回控制台点 **刷新领证码** 后重跑。 |
| 领证报 `HTTP 429` | 失败尝试或生成领证码过于频繁，等待 10 分钟再试。 |
| Linux 退出 SSH / 注销后服务停止 | 需开启 linger：执行 `sudo loginctl enable-linger "$USER"`（可在 `fde-relay setup` 输出的 `linger_enabled` 字段确认）。 |
| Windows P2P 无法打洞 | 检查 Windows Defender 防火墙是否放行 `fde-relay.exe` 的 UDP 网络访问。 |
| `healthz_ok: true` 但 `75s` 内 `p2p_connected: false` | 确认 Meki 棒已通电连网、且在控制台分配给该槽位；硬件棒失败退避为 `15s → 30s → 60s`。可查看 `~/.config/meki/logs/slot-<slot>.log` 跟踪下一轮打洞。 |
| `p2p_status: "p2p_punch_failed"` | 零中继模式绝不回退云端转发。查看 JSON `nat_diag`（`nat_type`、`has_global_ipv6`、`last_error`）；双层对称 NAT 下可开启路由器公网 IPv6 / UPnP/NAT-PMP，或切至公网 VPS / WSS 隧道。 |
| `disengaged: true` 无法控制 | 急停锁止为 fail-closed，须由操作者持独立 `MEKI_FDE_OPERATOR_TOKEN` 调 `POST /api/operator/resume` 解除。 |
| 连接后突然断开想查原因 | 查看 `~/.config/meki/logs/slot-<slot>.log` 中的 `P2P agent session ended session=... state=... reason=... rx_pkts=... tx_pkts=...` 与 `Router detached P2P device session=...`。 |
