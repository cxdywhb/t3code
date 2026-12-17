---
name: sync-upstream
description: 当用户要求在本项目“更新上游代码”或“同步上游代码”时执行。将 pingdotgg/t3code 的 main 快进同步到 cxdywhb/t3code 的 main，再合入 xcode-dev。有冲突先汇报并等待确认，随后自行解决、自测、推送、打包，默认公开发布为最新稳定版。
---

# 更新上游代码

“更新上游代码”即启动整套流程。先告知用户正在使用 `sync-upstream`。若只是询问上游改了什么、列出冲突或修改这个 Skill，按该请求的范围执行。

## 1. 快进同步 main

- 用 `git worktree list --porcelain` 定位实际检出分支的工作树。核对 `upstream` 指向 `pingdotgg/t3code`，`origin` 的获取和推送地址均指向 `cxdywhb/t3code`。执行 `git fetch upstream main && git fetch origin main xcode-dev`，记录本地和 origin 上 main、xcode-dev 的 SHA，以及 upstream/main 的目标 SHA。
- 用 `git merge-base --is-ancestor` 分别确认本地 `main` 和 `origin/main` 都能快进到 `upstream/main`。有独有提交时停在这一步，列出双方独有提交数，保留分支历史。
- 在检出 `main` 的干净、空闲工作树里执行 `git merge --ff-only upstream/main`。若无人检出 `main`，用 `git update-ref refs/heads/main <上游SHA> <原main的SHA>`。若目标工作树有未提交改动、正在进行 Git 操作或有人开发，先报告占用。其他分支上独立的 worktree 可继续使用。
- 本地与上游一致后，按需执行 `git push origin main:main`，核实远端 SHA。一旦普通推送因远端前进被拒绝，重新获取并判定祖先关系，禁止强推或硬重置。

## 2. 预演 main 合入 xcode-dev，确认冲突取舍

- 在干净、空闲的 `xcode-dev` 工作树操作。无人检出时，可在仓库旁新建检出该分支的临时 worktree。优先保留用户原分支和现场。若本地落后，先快进到 `origin/xcode-dev`；若双方分叉，报告各自独有提交并暂停。记录合入前的开发分支 SHA。
- 对本次固定的两个 SHA 运行 `git merge-tree --write-tree --name-only <开发分支SHA> <main的SHA>`。退出码 0 表示可自动合并，1 表示有冲突，其他错误先排查。若 `main` 已被开发分支包含，跳过合并提交，直接核对推送与打包状态。此时若本地有待推送提交，以 origin/xcode-dev 为基线运行 check:changed 后再推送。
- **有冲突时，先汇报，再等用户确认。** 列全冲突文件，按功能归组，分别说明本项目行为、上游改动、推荐如何兼容，以及用户能看到的变化。区分翻译或导入等机械冲突，与交互、数据迁移、凭据、协议等需要取舍的行为冲突。此时只做预演，保持工作树可用。
- 收到对本次范围的确认后，自主处理全部已确认项。重新核对分支头；若移动，重新预演，只对新增或改变的行为取舍再确认。无冲突则直接继续。

## 3. 合并、自测、推送开发主干

- 在 `xcode-dev` 执行 `git merge --no-ff --no-commit <已确认的main SHA>`。逐项结合共同祖先和双方改动解决冲突，保留本项目定制并吸收上游修复。同步修改依赖这些行为的调用方、测试和翻译。迁移编号冲突要覆盖已有数据库的升级路径。避免整文件统一选取一侧。
- 暂存解决结果，确认 `git ls-files -u` 为空，运行 `git diff --cached --check` 和 `vp run check:changed <合入前的开发分支SHA>`。涉及翻译时加跑 `vp run i18n:check`；对有行为冲突的模块运行对应测试和类型检查，界面变更按项目约定走真实客户端。失败先定位、修复并复测。若出现超出已确认范围的行为取舍，汇报具体影响。
- 验证通过后提交，提交信息使用 `merge(main): 合并上游 <短SHA> 到 xcode-dev`。按需执行 `git push origin xcode-dev:xcode-dev`，核实远端正好指向已验证的提交且包含目标 `main`。若远端已前进，重新整合、验证后再推。后续构建固定使用这个已推送的完整 SHA。

