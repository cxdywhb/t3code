import {
  EnvironmentId,
  ProviderDriverKind,
  ProviderInstanceId,
  type ServerProvider,
} from "@t3tools/contracts";
import { CHATGPT_USAGE_URL } from "@t3tools/shared/usageLimits";
import { describe, expect, it, vi } from "vite-plus/test";

import "~/index.css";

import { render } from "../../../test/render";
import { UsageLimitsPooled } from "./UsageLimitsPooled";

vi.mock(import("../../state/primaryEnvironment"), async (original) => {
  const { Atom } = await import("effect/reactivity");
  return { ...(await original()), localEnvironmentIdAtom: Atom.make(EnvironmentId.make("desk")) };
});

const checkedAt = "2026-10-25T16:00:00.000Z";

function managedChatGpt(instanceId: string, displayName: string): ServerProvider {
  return {
    instanceId: ProviderInstanceId.make(instanceId),
    driver: ProviderDriverKind.make("codex"),
    displayName,
    enabled: true,
    installed: true,
    version: "0.164.0",
    status: "ready",
    auth: { status: "authenticated" },
    checkedAt,
    models: [],
    slashCommands: [],
    skills: [],
    usageLimits: {
      checkedAt,
      windows: [],
      unavailable: { reason: "unsupported", message: "Track usage in ChatGPT." },
      externalUsage: { label: "ChatGPT usage", url: CHATGPT_USAGE_URL },
    },
  };
}

describe("UsageLimitsPooled ChatGPT usage card", () => {
  it("names the managed connections it covers", async () => {
    const presentations = new Map([
      [
        EnvironmentId.make("desk"),
        {
          entry: { target: { label: "Desk" } },
          serverConfig: {
            providers: [
              managedChatGpt("chatgpt_work", "ChatGPT Work"),
              managedChatGpt("chatgpt_personal", "ChatGPT Personal"),
            ],
          },
        },
      ],
    ]);
    await using screen = await render(
      <UsageLimitsPooled presentations={presentations} now={Date.parse(checkedAt)} />,
    );

    await expect.element(screen.getByText("ChatGPT Work on Desk", { exact: true })).toBeVisible();
    await expect
      .element(screen.getByText("ChatGPT Personal on Desk", { exact: true }))
      .toBeVisible();
  });
});

function account(
  instanceId: string,
  usedPercent: number,
  resetsAt: string,
  readAt = checkedAt,
): ServerProvider {
  return {
    ...managedChatGpt(instanceId, instanceId),
    usageLimits: {
      checkedAt: readAt,
      windows: [{ id: "weekly", label: "Weekly", kind: "weekly", usedPercent, resetsAt }],
    },
  };
}

describe("UsageLimitsPooled next refill", () => {
  it("skips elapsed resets while waiting for refreshed account data", async () => {
    const presentations = new Map([
      [
        EnvironmentId.make("desk"),
        {
          entry: { target: { label: "Desk" } },
          serverConfig: {
            providers: [
              {
                ...account("Work", 20, "2026-10-25T17:00:00.000Z"),
                driver: ProviderDriverKind.make("claudeAgent"),
              },
              {
                ...account("Personal", 60, "2026-10-25T18:00:00.000Z"),
                driver: ProviderDriverKind.make("claudeAgent"),
              },
            ],
          },
        },
      ],
    ]);
    await using screen = await render(
      <UsageLimitsPooled presentations={presentations} now={Date.parse("2026-10-25T17:30:00Z")} />,
    );
    await expect.element(screen.getByText("↻ +30%", { exact: true })).toBeVisible();
    await expect.element(screen.getByText("↻ +30% in 30m")).toBeVisible();

    await screen.rerender(
      <UsageLimitsPooled presentations={presentations} now={Date.parse("2026-10-25T18:00:00Z")} />,
    );
    await expect.element(screen.getByText(/^↻ \+\d+%$/)).not.toBeInTheDocument();
  });
});

