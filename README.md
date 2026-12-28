# fde-relay-release

Public binary release repository and open-source thin container assembly templates for **Meki FDE Ops** (`fde-relay`, `fde-bridge`, and `meki-unitd`).

> Core backend/firmware/client source code is maintained in a private repository. Prebuilt binaries and top-level docs are governed by [LICENSE](./LICENSE); everything under [`pi-image/`](./pi-image/) is open source under the [MIT License](./pi-image/LICENSE). Third-party open-source notices for statically linked Go libraries are shipped in [THIRD_PARTY_NOTICES](./THIRD_PARTY_NOTICES).

## Downloads
Download binaries from [Releases](https://github.com/pkuluzhicong/fde-relay-release/releases/latest) (recommended via `curl` on macOS to avoid browser Gatekeeper quarantine):

- **`fde-relay`** (home Agent host local MCP gateway):
  - `fde-relay-darwin-arm64` (macOS Apple Silicon)
  - `fde-relay-darwin-amd64` (macOS Intel)
  - `fde-relay-linux-amd64` (Linux x86_64)
  - `fde-relay-linux-arm64` (Linux ARM64)
  - `fde-relay-windows-amd64.exe` (Windows x86_64 CLI)
  - `fde-relayw-windows-amd64.exe` (Windows x86_64 console-free background binary)
- **`fde-bridge`** (target-host USB local bridge / Captive Portal Helper):
  - `fde-bridge-darwin-arm64`
  - `fde-bridge-darwin-amd64`
  - `fde-bridge-linux-amd64`
  - `fde-bridge-linux-arm64`
  - `fde-bridge-windows-amd64.exe`
  - `fde-bridge-windows-arm64.exe`
- **`meki-unitd`** (Linux container backend for thin `meki-pi` builds):
  - `meki-unitd-linux-amd64`
  - `meki-unitd-linux-arm64`
- **Metadata & Verification**: `SHA256SUMS`, `THIRD_PARTY_NOTICES`, `SKILL.md`, `GUIDE.md`, `PORTAL.md`

### Download & Strict Verification Example (macOS / Linux)

```sh
(
set -e
FILE="fde-relay-darwin-arm64"
BASE="https://github.com/pkuluzhicong/fde-relay-release/releases/latest/download"
curl -fsSLO "${BASE}/${FILE}"
curl -fsSLO "${BASE}/SHA256SUMS"
line="$(awk -v f="$FILE" '($2 == f || $2 == "*" f) { print; c++ } END { if (c != 1) exit 1 }' SHA256SUMS)"
printf '%s\n' "$line" | shasum -a 256 -c -   # On Linux: sha256sum -c -
)
```

### Container Compose Quick Note (Linux)

When running `docker compose` from the repository root with a root `.env` file, pass `--env-file .env` explicitly (otherwise Compose looks for `pi-image/.env`). The repository `.gitignore` ignores `.env` files to prevent accidental commits. See [pi-image/README.md](./pi-image/README.md) for examples.

## Documentation & Open-Source Container Templates
- Home Agent Setup Guide (Chinese): [GUIDE.md](./GUIDE.md)
- AI Agent Setup & Troubleshooting SOP: [SKILL.md](./SKILL.md)
- Captive Portal Helper Guide (Chinese): [PORTAL.md](./PORTAL.md)
- Thin `meki-pi` / `meki-mcp` Dockerfiles & `pi_web_plugin` (MIT): [pi-image/README.md](./pi-image/README.md)

## Licensing Summary
| Path / Artifact | License |
| --- | --- |
| Prebuilt binaries (`fde-relay*`, `fde-bridge*`, `meki-unitd*`) & root docs (`README.md`, `GUIDE.md`, `SKILL.md`, `PORTAL.md`) | [LICENSE](./LICENSE) (All rights reserved; authorized use only) |
| `pi-image/` (Dockerfiles, `entrypoint.sh`, compose files, `pi_web_plugin/`) | [pi-image/LICENSE](./pi-image/LICENSE) (MIT) |
| Statically linked Go stdlib & third-party modules | [THIRD_PARTY_NOTICES](./THIRD_PARTY_NOTICES) |
