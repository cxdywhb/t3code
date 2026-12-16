import { useAuth, useUser } from "@clerk/react";
import { useAtomValue } from "@effect/atom-react";
import { Link } from "@tanstack/react-router";
import { createEnvironmentRpcCommand } from "@t3tools/client-runtime/state/runtime";
import { WS_METHODS, type EnvironmentId, type FeishuBaseConnectionState } from "@t3tools/contracts";
import { T, useGT } from "gt-react";
import { DatabaseIcon, ExternalLinkIcon } from "lucide-react";
import { useEffect, useState } from "react";

import { hasCloudPublicConfig } from "~/cloud/publicConfig";
import { useCloudLinkController } from "~/cloud/useCloudLinkController";
import { useT3ConnectTurnOn } from "~/cloud/useT3ConnectTurnOn";
import { connectionAtomRuntime } from "~/connection/runtime";
import { isElectron } from "~/env";
import { useStableCallback } from "~/hooks/useStableCallback";
import { useEnvironment, usePrimaryEnvironmentId } from "~/state/environments";
import { useEnvironmentQueryRefresh } from "~/state/query";
import { primaryServerSettingsAtom, serverEnvironment } from "~/state/server";
import { useAtomCommand } from "~/state/use-atom-command";
import { WorkspacePageHeader, WorkspacePageTitle } from "../WorkspacePageHeader";
import { useT3ConnectAuthPrompt } from "../clerk/useT3ConnectAuthPrompt";
import { useClerkLoadFailed } from "../clerk/clerkLoadFailure";
import { ScheduledTasksSettings } from "../settings/ScheduledTasksSettings";
import { SettingsScopeProvider } from "../settings/SettingsScopeContext";
import { Button } from "../ui/button";
import { Empty, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle } from "../ui/empty";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";
import { SidebarInset } from "../ui/sidebar";

const updateConnection = createEnvironmentRpcCommand(connectionAtomRuntime, {
  label: "feishu-base:connection",
  tag: WS_METHODS.feishuBaseConnection,
});
type Action = "status" | "connect" | "authorize_t3_connect";

// 桌面端复用访问设置的登录会话和环境绑定流程。
function DesktopConnectControls({
  environmentId,
  stable,
  onLinkChanged,
}: {
  readonly environmentId: EnvironmentId;
  readonly stable: boolean;
  readonly onLinkChanged: () => void;
}) {
  const { isLoaded, isSignedIn } = useAuth();
  const { user } = useUser();
  const { openAuthPrompt } = useT3ConnectAuthPrompt();
  const loadFailed = useClerkLoadFailed();
  const controller = useCloudLinkController(environmentId);
  const turnOn = useT3ConnectTurnOn(environmentId);
  const [connecting, setConnecting] = useState(false);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- The shared Connect onboarding can link the host while this page stays mounted.
  useEffect(() => {
    if (controller.managedTunnelActive && !stable) onLinkChanged();
  }, [controller.managedTunnelActive, stable, onLinkChanged]);

  // 与访问设置使用同一连接命令，错误保留在当前页，账号会话可直接重用。
  const connect = async () => {
    setConnecting(true);
    const linked = await controller
      .reconcileCloudState({ managedTunnel: true, publish: controller.publishAgentActivity })
      .finally(() => setConnecting(false));
    if (linked) onLinkChanged();
  };

  const account = user?.primaryEmailAddress?.emailAddress ?? user?.fullName ?? user?.username;
  return (
    <div className="flex flex-wrap items-center gap-2">
      {isSignedIn && account ? (
        <span className="text-xs text-muted-foreground">{account}</span>
      ) : null}
      {controller.operationError ? (
        <span className="text-sm text-destructive" role="alert">
          {controller.operationError}
        </span>
      ) : null}
      {!isSignedIn ? (
        <Button size="sm" disabled={!isLoaded && !loadFailed} onClick={openAuthPrompt}>
          <T>Sign in to T3 Connect</T>
        </Button>
      ) : stable || turnOn.kind === "on-host" ? (
        <Button
          size="sm"
          variant="outline"
          render={<Link to="/settings/access" search={{ machine: environmentId }} />}
        >
          <T>Manage access</T>
        </Button>
      ) : (
        <Button
          size="sm"
          disabled={connecting || controller.linkState.isPending || !controller.linkState.target}
          onClick={() => void connect()}
        >
          {controller.operationError ? <T>Retry connection</T> : <T>Enable T3 Connect</T>}
        </Button>
      )}
    </div>
  );
}

