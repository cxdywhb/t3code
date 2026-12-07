import { useAuth } from "@clerk/react";
import { useAtomValue } from "@effect/atom-react";
import { Link } from "@tanstack/react-router";
import { createEnvironmentRpcCommand } from "@t3tools/client-runtime/state/runtime";
import { WS_METHODS, type EnvironmentId, type FeishuBaseConnectionState } from "@t3tools/contracts";
import { T, useGT } from "gt-react";
import { DatabaseIcon, ExternalLinkIcon } from "lucide-react";
import { useEffect, useState } from "react";

import { hasCloudPublicConfig } from "~/cloud/publicConfig";
import { connectionAtomRuntime } from "~/connection/runtime";
import { isElectron } from "~/env";
import { useStableCallback } from "~/hooks/useStableCallback";
import { useEnvironment, usePrimaryEnvironmentId } from "~/state/environments";
import { useEnvironmentQueryRefresh } from "~/state/query";
import { serverEnvironment } from "~/state/server";
import { useAtomCommand } from "~/state/use-atom-command";
import { WorkspacePageHeader, WorkspacePageTitle } from "../WorkspacePageHeader";
import { useClerkLoadFailed } from "../clerk/clerkLoadFailure";
import { useT3ConnectAuthPrompt } from "../clerk/useT3ConnectAuthPrompt";
import { ScheduledTasksSettings } from "../settings/ScheduledTasksSettings";
import { SettingsScopeProvider } from "../settings/SettingsScopeContext";
import { Button } from "../ui/button";
import { Empty, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle } from "../ui/empty";
import { SidebarInset } from "../ui/sidebar";
import { Spinner } from "../ui/spinner";

const updateConnection = createEnvironmentRpcCommand(connectionAtomRuntime, {
  label: "feishu-base:connection",
  tag: WS_METHODS.feishuBaseConnection,
});
type Action = "status" | "connect" | "publish" | "stop";

// 仅在应用提供 Clerk 登录能力时挂载，沿用现有的授权和设置入口。
function T3ConnectAction({
  environmentId,
  stable,
}: {
  readonly environmentId: EnvironmentId;
  readonly stable: boolean;
}) {
  const gt = useGT();
  const { isLoaded, isSignedIn } = useAuth();
  const loadFailed = useClerkLoadFailed();
  const { openAuthPrompt } = useT3ConnectAuthPrompt();

  if (!stable && !isSignedIn) {
    return (
      <Button size="sm" disabled={!isLoaded && !loadFailed} onClick={openAuthPrompt}>
        {loadFailed ? <T>Retry T3 Connect</T> : <T>Sign in to T3 Connect</T>}
      </Button>
    );
  }

  return (
    <Button
      size="sm"
      variant={stable ? "outline" : "default"}
      render={<Link to="/settings/access" search={{ machine: environmentId }} />}
    >
      {stable ? gt`Manage access` : gt`Set up T3 Connect`}
    </Button>
  );
}

