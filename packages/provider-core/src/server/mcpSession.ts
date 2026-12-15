import type {
  EnvironmentId,
  ProjectId,
  ProviderInstanceId,
  ResolvedMcpServer,
  ThreadId,
  ServerProviderSkill,
} from "@t3tools/contracts";
import type * as Effect from "effect/Effect";
import { selfInvocationArgs, type SelfInvocation } from "@t3tools/shared/nodeRuntime";

/**
 * Sent by MCP clients that cannot defer tools themselves. `"deferred"` lists a core set plus
 * `tool_search` (for clients that reload on `notifications/tools/list_changed`); `"deferred-proxy"`
 * keeps a fixed core set plus `tool_search` (with schemas) and `tool_call` (for clients that
 * freeze their toolbox per turn).
 */
export const MCP_TOOL_EXPOSURE_HEADER = "t3-tool-exposure";
/** Sent on Codex's direct-only MCP registration so `tools/list` returns only its direct pair. */
export const MCP_DIRECT_TOOLS_HEADER = "t3-direct-tools";
export const CODEX_DIRECT_ONLY_T3_TOOLS = ["t3_thread_wait", "delegate_task"] as const;
export const CODEX_DIRECT_ONLY_T3_TOOL_SET: ReadonlySet<string> = new Set(
  CODEX_DIRECT_ONLY_T3_TOOLS,
);

export type McpToolExposureMode = "deferred" | "deferred-proxy";

export function parseMcpToolExposureMode(
  value: string | undefined,
): McpToolExposureMode | undefined {
  const trimmed = value?.trim();
  return trimmed === "deferred" || trimmed === "deferred-proxy" ? trimmed : undefined;
}

export type SharedMcpServer =
  | {
      readonly type: "stdio";
      readonly command: string;
      readonly args: ReadonlyArray<string>;
      readonly env: Readonly<Record<string, string>>;
      readonly cwd?: string;
    }
  | {
      readonly type: "http";
      readonly url: string;
      readonly headers: Readonly<Record<string, string>>;
    };

export interface SharedAgentResources {
  readonly skills: ReadonlyArray<ServerProviderSkill>;
  readonly mcpServers: Readonly<Record<string, SharedMcpServer>>;
  readonly warnings: ReadonlyArray<string>;
}

export function sharedMcpStdio(
  server: SharedMcpServer,
  self: SelfInvocation,
): Extract<SharedMcpServer, { type: "stdio" }> {
  if (server.type === "stdio" && server.cwd === undefined) return server;
  return {
    type: "stdio" as const,
    command: self.command,
    args: selfInvocationArgs(self, [
      server.type === "http" ? "acp-mcp-bridge" : "shared-mcp-launch",
    ]),
    env:
      server.type === "http"
        ? {
            ELECTRON_RUN_AS_NODE: "1",
            T3_ACP_MCP_ENDPOINT: server.url,
            T3_ACP_MCP_AUTHORIZATION: "",
            T3_ACP_MCP_HEADERS: JSON.stringify(server.headers),
          }
        : {
            ...server.env,
            ELECTRON_RUN_AS_NODE: "1",
            T3_SHARED_MCP_LAUNCH: JSON.stringify({
              command: server.command,
              args: server.args,
              cwd: server.cwd,
            }),
          },
  };
}

export function sharedSkillsContext(
  resources: SharedAgentResources | undefined,
): string | undefined {
  if (!resources || (resources.skills.length === 0 && resources.warnings.length === 0))
    return undefined;
  return [
    "## Shared skills",
    "These enabled skills are shared from Codex on this environment. When relevant, read the listed SKILL.md and follow its instructions. Resolve relative resources from that skill directory. Prefer an agent's native skill when the same name exists. Shared MCP servers use the shared_codex_ prefix. Host-specific tools or authorization may still require setup; do not assume they are available.",
    ...resources.skills.map((skill) =>
      JSON.stringify({ name: skill.name, description: skill.description, path: skill.path }),
    ),
    ...resources.warnings,
  ].join("\n");
}

/**
 * The user's tools for one thread, resolved from settings and the thread's overrides when the
 * session is prepared. Adapters add the servers next to `t3-code` and hide
 * the skills where their provider can.
 */
export interface McpProviderSessionTools {
  /** Enabled servers with secrets materialized, sorted by name. */
  readonly servers: ReadonlyArray<ResolvedMcpServer>;
  /** Skill names hidden from the agent, sorted. */
  readonly disabledSkills: ReadonlyArray<string>;
  /** Servers of the agent's own config the session skips, sorted; absent means none. */
  readonly disabledAgentMcpServers?: ReadonlyArray<string>;
  /**
   * Changes whenever `servers` or `disabledSkills` do, without exposing a
   * secret. Adapters compare it to decide when a live process is stale.
   */
  readonly fingerprint: string;
}

export const EMPTY_MCP_PROVIDER_SESSION_TOOLS: McpProviderSessionTools = {
  servers: [],
  disabledSkills: [],
  fingerprint: "",
};

export interface McpProviderSessionConfig {
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
  readonly subagent?: boolean;
  readonly providerSessionId: string;
  readonly providerInstanceId: ProviderInstanceId;
  readonly endpoint: string;
  readonly authorizationHeader: string;
  /** Omit preview_* instructions when the user withholds agent browser access. */
  readonly browserToolsAvailable: boolean;
  readonly capabilities?: ReadonlySet<string>;
  readonly agentDeviceEnvironment?: Readonly<Record<string, string>>;
  readonly sharedResources?: SharedAgentResources;
  /** True while a delegated task this thread started will wake it with its result. */
  readonly hasPendingWake?: Effect.Effect<boolean>;
  /** The user's servers and skill switches; absent means none. */
  readonly tools?: McpProviderSessionTools;
  readonly mcpProject?:
    | { readonly id: ProjectId; readonly servers: ReadonlySet<string> }
    | undefined;
  /**
   * Labs MCP gateway: whether T3 must sign this routed server in again before it can serve it.
   * Only then should Settings offer sign-in for a failed startup.
   */
  readonly gatewaySignInRequired?: (server: string) => Effect.Effect<boolean>;
}

export function withAgentDeviceEnvironment(
  base: NodeJS.ProcessEnv,
  config: Pick<McpProviderSessionConfig, "agentDeviceEnvironment"> | undefined,
): NodeJS.ProcessEnv {
  const extra = config?.agentDeviceEnvironment;
  if (!extra) return base;
  const separator = extra.PATH_SEPARATOR ?? ":";
  const basePath = base.PATH ?? base.Path;
  const { PATH: shimDir, PATH_SEPARATOR: _separator, ...rest } = extra;
  return {
    ...base,
    ...rest,
    ...(shimDir ? { PATH: basePath ? `${shimDir}${separator}${basePath}` : shimDir } : {}),
  };
}
