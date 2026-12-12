---
title: Muse Bridge · T3 Code 单应用双向会话方案
level: L3
status: 现行
owner: cxdywhb
last_updated: 2026-12-13
---

# Muse Bridge · T3 Code 单应用双向会话方案

**版本**　V5（阶段 0A / 0B 实机验证通过，待启动阶段 1 编码）　｜　**源码基线**　T3 Code `xcode-dev` · `6cdbeef961`

本文取代依赖 MuseDesk 的双应用方案，整合了阶段 0A（Muse 自主调用 T3）与阶段 0B（T3 内置浏览器直连 Muse 旁聊）的实机验证结论，以及面向长期同步上游代码的极限解耦策略。研究对象为 [Muse 网页端](https://muse.ai/) 与本机 T3 Code 桌面端。

## 1. 建议决策

**只安装和打开 T3 Code，在同一个窗口内以自然语言双向使用 Muse 与 T3，同时将对上游代码的改动压到最低。**

- **T3 调用 Muse**：由独立零依赖包 `packages/muse-bridge`（本机按需运行的本地 ACP 命令）经 T3 会话内浏览器工具，操作右侧内置浏览器中已登录的 Muse 旁聊。
- **Muse 直接调用 T3（已实测零代码跑通）**：复用 T3 现有的对外 `/mcp` 服务与用户自定义公网 HTTPS 入口（官方版用 [T3 Connect](../user/outside-agents.md)，自构建版或自有服务器用户可自由选用 Cloudflare 命名隧道、Tailscale Funnel、自有 VPS 反向代理 + `frp` / WireGuard / SSH 隧道等），在 Muse 中配置自定义连接器。完成一次 OAuth 授权后，用户直接在 Muse 中用自然语言下达需求，Muse 自行创建 T3 会话、派发任务并取回结果。
- **不做重度聊天区定制**：砍掉原提案中在消息气泡注入“交给 T3”按钮与自定义转交弹窗的设计。双向协作全部通过自然语言完成；无公网入口时直接复用 T3 原有的复制或会话引用能力。

用户无需安装、运行或改造 MuseDesk，方案也不引用其代码、配置、Cookie 或本地服务。

| 使用场景                             | 用户操作                                                             | 结果出现在哪里                                                                                  |
| ------------------------------------ | -------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------- |
| 在 T3 直接聊 Muse                    | 新建会话，在模型选择器点对应的 Muse 账号图标，直接在输入框对话       | 回复直接出现在 T3 聊天区，同一条 Muse 旁聊保留上下文                                            |
| 写代码时咨询 Muse                    | 在当前工作会话用自然语言说“去问一下 Muse……”                          | 当前 Agent 通过 T3 现有会话工具向 Muse 会话发问并拿回结果，原会话 Agent 保持不变                |
| Muse 自主调用 T3（首要路径，已实测） | 完成一次连接器授权后，直接在电脑或手机的 Muse 中提查代码或改代码需求 | Muse 自行调用 T3 `/mcp` 启动或续聊工作会话，取回结果并直接回复；T3 左侧同步显示该会话与审批卡片 |
| 无公网入口时的纯本地兜底             | 直接复制 Muse 回复或用 T3 现有会话引用能力交给工作会话               | 无需新增聊天区转交按钮或弹窗，原有功能直接可用                                                  |

## 2. 单应用内的组件与职责

```mermaid
flowchart TB
    U["用户"]
    subgraph App["T3 Code 桌面应用"]
        UI["原生会话区、模型选择器、权限审批与 Muse 轻量状态图标"]
        subgraph Host["本机 T3 服务"]
            W["项目工作会话 · 现有 Agent"]
            M["Muse 专用会话 · 本地 ACP"]
            MCP["对外 /mcp 与 OAuth 服务（已有）"]
            P["会话内浏览器工具与线程读取"]
        end
        subgraph Bridge["packages/muse-bridge · 零依赖按需运行"]
            A["ACP 适配器"]
            B["绑定校验与短轮询收发"]
            D["Muse 网页适配器"]
        end
        V["内置浏览器 · 指定配置与专用标签页"]
    end
    TUN["公网 HTTPS 入口（用户可自定义：反代 / Cloudflare / Funnel / T3 Connect）"]
    Cloud["Muse 云端服务与自定义连接器"]

    U --> UI
    U -->|"登录、接管"| V
    UI <--> W
    UI <--> M
    UI <-->|"首次 OAuth 审批与高危确认"| MCP
    W <-->|"现有 t3_thread_* 会话工具"| M
    M <-->|"本地 ACP"| A
    A <--> B
    B <--> D
    D <-->|"会话内 MCP"| P
    P <-->|"限定标签页"| V
    V <-->|"正常网页会话"| Cloud
    Cloud <-->|"远程 Streamable HTTP + OAuth"| TUN
    TUN <-->|"转发 /mcp 与 /oauth/mcp/*"| MCP
    MCP <-->|"创建、续聊、等待、读取"| W
```

**三条标准边界各司其职。** ACP 让 T3 把 Bridge 当成可选择的会话提供方，管理提问、回复与取消。会话内 MCP 让 Bridge 读取原始用户消息并操作指定 Muse 标签页。对外 `/mcp` + OAuth 让云端 Muse 直接调用 T3 的项目和会话调度能力。T3 核心编排与聊天消息列表均不感知 Muse 网页结构。

| 职责             | 复用与新增                                                                                                                                         | 解耦边界                                                                                       |
| ---------------- | -------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------- |
| Muse 直接调用 T3 | 复用现有对外 `/mcp`、[McpOAuth](../../apps/server/src/auth/McpOAuth.ts)、[requestUrl](../../apps/server/src/requestUrl.ts) 与自定义公网 HTTPS 入口 | 阶段 0A 已验证零代码跑通；阶段 2 按需以单文件薄拦截补充项目白名单和自定义入口检测（见第 7 节） |
| 浏览器与登录     | 复用现有 Browser、持久化配置和人工接管                                                                                                             | T3 桌面端保管登录态，不向网页开放 Node、IPC 或本地工具入口                                     |
| 会话与执行       | 复用现有 Provider、会话调度、权限分级、审批与 `t3_thread_*` 工具                                                                                   | 工作会话咨询 Muse 走自然语言 + 现有会话工具（配轻量 Skill 引导），不改聊天消息区               |
| Muse Bridge      | 新增零依赖独立包 `packages/muse-bridge`，通过本地 ACP 运行                                                                                         | 只处理指定会话的一轮收发；网页地址、DOM 选择器和完成判定均留在这里                             |
| 轻量界面增强     | 阶段 2/3 仅以独立单文件组件挂载（设置页入口、Muse 预设快捷卡片、Muse 会话左下角轻量状态图标）                                                      | 原上游文件只保留 1～3 行挂载，不新增 `ProviderDriverKind` 枚举                                 |

### 已实测确认的架构接入点

- **Muse → T3 零代码直连（阶段 0A 已验证）**：[外部 Agent 接入说明](../user/outside-agents.md)与 [McpOAuth.ts](../../apps/server/src/auth/McpOAuth.ts) 提供远程 Streamable HTTP MCP 入口与 OAuth 2.1 服务（支持 `/.well-known` 发现、`/oauth/mcp/register` 动态客户端注册、PKCE `S256`、`token_endpoint_auth_method: "none"`）。T3 的 [requestUrl.ts](../../apps/server/src/requestUrl.ts) 自动识别 `X-Forwarded-Proto: https`，自构建版经 Cloudflare 命名隧道（示例 `https://<custom-domain>/mcp`）转发到本机 T3 服务回环端口即可工作，局域网“网络访问”可保持关闭。Muse 固定回调地址 `https://agent.meta.ai/api/hatch/oauth/callback` 被 T3 默认放行，T3 签发 30 天 `access_token`（不返回 `refresh_token`）未阻塞 Muse 保存凭证。
- **权限隔离与隐藏工具（代码与实测已验证）**：[McpToolAccess.ts](../../apps/server/src/mcp/McpToolAccess.ts) 与 [auth.ts](../../packages/contracts/src/auth.ts) 区分 `read-only`、`approval-required`、`auto-accept-edits`、`auto` 和 `full-access` 五档权限，并自动对外部客户端隐藏 `preview_*`、`device_*`、`request_secret`、`delegate_task`、`create_threads`、`html_render` 等内部工具。
- **T3 → Muse 复用内置浏览器与本地 ACP（阶段 0B 已验证）**：[内置浏览器](../user/browser.md)可直接在窗口内完成 `https://muse.ai/` 真实账号登录和旁聊操作（见[桌面分区实现](../../apps/desktop/src/ipc/methods/preview.ts)和[网页安全配置](../../apps/desktop/src/preview/WebviewPreferences.ts)）。[ACP 适配层](../../packages/provider-acp/src/server/adapter.ts)自动向本地 ACP 进程注入 `T3CODE_THREAD_ID`、`T3_ACP_MCP_ENDPOINT`、`T3_ACP_MCP_AUTHORIZATION` 与 `t3-code` 会话内 MCP 服务，使 Bridge 可直接调用 `preview_*` 与 `t3_thread_read`。

## 3. 用户如何建立连接与发起会话

完整双向能力由两条独立连接组成，可以分别启用，也可以只启用其中一条。

### 3.1 连接 Muse → T3（用于 Muse 直接调用 T3）

1. **准备公网 HTTPS 入口（用户完全自定义）**：
   - T3 服务端不绑定特定隧道商或域名，只要公网 HTTPS 入口把流量转发到本机 T3 回环端口（`http://127.0.0.1:<port>`）并透传 `Host` 与 `X-Forwarded-Proto: https` 即可。
   - 可选方式包括：官方版内置 **T3 Connect**、自有域名 + **Cloudflare 命名隧道**（如 `https://<custom-domain>`）、自有 VPS 反向代理（Nginx / Caddy + `frp` / WireGuard / SSH 隧道）、**Tailscale Funnel** 或临时隧道（ngrok 等）。本机“网络访问”可保持关闭。
   - 阶段 2 在 **设置 → 共享与访问** 提供自定义公网 HTTPS 地址（选填），支持一键检测 `/.well-known/oauth-authorization-server` 并复制拼好 `<自定义地址>/mcp` 的 Muse 接入文案。
2. **在 Muse 中添加自定义连接器**：在 Muse 对话中发送远程 MCP 名称、传输方式（`remote streamable HTTP`）、URL 与 `Auth: OAuth`（或在设置页填入同样参数）。
3. **完成一次 OAuth 授权**：
   - 点击 Muse 返回的授权链接，打开 T3 授权页（官方版经云端审批页，自构建版经本机 `/connect-agent`）。
   - 在 T3 的 **设置 → 共享与访问** 点击 **「在其他应用中使用 (MCP)」** 或 **「+ 创建链接」** 生成一次性码填入审批页。
   - 选择权限上限（新手推荐 `read-only` 或 `approval-required`）以及授权范围（阶段 2 支持在“指定项目白名单”和“全量环境”间二选一），点批准自动跳回 Muse。
4. 授权签发后凭证有效期为 **30 天**，此后直接在 Muse 对话即可驱动 T3。用户可随时在 **设置 → 共享与访问 → 已授权的客户端** 一键撤销。

### 3.2 连接 T3 → Muse（多实例交互与新建对话框）

**多账号与入口策略（采用多实例方案，与 T3 现有多账号 Codex 交互一致）：**

- **添加入口**：阶段 1 通过 **添加提供方 → 本地 ACP 命令** 注册 `muse-bridge`（零改动 T3 界面）；阶段 3 在 **添加提供方** 卡片网格中增加独立的预设快捷卡片 **`Muse`**（与命令行工具 `Muse Code` 区分，底层仍调用 `acp` driver 创建本地命令实例）。
- **多账号实例**：每新增一个 Muse 账号（如“工作号”“个人号”），对应添加一个独立的 Muse 提供方实例，携带各自的名称、两位短角标（如 `M1` / `M2`）与独立持久化浏览器配置。
- **新建对话框选择**：在侧边栏新建会话后，点击输入框左下角模型选择器，在顶部提供方图标栏点击对应的 Muse 实例图标，在下方列表选择对话目标（默认 **`新建旁聊`**，可选 `接续右侧当前旁聊` 或 `主对话`），支持标星收藏与快捷键。
- **轻量状态入口**：仅在当前会话为 Muse 时，在输入框左下角或上方显示 1 个轻量状态图标/提示条，用来查看当前绑定的旁聊并一键展开或收起右侧原网页。

首次建立绑定的流程：

1. 在新建对话中选中目标 Muse 实例。若该实例绑定的持久化浏览器配置尚未登录，发送首条消息或点击状态入口时，右侧自动展开内置浏览器并打开 `https://muse.ai/`。
2. 用户在右侧完成登录、验证（如需接续旧旁聊则切换到对应旁聊）。登录与人工接管期间，Bridge 停止读取页面和发送消息。
3. 确认就绪后继续发送，新建旁聊发出首条消息后会获得永久地址 `https://muse.ai/thread/<thread-id>`，Bridge 记录该地址、配置 ID 与所属项目并持续显示绑定状态。
4. 后续可收起右侧网页，直接在 T3 输入框连续交流，也可随时展开原对话、接管、暂停或解绑。

同一账号可绑定多条旁聊，多账号使用各自独立的提供方实例与持久化浏览器配置。根据 [Muse 官方旁聊说明](https://www.meta.com/help/superintelligence/1331373868832401/)，同账号的主聊与旁聊仍会共享部分上下文；项目间需要彻底隔离记忆时，应使用不同账号实例。

## 4. 三条会话路径

下文用 **M** 表示绑定到 Muse 旁聊的 T3 专用会话，用 **W** 表示运行现有 Agent 的项目工作会话。M 负责与 Muse 对话，W 负责读写代码和执行项目任务。

### 4.1 在 T3 直接与 Muse 连续对话

1. 用户在 M 发送文字，T3 通过 ACP 将本轮请求交给 Bridge。连接探测和新建 ACP 会话本身不触发登录、发消息或新建旁聊。
2. **获取纯净用户正文**：[adapter.ts](../../packages/provider-acp/src/server/adapter.ts) 在构造 ACP `session/prompt` 时会附加应用上下文、技能列表和运行指令。Bridge **禁止**直接转发 ACP 原始提示文本，而是利用注入的 `T3CODE_THREAD_ID` 调用会话内 `t3_thread_read`，只读取当前会话最新一条 `user_message` 的原始 `text` 发送给 Muse。
3. **草稿保护与发送**：Bridge 通过 `preview_status` 确认标签页控制权与目标 URL（`https://muse.ai/thread/<thread-id>`），检查原生输入框 `textarea[aria-label="Message"]` 的 `.value` 为空（有草稿则暂停，避免覆盖用户输入），记录发送前已有的 `[data-message-item="true"]` 列表和最后一条 `data-message-id`，再输入正文并点击 `button[aria-label="Send"]`。
4. **短轮询等待与完成判定**：因 `preview_evaluate` 单次调用有 15 秒硬超时，Bridge 在进程侧按短间隔（如 500 ms）发起同步 DOM 读取，持续检查：
   - 出现新的 `data-message-role="assistant"` 节点（`data-message-id` 不同于发送前）；
   - 该节点内 `[aria-busy]` 为 `"false"`，且页面不存在生成中的停止按钮；
   - 读取该节点纯文本并返回给 ACP（注意：`button[aria-label="Copy response"]` 实测位于用户消息节点内，不作为助手完成判定依据）。
5. 下一轮继续复用同一 `https://muse.ai/thread/<thread-id>` 旁聊，无需重复发送历史。无法确认完成或超时时展示“待核对”，并提供打开原对话入口。

### 4.2 T3 工作会话向 Muse 咨询（纯自然语言，零聊天区改 UI）

例如，用户在 W 中直接说：“先去问一下我的 Muse 会话，上周讨论的会员提醒规则是提前 3 天还是 7 天，问完回来按规则改代码。”

1. W 保留原有编程 Agent，不切换提供方。通过轻量 Skill 或指令规范引导 Agent 识别“咨询 Muse”意图，先用 `t3_thread_list` 定位可用的 Muse 会话 M（若不存在，则提示用户先新建或指定）。
2. W 提炼不含本地敏感代码的简明问题，调用 T3 现有的 `t3_thread_send`（`queue` 模式，带稳定 `clientRequestId`）在 M 排队开启新一轮。M 忙时自然排队，不混入正在生成的回答。
3. W 调用 `t3_thread_wait` 与 `t3_thread_read` 核对对应 `runId` 的回复，拿到 Muse 答复后继续执行本地代码检查或修改，最后统一回复用户。
4. 若等待超时，保留原 `threadId` 与 `runId`，W 可稍后重试 `t3_thread_read` 或提示用户查看 M，重复查询不产生新问题。

该路径完全复用现有[会话操作契约](../../packages/contracts/src/orchestratorMcp.ts)与[调度实现](../../apps/server/src/mcp/OrchestratorMcpService.ts)，**不修改聊天消息列表、不新增独立转交服务端模块**。

### 4.3 Muse 直接调用 T3 并取回结果（首要路径，已实测通过）

例如，用户在电脑或手机的 Muse 中直接说：“帮我在目标项目里新开一个会话，只读查看 `apps/server/src/auth/McpOAuth.ts` 是怎么校验回调地址的，不要改文件，把结论告诉我。”

```mermaid
sequenceDiagram
    actor U as 用户
    participant Muse as Muse（含自定义连接器）
    participant TUN as 自定义公网 HTTPS 入口
    participant MCP as T3 对外 /mcp 服务
    participant W as 独立 T3 工作会话 W
    participant UI as T3 桌面界面

    U->>Muse: 直接提出查代码或改代码需求
    Muse->>TUN: 携带 OAuth Token 调用 t3_project_list / t3_thread_launch
    TUN->>MCP: 转发远程 MCP 请求
    MCP->>MCP: 校验凭证、访问级别与项目范围
    MCP->>W: 创建独立工作会话（或续聊空闲会话）并派发任务
    opt 触发权限上限外的敏感操作（approval-required 等）
        W-->>UI: 在 T3 聊天区弹出审批卡片
        U->>UI: 在 T3 内批准或拒绝
    end
    Muse->>TUN: 调用 t3_thread_wait / t3_thread_read 跟踪进度
    TUN->>MCP: 转发等待与读取请求
    MCP-->>Muse: 返回对应 runId 的结果摘要与会话链接
    Muse-->>U: 直接在 Muse 中整理回复，并附 T3 会话链接
```

1. **零额外弹窗发起**：阶段 0A 实测确认，完成一次 OAuth 授权后，Muse 侧调用 T3 工具时不再弹出确认框，直接调用 `t3_project_list` 确认项目，并调用 `t3_thread_launch`（带 `clientRequestId` 去重）创建独立工作会话 W，或调用 `t3_thread_send` 续聊空闲会话。
2. **审批收敛在 T3 桌面端**：当授权级别为 `approval-required` 时，W 执行需审批的命令或写入前会在 T3 聊天区弹出审批卡片由用户确认。外部客户端的 `t3_pending_request` 只能回答普通提问，**无法代替用户批准权限请求**。若授权级别设为 `auto-accept-edits` 或 `auto`，范围内的编辑与只读检查可自动完成。
3. **等待与读取**：Muse 调用 `t3_thread_wait`（单次上限 45 秒，见[契约定义](../../packages/contracts/src/orchestratorMcp.ts)）与 `t3_thread_read` 取回最终回复，在 Muse 中直接汇总结论并附带 T3 会话链接。
4. **无公网入口兜底**：若环境未配置公网 HTTPS 入口或连接器不可用，用户直接复制 Muse 回复或用 T3 现有会话上下文引用交给 W，不再额外维护消息区转交按钮。

## 5. 会话对应、并发与恢复

### 长期记录与临时状态分开

| 对象               | 建议记录                                                                                                       | 用途及失效条件                                                                                                           |
| ------------------ | -------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------ |
| T3 → Muse 绑定     | T3 线程 ID、绑定版本、浏览器配置 ID、Muse 永久旁聊 URL（`https://muse.ai/thread/<thread-id>`）与 `thread_id`   | 存在 `packages/muse-bridge` 独立状态文件（按 T3 线程 ID 索引）。切号、改绑或解绑时旧版本失效，禁止仅靠标题或焦点定位     |
| 临时控制           | ACP 会话、标签页 ID、页面当前 URL、控制权及其版本                                                              | 只在本次运行有效。重启、跳转、接管或宿主变化后重新校验                                                                   |
| Muse → T3 授权会话 | OAuth 客户端会话 ID、名称、访问级别（`AuthMcpClientAccess`）、项目范围（全量或 `allowedProjectIds`）、过期时间 | 由 T3 现有 [EnvironmentAuth](../../apps/server/src/auth/EnvironmentAuth.ts) 与独立范围表管理，最长 30 天，撤销后立即失效 |
| 一次跨端请求       | `clientRequestId`、目标线程 ID、对应 `runId`                                                                   | 用于重试去重与结果核对                                                                                                   |
| 网页收发锚点       | 发送前最后一条 `data-message-id`、本次用户与助手的 `data-message-id`                                           | 基于唯一消息 ID 区分重复文案与人工插入的消息，不依赖气泡文本比对                                                         |

Bridge 不读写 T3 数据库，也不另建整套聊天历史，只保存极简的“线程 ID → Muse 旁聊 URL / 配置 ID”映射文件。

- **防止串线**：一条 M 绑定一条 Muse 旁聊 URL，同一目标一次只允许一个在途请求。多个 W 可通过 `t3_thread_send` 的 `queue` 模式向同一 M 顺序排队。
- **防止重复发送**：T3 侧无论是 W 咨询 M 还是 Muse 调用 `t3_thread_launch` / `t3_thread_send`，均传递稳定的 `clientRequestId` 实现幂等。网页点击发送后若断线，状态记为“发送结果未知”，重新核对 `data-message-id` 列表后再由用户决定是否重试，禁止自动重发。
- **防止互相等待（死锁）**：当 W 正在通过 M 等待 Muse 回复时，如果 Muse 此时经 `/mcp` 反向调用 T3 查代码，**必须通过 `t3_thread_launch` 新建独立工作会话或发给另一个空闲会话**，禁止发回正在等待中的原 W。
- **长任务处理**：`t3_thread_wait` 单次最多等待 45 秒。若任务超时返回 `timedOut: true`，Muse 可继续轮询或先返回 T3 会话链接，后续凭 `threadId` 再次调用 `t3_thread_read` 取回结果。
- **恢复方式**：阶段 0B 已实测，直接调用 `preview_navigate` 打开绑定的 `https://muse.ai/thread/<thread-id>` 可在 1 秒内还原全部历史消息与 `data-message-id`；标签页切走或应用重启后，只需核对登录态与配置 ID 即可直接恢复同一旁聊。Muse → T3 只要本机 T3 服务与公网 HTTPS 入口在线即可持续调用。

浏览器身份与控制权依据见[浏览器契约](../../packages/contracts/src/previewAutomation.ts)、[标签页生命周期](../../apps/web/src/browser/previewRuntimeTabId.ts)及[自动化调度](../../apps/server/src/mcp/PreviewAutomationBroker.ts)。ACP 侧遵循[会话建立与恢复](https://agentclientprotocol.com/protocol/v1/session-setup)与[单轮交互](https://agentclientprotocol.com/protocol/v1/prompt-turn)，仅在能完整重放历史时声明 `session/load`。

## 6. 权限、异常与退出

### 谁可以做什么

| 主体                                 | 允许                                                                                                            | 限制                                                                                                                                                            |
| ------------------------------------ | --------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 用户                                 | 授权连接器、选定访问级别与项目范围、管理 Muse 实例、接管网页、审批高危操作、撤销授权                            | 在 T3 内随时可撤销 Muse 的 OAuth 凭证或删除/停用实例                                                                                                            |
| Muse 自定义连接器（外部 MCP 客户端） | 在已授 `AuthMcpClientAccess` 与项目范围上限内，列项目、启/续/等/读/停 T3 会话、回答普通提问、按权限创建定时任务 | 无法调用 `preview_*`、`device_*`、`request_secret`、`delegate_task`、`create_threads`、`html_render` 等内部工具；无法越过权限上限，也无法代用户批准权限审批卡片 |
| T3 服务                              | 按真实凭证校验来源、访问级别、项目范围、目标会话模式与权限上限                                                  | 拒绝外部客户端越权提级或访问白名单外项目；`read-only` 授权拒绝一切写操作                                                                                        |
| Bridge                               | 读取当前 M 的原始用户消息，按绑定读写指定 Muse 旁聊并汇报状态                                                   | 不将系统指令、服务凭证、项目文件或其他工具输出带入网页；浏览器工具关闭时不得绕过设置                                                                            |
| Muse 网页本身                        | 正常使用账号与网页功能                                                                                          | 网页 DOM 内容按外部不可信输入处理，不能直接调用 T3 桌面 IPC 或本地工具                                                                                          |

**安全边界说明。** 启用 Muse 自主调用后，三层防护依然有效：第一层是 OAuth 授权时选定的 T3 访问级别，第二层是可选的项目白名单（第 7.1 节），第三层是 T3 对外 MCP 天然屏蔽本地浏览器、密钥弹窗与高危审批绕过。Bridge 仅操作 `https://muse.ai` 域名下的限定标签页，遵循 [T3 安全边界](../../SECURITY.md)。

### 失败时用户会看到什么

| 情况                                   | 处理方式                                                                                     |
| -------------------------------------- | -------------------------------------------------------------------------------------------- |
| 公网 HTTPS 入口离线或网络中断          | Muse 调用 `/mcp` 收到连接失败，提示检查隧道或反向代理状态；纯本地对话仍不受影响              |
| OAuth 授权过期（超过 30 天）或已被撤销 | `/mcp` 返回 `401 invalid_mcp_credential`，Muse 提示重新授权，已拒绝的请求不产生副作用        |
| Muse 发起的任务触发权限审批            | T3 桌面端弹出审批卡片；Muse 在等待超时或读取状态时提示“任务正等待你在 T3 中审批”并附会话链接 |
| Muse 工具调用超时（长耗时编码任务）    | T3 后台任务继续运行不中断；返回 `threadId` 与会话链接，后续可凭 `threadId` 查询结果          |
| Muse 未登录、登录过期或需二次验证      | 自动展开或提示在右侧完成登录，Bridge 暂停自动化，不读取或保存验证码                          |
| 用户接管、切离旁聊或输入框已有草稿     | Bridge 保留原内容并暂停本轮请求，交还后重新核验 URL 与草稿再决定继续或取消                   |
| 窗口关闭、标签页消失或宿主切换         | 显示“原浏览器不可用”，保留待处理记录，不切换到默认账号                                       |
| 生成超时、网页改版或 DOM 契约失效      | 区分“尚未发送”“发送结果未知”“回复待核对”，提供原对话入口，只有确认未发送才允许重试           |
| 停用、解绑或撤销授权                   | 解绑释放 Bridge 控制权；在 **设置 → 共享与访问** 撤销 Muse 客户端即刻终止其所有后续调用      |

桌面端和服务端无头浏览器可能使用不同的登录态（见[宿主回退逻辑](../../apps/server/src/preview/ServerBrowser.ts)）。**T3 → Muse** 依赖本机桌面窗口在场；**Muse → T3** 只要本机 T3 服务与公网 HTTPS 入口在线即可工作，支持从手机端 Muse 远程派发任务。

## 7. 增量扩展设计

阶段 0A 已证实 Muse 自定义连接器与 T3 原生 OAuth 2.1 完全兼容，**无需开发额外 OAuth 协议适配层**。面向长期使用，按需补齐以下两项轻量增量能力：

### 7.1 授权范围：同时提供“指定项目白名单”与“全量环境入口”

当前 T3 原生 `/mcp` 的 OAuth 授权作用在整个环境上。正式版应**同时提供两种授权范围供用户选择**：

1. **全量模式（环境级）**：允许 Muse 访问当前 T3 环境下的全部项目，复用原生 `/mcp` 行为，适合跨项目自由协作。
2. **指定项目模式（项目白名单）**：在授权审批页或已授权客户端设置中，勾选允许 Muse 访问的 1 个或多个 `projectId`。服务端在独立模块中保存可选的 `allowedProjectIds`（缺省表示全量）：
   - `t3_project_list`、`t3_project_read`、`t3_thread_list` 仅返回白名单内项目及其会话；
   - `t3_thread_launch`、`t3_thread_send`、`t3_thread_read` 对白名单外项目与会话一律返回权限拒绝。
3. **来源标记与防环**：利用已有 `creationSource: "mcp"` 在侧边栏标识外部来源，并在服务端薄拦截层禁止对正在等待外部响应的源会话回写。

### 7.2 自定义公网 HTTPS 入口与连通检测

T3 服务端依据来访请求的 `Host` 与 `X-Forwarded-Proto: https` 动态生成 OAuth 发现信息与授权链接，不依赖固定域名或特定隧道厂商。设置页新增独立轻量配置组件：

1. **自定义公网 HTTPS 地址（选填）**：在 **设置 → 共享与访问** 提供自定义入口输入框（例如 `https://<custom-domain>`）；留空时沿用默认地址（T3 Connect 或本机地址）。用户可自由选用 Cloudflare 命名隧道、自有 VPS 反代（Nginx / Caddy + `frp` / SSH / WireGuard）、Tailscale Funnel 或 ngrok。
2. **一键连通检测**：向 `<自定义地址>/.well-known/oauth-authorization-server` 发起探测，校验 HTTPS 证书、反代透传头（`issuer` 是否与填写的 HTTPS 域名一致）与 `/mcp` 401 发现头，失败时给出明确排查提示。
3. **一键生成接入文案**：校验通过后直接展示可复制的 `<自定义地址>/mcp` 与 Muse 自定义连接器提示词。长期使用自有隧道时，可由用户按需配置为本机 `launchd` 守护服务。

若将来 Muse 官方开放稳定的会话 API，可只替换 `packages/muse-bridge` 内的网页适配器，保留全部 T3 会话、授权范围与防环机制。

## 8. 实测结论、实施计划与防上游冲突边界

### 8.1 阶段 0 实测结论（2026-12-12 ～ 2026-12-13）

- **0A · Muse 直接调用 T3（通过）**：
  - **自构建环境公网入口**：本地自构建版未启用官方 T3 Connect 时，用 Cloudflare 命名隧道（`https://<custom-domain> → http://127.0.0.1:<port>`）暴露 `/mcp`，T3 借助 [requestUrl.ts](../../apps/server/src/requestUrl.ts) 自动识别 `X-Forwarded-Proto: https`，局域网“网络访问”保持关闭。
  - **OAuth 零代码兼容**：Muse 自定义连接器直接完成 `/.well-known` 发现、`/oauth/mcp/register` 动态注册（回调 `https://agent.meta.ai/api/hatch/oauth/callback`）、PKCE 授权码与 `/connect-agent` 审批页签发；不返回 `refresh_token` 未阻塞凭证保存。
  - **实际调度效果**：Muse 成功列出本机全部项目，并自主发起只读会话、等待用户完成 T3 聊天区内的权限审批后取回完整分析结论；Muse 侧无额外确认弹窗。
- **0B · T3 内置浏览器直连 Muse 旁聊（通过）**：
  - **登录与持久化**：真实账号可在 T3 右侧内置浏览器内全程完成 `https://muse.ai/` 登录并新建旁聊，不强制跳转外部浏览器。
  - **永久旁聊地址与恢复**：旁聊发出首条消息后自动生成永久 UUID 地址 `https://muse.ai/thread/<thread-id>`；切回主聊再直接导航回该 URL，1 秒内完整恢复全部历史消息与 `data-message-id`。
  - **已锁定的 DOM 契约**：输入框为原生 `textarea[aria-label="Message"]`，发送按钮为 `button[aria-label="Send"]`；消息节点为 `[data-message-item="true"]`，含 `data-message-role`、`data-message-id` 及携带 `thread_id` / `is_primary_thread` 的 `data-hatch-link-entry-point`；生成状态为消息内 `[aria-busy]`（`"true"` / `"false"`）。
  - **两轮上下文与工程约束**：第 1 轮发送暗号，第 2 轮追问准确召回同一暗号。确认两项关键实现约束：`preview_evaluate` 单次有 15 秒上限，必须采用短间隔同步轮询；`button[aria-label="Copy response"]` 位于用户消息节点内，不能用于判断助手回复完成。
  - **ACP 正文来源**：[adapter.ts](../../packages/provider-acp/src/server/adapter.ts) 已向本地 ACP 进程注入 `T3CODE_THREAD_ID` 与会话内 MCP，Bridge 可直接调用 `t3_thread_read` 获取纯净原始用户正文。

### 8.2 分阶段实施计划

| 阶段                              | 需要做的工作                                                                                                                         | 上游冲突风险                                                                      | 状态与验收标准                                                                                        |
| --------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------ | --------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------- |
| 0A · Muse 直接调用 T3（零代码）   | 通过公网 HTTPS 入口将本机 `/mcp` 接入 Muse 自定义连接器                                                                              | 零冲突（0 文件改动）                                                              | **已通过**（零代码直连成功）                                                                          |
| 0B · T3 调用 Muse（关键假设）     | 在 T3 内置浏览器验证登录、旁聊 URL、DOM 契约、两轮上下文与切页恢复                                                                   | 零冲突（0 文件改动）                                                              | **已通过**（已锁定永久 URL、DOM 契约与 `t3_thread_read` 方案）                                        |
| 1 · `packages/muse-bridge` 核心包 | 独立开发零依赖本地 ACP 包，实现多实例绑定、草稿保护、短轮询收发、暂停、取消与解绑；附轻量 Skill 引导工作会话自然语言咨询 Muse        | **零冲突**（纯新增目录，不改上游源码、`pnpm-workspace.yaml` 与 `pnpm-lock.yaml`） | 通过“本地 ACP 命令”注册多账号实例后，M 可持续对话，W 可用自然语言咨询 M，登录过期与用户接管有明确状态 |
| 2 · 项目白名单与自定义公网入口    | 以单文件薄拦截实现第 7.1 节“指定项目白名单 + 全量入口”；以独立设置子组件实现第 7.2 节“自定义公网 HTTPS 入口 + 一键检测”              | 低～中（独立新文件 + 上游文件 1～3 行薄挂载）                                     | 非白名单项目被拦截，全量模式照常可用；任意自定义反代或隧道可通过检测并生成 Muse 接入文案              |
| 3 · 单应用开箱打包与轻量 UI       | 随桌面端打包 `muse-bridge`；在“添加提供方”挂载独立 `Muse` 预设卡片（底层仍创建 `acp` 实例）；在 Muse 会话输入框挂载 1 行轻量状态图标 | 低（独立组件 + 1～3 行薄挂载，不新增 Driver 枚举）                                | 未安装 MuseDesk 的机器只装 T3 即可一键添加多账号 Muse 并完成双向自然语言协作                          |

### 8.3 防上游同步冲突的三条解耦铁律

本项目需要长期与 `pingdotgg/t3code` 上游保持同步（`sync-upstream`），整个方案严格遵守以下三条护栏：

1. **绝不在 `packages/contracts` 新增 `muse` Driver 枚举**：Muse 底层永远作为标准本地 ACP 命令（复用已有 `acp` driver）运行。阶段 3 的“添加提供方 → Muse 卡片”只是一个预设快捷入口，点击后自动填充本地 ACP 命令、图标与默认名称并调用原有创建接口，避免改动全仓数十处 `switch (driver)`。
2. **阶段 1 做到零依赖、零改动上游文件**：[pnpm-workspace.yaml](../../pnpm-workspace.yaml) 已匹配 `packages/*`。`packages/muse-bridge` 只使用 Node 原生模块（`fetch`、`readline`、`fs`、`path`），不引入第三方 npm 包，确保 `pnpm-workspace.yaml`、`pnpm-lock.yaml` 与上游全部源码在阶段 1 均为 0 行改动。
3. **阶段 2 / 3 严格采用“独立新文件 + 1～3 行薄挂载”**：
   - 项目白名单逻辑集中在独立服务文件（如 `apps/server/src/mcp/McpClientProjectScope.ts`），仅在请求入口/中间件薄拦截，不散落写进十几个 tool handler；
   - 设置页自定义公网入口、添加提供方预设卡片、Muse 会话轻量状态图标全部独立成单个新组件文件，在 `ConnectionsSettings.tsx`、`AddProviderInstanceDialog.tsx`、`ComposerBannerStack.tsx` 或 `ComposerControlsBar.tsx` 仅加 1～3 行引用与渲染；
   - 不修改 `MessagesTimeline` 与消息气泡操作栏（已砍掉“交给 T3”按钮）；翻译 JSON 若在同步上游时冲突，统一基于上游重跑 `vp run i18n:generate` 解决。

### 8.4 决策清单

- [x] **反向主路径与自定义入口**　已实测通过并确认采用“Muse 自定义连接器 → 用户自定义公网 HTTPS 入口 → T3 对外 `/mcp`”，不绑定特定隧道商；阶段 2 在设置页提供自定义地址填写、一键连通检测与接入文案生成。
- [x] **双向交互极简收敛**　砍掉消息区“交给 T3”按钮与自定义手动转交弹窗；双向协作全部走自然语言，仅在 Muse 会话输入框按需挂载 1 个轻量状态图标。
- [x] **授权粒度**　已确认同时支持“指定项目白名单”和“全量环境入口”，阶段 2 以薄拦截方式落地项目选择器。
- [x] **正向入口与多账号交互**　已实测通过“T3 内置浏览器 + 永久旁聊 URL + 本地 ACP Bridge”，锁定 DOM 契约、`t3_thread_read` 正文来源与短轮询方案；确认采用**方案 A（多提供方实例 + 短角标 + 独立浏览器配置）**，与现有多账号 Codex 交互一致。
- [x] **防上游冲突边界**　确认遵守三条解耦铁律（不新增 `ProviderDriverKind`、阶段 1 零依赖零侵入、阶段 2/3 单文件薄挂载）。
- [ ] **阶段 1 启动确认**　待你确认后开始开发 `packages/muse-bridge`（零改动上游代码）。
