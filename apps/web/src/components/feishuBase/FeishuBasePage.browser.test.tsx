import type { FeishuBaseConnectionState } from "@t3tools/contracts";
import { expect, it, vi } from "vite-plus/test";

import "~/index.css";
import { act, render } from "../../../test/render";
import { FeishuBasePage } from "./FeishuBasePage";

const { hasCloudPublicConfig, run } = vi.hoisted(() => ({
  hasCloudPublicConfig: vi.fn(),
  run: vi.fn(),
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
vi.mock("../settings/ScheduledTasksSettings", () => ({ ScheduledTasksSettings: () => null }));

const ready: FeishuBaseConnectionState = {
  status: "ready",
  ingress: "idle",
  publicOrigin: null,
  authorizationUrl: null,
  error: null,
};

it("offers stable webhook setup on the selected environment without starting a temporary tunnel", async () => {
  hasCloudPublicConfig.mockReturnValue(true);
  run.mockReset().mockResolvedValue({ _tag: "Success", value: ready });

  await using screen = await render(<FeishuBasePage />);
  await expect
    .element(screen.getByRole("link", { name: "Set up T3 Connect" }))
    .toHaveAttribute("href", "/settings/access?machine=laptop");
  expect(run.mock.calls.map(([request]) => request.input.action)).toEqual(["status"]);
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
