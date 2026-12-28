---
name: meki-fde-ops
description: Deploy, configure, verify, and troubleshoot the local Meki FDE Ops Stick MCP gateway (`fde-relay`) on a user's home Agent host so their AI Agent can control a remote target PC plugged with a Meki hardware stick over zero-relay E2E-encrypted UDP P2P or WSS.
---

# Meki FDE Ops (`fde-relay`) Home-Agent Deployment SOP

## Topology (Keep Roles Clear)
- **Controlled target**: the remote PC with the **Meki hardware stick** plugged into USB.
- **Controlling Agent host (this machine)**: the user's home computer running **`fde-relay`** (local Streamable HTTP MCP forwarder) and their **AI Agent**.

## Security Rules (Non-Negotiable)
1. **Never** echo, print, log, or paste any `device_token`, `mcp_token`, `operator_token`, or single-use `mkbs_...` bootstrap code into chat replies or shared logs.
2. Store all credentials exclusively as `0600` files under `~/.config/meki/` (`slot-<slot>.device.token`, `slot-<slot>.mcp.token`, `slot-<slot>.operator.token`, `slot-<slot>.json`).
3. Always pass `--device-token-file`, `--mcp-token-file`, and `--operator-token-file` to `fde-relay` (never inline token flags in LaunchAgent, systemd, Windows Task XML, or `ps`-visible argv).
4. **Never** run `fde-relay resume`, call `POST /api/operator/resume`, read `slot-<slot>.operator.token`, or edit/delete `slot-<slot>.state.json` on behalf of the user. When `disengaged: true` is reported, stop and ask the **human operator** to inspect the target PC:
   - If the hardware stick reports **firmware hard-lock** (`hard_locked: true` / `hard_lock_epoch > 0`), the owner unlocks it from the **`meki-coord` web console** (Devices / FDE Workbench → 解除硬锁, Passkey or password required; 15-minute command TTL).
   - If **operator disengage** is latched (`operator_disengaged: true`, or unmanaged stick, or after a factory reset that reset `lock_epoch` to `0`), the human operator runs `fde-relay resume --slot <slot>` in their own interactive terminal.
5. When any MCP tool returns `error_code: "user_soft_stopped"` (`retryable: false`), **stop immediately and report current progress to the user** — do NOT retry, loop, or re-acquire the lease automatically. The one-shot notice clears automatically once returned, so the user's next instruction proceeds normally.
6. Never commit `~/.config/meki/*` or any token to Git.

## Platform Selection Matrix
| Host OS | Recommended runtime | Notes |
| --- | --- | --- |
| **macOS** (`arm64` / `amd64`) | Native static `fde-relay` binary | Avoids Docker Desktop / Colima Linux VM double NAT and `127.0.0.1` isolation |
| **Windows** (`amd64`) | Native static `fde-relay.exe` + `fde-relayw.exe` | Uses UTF-8 Task Scheduler XML (`InteractiveToken` + `LeastPrivilege`, no VBScript, no 261-char `/TR` limit, no 72h stop, battery-safe, restart on failure) launching `-H=windowsgui` `fde-relayw.exe` directly with `--log-file`; allow UDP in Windows Defender Firewall for P2P |
| **Linux** (`amd64` / `arm64`) | Native static `fde-relay` binary | Direct host UDP stack with zero VM NAT; enable `loginctl enable-linger <user>` so the user service survives logout/reboot |

## Standard Deployment Flow (Single Command)

1. **Install native `fde-relay` binary** from the public release repository:
   - Download matching asset and `SHA256SUMS` from `https://github.com/pkuluzhicong/fde-relay-release/releases/latest`:
     - `fde-relay-darwin-arm64`
     - `fde-relay-darwin-amd64`
     - `fde-relay-linux-amd64`
     - `fde-relay-linux-arm64`
     - `fde-relay-windows-amd64.exe` (CLI) and `fde-relayw-windows-amd64.exe` (console-free background binary; save as `fde-relayw.exe` next to `fde-relay.exe`)
   - On macOS/Linux, prefer `curl -fsSLO` (avoids browser `com.apple.quarantine` on macOS) and verify strictly by extracting the exact line for the downloaded filename (never use `--ignore-missing`):
     ```sh
     (
     set -e
     FILE="fde-relay-darwin-arm64"
     BASE="https://github.com/pkuluzhicong/fde-relay-release/releases/latest/download"
     curl -fsSLO "${BASE}/${FILE}"
     curl -fsSLO "${BASE}/SHA256SUMS"
     line="$(awk -v f="$FILE" '($2 == f || $2 == "*" f) { print; c++ } END { if (c != 1) exit 1 }' SHA256SUMS)"
     printf '%s\n' "$line" | shasum -a 256 -c -   # Linux: sha256sum -c -
     )
     ```
   - Install to `~/.local/bin/fde-relay` (`chmod 0755`, or `%USERPROFILE%\.local\bin\fde-relay.exe` + `fde-relayw.exe` on Windows).
   - On macOS, if previously downloaded by a browser and Gatekeeper quarantined it, verify checksum first and run `xattr -d com.apple.quarantine ~/.local/bin/fde-relay` if needed.

