import { RegistryContext, useAtomValue } from "@effect/atom-react";
import {
  DEFAULT_SERVER_SETTINGS,
  EnvironmentId,
  type FeishuBaseConnectionState,
  type ServerSettings,
} from "@t3tools/contracts";
import { AtomRegistry } from "effect/reactivity";
import { expect, it, vi } from "vite-plus/test";

import "~/index.css";
import { serverEnvironment } from "~/state/server";
import { act, render } from "../../../test/render";
import { FeishuBasePage } from "./FeishuBasePage";

const { configured, auth, openAuthPrompt, readCachedTask, readSettings, reconcile, run } =
  vi.hoisted(() => {
    let signedIn = false;
    const listeners = new Set<() => void>();
    return {
      configured: vi.fn(() => false),
      auth: {
        read: () => signedIn,
        subscribe: (listener: () => void) => {
          listeners.add(listener);
          return () => {
            listeners.delete(listener);
          };
        },
        set: (value: boolean) => {
          signedIn = value;
          for (const listener of listeners) listener();
        },
      },
      openAuthPrompt: vi.fn(),
      readCachedTask: vi.fn<() => { tasks: Array<{ webhook: { url: string | null } }> }>(() => ({
        tasks: [],
      })),
      readSettings: vi.fn<() => ServerSettings | undefined>(() => undefined),
      reconcile: vi.fn(),
      run: vi.fn(),
    };
  });

vi.mock("~/env", async (original) => ({
  ...(await original<typeof import("~/env")>()),
  isElectron: true,
}));
vi.mock("~/cloud/publicConfig", async (original) => ({
  ...(await original<typeof import("~/cloud/publicConfig")>()),
  hasCloudPublicConfig: configured,
}));
vi.mock("@clerk/react", async (original) => {
  const { useSyncExternalStore } = await import("react");
  return {
    ...(await original<typeof import("@clerk/react")>()),
    useAuth: () => ({
      isLoaded: true,
      isSignedIn: useSyncExternalStore(auth.subscribe, auth.read),
    }),
    useUser: () => ({
      user: useSyncExternalStore(auth.subscribe, auth.read)
        ? { primaryEmailAddress: { emailAddress: "owner@example.test" } }
        : null,
    }),
  };
});
vi.mock("../clerk/useT3ConnectAuthPrompt", () => ({
  useT3ConnectAuthPrompt: () => ({ openAuthPrompt }),
}));
vi.mock("../clerk/clerkLoadFailure", () => ({ useClerkLoadFailed: () => false }));
vi.mock("~/cloud/useT3ConnectTurnOn", () => ({ useT3ConnectTurnOn: () => ({ kind: "here" }) }));
vi.mock("~/cloud/useCloudLinkController", () => ({
  useCloudLinkController: () => ({
    linkState: { target: {}, isPending: false },
    managedTunnelActive: false,
    publishAgentActivity: false,
    reconcileCloudState: reconcile,
  }),
}));

vi.mock("@t3tools/client-runtime/state/runtime", async (original) => {
  const { Atom } = await import("effect/reactivity");
  const permission = Atom.make(true);
  return {
    ...(await original<typeof import("@t3tools/client-runtime/state/runtime")>()),
    createEnvironmentRpcCommand: () => ({ permissionAtom: () => permission }),
  };
});

vi.mock("~/state/environments", async (original) => ({
  ...(await original<typeof import("~/state/environments")>()),
  usePrimaryEnvironmentId: () => "laptop",
  useEnvironment: () => ({ connection: { phase: "connected" } }),
}));
vi.mock("~/state/use-atom-command", () => ({ useAtomCommand: () => run }));
vi.mock("~/state/server", async (original) => {
  const { AsyncResult, Atom } = await import("effect/reactivity");
  const module = await original<typeof import("~/state/server")>();
  const taskList = Atom.make(() => AsyncResult.success(readCachedTask()));
  const settings = Atom.make(() => readSettings());
  return {
    ...module,
    primaryServerSettingsAtom: settings,
    serverEnvironment: {
      ...module.serverEnvironment,
      scheduledTasksLive: () => taskList,
    },
  };
});
vi.mock("../settings/ScheduledTasksSettings", () => ({ ScheduledTasksSettings: () => null }));

const ready: FeishuBaseConnectionState = {
  status: "ready",
  ingress: "idle",
  authorizationUrl: null,
  error: null,
};

function CachedTaskUrl() {
  const cached = useAtomValue(
    serverEnvironment.scheduledTasksLive({
      environmentId: EnvironmentId.make("laptop"),
      input: {},
    }),
  );
  return (
    <span data-testid="cached-task-url">
      {cached._tag === "Success" ? cached.value.tasks[0]?.webhook?.url : null}
    </span>
  );
}

