# Release Runbook

## X Code macOS 稳定版

在 Apple Silicon Mac 上从已推送到 `xcode-dev` 的提交发布。先设置 `XCODE_RELEASE_TEAM_ID` 为项目获授权的 Apple Team ID，并通过 `CSC_NAME` 选择本机 Developer ID Application 证书，或通过 `CSC_LINK` 和 `CSC_KEY_PASSWORD` 提供证书。将 `APPLE_API_KEY` 指向本机的公证密钥文件，并设置 `APPLE_API_KEY_ID` 和 `APPLE_API_ISSUER`。同一更新通道持续使用同一 Apple 团队的签名。

```sh
vp exec node scripts/release-xcode-mac.ts 0.1.25 --publish --notes /path/to/release-notes.md
```

命令从同一次构建生成 DMG、ZIP、两份差分索引和 `latest-mac.yml`，检查应用签名、公证票据、版本、架构、内置更新源及清单校验值，再生成 `SHA256SUMS.txt`。GitHub 草稿中的提交和全部附件校验一致后，才标记为最新稳定版。省略 `--publish` 可先构建和校验。用 `--verify <产物目录>` 可重新校验已有构建。

第一次切换签名时，通过 DMG 手动替换现有临时签名版或缺少更新源的版本。发布后用上一个同团队签名的版本实际走一遍「检查更新 → 下载 → 安装 → 重启」，确认进入新版本。手动安装用的临时签名包可单独验证和分发，稳定更新通道由带更新源的签名包维护。

## X Code 一键发布（macOS + Windows + Android）

使用 `.github/workflows/xcode-release.yml`（`workflow_dispatch`）构建全部平台并发布正式 GitHub Release：

- macOS arm64 运行在 `macos-15` 并自动切换至预装的 Xcode 26+ SDK（满足 `AppleSpeechEngine.swift` 编译要求），自动产物含 `X-Code-<version>-arm64.dmg`、`.zip`、`.blockmap` 与 `latest-mac.yml`，并自带 `app-update.yml`。
- Windows x64 先由 `windows-2025` 原生编译 `t3-resource-monitor.exe`，再打包 NSIS + WSL 运行时并回 `windows-2025` 实机校验，保留规范清单 `latest.yml`。
- Android arm64 APK 使用下方固定的包名和签名。首次安装独立版需重新配对，旧版 T3 Code 和原有数据可保留。
- 手动运行工作流和使用 `sync-upstream` 同步上游时，默认开启 `publish_release`，将正式版公开发布为 GitHub 最新稳定版。仅打包时关闭 `publish_release`。要公开试用版并保留现有最新稳定版，保持 `publish_release` 开启并勾选 `prerelease`。

### Android 构建与升级

通过 `xcode-release.yml` 打包。单独修复 Android 时仅启用 `build_android`，选择 `production`，关闭 `publish_release`。正式包使用 `com.cxdywhb.xcode`，预览包使用 `com.cxdywhb.xcode.preview`。首次安装独立包后，后续升级需使用同一包名、同一签名和更高的版本码。

- 工作流读取上游最近 100 个公开 Release 中的 Android APK。以最高主版本加一作为 Android 版本偏移，例如上游 `2.5.0`、X Code `0.1.37` 对应 Android `3.1.37`。Git 标签、附件名和桌面版本沿用 X Code 版本。
- 安装版本码取上游最高公开版本码与 100 万的较大值，加上工作流运行序号乘 100 和本次尝试序号。同一运行重试时版本码递增。补包请从最新工作流新派发，避免重跑历史运行产生较小的版本码。上游数据缺失或格式变化时先核查上游 APK 命名。
- 仓库 Actions Secrets 存放 Base64 编码的 PKCS12 密钥库 `ANDROID_KEYSTORE_BASE64`、库密码 `ANDROID_KEYSTORE_PASSWORD`、别名 `ANDROID_KEY_ALIAS` 和密钥密码 `ANDROID_KEY_PASSWORD`。备份原始密钥库和密码，迁移时恢复同一份签名。构建完成后独立签名，校验证书 SHA-256、包名、实际版本、架构和 JS Bundle。签名缺失或指纹不符时停止交付。
- 在运行摘要核对实际 Android 版本、上游版本码和证书指纹。正式发布前只选用通过校验的 `android-arm64-apk`，将移动端版本和首次配对提示写入简版说明。补传时同步更新 `SHA256SUMS.txt`，核对所有附件摘要。

## X Code 资产补传与清单校验

从本地目录校验或补传安装包、`.blockmap`、`latest.yml`、`latest-mac.yml`（以及可选 `--apk`）到现有 GitHub Release 时运行：