2. **Claim bootstrap code, write `0600` config, install auto-start service, and verify P2P**:
   ```sh
   fde-relay setup --claim-url "<CLAIM_URL>" --code "<MKBS_CODE>"
   ```
   - For **zero-trust** slots (no cloud claim code), write the user's local token to `~/.config/meki/slot-<slot>.device.token` (`0600`) and run the same unified command:
     ```sh
     fde-relay setup --device-token-file ~/.config/meki/slot-<slot>.device.token --hardware-id "<HW_ID>" --slot <slot> --punch-mode p2p_only --coord-url "<COORD_URL>"
     ```
   - Validates local flags, config directory, and listen address **before** consuming the single-use `mkbs_` code.
   - Stops any existing service for the same slot **before** selecting the listen port, so re-running `fde-relay setup` reuses the original port and cleanly restarts the daemon.
   - Uses explicit `User-Agent: fde-relay/<version>` (avoids Cloudflare Error `1010`).
   - Preserves an existing `slot-<slot>.mcp.token` on re-run so MCP client configs stay valid.
   - Picks the first free port in `18180..18199` (reusing the slot's previously saved port if free).
   - Installs OS background service using token-file flags only:
     - macOS: `~/Library/LaunchAgents/com.meki.fde-relay.slot-<slot>.plist` (`bootout` wait + `bootstrap` + `kickstart -k`)
     - Linux: `~/.config/systemd/user/meki-fde-relay-slot-<slot>.service` (`enable` + `restart`, plus best-effort `loginctl enable-linger`)
     - Windows: UTF-8 Task Scheduler XML `MekiFdeRelay-slot-<slot>` (`schtasks /Create /F /TN ... /XML ...`, scoped to current user `InteractiveToken` / `LeastPrivilege`) invoking `-H=windowsgui` `fde-relayw.exe` directly (no VBScript) with `--log-file ~/.config/meki/logs/slot-<slot>.log`
   - Waits for `http://127.0.0.1:<PORT>/healthz` HTTP 200, then waits up to `75s` (covering S31's `60s` max backoff) for initial P2P handshake on `p2p_only` slots.
   - Prints a **redacted JSON summary** (`ok`, `hardware_id`, `slot`, `listen`, `mcp_url`, `mcp_token_file`, `operator_token_file`, `service_name`, `linger_enabled`, `healthz_ok`, `disengaged`, `disengage_reason`, `p2p_connected`, `p2p_status`, `device_fw`, `rtt_ms`, `nat_diag`, `guidance`).

3. **Register `meki-fde` MCP in the user's AI Agent client**:
   - Transport: Streamable HTTP
   - Name: `meki-fde`
   - URL: `<mcp_url>` from the JSON output (e.g. `http://127.0.0.1:18180/mcp`)
   - Header: `Authorization: Bearer <contents of mcp_token_file>` (read directly from file in config/CLI command substitution without printing the value to chat).
   - Check which client(s) the user actually has installed (Claude Code, Codex, Cursor, Antigravity, Pi) and register `meki-fde` using that client's documented MCP config file or CLI.

4. **Report concise summary (zero tokens)**:
   - OS & arch, listen port, service status (and `linger_enabled` on Linux), MCP client(s) configured, `healthz_ok`, `p2p_connected` / `p2p_status`, `device_fw`, `rtt_ms`, and `nat_diag` if not yet connected.

## Troubleshooting
- **HTTP `403` / Cloudflare Error `1010`**: Default Python `urllib` User-Agent is blocked by Cloudflare. Always use `fde-relay setup` (or pass `-H "User-Agent: fde-relay/1.0"` if debugging with `curl`).
- **HTTP `410` (expired or already used)**: Each `mkbs_...` code is single-use and valid for `15` minutes. Ask the user to refresh the code in the console and re-run `fde-relay setup`.
- **HTTP `429`**: Too many invalid claim attempts or issuance requests; wait `10` minutes before retrying.
- **Linux service stops after logout**: Check `linger_enabled` in setup output and run `sudo loginctl enable-linger "$USER"`.
- **Windows firewall / P2P**: Ensure Windows Defender Firewall allows outbound/inbound UDP for `fde-relay.exe` on private networks.
- **`p2p_connected: false` after `75s` with `p2p_status: "idle"`**: Check that the Meki stick is powered, connected to Wi-Fi/hotspot, and assigned to this slot in the console. The stick backs off `15s → 30s → 60s` between punch attempts.
- **`p2p_status: "p2p_punch_failed"`**: Zero-relay mode never falls back to server forwarding. Inspect `nat_diag` (`nat_type`, `has_global_ipv6`, `local_candidates`, `peer_candidates`, `last_error`) and logs at `~/.config/meki/logs/slot-<slot>.log`:
  - Double/symmetric NAT: enable native public IPv6 or UPnP/NAT-PMP on the home router, deploy `fde-relay` on a public VPS, or configure a WSS tunnel.
- **MCP returns `error_code: "user_soft_stopped"` (`retryable: false`)**: The user pressed the physical button once to soft-stop the active session. **Do NOT retry or re-acquire the lease automatically** — stop immediately and report progress to the user. Wait for the user's next instruction (the one-shot notice clears automatically after being reported once, or via `fde-relay resume`).
- **Device shows `disengaged: true`**: Emergency stop is latched fail-closed. **Do NOT** run `fde-relay resume`, read `slot-<slot>.operator.token`, call `/api/operator/resume`, or touch `slot-<slot>.state.json`. Tell the human operator to inspect the controlled target PC:
  - **Managed firmware hard-lock** (`hard_lock_epoch > 0`, `operator_disengaged: false`): unlock in the **`meki-coord` web console** (Passkey or account password; signed unlock expires after 15 minutes if the stick stays offline).
  - **Operator disengage** (`operator_disengaged: true`, unmanaged mode, or after a factory reset reset `lock_epoch` to `0`): run `fde-relay resume --slot <slot>` in an interactive terminal (TTY required).
- **Upgrade order**: Always upgrade `fde-relay` and target-host `fde-bridge` **before** flashing S31 firmware `r8.0.9+` (older relays treat `soft_stop:` as a permanent disengage).
- **Disconnect diagnostics**: Inspect `~/.config/meki/logs/slot-<slot>.log` for `P2P agent session ended session=... state=... reason=... rx_pkts=... tx_pkts=...` and `Router detached P2P device session=...`.
