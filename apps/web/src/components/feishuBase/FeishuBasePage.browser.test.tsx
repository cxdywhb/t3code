import { RegistryContext, useAtomValue } from "@effect/atom-react";
import {
  DEFAULT_SERVER_SETTINGS,
  EnvironmentId,
  type FeishuBaseConnectionState,
  type ServerSettings,
} from "@t3tools/contracts";
import { AtomRegistry } from "effect/reactivity";
import { expect, it, vi } from "vite-plus/test";

import { userEvent } from "vite-plus/test/browser";
import "~/index.css";
import { serverEnvironment } from "~/state/server";
import { act, render } from "../../../test/render";
import { FeishuBasePage } from "./FeishuBasePage";

const { readCachedTask, readSettings, run } = vi.hoisted(() => ({
  readCachedTask: vi.fn<() => { tasks: Array<{ webhook: { url: string | null } }> }>(() => ({
    tasks: [],
  })),
  readSettings: vi.fn<() => ServerSettings | undefined>(() => undefined),
  run: vi.fn(),
}));
// oxlint-disable t3code/no-mock-soup-in-tests -- 隔离外部授权和公网操作，浏览器用例不能打开真实登录页、导入本机服务或发布 Funnel。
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
  const discovered = Atom.make(
    AsyncResult.success({
      servers: [
        {
          name: "another-tool",
          transport: { type: "stdio", command: "other", args: [], env: [] },
          sources: [{ agent: "Codex", driver: "codex", file: "config.toml" }],
          valuesToEnter: [],
          dropped: [],
        },
        {
          name: "remote-tool",
          transport: { type: "http", url: "https://example.com" },
          sources: [{ agent: "Claude", driver: "claude", file: "config.json" }],
          valuesToEnter: [],
          dropped: [],
        },
      ],
    }),
  );
  const providers = Atom.make([
    {
      enabled: true,
      skills: [
        { name: "triage", enabled: true },
        { name: "report", enabled: true },
        { name: "private-report", enabled: true, userInvocationOnly: true },
      ],
    },
  ]);
  const settings = Atom.make(() => readSettings());
  return {
    ...module,
    primaryServerSettingsAtom: settings,
    primaryServerProvidersAtom: providers,
    serverEnvironment: {
      ...module.serverEnvironment,
      agentMcpServers: () => discovered,
      scheduledTasksLive: () => taskList,
    },
  };
});
vi.mock("../settings/ScheduledTasksSettings", async () => {
  const { createContext, useContext } = await import("react");
  const FeishuTaskSetup = createContext({ ready: false });
  return {
    FeishuTaskSetup,
    ScheduledTasksSettings: () => (
      <div data-testid="tasks">{useContext(FeishuTaskSetup).ready ? "enabled" : "draft"}</div>
    ),
  };
});

// oxlint-enable t3code/no-mock-soup-in-tests
const ready: FeishuBaseConnectionState = {
  status: "ready",
  cliVersion: "1.0.57",
  funnel: "available",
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
    .element(screen.getByRole("link", { name: "Configure MCP servers" }))
    .toHaveAttribute("href", "/settings/tools?machine=laptop");
  await act(async () =>
    status.resolve({ _tag: "Success", value: { ...ready, status: "missing" } }),
  );
  await expect.element(screen.getByText("Not configured")).toBeVisible();
});

it("waits for an explicit first login and shows the authorization status", async () => {
  run
    .mockReset()
    .mockResolvedValueOnce({ _tag: "Success", value: { ...ready, status: "disconnected" } })
    .mockResolvedValueOnce({ _tag: "Success", value: { ...ready, status: "authorizing" } })
    .mockResolvedValue({ _tag: "Success", value: ready });
  await using screen = await render(<FeishuBasePage />);
  await expect.element(screen.getByTestId("tasks")).toHaveTextContent("draft");
  const authorize = screen.getByRole("button", { name: "Authorize Feishu app" });
  await expect.element(authorize).toBeVisible();
  expect(run.mock.calls.map(([request]) => request.input.action)).toEqual(["status"]);
  await authorize.click();
  await expect.element(screen.getByText("Approve access in Feishu to continue.")).toBeVisible();
  await expect.element(screen.getByText("Authorized", { exact: true })).not.toBeInTheDocument();
  await screen.getByRole("button", { name: "Check connection" }).click();
  await expect.element(screen.getByText("Authorized", { exact: true })).toBeVisible();
});