```sh
vp run release:xcode:assets 0.1.28 \
  --mac-dir /path/to/mac-artifacts --win-dir /path/to/windows-artifacts \
  --publish
```

脚本会自动将 `latest-win-x64.yml` 规范化为 `latest.yml`，校对版本、文件名、大小和 SHA-512，生成 `SHA256SUMS.txt` 并核对远端 SHA-256 摘要；仅预发布版本需要额外传入 `--prerelease`。

## 上游发布流程

Unified release workflow: `.github/workflows/release.yml`. Beta is a product label, not a release channel—channels remain `stable` and `nightly` (plus `preview` for maintainer test builds).

## Channels and triggers

- **Stable (`channel=stable` on `main`, or pushing a `vX.Y.Z` tag):** Manual dispatch promotes the commit from the **highest published nightly version** using its base version unless overridden. Pushing a `vX.Y.Z` tag ships that exact commit. Finalization commits version bumps to `main` using `RELEASE_APP_ID` / `RELEASE_APP_PRIVATE_KEY`.
- **Nightly (scheduled every 30 min when new commits exist and >=6 h elapsed, or manual `channel=nightly` on `main`):** Publishes a GitHub prerelease, `nightly` desktop updater channel, `nightly` npm dist-tag, hosted `nightly` web alias, and marketing site. Does not bump versions on `main`.
  - Pause/resume automatic nightlies: `gh variable set PAUSE_NIGHTLY -b true -R pingdotgg/t3code` / `gh variable delete PAUSE_NIGHTLY -R pingdotgg/t3code`.
