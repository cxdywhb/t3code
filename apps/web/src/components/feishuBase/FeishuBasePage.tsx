import { useAtomValue } from "@effect/atom-react";
import { createEnvironmentRpcCommand } from "@t3tools/client-runtime/state/runtime";
import { WS_METHODS, type FeishuBaseConnectionState } from "@t3tools/contracts";
import { T, useGT } from "gt-react";
import { DatabaseIcon, ExternalLinkIcon } from "lucide-react";
import { useEffect, useRef, useState } from "react";

import { connectionAtomRuntime } from "~/connection/runtime";
import { useStableCallback } from "~/hooks/useStableCallback";
import { useEnvironment, usePrimaryEnvironmentId } from "~/state/environments";
import { useAtomCommand } from "~/state/use-atom-command";
import { WorkspacePageHeader, WorkspacePageTitle } from "../WorkspacePageHeader";
import { ScheduledTasksSettings } from "../settings/ScheduledTasksSettings";
import { SettingsScopeProvider } from "../settings/SettingsScopeContext";
import { Button } from "../ui/button";
import { Empty, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle } from "../ui/empty";
import { SidebarInset } from "../ui/sidebar";
import { isElectron } from "~/env";

const updateConnection = createEnvironmentRpcCommand(connectionAtomRuntime, {
  label: "feishu-base:connection",
  tag: WS_METHODS.feishuBaseConnection,
});
type Action = "status" | "connect" | "publish" | "stop";

export function FeishuBasePage() {
  const gt = useGT();
  const environmentId = usePrimaryEnvironmentId();
  const environment = useEnvironment(environmentId);
  const canConnect = useAtomValue(updateConnection.permissionAtom(environmentId));
  const run = useAtomCommand(updateConnection, { reportFailure: false });
  const [state, setState] = useState<FeishuBaseConnectionState | null>(null);
  const [busy, setBusy] = useState<Action | null>(null);
  const [failed, setFailed] = useState(false);
  const publishAttempted = useRef(false);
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
    const next = result.value;
    setState(next);
    if (
      action !== "publish" &&
      next.status === "ready" &&
      next.ingress === "idle" &&
      !next.error &&
      !publishAttempted.current
    ) {
      publishAttempted.current = true;
      setBusy("publish");
      const published = await run(
        { environmentId, input: { action: "publish" } },
        signal ? { signal } : undefined,
      );
      if (signal?.aborted) return;
      if (published._tag === "Success") setState(published.value);
      else setFailed(true);
    }
    setBusy(null);
  });

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Read the host's MaiCo state when the workbench connects.
  useEffect(() => {
    if (!connected || environmentId === null) return;
    publishAttempted.current = false;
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
                <p className="text-xs text-muted-foreground" role="status">
                  {busy === "publish" ? (
                    <T>Starting the public webhook connection…</T>
                  ) : state.ingress === "temporary" ? (
                    <T>
                      Public webhook ready. This temporary address changes when the tunnel restarts.
                    </T>
                  ) : state.ingress === "managed" ? (
                    <T>Public webhooks use T3 Connect.</T>
                  ) : error === "FEISHU_TUNNEL_BLOCKED" ? (
                    <T>The environment policy blocks public webhooks.</T>
                  ) : error === "FEISHU_TUNNEL_UNAVAILABLE" || failed ? (
                    <T>Could not start the public webhook connection.</T>
                  ) : (
                    <T>The public webhook connection is off.</T>
                  )}
                </p>
              </div>
              {state.ingress === "temporary" ? (
                <Button
                  size="sm"
                  variant="outline"
                  disabled={busy !== null}
                  onClick={() => void update("stop")}
                >
                  <T>Stop public connection</T>
                </Button>
              ) : state.ingress !== "managed" && error !== "FEISHU_TUNNEL_BLOCKED" ? (
                <Button
                  size="sm"
                  variant="outline"
                  disabled={busy !== null}
                  onClick={() => void update("publish")}
                >
                  <T>Start public connection</T>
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