it("opens authorization once when choosing the only disconnected local app", async () => {
  const app = {
    ...ready,
    source: "cli",
    status: "disconnected",
    cliProfile: "work",
    appName: "Work",
    cliProfiles: [{ name: "work", appName: "Work", authorized: false }],
  };
  const open = vi.spyOn(window, "open").mockReturnValue(null);
  try {
    run
      .mockReset()
      .mockResolvedValueOnce({ _tag: "Success", value: app })
      .mockResolvedValue({
        _tag: "Success",
        value: {
          ...app,
          status: "authorizing",
          authorizationUrl: "https://accounts.feishu.cn/authorize",
        },
      });
    await using screen = await render(<FeishuBasePage />);
    await screen.getByRole("combobox", { name: "Feishu app" }).click();
    expect(open).not.toHaveBeenCalled();
    await screen.getByRole("option", { name: /Work/ }).click();
    await expect
      .element(screen.getByRole("link", { name: "Open Feishu authorization" }))
      .toBeVisible();
    expect(open).toHaveBeenCalledTimes(1);
    await screen.getByRole("button", { name: "Check connection" }).click();
    expect(open).toHaveBeenCalledTimes(1);
  } finally {
    open.mockRestore();
  }
});

it("does not import or authorize a discovered server when the user cancels", async () => {
  run.mockReset().mockResolvedValue({ _tag: "Success", value: ready });
  await using screen = await render(<FeishuBasePage />);
  await screen.getByRole("button", { name: "Custom MCP connector" }).click();
  const picker = screen.getByRole("combobox", { name: "Custom MCP connector" });
  await picker.click();
  await screen.getByRole("option", { name: /another-tool.*Codex/ }).click();
  await expect.element(screen.getByRole("dialog")).toBeVisible();
  await screen.getByRole("button", { name: "Cancel" }).click();
  await expect.element(picker).toHaveTextContent("Select MCP server");
  expect(run).toHaveBeenCalledTimes(1);
});

it("starts authorization after saving a selected custom connector", async () => {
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
    const picker = screen.getByRole("combobox", { name: "Custom MCP connector" });
    await expect.element(picker).not.toBeInTheDocument();
    await screen.getByRole("button", { name: "Custom MCP connector" }).click();
    await expect
      .element(screen.getByRole("combobox", { name: "Feishu app" }))
      .not.toBeInTheDocument();
    await expect.element(picker).toHaveTextContent("Select MCP server");
    await picker.click();
    expect(run).toHaveBeenCalledTimes(1);
    await expect.element(screen.getByRole("option", { name: /another-tool.*Codex/ })).toBeVisible();
    await expect
      .element(screen.getByRole("option", { name: /remote-tool.*Claude/ }))
      .toHaveAttribute("aria-disabled", "true");
    await screen.getByRole("option", { name: /my-workspace-app/ }).click();
    expect(run).toHaveBeenCalledWith({
      environmentId: "laptop",
      input: { patch: { feishuBaseMcpServer: "my-workspace-app" } },
    });
    expect(run.mock.calls.map(([request]) => request.input.action)).toEqual([
      "status",
      undefined,
      "connect",
    ]);
  } finally {
    readSettings.mockReset().mockReturnValue(undefined);
  }
});

it("explains incompatible MCP tools without offering authorization", async () => {
  run.mockReset().mockResolvedValue({
    _tag: "Success",
    value: {
      ...ready,
      source: "mcp",
      status: "unavailable",
      error: "FEISHU_CONNECTOR_INCOMPATIBLE",
    },
  });
  await using screen = await render(<FeishuBasePage />);
  await expect.element(screen.getByText(/lacks required Feishu tools/)).toBeVisible();
  await expect
    .element(screen.getByRole("button", { name: "Authorize Feishu app" }))
    .not.toBeInTheDocument();
});

it("starts and stops Funnel on request without a Feishu login or CLI", async () => {
  const receiver = { ...ready, status: "missing", cliVersion: null };
  run
    .mockReset()
    .mockResolvedValueOnce({ _tag: "Success", value: receiver })
    .mockResolvedValueOnce({
      _tag: "Success",
      value: { ...receiver, funnel: "active", ingress: "managed" },
    })
    .mockResolvedValue({ _tag: "Success", value: receiver });
  await using screen = await render(<FeishuBasePage />);
  await screen.getByRole("button", { name: "Enable Tailscale Funnel" }).click();
  await expect.element(screen.getByTestId("tasks")).toHaveTextContent("enabled");
  await screen.getByRole("button", { name: "Environment checks" }).click();
  await screen.getByRole("button", { name: "Stop Funnel" }).click();
  expect(run.mock.calls.map(([request]) => request.input.action)).toEqual([
    "status",
    "enable_funnel",
    "disable_funnel",
  ]);
});

