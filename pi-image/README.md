# pi-image（MIT 开源薄构建模板与 PI WEB 插件）

本目录随 `fde-relay-release` 开源（[MIT 许可](./LICENSE)），用于在用户本机或服务器上按需组装 `meki-pi` 与极简 `meki-mcp` 容器镜像，并独立安装 `@meki/pi-web-plugin`。

- 默认基础镜像已锁定多架构内容摘要（`@sha256:...`），切国内加速站时**保留同一摘要**即可防篡改。
- 二进制校验严格使用随版本锁定提交在本目录的 [`SHA256SUMS`](./SHA256SUMS)（按文件名精确匹配，缺失即中止，不使用 `--ignore-missing`）。
- 模板不包含 `# syntax=docker/dockerfile:1` 头，避免 BuildKit 绕过 `NODE_BASE_IMAGE` / `FETCH_BASE_IMAGE` / `MCP_BASE_IMAGE` 直连 Docker Hub。
- `meki-pi` 构建末尾会显式校验 `node-pty` 可加载且包含 `spawn` 函数，杜绝可选依赖编译失败后静默缺失。

## 1. 在仓库根目录构建（标准源）

```bash
git clone --depth 1 https://github.com/pkuluzhicong/fde-relay-release
cd fde-relay-release

# 极简 meki-mcp（约 11 MB，统一打 meki-mcp:local 标签对齐控制台 docker run 命令）
docker build -f pi-image/Dockerfile.mcp \
  -t meki-mcp:fde-v0.1.2 -t meki-mcp:local .

# meki-pi（默认 INCLUDE_BOOTSTRAP=0，省去约 40 MB+ 多平台破冰包）
docker build -f pi-image/Dockerfile \
  -t meki-pi:fde-v0.1.2 -t meki-pi:local .
```

## 2. 国内加速源构建示例

```bash
# meki-pi：APT / npm / node-pty 头文件走纯境内镜像，基础镜像保留官方同一 @sha256 摘要
docker build -f pi-image/Dockerfile \
  --build-arg MEKI_VERSION=fde-v0.1.2 \
  --build-arg NODE_BASE_IMAGE=docker.m.daocloud.io/library/node:22-bookworm-slim@sha256:c88745c2d38bc82ba20d2bdfdb18423b1d2b8968dbcfc6dbae140044ed14b31e \
  --build-arg APT_MIRROR=mirrors.tuna.tsinghua.edu.cn \
  --build-arg NPM_REGISTRY=https://registry.npmmirror.com \
  --build-arg NODE_DISTURL=https://npmmirror.com/mirrors/node \
  -t meki-pi:fde-v0.1.2 -t meki-pi:local .

# meki-mcp：FETCH_BASE_IMAGE 与 MCP_BASE_IMAGE 均替换为加速站并保留同一 @sha256 摘要
docker build -f pi-image/Dockerfile.mcp \
  --build-arg MEKI_VERSION=fde-v0.1.2 \
  --build-arg FETCH_BASE_IMAGE=docker.m.daocloud.io/library/debian:bookworm-slim@sha256:8fc23199a66929a35c183c2592c022cd5a99f07fd512fc0e1b9cee4b7329fe2c \
  --build-arg MCP_BASE_IMAGE=gcr.m.daocloud.io/distroless/static-debian12:nonroot@sha256:afa5c872c891853ca7fcf1f12c3edb23f7eeef36189728842dd51042ff57f7ab \
  -t meki-mcp:fde-v0.1.2 -t meki-mcp:local .
```

> **CDN 备注**：国内无代理实测 `docker.m.daocloud.io` / `gcr.m.daocloud.io` 可直连拉通；其 layer blob 会重定向到 `image-mirror.r2.daocloud.vip`（Cloudflare R2 CDN）。若所在企业严格内网拦截 Cloudflare，请将 `NODE_BASE_IMAGE` / `FETCH_BASE_IMAGE` / `MCP_BASE_IMAGE` 替换为纯境内企业/云厂商镜像站（保留同一 `@sha256` 摘要）。

## 3. 可选参数：`INCLUDE_BOOTSTRAP` 与 `LOCAL_BIN_DIR`

- **内置多平台串口破冰包**（默认 `0`）：
  ```bash
  docker build -f pi-image/Dockerfile \
    --build-arg INCLUDE_BOOTSTRAP=1 \
    -t meki-pi:fde-v0.1.2 -t meki-pi:local .
  ```
- **本地离线二进制覆盖**（CI 冒烟验证或已提前下载至 `./local-bins/` 时）：
  ```bash
  docker build -f pi-image/Dockerfile.mcp \
    --build-arg LOCAL_BIN_DIR=local-bins \
    -t meki-mcp:fde-v0.1.2 -t meki-mcp:local .
  ```

## 4. 使用 Compose 模板启动（注意 `--env-file .env`）

在 `fde-relay-release` 仓库根目录放置 `.env`（切勿提交 Git；仓库根目录 `.gitignore` 已忽略 `.env` / `.env.*`）并显式传入 `--env-file .env`，否则 Compose 只会读取 `pi-image/.env`：

- **`byo` 模板模型密钥单独放 `.env.byo`**：`DEEPSEEK_API_KEY`、`DASHSCOPE_API_KEY`、`MOONSHOT_API_KEY`、`ZAI_CODING_CN_API_KEY`、`OPENROUTER_API_KEY` 请写入仓库根目录 `.env.byo`（由 `env_file` 读取，不从宿主机终端环境变量继承，避免误带入个人密钥）；`MEKI_*` 令牌和端口配置仍放 `.env`。

```bash
docker compose --env-file .env -f pi-image/docker-compose.mcp.yml up -d --build
docker compose --env-file .env -f pi-image/docker-compose.byo.yml up -d --build
docker compose --env-file .env -f pi-image/docker-compose.lan.yml up -d --build
docker compose --env-file .env -f pi-image/docker-compose.project.yml up -d --build
```

四个模板已各自设置独立的顶层 `name:`（`meki-mcp` / `meki-pi-byo` / `meki-pi-lan` / `meki-project`），容器名不会互相覆盖。注意 `lan`、`byo`、`mcp` 默认端口存在重叠（均使用 `8080`，`lan` 与 `byo` 均使用 `1455`），如需并排运行，请在 `.env` 中错开对应端口变量：`MEKI_HTTP_PORT` / `MEKI_OAUTH_PORT`（`lan`）、`MEKI_BYO_PORT` / `MEKI_BYO_OAUTH_PORT`（`byo`）、`MEKI_MCP_PORT`（`mcp`）。

## 5. 在已有独立 `@jmfederico/pi-web` 宿主机安装插件

`pi-coding-agent` `pi install` 传 git URL 时仅支持仓库根目录，不支持带子目录 URL。请先浅克隆仓库再从本地子目录安装：

```bash
git clone --depth 1 https://github.com/pkuluzhicong/fde-relay-release
pi install ./fde-relay-release/pi-image/pi_web_plugin
```