## 4. 打包并交付

- 读取当前提交的 [X Code 发布工作流](../../../.github/workflows/xcode-release.yml) 和[发布手册](../../../docs/operations/03_release.md)。默认打包 macOS arm64、Windows x64 和 Android arm64，校验通过后在 `cxdywhb/t3code` 公开发布为最新稳定版，使用简版中文说明。用户要求仅打包或不发布时传 `publish_release=false`。用户指定预发布时传 `publish_release=true` 和 `prerelease=true`，保留当前最新稳定版。
- 优先使用用户指定版本。未指定时，从本 fork 最近的稳定版选择下一个未占用的补丁版本。派发前按仓库、工作流、目标 SHA、版本、平台和发布模式核对现有运行及产物；相同任务已排队或运行就接着跟进，已完成且成品可用就复用。恢复中断的任务时沿用原版本。
- 向 `cxdywhb/t3code` 派发 `xcode-release.yml`，工作流分支选 `xcode-dev`，输入 `ref` 传已验证 SHA。按第 5 节准备中文更新说明，示例中的变量先替换为本次值。

  ```sh
  gh workflow run xcode-release.yml -R cxdywhb/t3code --ref xcode-dev \
    -f ref="$build_sha" -f version="$version" \
    -f build_mac=true -f build_windows=true -f build_android=true \
    -f android_variant=production -f publish_release=true -f prerelease=false \
    -f notes="$(cat "$notes_file")"
  ```

- 如果工作流原为手动禁用，仅在需要派发时临时启用，记录原状态，结束或中止时恢复并复核。记录 run ID，跟进至终态。失败时从首个失败作业的日志或调度提示定位原因，优先复用同次成功的平台产物，只重试可恢复的失败作业。
- Android 按[构建与升级规则](../../../docs/operations/03_release.md#android-构建与升级)执行。合并时保留独立包名、自动版本计算和固定签名校验。交付前核对运行摘要及 APK，正式包名应为 `com.cxdywhb.xcode`，签名 SHA-256 应与工作流固定值一致，版本码应高于上游公开 APK 和本项目上次正式包。缺失签名时恢复原密钥。旧运行的安装包未满足条件时，按当前流程重新打包。汇报 Android 实际版本和版本码，简版发布说明注明首次安装需重新配对。
- 下载或核验 `desktop-mac-arm64`、`desktop-win-x64`、`android-arm64-apk`。核对版本、架构、安装包和桌面更新清单。可用仓库的 `scripts/publish-xcode-prerelease-assets.ts` 对下载的产物做本地校验（省略 `--publish`，传入 APK）。发布后核对标签指向打包提交、附件摘要和发布状态，正式版还要核对 GitHub 最新稳定版。汇报两条分支的前后 SHA、冲突取舍、验证结果、远端 SHA、构建链接及可取用的成品。只有已完成公开发布时才给出 Release 下载链接。

## 5. 发版说明

工作流 `notes` 和 GitHub Release 正文都以**本仓库上一次打包版本**为基准。先从构建记录核实上一版的版本号和实际打包提交，再找到该提交已包含的上游 `main` 提交。同一版本的重试、补包沿用原基准。若记录不完整，注明无法核实的范围，不用上游发布标签替代本仓库的打包基准。

按以下两部分组织，每部分按模块简述用户可见的新增功能、改进和修复。

- **上游更新**　从上一版已包含的上游提交到本次合入的上游提交，列出本次实际带入的功能变化。
- **本仓库更新**　从上一版打包提交到本次打包提交，列出本仓库自行新增或调整的功能，包括合并时产生的用户可见调整。排除已在上游部分列出的内容、纯合并记录和没有变化的既有定制。

不要把两个仓库当前的功能差异写成更新清单。某部分没有变化时简要注明。保留安装包清单、Android 实际版本与版本码，以及首次安装独立包需重新配对的提示。
