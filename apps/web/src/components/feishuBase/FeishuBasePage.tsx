import { useAtomValue } from "@effect/atom-react";
import { Link } from "@tanstack/react-router";
import { createEnvironmentRpcCommand } from "@t3tools/client-runtime/state/runtime";
import {
  suggestMcpServerName,
  type EnvironmentId,
  type McpServerConfig,
  WS_METHODS,
  type FeishuBaseConnectionState,
} from "@t3tools/contracts";
import * as Redacted from "effect/Redacted";
import { T, useGT, useMessages } from "gt-react";
import {
  CheckCircle2Icon,
  CheckIcon,
  XIcon,
  CircleAlertIcon,
  ChevronDownIcon,
  CircleDashedIcon,
  RefreshCwIcon,
} from "lucide-react";
import { type ReactNode, useEffect, useRef, useState } from "react";

import { connectionAtomRuntime } from "~/connection/runtime";
import { ensureLocalApi } from "../../localApi";
import { isElectron } from "~/env";
import { useStableCallback } from "~/hooks/useStableCallback";
import { useEnvironment, usePrimaryEnvironmentId } from "~/state/environments";
import { useEnvironmentQuery, useEnvironmentQueryRefresh } from "~/state/query";
import {
  primaryServerProvidersAtom,
  primaryServerSettingsAtom,
  serverEnvironment,
} from "~/state/server";
import { useAtomCommand } from "~/state/use-atom-command";
import { WorkspacePageHeader, WorkspacePageTitle } from "../WorkspacePageHeader";
import { FeishuTaskSetup, ScheduledTasksSettings } from "../settings/ScheduledTasksSettings";
import { SettingsScopeProvider } from "../settings/SettingsScopeContext";
import {
  Combobox,
  ComboboxEmpty,
  ComboboxInput,
  ComboboxItem,
  ComboboxList,
  ComboboxPopup,
} from "../ui/combobox";
import { Button } from "../ui/button";
import { Input } from "../ui/input";
import {
  Dialog,
  DialogPopup,
  DialogHeader,
  DialogTitle,
  DialogDescription,
  DialogPanel,
  DialogFooter,
} from "../ui/dialog";

import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";
import { ToggleGroup, Toggle } from "../ui/toggle-group";
import { useMcpServerDialog } from "../settings/McpServerDialog";
import { formatAgentSourcesCompact, isAgentMcpServerInT3 } from "../settings/toolsSettings.logic";
import { SidebarInset } from "../ui/sidebar";

const updateConnection = createEnvironmentRpcCommand(connectionAtomRuntime, {
  label: "feishu-base:connection",
  tag: WS_METHODS.feishuBaseConnection,
});
type Action = "status" | "connect" | "enable_funnel" | "disable_funnel";

// 状态文字与图标同时呈现，小窗口下操作按钮可以换行。
function CheckRow({
  title,
  status,
  detail,
  ok,
  children,
}: {
  title: string;
  status: string;
  detail: ReactNode;
  ok?: boolean | undefined;
  children?: ReactNode;
}) {
  const Icon = ok === undefined ? CircleDashedIcon : ok ? CheckCircle2Icon : CircleAlertIcon;
  return (
    <li className="flex flex-wrap items-center gap-x-4 gap-y-2 py-3">
      <div className="flex min-w-0 flex-1 items-start gap-2.5 basis-64">
        <Icon
          aria-hidden
          className={`mt-0.5 size-4 shrink-0 ${ok === undefined ? "text-muted-foreground" : ok ? "text-success" : "text-warning"}`}
        />
        <div className="min-w-0">
          <div className="flex flex-wrap items-baseline gap-x-3">
            <span className="text-sm font-medium">{title}</span>
            <span className="text-xs text-muted-foreground">{status}</span>
          </div>
          <div className="mt-1 text-xs leading-5 text-muted-foreground">{detail}</div>
        </div>
      </div>
      <div className="flex max-w-full flex-wrap items-center gap-2">{children}</div>
    </li>
  );
}