- **Preview (`channel=preview`, any branch—default dispatch channel):** Exercises build, signing, notarization, and smoke tests into a **draft** GitHub release and skips npm, web, AUR, and announcements. **Never publish a preview draft or push a test tag**—there is no dry-run tag path (any non-nightly `v*` tag publishes stable), and published preview tags hide nightlies from the update feed. Rebase onto `main` before dispatching `preview`.
- **PR macOS previews:** Applying the `preview:mac` label triggers a two-workflow split (`desktop-macos-preview.yml` builds the untrusted JS bundle; `desktop-macos-preview-publish.yml` checks author trust against `main`'s `.github/VOUCHED.td`, packages/signs using `main`, and publishes to rolling `desktop-preview`). One-shot per commit; label is removed automatically.

## Critical release invariants

- **Server self-update ordering:** Connected servers update to the exact client version by downloading the GitHub Release CLI archive (or `npx t3@<version>`). Keep the release graph order strictly: `release` (CLI archives + `SHA256SUMS` + desktop installers) → `publish_cli` (`t3` npm launcher) → `deploy_web` (hosted channel alias). Never publish clients before the archives and npm launcher exist.
- **Standalone CLI archives & Node pin:** `engines.node` in root `package.json` must stay exact (Node SEA builds reject mismatches). There is no macOS x64 CLI archive (SEA is unsupported there; x64 desktop uses Electron).
- **Smoke fixture:** `scripts/fixtures/desktop-launch` is intentionally an old SQLite snapshot to verify forward migrations on packaged builds—never regenerate it on schema changes.
- **Hosted web & marketing:** Vercel Git auto-deployments stay disabled (`apps/{web,marketing}/vercel.ts`). Releases build with `--skip-domain` and alias `app.t3.codes` / `latest.app.t3.codes` (stable) or `nightly.app.t3.codes` + marketing (nightly) only after publication.

## Update feed

The desktop updater takes the higher version from GitHub's `releases.atom` and the `update-feed` release's `nightly.json`. It can also scan the GitHub API if Atom has no nightly. **Never delete the `update-feed` release.**

- **Retrying a release.** Once a higher nightly ships, start a fresh run on `main`. Retrying an older run can use an old workflow that predates the rollback check.
- **Pointer failure.** Each nightly and unpaused scheduled run checks `nightly.json` against the highest published nightly version and verifies repairs at the public download URL. Check the download and the GitHub release assets if verification fails. The next scheduled run retries the repair.
- **Atom warning.** Older installs rely on the first nightly among GitHub's ten most recent tags. GitHub can lag just after publication. If the warning persists, inspect the tags in the job log. Only remove confirmed stray tags. Converting a release to a draft leaves its tag in place.
- **To pull a bad nightly:** delete its release and tag, run `gh release delete-asset update-feed nightly.json` (so installs fall back until the next tick rewrites it), and move npm's `nightly` dist-tag back with `npm dist-tag add t3@<last-good> nightly`.

## T3 Connect relay deployment

`.github/workflows/deploy-relay.yml` deploys Alchemy stage `prod` on every push to `main`. See [infra/relay/README.md](../../infra/relay/README.md#deployment-ci) for required variables/secrets. Keep `.env.example` in sync with `production` public identifiers so preview builds work off non-`main` branches. After editing a secret/variable, manually run **Deploy T3 Connect relay** (with `force` unchecked).

Labeling a same-repo PR `relay:preview` deploys stage `pr-<number>` (cleaned up on unlabel/close).

### Managed tunnel cleanup rollout

`RELAY_TUNNEL_CLEANUP_MODE` and `RELAY_LEGACY_TUNNEL_CLEANUP_MODE` accept `off` (default), `dry-run`, or `enabled` and take effect on the next relay deploy (without `force`). Monitor `relay.managed_endpoint_reaper.sweep` spans in Axiom. To stop cleanup during an incident, set the mode to `off` and redeploy the relay.

## Mobile releases

- **iOS TestFlight / App Store:** Merges to `main` publish compatible OTAs and build TestFlight prereleases (`testflight` profile at `3.0.0`). To cut an App Store build, dispatch **Mobile EAS Production** (`mode=build`, `profile=production`, `platform=ios`, explicit version). Before shipping `3.0.0` to the App Store, advance `build.testflight.env.T3CODE_MOBILE_VERSION` in `apps/mobile/eas.json` to the next unreleased major.
- **Android APK mirror:** `.github/workflows/mobile-android-apk.yml` polls Google Play Alpha hourly and mirrors new Play-signed universal APKs to `android-beta-<build-number>` prereleases (`GOOGLE_PLAY_SERVICE_ACCOUNT_JSON`). Nightlies attach the latest internal-testing APK when available.

## Windows payload topology and update validation

Windows packages the bundled server and its unpacked native modules in `resources/server.asar` (+ `server.asar.unpacked`) and embeds the matching-architecture Linux CLI archive as `resources/wsl-runtime.tar.gz` + SHA-256 sidecar (passed via `--wsl-runtime`). Avoid whole-package smart unpacking (keeps unpacked file counts and NSIS differential blockmaps bounded). `scripts/build-desktop-artifact.ts` enforces all structural, native-load, and WSL archive checks at build time.

## One-time credentials setup

### npm OIDC trusted publishing

Configure `t3` on npm with GitHub Actions Trusted Publishing for `.github/workflows/release.yml` (the workflow publishes only the `t3` launcher tarball via `npm publish --provenance`). Set the publisher's environment to `production`, which `publish_cli` declares.

### Apple signing and notarization (macOS)

macOS builds without signing credentials provide installers for manual installation and omit the automatic update feed. Automatic updates require a stable Developer ID Application identity; moving from an unsigned build to a signed build may require one manual installation.

- **Secrets:** `CSC_LINK` (base64 `.p12`), `CSC_KEY_PASSWORD`, `APPLE_API_KEY` (raw `.p8`), `APPLE_API_KEY_ID`, `APPLE_API_ISSUER`, `MACOS_PROVISIONING_PROFILE` (base64 profile for `com.t3tools.t3code` with Associated Domains).
- **Variables:** `APPLE_TEAM_ID`, optional `CLERK_PASSKEY_RP_DOMAINS`.
- The packager only enables passkey entitlements (`keychain-access-groups`, `com.apple.developer.web-browser.public-key-credential`) present in the provisioning profile; regenerate and re-upload `MACOS_PROVISIONING_PROFILE` after Apple approves managed capabilities. Complete Clerk AASA setup per [Connect setup](./02_connect-setup.md#desktop-passkeys).

### Azure Trusted Signing (Windows)

Set secrets `AZURE_TENANT_ID`, `AZURE_CLIENT_ID`, `AZURE_CLIENT_SECRET`, `AZURE_TRUSTED_SIGNING_ENDPOINT`, `AZURE_TRUSTED_SIGNING_ACCOUNT_NAME`, `AZURE_TRUSTED_SIGNING_CERTIFICATE_PROFILE_NAME`, and `AZURE_TRUSTED_SIGNING_PUBLISHER_NAME` with an Entra service principal granted Trusted Signing permissions.

## Ongoing stable release checklist

1. Verify the latest nightly (desktop launch, `npm view t3@<version> version`, remote server update + DB migration smoke test).
2. Dispatch **Release** on `main` with `channel=stable` (leave `version` blank unless overriding the nightly's base version).
3. Confirm `Resolve release commit` matches the verified nightly, then verify `release` → `publish_cli` → `deploy_web` all succeed.
4. Smoke-test the published artifacts.