it("shows one account across devices with the latest limits from the selected environments", async () => {
  const workAccount = {
    ...account("work", 20, "2026-10-25T17:00:00.000Z"),
    displayName: "Codex",
    auth: { status: "authenticated" as const, email: "work.dev@example.test" },
  };
  const presentations = new Map([
    [
      EnvironmentId.make("laptop"),
      {
        entry: { target: { label: "Laptop" } },
        serverConfig: {
          providers: [
            workAccount,
            {
              ...account("personal", 60, "2026-10-25T18:00:00.000Z"),
              displayName: "Codex Pro",
              auth: { status: "authenticated" as const, email: "personal+codex@example.test" },
            },
          ],
        },
      },
    ],
    [
      EnvironmentId.make("desk"),
      {
        entry: { target: { label: "Desk" } },
        serverConfig: {
          providers: [
            {
              ...account("office", 35, "2026-10-25T19:00:00.000Z", "2026-10-25T15:55:00.000Z"),
              displayName: "Codex",
              auth: workAccount.auth,
            },
          ],
        },
      },
    ],
  ]);
  await using screen = await render(
    <UsageLimitsPooled presentations={presentations} now={Date.parse(checkedAt)} />,
  );
  const work = screen.getByRole("region", { name: "Codex work.dev Desk Laptop", exact: true });
  const personal = screen.getByRole("region", {
    name: "Codex Pro personal+codex Laptop",
    exact: true,
  });
  await expect.element(work.getByRole("button", { name: /80% left.*1h/ })).toBeVisible();
  expect(screen.getByRole("region").all()).toHaveLength(2);
  await expect.element(personal.getByRole("button", { name: /40% left.*2h/ })).toBeVisible();
  const workHeading = work.getByRole("heading").element();
  const badges = [...workHeading.querySelectorAll('[data-slot="badge"]')];
  expect(badges.map((badge) => badge.textContent)).toEqual(["work.dev", "Desk", "Laptop"]);
  expect(badges[0]?.className).toBe(badges[1]?.className);
  expect(personal.element().getBoundingClientRect().top).toBeGreaterThanOrEqual(
    work.element().getBoundingClientRect().bottom,
  );

  await screen.rerender(
    <UsageLimitsPooled
      presentations={new Map([...presentations].reverse())}
      now={Date.parse(checkedAt)}
    />,
  );
  await expect.element(work.getByRole("button", { name: /80% left.*1h/ })).toBeVisible();

  await screen.rerender(
    <UsageLimitsPooled
      presentations={new Map([...presentations].filter(([id]) => id === "desk"))}
      now={Date.parse(checkedAt)}
    />,
  );
  await expect
    .element(screen.getByRole("heading", { name: "Codex work.dev Desk", exact: true }))
    .toBeVisible();
  await expect.element(screen.getByRole("button", { name: /65% left.*3h/ })).toBeVisible();
});

function antigravityAccount(
  instanceId: string,
  displayName: string,
  accountEmailPrefix: string | undefined,
  usedPercent: number,
  resetsAt: string,
): ServerProvider {
  return {
    ...account(instanceId, usedPercent, resetsAt),
    driver: ProviderDriverKind.make("antigravity"),
    displayName,
    usageLimits: {
      checkedAt,
      ...(accountEmailPrefix ? { accountEmailPrefix } : {}),
      windows: [
        {
          id: "gemini-5h",
          label: "Gemini · 5-hour",
          kind: "session",
          usedPercent,
          resetsAt,
        },
      ],
    },
  };
}

it("shows each Antigravity account's own remaining quota and reset time", async () => {
  const presentations = new Map([
    [
      EnvironmentId.make("desk"),
      {
        entry: { target: { label: "Desk" } },
        serverConfig: {
          providers: [
            antigravityAccount(
              "antigravity",
              "personal@example.invalid",
              "personal",
              15,
              "2026-10-25T17:00:00.000Z",
            ),
            antigravityAccount(
              "antigravity_work",
              "Work",
              undefined,
              55,
              "2026-10-25T18:00:00.000Z",
            ),
          ],
        },
      },
    ],
  ]);
  await using screen = await render(
    <UsageLimitsPooled presentations={presentations} now={Date.parse(checkedAt)} />,
  );
  const primary = screen.getByRole("region", { name: "Antigravity personal Desk" });
  const work = screen.getByRole("region", { name: "Work Desk" });
  await expect.element(primary.getByRole("button", { name: /85% left.*1h/ })).toBeVisible();
  await expect.element(work.getByRole("button", { name: /45% left.*2h/ })).toBeVisible();
  expect(work.element().getBoundingClientRect().top).toBeGreaterThanOrEqual(
    primary.element().getBoundingClientRect().bottom,
  );
});
