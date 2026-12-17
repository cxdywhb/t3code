# Development

## First checkout

Install [Vite+](https://viteplus.dev/guide/) (`vp` provides the pinned Node version from `package.json`):

```sh
curl -fsSL https://vite.plus | bash
# Windows PowerShell: irm https://vite.plus/ps1 | iex
```

On Windows, clone with long paths enabled so `.repos/` checks out cleanly:

```powershell
git clone -c core.longpaths=true https://github.com/pingdotgg/t3code.git
```

From the repository root:

```sh
vp i
vp run dev
```

Open the pairing URL printed by the dev runner (the bare origin does not authenticate a new browser). Prefer a container? See [Dev container](./01_devcontainer.md).

## Forge mirror (optional)

GitHub is the source of truth; [source.tanstack.com/@pingdotgg/t3code](https://source.tanstack.com/@pingdotgg/t3code) is a two-way mirror for parallel agent work:

```sh
git remote set-url origin https://source.tanstack.com/@pingdotgg/t3code.git
git remote add github https://github.com/pingdotgg/t3code.git
src auth login --web && src auth setup-git
```

With `origin` on the mirror, use `src` instead of `gh`. PRs into `main` still merge on GitHub, and numbers can differ between forges—use the GitHub number in text that reaches GitHub.

## Running dev servers

- `vp run dev` (server + web), `vp run dev:desktop` (Electron), `vp run dev:server`, `vp run dev:web`. See [apps/mobile/README.md](../../apps/mobile/README.md) for mobile.
- To hot reload a trusted worktree in the desktop app you already have open, run `vp run dev:web` in that worktree and paste its **Local** URL into **View → Use Custom Frontend…**. This starts only Vite. The checkout needs the desktop frontend plugin in its Vite config and a compatible desktop bridge and server API. Leave T3 Connect settings unset to inherit the desktop build’s public configuration. See [custom frontends](../user/custom-frontends.md) for LAN and Tailscale setup, verification and recovery.
- Pass flags directly after the task name (e.g. `vp run dev --home-dir /tmp/t3code-dev`, `--browser`).
- **State and ports:** Linked worktrees default to `<worktree>/.t3/userdata` (outranking `T3CODE_HOME`) and seed on first start from a read-only snapshot of `~/.t3/userdata/statev2.sqlite` when it is at most 500 MiB (`--no-seed` or `T3CODE_DEV_SEED=0` skips; `vp run migrate-dev-db` refreshes manually). Plain clones and the main checkout default to `~/.t3/dev`. Never point a dev server at `~/.t3/userdata`. Read actual ports from `[dev-runner]` output (`T3CODE_PORT_OFFSET` / `T3CODE_DEV_INSTANCE` override).
- **Resource monitor:** First start builds `native/resource-monitor` via Cargo when missing; without Rust, dev starts without process telemetry.
- **Sharing:** `vp run dev --share` exposes the web port over Tailscale and prints a pairing URL. Add `--built` to serve `apps/web/dist` via `vp build --watch` (no HMR, faster over slow links). Never set `VITE_HTTP_URL` or `VITE_WS_URL` in dev—Vite proxies `/api` and `/ws` single-origin.
- **Startup profiling:** `vp run profile:startup` captures the first 20 s of Node processes under `.t3/startup-profiles/<timestamp>`.

### Measure history reads locally

Set `T3CODE_DEBUG_HISTORY_READS=1` in the **server process** environment and restart that server. For a managed service, put the line in `service.env` under its T3 home. Only the exact value `1` enables the probe. Unset it and restart to stop. Existing files remain on disk.

Each minute and on clean shutdown, the server appends one aggregate to `debug/history-reads.ndjson` next to the database, with up to three numbered backups at 4 MiB per file. The probe has no upload path. It keeps source thread IDs in memory for a batched read-only lookup. It writes no IDs, titles, search terms, commands, tool names or content.

- `requests` counts calls by route. `open` counts accepted client open signals and skips receipt replays and plain read marks. Windows, snapshots, history and work pages can load automatically.
- `groups` counts rows by route, item kind, source thread (root, fork or subagent), item age and thread inactivity. Both ages use last update time. Inherited rows count against their source. Tasks delegated from a linked environment count as subagents. If the thread changed after the first read in a group, inactivity is unknown.
- `outputs` counts command and tool rows with output present on detail requests, completed command subscriptions and exports. Completed command subscriptions include guest reads and count the text returned. Results can be clipped. Keep exports separate. Agent rows count after response limits, task result lookups count internal reads, and handoffs count selected rows before delivery.
- Check `droppedRows`, `lostIntervals`, missing time ranges and unknown groups before using a low count. The probe limits each batch to 4,096 distinct counter keys. It cannot see local cache hits, prove a person read an output, or establish that deletion is safe.

### Replay provider

`vp run dev` registers `Replay (dev)` ([dev-replay-agent.ts](../../apps/server/scripts/dev-replay-agent.ts)), a local ACP agent that streams recorded transcripts without calling a paid model. Add scenarios under `SCENARIOS` pointing at a generic ACP fixture (`registry_transcript.ndjson`) or a file in `apps/server/scripts/dev-replay`.

### Reusable dev credential

Only use this on a hostname where you trust every service (browsers share cookies across ports on the same hostname). Generate one secret once and put it in the main checkout's gitignored `.env` (which `t3.json` links into worktrees):

```sh
openssl rand -hex 32
# Add to .env: T3CODE_DEV_AUTH_TOKEN=<value>
```

Restart `vp run dev --share` and open its printed pairing URL once per browser profile. Never commit or publish the token or startup URLs. Desktop and non-dev servers ignore it; see [environment auth](../internals/04_environment-auth.md#reusable-dev-credential).

## Checks

- `vp run check:changed` — CI's fast checks for your branch (format, lint, knip, i18n catalogs, lint and type check of the affected packages, nearby tests, and React Compiler coverage).
- Focused iteration: `vp test run <files>`, `vp run check <paths>`, `vp run knip:check`, `vp run lint:mobile`.
- `apps/web` uses real Chromium (`*.browser.test.{ts,tsx}`) for DOM/React tests (no jsdom) and Node for `*.test.ts`.
- `vp run check` is the one static check: format, lint, type errors and the Effect rules in Oxlint's type-aware pass, plus `astro check` for `apps/marketing`. Pass paths to check part of the workspace. It runs `effect-tsgo vp check`, the Effect build of Oxlint; stock `vp lint` and `vp check` reject the config's `effecttsgo` plugin. On Windows, open the workspace through WSL for VS Code's `.vscode/tsdk/tsgo`.

## Desktop artifacts

Unsigned local builds write to `release/`:

```sh
vp run dist:desktop:dmg
vp run dist:desktop:linux
vp run dist:desktop:win
# Linux ARM64: vp run dist:desktop:artifact --platform linux --target AppImage --arch arm64
```

Run `vp run dist:desktop:artifact --help` for `--arch`, `--signed`, and `--keep-stage`.

### Linux AppImage prerequisites

Build on Linux (the browser-secret helper links against `libsecret`). Install Rust stable (`rustup`), C/C++ build tools, `libsecret` dev headers, `pkg-config`, ImageMagick, and Electron runtime libs (`gtk3`, `nss`, `alsa`, `gbm`):

```sh
# Ubuntu 24.04 / Debian 13 (on 22.04/Debian 12 use libgtk-3-0 and libasound2)
sudo apt-get install build-essential libsecret-1-dev pkg-config imagemagick libgtk-3-0t64 libnss3 libasound2t64 libgbm1

# Fedora
sudo dnf install gcc gcc-c++ make libsecret-devel pkgconf-pkg-config ImageMagick gtk3 nss alsa-lib mesa-libgbm

# Arch
sudo pacman -S base-devel libsecret pkgconf imagemagick gtk3 nss alsa-lib mesa
```

### macOS DMG prerequisites

Install Xcode Command Line Tools (`xcode-select --install`) and Rust. For cross-arch/universal builds:

```sh
rustup target add aarch64-apple-darwin x86_64-apple-darwin
```

### Windows installer prerequisites

Install Rust, Python 3, and Visual Studio Build Tools (**Desktop development with C++**, Windows SDK, MSVC build tools, Spectre-mitigated libraries), then add the Rust target:

```powershell
rustup target add x86_64-pc-windows-msvc   # or aarch64-pc-windows-msvc
```

WSL support also requires passing the Linux CLI archive via `--wsl-runtime`; see [release runbook](./03_release.md#windows-payload-topology-and-update-validation). For signing and macOS passkeys, see [release](./03_release.md) and [Connect setup](./02_connect-setup.md#desktop-passkeys).

### Issue automation evidence pilot

在工作区所在的服务端，将 `T3_ISSUE_IOT_CLI` 指向配套技能的 `scripts/iot-platform`（默认从 PATH 查找 `iot-platform`）。在 `T3_ISSUE_IOT_BINDINGS` 中把连接器、实例和禅道产品映射到本机 IoT 账号、Region 和设备 Model。实例键可从连接器快照取得。

```json
{
  "<connectorId>/<instanceKey>/5": {
    "profile": "mainland-xiaomi",
    "region": "cn",
    "model": "xiaomi.scales.ms110"
  }
}
```

服务端按最近 30 天内最多 100 条所选型号的反馈核对平台返回的编号、型号和 Region，再导出日志。对于更早的反馈、缺少型号的旧绑定或无法核实的记录，产品管理员可在 IoT 平台核实归属后，将单条编号作为字符串加入该产品绑定的 `confirmedFeedbackIds`，重启服务并重试。凭据保留在配套 CLI 中。

每台服务同时处理最多两个反馈日志，单次收集限时 10 分钟。重试会接续原导出。配套 CLI 的等待和下载命令只查筛选结果的第一页，每页最多 200 条。服务端可按导出 ID 翻页定位，再用文件名缩小下载范围，下载时仍校验同一 ID。单次收集最多额外读取 50 页导出列表。

**恢复缺少导出 ID 的回执。** 提交中断、仅返回名称或旧版空回执时，由管理员在绑定的账号和 Region 核对原反馈与导出任务的关联。同名文件和提交时间不足以核实归属。停止对应工作进程，在任务消息指向的 `issue-automation-assets/feedback/<key>/export.json` 中将已核实的导出编号以字符串写入 `taskId`，移除旧的 `name`、`file` 和 `downloadDirectory`，再重启并重试。只有平台确认没有创建导出时才移除整个回执。

**导入已核实的原文件。** 若目标排在同名筛选结果的前 200 条之外、超出列表查询上限，或同步导出只返回已脱敏的签名地址，管理员可在绑定账号的 IoT 平台从已核实的任务或原反馈下载文件。停止对应工作进程，把完整的普通文件放入该回执所在的私有目录，清除旧的 `name` 和 `downloadDirectory`，将 `file` 设为文件本名（例如 `verified.zip`）。有导出 ID 时保留 `taskId`。重启并重试后，服务按单文件上限和任务剩余预算校验、复制该文件。平台上仍无法确认归属时，保留回执等待补证。

禅道附件与 IoT 日志共用每次任务的 256 MiB 输入预算。在 Windows 上，新下载的反馈日志按配套 CLI 的单文件上限预留 200 MiB，再按实际大小扣减。已经缓存的文件按实际大小判断。收集失败时丢弃当次输入。服务每日清理七天前已结束任务的材料和完成的缓存，保留活动和暂停任务引用的证据。

Scores appear in the task's existing step history. First compare scores against human decisions on completed issues, including defects that were reopened. To enforce the threshold on one rule, set `T3_ISSUE_EVIDENCE_PILOT_PROFILE` to its profile ID on the execution server and restart it. Unset it to return the rule to score-only operation. The pilot checks the recorded commands and the actual target branch commit before confirming a repair. Missing required evidence goes to human follow-up in both modes.
