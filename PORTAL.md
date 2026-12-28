# Meki FDE 公共 Wi-Fi 门关辅助登录指南（Captive Portal Helper）

在咖啡馆、酒店、列车或机场等需要前置认证页（Captive Portal）的公共 Wi-Fi 环境中，无屏的 S31 设备无法独立点击“同意条款”或提交表单。使用 `fde-bridge portal` 可以在**不上传任何 Wi-Fi 密码到云端**的前提下，通过本地 USB 隧道把门关网页转发到你电脑上的隔离 Chrome/Edge 窗口完成认证。

## 前置要求

1. **固件版本**：S31 固件须为 **`meki-fde-s31-r8.0.7` 或更高版本**（旧版 `r8.0.3–r8.0.6` 不支持 `portal_pause_s` 暂停窗，`fde-bridge` 和网页控制台都会明确拒绝并提示升级）。
2. **Pico H 无需重新刷写**：沿用现有 Round 8 UF2 固件即可透传 `0x10` 门关隧道帧。
3. **下载与校验 `fde-bridge`**：
   从公开发布仓库 `pkuluzhicong/fde-relay-release` 的最新版本下载对应平台的静态二进制及 `SHA256SUMS`：
   - `fde-bridge-darwin-arm64`（macOS Apple Silicon）
   - `fde-bridge-darwin-amd64`（macOS Intel）
   - `fde-bridge-linux-amd64` / `fde-bridge-linux-arm64`（Linux）
   - `fde-bridge-windows-amd64.exe`（Windows x86_64）
   - `fde-bridge-windows-arm64.exe`（Windows ARM64）

   下载与严格校验示例（macOS / Linux，建议用 `curl` 下载以避免浏览器写入 macOS 隔离属性，请勿使用 `--ignore-missing`）：
   ```bash
   (
   set -e
   FILE="fde-bridge-darwin-arm64"
   BASE="https://github.com/pkuluzhicong/fde-relay-release/releases/latest/download"
   curl -fsSLO "${BASE}/${FILE}"
   curl -fsSLO "${BASE}/SHA256SUMS"
   line="$(awk -v f="$FILE" '($2 == f || $2 == "*" f) { print; c++ } END { if (c != 1) exit 1 }' SHA256SUMS)"
   printf '%s\n' "$line" | shasum -a 256 -c -   # Linux 可用 sha256sum -c -
   chmod +x "$FILE"
   mkdir -p ~/.local/bin
   mv "$FILE" ~/.local/bin/fde-bridge
   )
   ```

## 操作步骤

### 1. 先断开网页控制台的 USB 连接（重要）
WebSerial / WebHID 网页控制台与命令行 `fde-bridge` **互斥占用同一个 USB 串口**。如果你刚才在浏览器抽屉里点了“门关暂停 (3分钟)”或查看过 Wi-Fi 列表，请先**断开网页的 USB 连接**（或关闭对应抽屉/标签页），再运行命令行。

### 2. 启动本地门关代理

- **场景 A：目标 Wi-Fi 已保存在 S31 槽位中**（例如槽位索引 `5`，即界面显示的 `#6`）：
  ```bash
  fde-bridge portal --slot 5 --open-chrome
  ```
- **场景 B：新增开放公共 Wi-Fi**（必须显式传 `--open`，防止误把已有密码的槽位覆盖成开放网络）：
  ```bash
  fde-bridge portal --ssid "<CAFE_WIFI_NAME>" --open --open-chrome
  ```
- **场景 C：新增带密码的酒店/会议 Wi-Fi**（推荐 `--pass-stdin`，避免密码留在 shell 历史或进程参数里）：
  ```bash
  printf '%s\n' '<WIFI_PASS>' | fde-bridge portal --ssid "<HOTEL_WIFI_NAME>" --pass-stdin --open-chrome
  ```

> 默认临时认证暂停窗为 `180` 秒（可用 `--pause-sec 30..300` 调整），期间暂停 18s/25s 自动故障切换与冷却，且挂起后台 P2P 打洞以保证 TLS 握手内存充裕。
> 允许转发的门关 Web 端口：`r8.0.7` 为 `80/443/8080/8443`；`r8.0.8+` 及新版 `fde-bridge` 扩展至常见现网门关端口 `80/443/4343/8000–8003/8080/8081/8443/8843/8880/9997/9998`（含 Peplink `:8000`），SSH/SMB/RDP/数据库等高危端口继续严格拦截。

### 3. 完成物理按键解锁与门关点击

1. 若设备处于已绑定态（`v2_bound=true`），终端会提示：
   `Please press the Meki physical button ONCE within 15s to unlock local USB Wi-Fi & Portal Helper...`
   请在 **15 秒内短按 1 次 Meki 实体键**完成离线解锁（同时解除 USB Wi-Fi 锁并启动隧道）。
2. 解锁并连上目标 Wi-Fi 后，终端打印 `PORTAL_PROXY_READY http://127.0.0.1:<port>` 并自动打开一个临时隔离的 Chrome/Edge 窗口（使用独立临时 `--user-data-dir`，不污染你的日常浏览器配置，且代理仅监听 `127.0.0.1` 回环地址）。
3. 在弹出的浏览器窗口中完成门关同意/登录操作。

### 4. 查看退出状态与诊断输出

- **`PORTAL_HTTP_80_PASSED`**：明文 `:80` 探测已不再被门关跳转（门关已放行 S31 MAC 的外网访问），正在等待 S31 向 `meki-coord` 完成 `:443` 同步确认。
- **`PORTAL_PASSED_ONLINE`**：S31 已通过 `meki-coord` 同步或数据面校验确认上线，代理与临时浏览器窗口会**自动关闭并恢复正常切网保护**。
- **超时提示**：若看到 `PORTAL_HTTP_80_PASSED` 后仍超时，说明门关已放行，但场所防火墙可能封锁了非常规端口或特定目标域名。

## 常见问题

- **提示 `device firmware (...) does not support portal_pause_s`**：说明 S31 固件早于 `r8.0.7`，请先通过签名 OTA 或串口升级至 `meki-fde-s31-r8.0.7+`。
- **提示 `refusing to overwrite saved Wi-Fi password with an open network`**：使用 `--ssid` 时必须显式指定 `--open`、`--pass-stdin` 或 `--pass` 之一。
- **找不到串口**：确认已关闭占用串口的网页标签页、串口监视器或其他 `fde-bridge` 进程，或用 `--serial <port>` 显式指定（如 `/dev/cu.usbmodem*`、`COM*`）。
- **没有自动弹出 Chrome**：终端会打印 `PORTAL_PROXY_READY http://127.0.0.1:<port>` 及手动启动命令，按提示用隔离 `--user-data-dir` + `--proxy-server` 打开即可。
- **如何提前结束暂停**：在 `fde-bridge` 终端按 `Ctrl+C`，程序会自动向 S31 发送 `portal_exit: true` 并关闭代理与临时浏览器。