// 切到 MCP 时才读取智能体清单。导入会影响整个环境，保留设置页的确认流程。
function ConnectorPicker({
  environmentId,
  configs,
  selected,
  disabled,
  onSelect,
}: {
  environmentId: EnvironmentId;
  configs: Readonly<Record<string, McpServerConfig>>;
  selected: string | null;
  disabled: boolean;
  onSelect: (name: string) => void;
}) {
  const gt = useGT();
  const query = useEnvironmentQuery(
    serverEnvironment.agentMcpServers({ environmentId, input: {} }),
    useMessages(),
  );
  const names = new Set(Object.keys(configs));
  const candidates = (query.data?.servers ?? []).filter(
    (server) => !isAgentMcpServerInT3(server, configs),
  );
  const importer = useMcpServerDialog({
    environmentId,
    names,
    onAdded: (name, config) => {
      if (config.enabled && config.transport.type === "stdio") onSelect(name);
    },
  });
  return (
    <div className="min-w-48 flex-1">
      <Select
        value={selected ? "saved:" + selected : null}
        disabled={disabled || (!names.size && !candidates.length)}
        onValueChange={(value) => {
          if (!value) return;
          if (value.startsWith("saved:")) {
            onSelect(value.slice(6));
            return;
          }
          const server = candidates[Number(value.slice(6))];
          if (server?.transport?.type === "stdio")
            importer.importServer(server, suggestMcpServerName(server.name, names));
        }}
      >
        <SelectTrigger className="w-full" aria-label={gt`Custom MCP connector`}>
          <SelectValue placeholder={gt`Select MCP server`}>{selected}</SelectValue>
        </SelectTrigger>
        <SelectPopup>
          {Object.entries(configs).map(([name, config]) => (
            <SelectItem
              key={"saved:" + name}
              value={"saved:" + name}
              disabled={!config.enabled || config.transport.type !== "stdio"}
            >
              {name} · T3 Code{" "}
              {!config.enabled ? gt`Disabled` : config.transport.type !== "stdio" ? gt`· HTTP` : ""}
            </SelectItem>
          ))}
          {candidates.map((server, index) => (
            <SelectItem
              key={`${server.name}\\n${server.sources.map((source) => `${source.file}:${source.project ?? ""}`).join("\\n")}`}
              value={"agent:" + index}
              disabled={server.transport?.type !== "stdio"}
            >
              {server.name} · {formatAgentSourcesCompact(server.sources)} ·{" "}
              {server.transport?.type === "stdio"
                ? gt`Import`
                : server.transport?.type === "http"
                  ? "HTTP"
                  : "SSE"}
            </SelectItem>
          ))}
        </SelectPopup>
      </Select>
      {importer.dialog}
      {query.error ? (
        <button type="button" className="text-xs text-destructive" onClick={query.refresh}>
          <T>Couldn't read your agents' configs</T> · <T>Try again</T>
        </button>
      ) : !query.data ? (
        <span className="text-xs">
          <T>Reading your agents' configs…</T>
        </span>
      ) : null}
    </div>
  );
}