export function FeishuBasePage() {
  const gt = useGT();
  const environmentId = usePrimaryEnvironmentId();
  const environment = useEnvironment(environmentId);
  const settings = useAtomValue(primaryServerSettingsAtom);
  const connectors = Object.entries(settings?.mcpServers ?? {})
    .filter(([, config]) => config.enabled && config.transport.type === "stdio")
    .map(([name]) => name)
    .toSorted();
  const selectedConnector = settings?.feishuBaseMcpServer ?? null;
  const saveSettings = useAtomCommand(serverEnvironment.updateSettings, { reportFailure: false });
  const [savingConnector, setSavingConnector] = useState(false);
  const canConnect = useAtomValue(updateConnection.permissionAtom(environmentId));
  const refreshTasks = useEnvironmentQueryRefresh(
    environmentId === null
      ? null
      : serverEnvironment.scheduledTasksLive({ environmentId, input: {} }),
  ).refresh;
  const run = useAtomCommand(updateConnection, { reportFailure: false });
  const [state, setState] = useState<FeishuBaseConnectionState | null>(null);
  const [busy, setBusy] = useState<Action | null>(null);
  const [failed, setFailed] = useState(false);
  const connected =
    environmentId !== null && canConnect && environment?.connection.phase === "connected";
  const title = gt`Feishu Base issue analysis`;

  const update = useStableCallback(async (action: Action, signal?: AbortSignal) => {
    if (!connected || environmentId === null) return;
    setBusy(action);
    setFailed(false);
    const result = await run({ environmentId, input: { action } }, signal ? { signal } : undefined);
    if (signal?.aborted) return;
    if (result._tag === "Failure") {
      setFailed(true);
      setBusy(null);
      return;
    }
    setState(result.value);
    // 从共享设置返回时，现有订阅可能仍缓存启用或关闭 T3 Connect 之前的地址。
    if (action === "status" && result.value.status === "ready") refreshTasks();
    setBusy(null);
  });

  const selectConnector = async (name: string | null) => {
    if (!connected || environmentId === null || name === null) return;
    setSavingConnector(true);
    setFailed(false);
    const result = await saveSettings({
      environmentId,
      input: { patch: { feishuBaseMcpServer: name } },
    });
    if (result._tag === "Failure") {
      setFailed(true);
    } else {
      await update("status");
    }
    setSavingConnector(false);
  };

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Read the host's Feishu connection state when the workbench connects.
  useEffect(() => {
    if (!connected || environmentId === null) return;
    const controller = new AbortController();
    void update("status", controller.signal);
    return () => controller.abort();
  }, [connected, environmentId, update]);

  const connectAuthorization = state?.connectAuthorization;
  const connectInProgress =
    connectAuthorization?.status === "starting" ||
    connectAuthorization?.status === "awaiting_approval" ||
    connectAuthorization?.status === "linking";
  const awaitingAuthorization =
    connectInProgress ||
    state?.status === "authorizing" ||
    (state?.status === "needs_consent" && state.authorizationUrl !== null);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Authorization is completed by the host, outside this page.
  useEffect(() => {
    if (!connected || !awaitingAuthorization || busy !== null || savingConnector) return;
    const timer = setTimeout(() => void update("status"), 2000);
    return () => clearTimeout(timer);
  }, [connected, awaitingAuthorization, busy, savingConnector, update]);

  const desktopConnect = isElectron && hasCloudPublicConfig();
  const refreshAfterLink = useStableCallback(() => void update("status"));

  const ready = connected && state?.status === "ready";
  const showTasks = ready && environmentId !== null;
  const stable = state?.ingress === "managed";
  const publicBlocked = state?.ingress === "paused";
  return (
    <SidebarInset className="h-dvh min-h-0 overflow-hidden">
      <WorkspacePageHeader data-chat-header electron={isElectron}>
        <WorkspacePageTitle ariaLabel={title}>{title}</WorkspacePageTitle>
      </WorkspacePageHeader>
      <div className="min-h-0 flex-1 overflow-y-auto scrollbar-gutter-both">
        <div className="mx-auto max-w-4xl px-4 py-5 sm:px-6">
          {connected && environmentId !== null && connectors.length > 0 && (
            <div className="mb-4 flex flex-wrap items-center gap-2">
              <Select
                value={connectors.includes(selectedConnector ?? "") ? selectedConnector : null}
                disabled={savingConnector || busy !== null}
                onValueChange={(value) => void selectConnector(value)}
              >
                <SelectTrigger aria-label={gt`Feishu MCP connector`}>
                  <SelectValue placeholder={gt`Select a Feishu MCP connector`} />
                </SelectTrigger>
                <SelectPopup>
                  {connectors.map((name) => (
                    <SelectItem key={name} value={name}>
                      {name}
                    </SelectItem>
                  ))}
                </SelectPopup>
              </Select>
            </div>
          )}
          {showTasks ? (
            <section className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-border px-4 py-3">
              <div className="space-y-1">
                <p className="text-sm font-medium">
                  <T>Feishu app connected</T>
                </p>
                {publicBlocked ? (
                  <p className="text-sm text-destructive" role="alert">
                    <T>The environment policy blocks public webhooks.</T>
                  </p>
                ) : stable ? (
                  <p className="text-xs text-muted-foreground" role="status">
                    <T>T3 Connect linked. Copy the task’s fixed webhook URL to Feishu.</T>
                  </p>
                ) : desktopConnect ? null : connectAuthorization?.status === "awaiting_approval" ? (
                  <p className="text-sm" role="status">
                    <T>Waiting for T3 Connect approval.</T> <T>Verification code</T>{" "}
                    <code className="font-medium">{connectAuthorization.code}</code>
                  </p>
                ) : connectAuthorization?.status === "linking" ? (
                  <p className="text-sm" role="status">
                    <T>Authorization approved. Connecting this environment.</T>
                  </p>
                ) : busy === "authorize_t3_connect" ||
                  connectAuthorization?.status === "starting" ? (
                  <p className="text-sm" role="status">
                    <T>Preparing T3 Connect authorization…</T>
                  </p>
                ) : connectAuthorization?.status === "failed" || failed ? (
                  <p className="text-sm text-destructive" role="alert">
                    <T>T3 Connect setup couldn’t finish. Try signing in again.</T>
                  </p>
                ) : connectAuthorization?.status === "unavailable" ? (
                  <p className="text-sm text-destructive" role="alert">
                    <T>T3 Connect is unavailable in this build.</T>
                  </p>
                ) : null}
              </div>
              {desktopConnect && !publicBlocked ? (
                <DesktopConnectControls
                  environmentId={environmentId}
                  stable={stable}
                  onLinkChanged={refreshAfterLink}
                />
              ) : stable ? (
                <Button
                  size="sm"
                  variant="outline"
                  render={<Link to="/settings/access" search={{ machine: environmentId }} />}
                >
                  <T>Manage access</T>
                </Button>
              ) : !publicBlocked && connectAuthorization?.status === "awaiting_approval" ? (
                <Button
                  size="sm"
                  render={<a href={connectAuthorization.url} target="_blank" rel="noreferrer" />}
                >
                  <T>Open authorization page</T>
                  <ExternalLinkIcon className="size-3.5" />
                </Button>
              ) : !publicBlocked &&
                connectAuthorization?.status !== "unavailable" &&
                !connectInProgress ? (
                <Button
                  size="sm"
                  disabled={busy !== null}
                  onClick={() => void update("authorize_t3_connect")}
                >
                  <T>Sign in to T3 Connect</T>
                </Button>
              ) : null}
            </section>
          ) : (
            <Empty>
              <EmptyHeader>
                <EmptyMedia variant="icon">
                  <DatabaseIcon />
                </EmptyMedia>
                <EmptyTitle>
                  <T>Connect a Feishu app</T>
                </EmptyTitle>
                <EmptyDescription>
                  {!connected ? (
                    <T>Select a connected environment with permission to manage its settings.</T>
                  ) : failed || state?.status === "unavailable" ? (
                    <T>Could not check the Feishu app connection.</T>
                  ) : state === null ? (
                    <T>Checking the Feishu app connection…</T>
                  ) : state.status === "missing" ? (
                    <T>
                      Add a compatible stdio MCP server in the environment, then select it here.
                    </T>
                  ) : awaitingAuthorization ? (
                    <T>Approve access in Feishu to continue.</T>
                  ) : (
                    <T>
                      Authorize a Feishu app to read Feishu Base records for your analysis tasks.
                    </T>
                  )}
                </EmptyDescription>
              </EmptyHeader>
              <div className="flex flex-wrap justify-center gap-2">
                {connected && environmentId !== null && (
                  <Button
                    variant="outline"
                    render={<Link to="/settings/tools" search={{ machine: environmentId }} />}
                  >
                    <T>Open MCP settings</T>
                  </Button>
                )}
                {state?.authorizationUrl ? (
                  <Button
                    render={<a href={state.authorizationUrl} target="_blank" rel="noreferrer" />}
                  >
                    <ExternalLinkIcon /> <T>Open Feishu authorization</T>
                  </Button>
                ) : null}
                {state?.status === "disconnected" || state?.status === "needs_consent" ? (
                  <Button
                    disabled={!connected || busy !== null || savingConnector}
                    onClick={() => void update("connect")}
                  >
                    <T>Authorize Feishu app</T>
                  </Button>
                ) : null}
                <Button
                  variant="outline"
                  disabled={!connected || busy !== null || savingConnector}
                  onClick={() => void update("status")}
                >
                  <T>Check connection</T>
                </Button>
              </div>
            </Empty>
          )}
        </div>
        {showTasks ? (
          <SettingsScopeProvider search={{ machine: environmentId }} onChange={() => {}}>
            <ScheduledTasksSettings environmentId={environmentId} feishuOnly />
          </SettingsScopeProvider>
        ) : null}
      </div>
    </SidebarInset>
  );
}