it("offers MCP setup while checking an unconfigured environment", async () => {
  const status = Promise.withResolvers<{ _tag: "Success"; value: FeishuBaseConnectionState }>();
  run.mockReset().mockReturnValue(status.promise);

  await using screen = await render(<FeishuBasePage />);
  await expect
    .element(screen.getByRole("link", { name: "Open MCP settings" }))
    .toHaveAttribute("href", "/settings/tools?machine=laptop");
  await act(async () =>
    status.resolve({ _tag: "Success", value: { ...ready, status: "missing" } }),
  );
  await expect
    .element(screen.getByText(/Add a compatible stdio MCP server in the environment/))
    .toBeVisible();
});

it("saves a configured connector with a custom name", async () => {
  readSettings.mockReturnValue({
    ...DEFAULT_SERVER_SETTINGS,
    mcpServers: {
      "my-workspace-app": {
        enabled: true,
        transport: { type: "stdio", command: "/example/connector", args: [], env: [] },
      },
    },
  });
  run.mockReset().mockResolvedValue({ _tag: "Success", value: { ...ready, status: "missing" } });
  try {
    await using screen = await render(
      <RegistryContext.Provider value={AtomRegistry.make()}>
        <FeishuBasePage />
      </RegistryContext.Provider>,
    );
    await screen.getByRole("combobox", { name: "Feishu MCP connector" }).click();
    await screen.getByRole("option", { name: "my-workspace-app" }).click();
    expect(run).toHaveBeenCalledWith({
      environmentId: "laptop",
      input: { patch: { feishuBaseMcpServer: "my-workspace-app" } },
    });
  } finally {
    readSettings.mockReset().mockReturnValue(undefined);
  }
});

it("shows the current environment's verification code and authorization page", async () => {
  const url = "https://accounts.example.test/device?user_code=BCDF-GHJK";
  run
    .mockReset()
    .mockResolvedValueOnce({ _tag: "Success", value: ready })
    .mockResolvedValue({
      _tag: "Success",
      value: {
        ...ready,
        connectAuthorization: { status: "awaiting_approval", url, code: "BCDF-GHJK" },
      },
    });

  await using screen = await render(<FeishuBasePage />);
  await screen.getByRole("button", { name: "Sign in to T3 Connect" }).click();
  await expect.element(screen.getByText("BCDF-GHJK", { exact: true })).toBeVisible();
  await expect
    .element(screen.getByRole("link", { name: "Open authorization page" }))
    .toHaveAttribute("href", url);
  expect(run.mock.calls.map(([request]) => request.input.action)).toEqual([
    "status",
    "authorize_t3_connect",
  ]);
});

it("refreshes the existing task list when returning after enabling T3 Connect", async () => {
  readCachedTask.mockReset().mockReturnValue({ tasks: [{ webhook: { url: null } }] });
  const status = Promise.withResolvers<{ _tag: "Success"; value: FeishuBaseConnectionState }>();
  run.mockReset().mockReturnValue(status.promise);

  await using screen = await render(
    <RegistryContext.Provider value={AtomRegistry.make()}>
      <CachedTaskUrl />
      <FeishuBasePage />
    </RegistryContext.Provider>,
  );
  const url = "https://relay.example.test/v1/hooks/environment/task/token";
  await expect.element(screen.getByTestId("cached-task-url")).toHaveTextContent("");
  readCachedTask.mockReturnValue({ tasks: [{ webhook: { url } }] });
  await act(async () =>
    status.resolve({ _tag: "Success", value: { ...ready, ingress: "managed" } }),
  );
  await expect.element(screen.getByTestId("cached-task-url")).toHaveTextContent(url);
});

it("explains when the environment has no T3 Connect configuration", async () => {
  run.mockReset().mockResolvedValue({
    _tag: "Success",
    value: { ...ready, connectAuthorization: { status: "unavailable" } },
  });

  await using screen = await render(<FeishuBasePage />);
  await expect
    .element(screen.getByRole("alert"))
    .toHaveTextContent("T3 Connect is unavailable in this build.");
  expect(run.mock.calls.map(([request]) => request.input.action)).toEqual(["status"]);
});

it("shares desktop sign-in and links the environment from that session", async () => {
  configured.mockReturnValue(true);
  auth.set(false);
  openAuthPrompt.mockClear();
  run.mockReset().mockResolvedValue({ _tag: "Success", value: ready });
  reconcile.mockReset().mockResolvedValue(true);
  try {
    await using screen = await render(<FeishuBasePage />);
    await screen.getByRole("button", { name: "Sign in to T3 Connect" }).click();
    expect(openAuthPrompt).toHaveBeenCalledOnce();
    expect(run.mock.calls.map(([request]) => request.input.action)).toEqual(["status"]);

    await act(() => auth.set(true));
    await expect.element(screen.getByText("owner@example.test")).toBeVisible();
    run.mockResolvedValue({ _tag: "Success", value: { ...ready, ingress: "managed" } });
    await screen.getByRole("button", { name: "Enable T3 Connect" }).click();
    await expect.element(screen.getByRole("link", { name: "Manage access" })).toBeVisible();
    expect(reconcile).toHaveBeenCalledWith({ managedTunnel: true, publish: false });
  } finally {
    configured.mockReturnValue(false);
    auth.set(false);
  }
});
