import { RegistryContext, useAtomValue } from "@effect/atom-react";
import { EnvironmentId, type FeishuBaseConnectionState } from "@t3tools/contracts";
import { AtomRegistry } from "effect/reactivity";
import { expect, it, vi } from "vite-plus/test";

import "~/index.css";
import { serverEnvironment } from "~/state/server";
import { act, render } from "../../../test/render";
import { FeishuBasePage } from "./FeishuBasePage";

const { hasCloudPublicConfig, openAuthPrompt, readCachedTask, run, useAuth } = vi.hoisted(() => ({
  hasCloudPublicConfig: vi.fn(),
  openAuthPrompt: vi.fn(),
  readCachedTask: vi.fn<() => { tasks: Array<{ webhook: { url: string | null } }> }>(() => ({
    tasks: [],
  })),
  run: vi.fn(),
  useAuth: vi.fn(() => ({ isLoaded: true, isSignedIn: true })),
}));

vi.mock("@clerk/react", () => ({ useAuth, useClerk: () => ({ status: "ready" }) }));
vi.mock("../clerk/useT3ConnectAuthPrompt", () => ({
  useT3ConnectAuthPrompt: () => ({ openAuthPrompt }),
}));
vi.mock("~/cloud/publicConfig", async (original) => ({
  ...(await original<typeof import("~/cloud/publicConfig")>()),
  hasCloudPublicConfig,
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
  return {
    ...module,
    serverEnvironment: { ...module.serverEnvironment, scheduledTasksLive: () => taskList },
  };
});
vi.mock("../settings/ScheduledTasksSettings", () => ({ ScheduledTasksSettings: () => null }));

const ready: FeishuBaseConnectionState = {
  status: "ready",
  ingress: "idle",
  publicOrigin: null,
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

it("offers stable webhook setup on the selected environment without starting a temporary tunnel", async () => {
  hasCloudPublicConfig.mockReturnValue(true);
  useAuth.mockReset().mockReturnValue({ isLoaded: true, isSignedIn: false });
  openAuthPrompt.mockReset();
  run.mockReset().mockResolvedValue({ _tag: "Success", value: ready });

  {
    await using screen = await render(<FeishuBasePage />);
    await screen.getByRole("button", { name: "Sign in to T3 Connect" }).click();
  }
  expect(openAuthPrompt).toHaveBeenCalledOnce();
  expect(run.mock.calls.map(([request]) => request.input.action)).toEqual(["status"]);

  useAuth.mockReturnValue({ isLoaded: true, isSignedIn: true });
  run.mockClear();
  await using screen = await render(<FeishuBasePage />);
  await expect
    .element(screen.getByRole("link", { name: "Set up T3 Connect" }))
    .toHaveAttribute("href", "/settings/access?machine=laptop");
  expect(run.mock.calls.map(([request]) => request.input.action)).toEqual(["status"]);
});

it("refreshes the existing task list when returning after enabling T3 Connect", async () => {
  hasCloudPublicConfig.mockReturnValue(true);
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

it("shows progress and a visible error when the temporary connection is rate limited", async () => {
  hasCloudPublicConfig.mockReturnValue(false);
  const limited = {
    _tag: "Success",
    value: { ...ready, error: "FEISHU_TUNNEL_RATE_LIMITED" },
  } as const;
  const publish = Promise.withResolvers<typeof limited>();
  run
    .mockReset()
    .mockImplementation(({ input }) =>
      input.action === "publish"
        ? publish.promise
        : Promise.resolve({ _tag: "Success", value: ready }),
    );

  await using screen = await render(<FeishuBasePage />);
  const start = screen.getByRole("button", { name: "Start temporary connection" });
  await expect.element(start).toBeEnabled();
  expect(run.mock.calls.map(([request]) => request.input.action)).toEqual(["status"]);
  await start.click();
  await expect.element(start).toHaveAttribute("aria-busy", "true");
  await expect
    .element(screen.getByRole("status"))
    .toHaveTextContent("Starting the public webhook connection…");

  await act(async () => publish.resolve(limited));
  await expect
    .element(screen.getByRole("alert"))
    .toHaveTextContent(
      "Cloudflare rate-limited the public webhook connection (429). Try again later.",
    );
  await expect.element(start).toBeEnabled();
});
