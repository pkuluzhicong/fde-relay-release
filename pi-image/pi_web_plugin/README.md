# @meki/pi-web-plugin

Optional Pi Package (`Pi Extension` + `PI WEB Plugin v5`) adding MEKI FDE hardware controls to any `@jmfederico/pi-web` installation (including `meki-pi` containers and standalone PI WEB hosts).

## Install on an existing `@jmfederico/pi-web` host

`pi-coding-agent` `pi install` on git URLs only clones repository roots (it does not support subdirectory URLs). Clone the public release repository and install from the local subdirectory:

```sh
git clone --depth 1 https://github.com/pkuluzhicong/fde-relay-release
pi install ./fde-relay-release/pi-image/pi_web_plugin
```

Then restart `pi-web-sessiond` (`systemctl --user restart pi-web-sessiond`), reload the browser tab, open the **MEKI FDE** panel, and configure **Remote Relay (`meki-mcp`) URL + MCP Token**.

When no MEKI connection is configured or no hardware is plugged in, `pi-web` behaves identically to stock upstream `@jmfederico/pi-web`.