it("refreshes the existing task list when returning after enabling Funnel", async () => {
  readCachedTask.mockReset().mockReturnValue({ tasks: [{ webhook: { url: null } }] });
  const status = Promise.withResolvers<{ _tag: "Success"; value: FeishuBaseConnectionState }>();
  run.mockReset().mockReturnValue(status.promise);

  await using screen = await render(
    <RegistryContext.Provider value={AtomRegistry.make()}>
      <CachedTaskUrl />
      <FeishuBasePage />
    </RegistryContext.Provider>,
  );
  const url = "https://host.example.ts.net:8443/api/hooks/task/token";
  await expect.element(screen.getByTestId("cached-task-url")).toHaveTextContent("");
  readCachedTask.mockReturnValue({ tasks: [{ webhook: { url } }] });
  await act(async () =>
    status.resolve({ _tag: "Success", value: { ...ready, ingress: "managed", funnel: "active" } }),
  );
  await expect.element(screen.getByTestId("cached-task-url")).toHaveTextContent(url);
});

it("offers installation when the host has no Tailscale CLI", async () => {
  run.mockReset().mockResolvedValue({ _tag: "Success", value: { ...ready, funnel: "missing" } });
  await using screen = await render(<FeishuBasePage />);
  await expect
    .element(screen.getByRole("link", { name: "Install Tailscale" }))
    .toHaveAttribute("href", "https://tailscale.com/download");
});

it("keeps both optional extensions accessible when the CLI is missing", async () => {
  run.mockReset().mockResolvedValue({
    _tag: "Success",
    value: {
      ...ready,
      cliVersion: null,
      status: "missing",
      error: "CLI_MISSING",
      funnel: "offline",
    },
  });
  await using screen = await render(<FeishuBasePage />);
  await expect.element(screen.getByRole("link", { name: "Install CLI" })).toBeVisible();
  await expect.element(screen.getByRole("link", { name: "Configure MCP servers" })).toBeVisible();
  await expect.element(screen.getByRole("combobox", { name: "Custom skill" })).toBeVisible();
  await expect.element(screen.getByRole("link", { name: "Sign in" })).toBeVisible();
  await expect.element(screen.getByTestId("tasks")).toHaveTextContent("draft");
  await expect.element(screen.getByText("Not configured")).not.toBeInTheDocument();
});

it("filters skills by name and keeps earlier selections until removed", async () => {
  run.mockReset().mockResolvedValue({ _tag: "Success", value: ready });
  await using screen = await render(<FeishuBasePage />);
  const input = screen.getByRole("combobox", { name: "Custom skill" });
  await input.fill("TRI");
  await expect.element(screen.getByRole("option", { name: "report" })).not.toBeInTheDocument();
  await screen.getByRole("option", { name: "triage" }).click();
  await input.fill("rep");
  await expect
    .element(screen.getByRole("option", { name: "private-report" }))
    .not.toBeInTheDocument();
  await screen.getByRole("option", { name: "report" }).click();
  await input.fill("unknown");
  await expect.element(screen.getByText("No matching skills")).toBeVisible();
  await userEvent.keyboard("{Escape}");
  await screen.getByRole("button", { name: "Remove triage" }).click();
  await expect
    .element(screen.getByRole("button", { name: "Remove triage" }))
    .not.toBeInTheDocument();
  await expect.element(screen.getByRole("button", { name: "Remove report" })).toBeVisible();
});

it.each(["disconnected", "unavailable"] as const)(
  "offers manual reauthorization for %s MCP access without requiring the CLI",
  async (status) => {
    run.mockReset().mockResolvedValue({
      _tag: "Success",
      value: {
        ...ready,
        source: "mcp",
        status,
        cliVersion: null,
        funnel: "active",
      },
    });
    readSettings.mockReturnValue({ ...DEFAULT_SERVER_SETTINGS, feishuBaseMcpServer: "example" });
    try {
      await using screen = await render(
        <RegistryContext.Provider value={AtomRegistry.make()}>
          <FeishuBasePage />
        </RegistryContext.Provider>,
      );
      const button = screen.getByRole("button", { name: "Reauthorize" });
      await expect.element(button).toBeVisible();
      await expect
        .element(screen.getByRole("link", { name: "Install CLI" }))
        .not.toBeInTheDocument();
      expect(run.mock.calls.map(([request]) => request.input.action)).toEqual(["status"]);
      await button.click();
      expect(run.mock.calls.map(([request]) => request.input.action)).toEqual([
        "status",
        "connect",
      ]);
    } finally {
      readSettings.mockReset().mockReturnValue(undefined);
    }
  },
);

it("requires explicit binding of an already signed-in local app", async () => {
  const app = {
    ...ready,
    source: "cli",
    cliProfile: "work",
    cliProfiles: [{ name: "work", authorized: true }],
  };
  run.mockReset().mockResolvedValue({ _tag: "Success", value: app });
  await using screen = await render(<FeishuBasePage />);
  const bind = screen.getByRole("button", { name: "Use this app" });
  await expect.element(bind).toBeVisible();
  expect(run).toHaveBeenCalledTimes(1);
  await bind.click();
  expect(run).toHaveBeenCalledWith({
    environmentId: "laptop",
    input: { patch: { feishuBaseMcpServer: null, feishuBaseCliProfile: "work" } },
  });
});