export function FeishuBasePage() {
  const gt = useGT();
  const environmentId = usePrimaryEnvironmentId();
  const environment = useEnvironment(environmentId);
  const settings = useAtomValue(primaryServerSettingsAtom);
  const providers = useAtomValue(primaryServerProvidersAtom);
  const skills = [
    ...new Set(
      providers
        ?.filter((provider) => provider.enabled)
        .flatMap((provider) =>
          provider.skills
            .filter((skill) => skill.enabled && !skill.userInvocationOnly)
            .map((skill) => skill.name),
        ),
    ),
  ].sort();
  const [chosenSkills, setChosenSkills] = useState<string[]>([]);
  const selectedSkills = chosenSkills.filter((name) => skills.includes(name));
  const skillAnchor = useRef<HTMLDivElement>(null);
  const selectedConnector = settings?.feishuBaseMcpServer ?? null;
  const saveSettings = useAtomCommand(serverEnvironment.updateSettings, { reportFailure: false });
  const [savingConnector, setSavingConnector] = useState(false);
  const canManageFunnel = useAtomValue(
    updateConnection.permissionAtom(environmentId, { action: "enable_funnel" }),
  );
  const canConnect = useAtomValue(updateConnection.permissionAtom(environmentId));
  const refreshTasks = useEnvironmentQueryRefresh(
    environmentId === null
      ? null
      : serverEnvironment.scheduledTasksLive({ environmentId, input: {} }),
  ).refresh;
  const run = useAtomCommand(updateConnection, { reportFailure: false });
  const [state, setState] = useState<FeishuBaseConnectionState | null>(null);
  const [adding, setAdding] = useState(false);
  const requestId = useRef(0);
  const [busy, setBusy] = useState<Action | null>(null);
  const [expanded, setExpanded] = useState<boolean>();
  const [failed, setFailed] = useState(false);
  const connected =
    environmentId !== null && canConnect && environment?.connection.phase === "connected";
  const title = gt`Feishu Base webhooks`;

  const update = useStableCallback(async (action: Action, signal?: AbortSignal) => {
    if (!connected || environmentId === null) return;
    const id = ++requestId.current;
    setBusy(action);
    setFailed(false);
    const result = await run({ environmentId, input: { action } }, signal ? { signal } : undefined);
    if (signal?.aborted || requestId.current !== id) return;
    if (result._tag === "Failure") {
      setFailed(true);
      setState(null);
      setExpanded(true);
      setBusy(null);
      return;
    }
    setState(result.value);
    if (action === "connect" && result.value.status !== "ready") setExpanded(true);
    else if (result.value.status !== state?.status || result.value.funnel !== state?.funnel)
      setExpanded(undefined);
    // 公网状态变化后重新读取每个任务的地址。
    if (result.value.funnel !== state?.funnel || result.value.ingress !== state?.ingress)
      refreshTasks();
    setBusy(null);
    // 连接器自行打开登录页。CLI 的授权链接仅在用户主动连接时打开，轮询不重复弹窗。
    if (action === "connect" && result.value.source === "cli" && result.value.authorizationUrl) {
      await ensureLocalApi()
        .shell.openExternal(result.value.authorizationUrl)
        .catch(() => {
          // 浏览器拦截弹窗时仍可点击页面中的授权链接。
          setExpanded(true);
        });
    }
  });

  const saveAccess = async (patch: {
    feishuBaseMcpServer: string | null;
    feishuBaseCliProfile?: string | null;
  }) => {
    if (!connected || environmentId === null) return;
    setSavingConnector(true);
    setFailed(false);
    const result = await saveSettings({
      environmentId,
      input: { patch },
    });
    if (result._tag === "Failure") {
      setFailed(true);
      setExpanded(true);
    } else {
      await update("connect");
      setDraftSource(null);
    }
    setSavingConnector(false);
  };

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Read the host's Feishu connection state when the workbench connects.
  useEffect(() => {
    if (!connected || environmentId === null) return;
    const controller = new AbortController();
    void update("status", controller.signal);
    return () => {
      requestId.current++;
      controller.abort();
    };
  }, [connected, environmentId, update]);

  const awaitingAuthorization =
    state?.status === "authorizing" ||
    (state?.status === "needs_consent" && state.authorizationUrl !== null);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Authorization is completed by the host, outside this page.
  useEffect(() => {
    if (
      !connected ||
      (!awaitingAuthorization && state?.funnel !== "starting") ||
      busy !== null ||
      adding ||
      savingConnector
    )
      return;
    const timer = setTimeout(() => void update("status"), 2000);
    return () => clearTimeout(timer);
  }, [connected, awaitingAuthorization, state?.funnel, busy, adding, savingConnector, update]);

  const unbound =
    state?.source === "cli" &&
    !!state.cliProfile &&
    state.cliProfile !== settings?.feishuBaseCliProfile;
  const ready = connected && state?.status === "ready" && !unbound;
  const showTasks = connected && environmentId !== null;
  const stable = state?.funnel === "active";
  const publicBlocked = state?.ingress === "paused";
  const viaMcp = state?.source === "mcp" || (state?.source === undefined && !!selectedConnector);
  const installed = !!state?.cliVersion && state.cliVersion !== "failed";
  const complete = connected && stable && !publicBlocked && !failed;
  const disabled = busy !== null || adding || savingConnector || !connected;
  const open =
    expanded ??
    (!complete || (!ready && Boolean(selectedConnector || settings?.feishuBaseCliProfile)));
  const checking = failed ? gt`Check failed` : gt`Checking…`;
  const optional = gt`Optional`;
  const cliLabel = gt`Feishu CLI`;
  const profiles = state?.cliProfiles ?? [];
  const [showSetup, setShowSetup] = useState(false);
  const [setupError, setSetupError] = useState<string | null>(null);
  // 切换入口只浏览候选，明确选择后才替换已保存的授权来源。
  const [draftSource, setDraftSource] = useState<"cli" | "mcp" | null>(null);
  const showMcp = draftSource === null ? viaMcp : draftSource === "mcp";
  const switching = showMcp !== viaMcp;
  const incompatible = state?.error === "FEISHU_CONNECTOR_INCOMPATIBLE";

  // 应用密钥只用于本次提交，保存选择时只传配置名称。
  const addApp = async (form: HTMLFormElement) => {
    if (environmentId === null || adding || disabled) return;
    const data = new FormData(form);
    const appId = String(data.get("appId")).trim();
    const secret = String(data.get("secret")).trim();
    setAdding(true);
    setSetupError(null);
    const result = await run({
      environmentId,
      input: { action: "add_app", appId, secret: Redacted.make(secret) },
    });
    setAdding(false);
    if (
      result._tag === "Failure" ||
      result.value.error === "APP_ADD_FAILED" ||
      !result.value.cliVersion ||
      result.value.cliVersion === "failed" ||
      result.value.error === "SETTINGS_UNAVAILABLE"
    ) {
      setSetupError(gt`Could not add the app. Check the app ID and secret.`);
      return;
    }
    if (result.value.error === "APP_EXISTS") {
      setSetupError(gt`This app is already configured. Select it from the list.`);
      return;
    }
    form.reset();
    setShowSetup(false);
    await saveAccess({ feishuBaseMcpServer: null, feishuBaseCliProfile: appId });
  };
  const appStatus = !state
    ? checking
    : ready
      ? gt`Authorized`
      : unbound && state.status === "ready"
        ? gt`Not configured`
        : awaitingAuthorization
          ? gt`Waiting for approval`
          : state.error === "CLI_MISSING"
            ? `${cliLabel} · ${gt`Not installed`}`
            : state.status === "missing"
              ? gt`Not configured`
              : state.status === "unavailable"
                ? gt`Check failed`
                : gt`Sign in required`;
  const funnelStatus = publicBlocked
    ? gt`Blocked by policy`
    : !state
      ? checking
      : stable
        ? gt`Funnel active`
        : state.funnel === "missing"
          ? gt`Not installed`
          : state.funnel === "offline"
            ? gt`Sign in required`
            : state.funnelApprovalUrl
              ? gt`Waiting for approval`
              : state.funnel === "starting"
                ? gt`Starting…`
                : state.funnel === "failed"
                  ? gt`Check failed`
                  : gt`Funnel off`;

  return (
    <SidebarInset className="h-dvh min-h-0 overflow-hidden">
      <WorkspacePageHeader data-chat-header electron={isElectron}>
        <WorkspacePageTitle ariaLabel={title}>{title}</WorkspacePageTitle>
      </WorkspacePageHeader>
      <div className="min-h-0 flex-1 overflow-y-auto scrollbar-gutter-both">
        <div className="mx-auto max-w-4xl px-4 py-5 sm:px-6">
          <section className="rounded-xl border border-border bg-card px-4">
            <div className="flex flex-wrap items-center justify-between gap-2 py-3">
              <button
                type="button"
                className="flex items-center gap-2 text-sm font-medium"
                aria-expanded={open}
                onClick={() => setExpanded(!open)}
              >
                <ChevronDownIcon className={open ? "size-4" : "size-4 -rotate-90"} />
                <T>Environment checks</T>
                {complete && <CheckCircle2Icon className="size-4 text-success" />}
              </button>
              <Button
                size="sm"
                variant="outline"
                disabled={disabled}
                onClick={() => void update("status")}
              >
                <RefreshCwIcon className={busy === "status" ? "animate-spin" : ""} />
                <T>Check connection</T>
              </Button>
            </div>
            {!connected ? (
              <p className="pb-3 text-sm">
                <T>Select a connected environment with permission to manage its settings.</T>
              </p>
            ) : (
              open &&
              environmentId !== null && (
                <>
                  {failed && (
                    <p role="alert" className="text-sm text-destructive">
                      <T>Could not check the Feishu app connection.</T>
                    </p>
                  )}
                  <ul className="divide-y border-t">
                    {!showMcp && (
                      <CheckRow
                        title={cliLabel}
                        status={
                          !state
                            ? checking
                            : installed
                              ? (state.cliVersion ?? "")
                              : state.cliVersion === "failed"
                                ? gt`Check failed`
                                : gt`Not installed`
                        }
                        ok={!state ? undefined : installed}
                        detail={
                          installed ? (
                            <T>Using the official CLI</T>
                          ) : (
                            <T>Install the official CLI to connect without MCP.</T>
                          )
                        }
                      >
                        <Button
                          variant="outline"
                          size="sm"
                          render={
                            <a
                              href={
                                installed
                                  ? "https://github.com/larksuite/cli/releases/latest"
                                  : "https://github.com/larksuite/cli"
                              }
                              target="_blank"
                              rel="noreferrer"
                            />
                          }
                        >
                          {installed ? <T>Check for updates</T> : <T>Install CLI</T>}
                        </Button>
                      </CheckRow>
                    )}
                    <li className="space-y-2.5 py-3">
                      <div className="flex items-center gap-2.5">
                        {ready && !switching ? (
                          <CheckCircle2Icon className="size-4 text-success" />
                        ) : (
                          <CircleAlertIcon className="size-4 text-warning" />
                        )}
                        <span className="text-sm font-medium">
                          <T>Feishu app</T>
                        </span>
                        <span className="text-xs text-muted-foreground">
                          {switching ? gt`Not configured` : appStatus}
                        </span>
                        <Link
                          className="ml-auto text-xs text-muted-foreground hover:underline"
                          to="/settings/tools"
                          search={{ machine: environmentId }}
                        >
                          <T>Configure MCP servers</T>
                        </Link>
                      </div>
                      <ToggleGroup
                        className="ml-6"
                        disabled={disabled}
                        value={[showMcp ? "mcp" : "cli"]}
                        onValueChange={([value]) => {
                          if (value === "cli" || value === "mcp") setDraftSource(value);
                        }}
                      >
                        <Toggle value="cli">
                          <T>Local Feishu apps</T>
                        </Toggle>
                        <Toggle value="mcp">
                          <T>Custom MCP connector</T>
                        </Toggle>
                      </ToggleGroup>
                      <div className="ml-6 flex flex-wrap items-center gap-2">
                        {showMcp ? (
                          <ConnectorPicker
                            environmentId={environmentId}
                            configs={settings?.mcpServers ?? {}}
                            selected={selectedConnector}
                            disabled={disabled}
                            onSelect={(name) => void saveAccess({ feishuBaseMcpServer: name })}
                          />
                        ) : (
                          <div className="min-w-48 flex-1">
                            <Select
                              value={
                                viaMcp || unbound || state?.status === "disconnected"
                                  ? null
                                  : (state?.cliProfile ?? null)
                              }
                              disabled={disabled || !installed || !profiles.length}
                              onValueChange={(value) => {
                                if (!value) return;
                                if (!viaMcp && value === settings?.feishuBaseCliProfile) {
                                  void update("connect");
                                  return;
                                }
                                void saveAccess({
                                  feishuBaseMcpServer: null,
                                  feishuBaseCliProfile: value,
                                });
                              }}
                            >
                              <SelectTrigger className="w-full" aria-label={gt`Feishu app`}>
                                <SelectValue placeholder={cliLabel}>
                                  {viaMcp
                                    ? cliLabel
                                    : (state?.appName ?? state?.cliProfile ?? cliLabel)}
                                </SelectValue>
                              </SelectTrigger>
                              <SelectPopup>
                                {profiles.map((profile) => (
                                  <SelectItem key={profile.name} value={profile.name}>
                                    {profile.appName ?? profile.name}
                                    {profile.authorized === undefined ? null : (
                                      <>
                                        {" "}
                                        ·{" "}
                                        {profile.authorized ? gt`Authorized` : gt`Sign in required`}
                                      </>
                                    )}
                                  </SelectItem>
                                ))}
                              </SelectPopup>
                            </Select>
                          </div>
                        )}
                        {!showMcp && installed && (
                          <Button
                            size="sm"
                            variant="outline"
                            disabled={disabled}
                            onClick={() => {
                              setSetupError(null);
                              setShowSetup(true);
                            }}
                          >
                            <T>Add local Feishu app</T>
                          </Button>
                        )}
                        {switching ? null : state?.authorizationUrl ? (
                          <Button
                            size="sm"
                            render={
                              <a href={state.authorizationUrl} target="_blank" rel="noreferrer" />
                            }
                          >
                            <T>Open Feishu authorization</T>
                          </Button>
                        ) : (
                          !awaitingAuthorization &&
                          !incompatible &&
                          !(viaMcp && state?.status === "missing") &&
                          !ready &&
                          state?.error !== "PROFILE_MISSING" &&
                          state?.error !== "APP_NOT_CONFIGURED" &&
                          (installed || viaMcp) && (
                            <Button
                              size="sm"
                              disabled={disabled}
                              onClick={() => {
                                if (
                                  !viaMcp &&
                                  state?.cliProfile &&
                                  !settings?.feishuBaseCliProfile
                                ) {
                                  void saveAccess({
                                    feishuBaseMcpServer: null,
                                    feishuBaseCliProfile: state.cliProfile,
                                  });
                                } else void update("connect");
                              }}
                            >
                              {unbound && state?.status === "ready" ? (
                                <T>Use this app</T>
                              ) : viaMcp &&
                                state?.status === "unavailable" &&
                                state.error &&
                                state.error !== "FEISHU_CONNECTOR_UNAVAILABLE" ? (
                                <T>Retry</T>
                              ) : (viaMcp && state?.status === "unavailable") ||
                                (state?.status === "disconnected" &&
                                  (viaMcp || settings?.feishuBaseCliProfile)) ||
                                state?.status === "needs_consent" ? (
                                <T>Reauthorize</T>
                              ) : (
                                <T>Authorize Feishu app</T>
                              )}
                            </Button>
                          )
                        )}
                      </div>
                      <div className="ml-6 text-xs leading-5 text-muted-foreground">
                        {showMcp && (switching || state?.status === "missing") ? (
                          <T>
                            Choose an enabled local stdio server. Importing adds it to T3 Code after
                            confirmation.
                          </T>
                        ) : switching ? (
                          <T>Choose a local Feishu app to authorize it.</T>
                        ) : state?.error === "PROFILE_MISSING" ? (
                          <T>Saved app not found. Select another app.</T>
                        ) : state?.error === "LOGIN_FAILED" ? (
                          <T>Authorization failed or expired. Try again.</T>
                        ) : incompatible ? (
                          <T>
                            This MCP server lacks required Feishu tools. Choose another server or a
                            local Feishu app.
                          </T>
                        ) : viaMcp && state?.status === "unavailable" ? (
                          <T>
                            Check the MCP server command and working directory, then check the
                            connection again.
                          </T>
                        ) : state?.status === "unavailable" ? (
                          <T>Could not check the Feishu app connection.</T>
                        ) : awaitingAuthorization ? (
                          <T>Approve access in Feishu to continue.</T>
                        ) : viaMcp && state?.status === "disconnected" ? (
                          <T>Reauthorize this connector, then retry the task.</T>
                        ) : viaMcp ? (
                          <T>Using the selected MCP connector.</T>
                        ) : (
                          <T>Choose a local Feishu app to authorize it.</T>
                        )}
                      </div>
                      <Dialog
                        open={showSetup}
                        onOpenChange={(open) => {
                          if (!adding) setShowSetup(open);
                        }}
                      >
                        <DialogPopup className="max-w-md">
                          <DialogHeader>
                            <DialogTitle>
                              <T>Add local Feishu app</T>
                            </DialogTitle>
                            <DialogDescription>
                              <T>
                                Create or select an app in the Feishu developer console. Enter its
                                credentials below to save it on the task computer and start
                                authorization.
                              </T>
                            </DialogDescription>
                          </DialogHeader>
                          <form
                            onSubmit={(event) => {
                              event.preventDefault();
                              void addApp(event.currentTarget);
                            }}
                          >
                            <DialogPanel>
                              <label className="grid gap-1 text-sm">
                                <T>App ID</T>
                                <Input
                                  name="appId"
                                  required
                                  autoComplete="off"
                                  pattern="cli_[A-Za-z0-9]{1,100}"
                                  placeholder="cli_…"
                                />
                              </label>
                              <label className="grid gap-1 text-sm">
                                <T>App Secret</T>
                                <Input
                                  name="secret"
                                  type="password"
                                  required
                                  autoComplete="new-password"
                                  maxLength={1024}
                                />
                              </label>
                              <a
                                className="text-xs underline"
                                href="https://open.feishu.cn/app"
                                target="_blank"
                                rel="noreferrer"
                              >
                                <T>Open Feishu developer console</T>
                              </a>
                              {setupError && (
                                <p role="alert" className="text-sm text-destructive">
                                  {setupError}
                                </p>
                              )}
                            </DialogPanel>
                            <DialogFooter>
                              <Button
                                type="button"
                                variant="outline"
                                disabled={adding}
                                onClick={() => setShowSetup(false)}
                              >
                                <T>Cancel</T>
                              </Button>
                              <Button type="submit" disabled={adding || disabled}>
                                {adding ? gt`Saving…` : gt`Add and authorize`}
                              </Button>
                            </DialogFooter>
                          </form>
                        </DialogPopup>
                      </Dialog>
                    </li>
                    <CheckRow
                      title="Tailscale"
                      status={funnelStatus}
                      ok={!state ? undefined : stable && !publicBlocked}
                      detail={
                        publicBlocked ? (
                          <T>The environment policy blocks public webhooks.</T>
                        ) : state?.funnel === "failed" ? (
                          <T>
                            Funnel failed. Check Tailscale permissions and whether port 8443 is in
                            use.
                          </T>
                        ) : state?.funnel === "offline" ? (
                          <T>Open Tailscale on the task host and sign in.</T>
                        ) : stable ? (
                          <T>Tailscale Funnel is active. Copy each task’s public URL to Feishu.</T>
                        ) : (
                          <T>
                            Enable public access to Feishu webhooks only. Keep the task host online.
                          </T>
                        )
                      }
                    >
                      {canManageFunnel && state?.funnelApprovalUrl && (
                        <Button
                          size="sm"
                          render={
                            <a href={state.funnelApprovalUrl} target="_blank" rel="noreferrer" />
                          }
                        >
                          <T>Approve Funnel</T>
                        </Button>
                      )}
                      {stable || state?.funnel === "starting" ? (
                        <Button
                          size="sm"
                          variant="outline"
                          disabled={disabled || !canManageFunnel}
                          onClick={() => void update("disable_funnel")}
                        >
                          <T>Stop Funnel</T>
                        </Button>
                      ) : (
                        !publicBlocked &&
                        (state?.funnel === "missing" ? (
                          <Button
                            size="sm"
                            render={
                              <a
                                href="https://tailscale.com/download"
                                target="_blank"
                                rel="noreferrer"
                              />
                            }
                          >
                            <T>Install Tailscale</T>
                          </Button>
                        ) : state?.funnel === "offline" ? (
                          <Button
                            size="sm"
                            variant="outline"
                            render={
                              <a
                                href="https://tailscale.com/kb/1017/install"
                                target="_blank"
                                rel="noreferrer"
                              />
                            }
                          >
                            <T>Sign in</T>
                          </Button>
                        ) : (
                          <Button
                            size="sm"
                            disabled={disabled || !state || !canManageFunnel}
                            onClick={() => void update("enable_funnel")}
                          >
                            <T>Enable Tailscale Funnel</T>
                          </Button>
                        ))
                      )}
                    </CheckRow>
                    <CheckRow
                      title={gt`Custom skill`}
                      status={optional}
                      detail={
                        <T>
                          Choose one or more skills available to the task’s agent. Applies to new
                          tasks only.
                        </T>
                      }
                    >
                      <div className="grid w-80 max-w-full min-w-0 gap-2">
                        <Combobox
                          multiple
                          items={skills}
                          value={selectedSkills}
                          onValueChange={setChosenSkills}
                        >
                          <div ref={skillAnchor}>
                            <ComboboxInput
                              aria-label={gt`Custom skill`}
                              placeholder={gt`Search skills…`}
                            />
                          </div>
                          <ComboboxPopup
                            anchor={skillAnchor}
                            align="end"
                            className="w-(--anchor-width)"
                          >
                            <ComboboxEmpty>
                              <T>No matching skills</T>
                            </ComboboxEmpty>
                            <ComboboxList>
                              {(name: string) => (
                                <ComboboxItem key={name} value={name}>
                                  <span className="flex-1 wrap-anywhere">{name}</span>
                                  {selectedSkills.includes(name) && <CheckIcon aria-hidden />}
                                </ComboboxItem>
                              )}
                            </ComboboxList>
                          </ComboboxPopup>
                        </Combobox>
                        {selectedSkills.length > 0 && (
                          <div className="flex flex-wrap gap-1">
                            {selectedSkills.map((name) => (
                              <button
                                type="button"
                                key={name}
                                aria-label={gt`Remove ${{ name }}`}
                                className="inline-flex min-w-0 max-w-full items-center gap-1 rounded-md bg-muted px-2 py-1 text-xs hover:bg-accent"
                                onClick={() =>
                                  setChosenSkills(selectedSkills.filter((item) => item !== name))
                                }
                              >
                                <span className="wrap-anywhere">{name}</span>
                                <XIcon aria-hidden className="size-3 shrink-0" />
                              </button>
                            ))}
                          </div>
                        )}
                      </div>
                    </CheckRow>
                  </ul>
                  {!complete && (
                    <p className="border-t py-3 text-xs text-muted-foreground">
                      <T>Enable Funnel to receive webhooks.</T>
                    </p>
                  )}
                </>
              )
            )}
          </section>
        </div>
        {showTasks ? (
          <SettingsScopeProvider search={{ machine: environmentId }} onChange={() => {}}>
            <FeishuTaskSetup value={{ ready: complete, skills: selectedSkills }}>
              <ScheduledTasksSettings environmentId={environmentId} feishuOnly />
            </FeishuTaskSetup>
          </SettingsScopeProvider>
        ) : null}
      </div>
    </SidebarInset>
  );
}
