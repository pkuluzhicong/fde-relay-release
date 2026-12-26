---
name: meki-fde-ops
description: Deploy, configure, verify, and troubleshoot the local Meki FDE Ops Stick MCP gateway (`fde-relay`) on a user's home Agent host so their AI Agent can control a remote target PC plugged with a Meki hardware stick over zero-relay E2E-encrypted UDP P2P or WSS.
---

# Meki FDE Ops (`fde-relay`) Home-Agent Deployment SOP

## Topology (Keep Roles Clear)
- **Controlled target**: the remote PC with the **Meki hardware stick** plugged into USB.
- **Controlling Agent host (this machine)**: the user's home computer running **`fde-relay`** (local Streamable HTTP MCP forwarder) and their **AI Agent**.

## Security Rules (Non-Negotiable)
1. **Never** echo, print, log, or paste any `device_token`, `mcp_token`, or single-use `mkbs_...` bootstrap code into chat replies or shared logs.
2. Store all credentials exclusively as `0600` files under `~/.config/meki/` (`slot-<slot>.device.token`, `slot-<slot>.mcp.token`, `slot-<slot>.json`).
3. Always pass `--device-token-file` and `--mcp-token-file` to `fde-relay` (never inline token flags in LaunchAgent, systemd, Windows Task XML, or `ps`-visible argv).
4. Never commit `~/.config/meki/*` or any token to Git.

## Platform Selection Matrix
| Host OS | Recommended runtime | Notes |
| --- | --- | --- |
| **macOS** (`arm64` / `amd64`) | Native static `fde-relay` binary | Avoids Docker Desktop / Colima Linux VM double NAT and `127.0.0.1` isolation |
| **Windows** (`amd64`) | Native static `fde-relay.exe` binary | Uses Task Scheduler XML (no 261-char `/TR` limit, no 72h stop, battery-safe, restart on failure); allow UDP in Windows Defender Firewall for P2P |
| **Linux** (`amd64` / `arm64`) | Native static `fde-relay` binary | Direct host UDP stack with zero VM NAT; enable `loginctl enable-linger <user>` so the user service survives logout/reboot |

## Standard Deployment Flow (Single Command)

1. **Install native `fde-relay` binary** from the public release repository:
   - Download matching asset and `SHA256SUMS` from `https://github.com/pkuluzhicong/fde-relay-release/releases/latest`:
     - `fde-relay-darwin-arm64`
     - `fde-relay-darwin-amd64`
     - `fde-relay-linux-amd64`
     - `fde-relay-linux-arm64`
     - `fde-relay-windows-amd64.exe`
   - Verify SHA-256 against `SHA256SUMS` before running.
   - Install to `~/.local/bin/fde-relay` (`chmod 0755`, or `%USERPROFILE%\.local\bin\fde-relay.exe` on Windows).
   - On macOS, if downloaded by a browser and Gatekeeper quarantined it, verify checksum first and run `xattr -d com.apple.quarantine ~/.local/bin/fde-relay` if needed.

2. **Claim bootstrap code, write `0600` config, install auto-start service, and verify P2P**:
   ```sh
   fde-relay setup --claim-url "<CLAIM_URL>" --code "<MKBS_CODE>"
   ```
   - Validates local flags, config directory, and listen address **before** consuming the single-use `mkbs_` code.
   - Stops any existing service for the same slot **before** selecting the listen port, so re-running `fde-relay setup` reuses the original port and cleanly restarts the daemon.
   - Uses explicit `User-Agent: fde-relay/<version>` (avoids Cloudflare Error `1010`).
   - Preserves an existing `slot-<slot>.mcp.token` on re-run so MCP client configs stay valid.
   - Picks the first free port in `18180..18199` (reusing the slot's previously saved port if free).
   - Installs OS background service using token-file flags only:
     - macOS: `~/Library/LaunchAgents/com.meki.fde-relay.slot-<slot>.plist` (`bootout` wait + `bootstrap` + `kickstart -k`)
     - Linux: `~/.config/systemd/user/meki-fde-relay-slot-<slot>.service` (`enable` + `restart`, plus best-effort `loginctl enable-linger`)
     - Windows: Task Scheduler XML `MekiFdeRelay-slot-<slot>` (`schtasks /Create /F /TN ... /XML ...`)
   - Waits for `http://127.0.0.1:<PORT>/healthz` HTTP 200, then waits up to `75s` (covering S31's `60s` max backoff) for initial P2P handshake on `p2p_only` slots.
   - Prints a **redacted JSON summary** (`ok`, `hardware_id`, `slot`, `listen`, `mcp_url`, `mcp_token_file`, `service_name`, `linger_enabled`, `healthz_ok`, `p2p_connected`, `p2p_status`, `device_fw`, `rtt_ms`, `nat_diag`, `guidance`).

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
- **Device shows `disengaged: true`**: Emergency stop is latched fail-closed until explicitly cleared by the operator (`POST /api/operator/resume` with distinct `MEKI_FDE_OPERATOR_TOKEN`).
- **Disconnect diagnostics**: Inspect `~/.config/meki/logs/slot-<slot>.log` for `P2P agent session ended session=... state=... reason=... rx_pkts=... tx_pkts=...` and `Router detached P2P device session=...`.
