import { RegistryContext, useAtomValue } from "@effect/atom-react";
import { EnvironmentId, type FeishuBaseConnectionState } from "@t3tools/contracts";
import { AtomRegistry } from "effect/reactivity";
import { expect, it, vi } from "vite-plus/test";

import "~/index.css";
import { serverEnvironment } from "~/state/server";
import { act, render } from "../../../test/render";
import { FeishuBasePage } from "./FeishuBasePage";

const { readCachedTask, run } = vi.hoisted(() => ({
  readCachedTask: vi.fn<() => { tasks: Array<{ webhook: { url: string | null } }> }>(() => ({
    tasks: [],
  })),
  run: vi.fn(),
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