export function FeishuBasePage() {
  const gt = useGT();
  const environmentId = usePrimaryEnvironmentId();
  const environment = useEnvironment(environmentId);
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

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Read the host's MaiCo state when the workbench connects.
  useEffect(() => {
    if (!connected || environmentId === null) return;
    const controller = new AbortController();
    void update("status", controller.signal);
    return () => controller.abort();
  }, [connected, environmentId, update]);

  const awaitingAuthorization =
    state?.status === "authorizing" ||
    (state?.status === "needs_consent" && state.authorizationUrl !== null);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- The authorization callback is handled in the local MaiCo process.
  useEffect(() => {
    if (!connected || !awaitingAuthorization || busy !== null) return;
    const timer = setTimeout(() => void update("status"), 2000);
    return () => clearTimeout(timer);
  }, [connected, awaitingAuthorization, busy, update]);

  const ready = connected && state?.status === "ready";
  const showTasks = ready && environmentId !== null;
  const error = state?.error;
  const cloudConfigured = hasCloudPublicConfig();
  const stable = state?.ingress === "managed";
  const temporary = state?.ingress === "temporary";
  const publicBlocked = error === "FEISHU_TUNNEL_BLOCKED";
  const ingressError = publicBlocked ? (
    <T>The environment policy blocks public webhooks.</T>
  ) : error === "FEISHU_TUNNEL_RATE_LIMITED" ? (
    <T>Cloudflare rate-limited the public webhook connection (429). Try again later.</T>
  ) : error === "FEISHU_TUNNEL_UNAVAILABLE" || failed ? (
    <T>Could not start the public webhook connection.</T>
  ) : null;
  return (
    <SidebarInset className="h-dvh min-h-0 overflow-hidden">
      <WorkspacePageHeader data-chat-header electron={isElectron}>
        <WorkspacePageTitle ariaLabel={title}>{title}</WorkspacePageTitle>
      </WorkspacePageHeader>
      <div className="min-h-0 flex-1 overflow-y-auto scrollbar-gutter-both">
        <div className="mx-auto max-w-4xl px-4 py-5 sm:px-6">
          {showTasks ? (
            <section className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-border px-4 py-3">
              <div className="space-y-1">
                <p className="text-sm font-medium">
                  <T>MaiCo connected</T>
                </p>
                {ingressError && busy !== "publish" ? (
                  <p className="text-sm text-destructive" role="alert">
                    {ingressError}
                  </p>
                ) : (
                  <p className="text-xs text-muted-foreground" role="status">
                    {busy === "publish" ? (
                      <T>Starting the public webhook connection…</T>
                    ) : temporary ? (
                      <T>
                        Public webhook ready. This temporary address changes when the tunnel
                        restarts.
                      </T>
                    ) : stable ? (
                      <T>
                        Copy the task's webhook URL to Feishu once. T3 Connect keeps it across
                        restarts.
                      </T>
                    ) : cloudConfigured ? (
                      <T>Enable T3 Connect to get a permanent webhook URL for each task.</T>
                    ) : (
                      <T>A permanent webhook URL requires a build configured for T3 Connect.</T>
                    )}
                  </p>
                )}
              </div>
              <div className="flex flex-wrap gap-2">
                {cloudConfigured && !publicBlocked ? (
                  <T3ConnectAction environmentId={environmentId} stable={stable} />
                ) : null}
                {temporary ? (
                  <Button
                    size="sm"
                    variant="outline"
                    disabled={busy !== null}
                    onClick={() => void update("stop")}
                  >
                    <T>Stop public connection</T>
                  </Button>
                ) : !stable && !publicBlocked && !cloudConfigured ? (
                  <Button
                    size="sm"
                    variant="outline"
                    disabled={busy !== null}
                    aria-busy={busy === "publish"}
                    onClick={() => void update("publish")}
                  >
                    {busy === "publish" ? <Spinner aria-hidden /> : null}
                    <T>Start temporary connection</T>
                  </Button>
                ) : null}
              </div>
            </section>
          ) : (
            <Empty>
              <EmptyHeader>
                <EmptyMedia variant="icon">
                  <DatabaseIcon />
                </EmptyMedia>
                <EmptyTitle>
                  <T>Connect MaiCo</T>
                </EmptyTitle>
                <EmptyDescription>
                  {!connected ? (
                    <T>Select a connected environment with permission to manage its settings.</T>
                  ) : failed || state?.status === "unavailable" ? (
                    <T>Could not check the MaiCo connection.</T>
                  ) : state === null ? (
                    <T>Checking the MaiCo connection…</T>
                  ) : state.status === "missing" ? (
                    <T>Install the MaiCo Feishu connector on this environment, then check again.</T>
                  ) : awaitingAuthorization ? (
                    <T>Approve access in Feishu to continue.</T>
                  ) : (
                    <T>Authorize MaiCo to read Feishu Base records for your analysis tasks.</T>
                  )}
                </EmptyDescription>
              </EmptyHeader>
              <div className="flex flex-wrap justify-center gap-2">
                {state?.authorizationUrl ? (
                  <Button
                    render={<a href={state.authorizationUrl} target="_blank" rel="noreferrer" />}
                  >
                    <ExternalLinkIcon /> <T>Open Feishu authorization</T>
                  </Button>
                ) : null}
                {state?.status === "disconnected" || state?.status === "needs_consent" ? (
                  <Button
                    disabled={!connected || busy !== null}
                    onClick={() => void update("connect")}
                  >
                    <T>Authorize MaiCo</T>
                  </Button>
                ) : null}
                <Button
                  variant="outline"
                  disabled={!connected || busy !== null}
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
            <ScheduledTasksSettings
              environmentId={environmentId}
              feishuOnly
              publicOrigin={state.publicOrigin}
            />
          </SettingsScopeProvider>
        ) : null}
      </div>
    </SidebarInset>
  );
}
