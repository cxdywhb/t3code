import {
  ProviderDriverKind,
  ProviderInstanceId,
  type ServerProvider,
  type ServerProviderUsageLimits,
  type UsageLimitSourceSnapshot,
  UsageLimitSourceId,
} from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";

import {
  poolSources,
  resolveThreadDetailsAccountBadge,
  resolveThreadDetailsLimits,
} from "./ThreadDetailsUsage.logic";

const now = Date.parse("2026-10-30T12:00:00.000Z");
const checkedAt = "2026-10-30T11:59:00.000Z";
const claude = ProviderDriverKind.make("claudeAgent");
const codex = ProviderDriverKind.make("codex");
const antigravity = ProviderDriverKind.make("antigravity");
const instanceId = ProviderInstanceId.make("claudeAgent");

function limitsAt(usedPercent: number): ServerProviderUsageLimits {
  return {
    checkedAt,
    windows: [
      {
        id: "five_hour",
        kind: "session",
        label: "Session",
        usedPercent,
        windowDurationMins: 300,
        resetsAt: "2026-10-30T13:17:00.000Z",
      },
    ],
  };
}

const unsupported: ServerProviderUsageLimits = {
  checkedAt,
  windows: [],
  unavailable: { reason: "unsupported" },
};

function claudeInstance(usageLimits: ServerProviderUsageLimits): ServerProvider {
  return {
    instanceId,
    driver: claude,
    enabled: true,
    installed: true,
    version: null,
    status: "ready",
    auth: {
      status: "authenticated",
      type: "customEndpoint",
      label: "Custom API endpoint",
      endpoint: "http://127.0.0.1:8317",
    },
    checkedAt,
    models: [],
    slashCommands: [],
    skills: [],
    usageLimits,
  };
}

interface HubAccountInput {
  readonly id: string;
  readonly driver?: ProviderDriverKind;
  readonly models?: readonly string[];
  readonly limits: ServerProviderUsageLimits;
}

function hub(
  label: string,
  accounts: readonly HubAccountInput[],
  origin = "http://127.0.0.1:8317",
): UsageLimitSourceSnapshot {
  return {
    id: UsageLimitSourceId.make(label),
    kind: "cliproxy",
    label,
    origin,
    checkedAt,
    accounts: accounts.map((account) => ({
      id: account.id,
      driver: account.driver ?? claude,
      ...(account.models ? { models: account.models } : {}),
      usageLimits: account.limits,
    })),
  };
}

function shown(
  own: ServerProviderUsageLimits,
  sources: readonly UsageLimitSourceSnapshot[],
  model: string | null,
) {
  const resolved = resolveThreadDetailsLimits(
    instanceId,
    model,
    [claudeInstance(own)],
    sources,
    now,
  );
  if (resolved?.kind !== "pool") return resolved;
  return {
    kind: resolved.kind,
    rows: resolved.windows.map((window) => ({
      label: window.label,
      left: window.remainingPercent,
      accounts: window.members.length,
      from: poolSources(window),
    })),
  };
}

describe("resolveThreadDetailsLimits", () => {
  it("pools only the accounts the hub routes the model to, even of another driver", () => {
    const sources = [
      hub("Hub", [
        { id: "a.json", models: ["claude-opus-5-5"], limits: limitsAt(10) },
        { id: "c.json", driver: codex, models: ["gpt-5.6-sol"], limits: limitsAt(30) },
      ]),
    ];
    expect(shown(unsupported, sources, "gpt-5.6-sol[1m]")).toEqual({
      kind: "pool",
      rows: [{ label: "Session", left: 70, accounts: 1, from: { hubs: ["Hub"], signedIn: false } }],
    });
  });
});

describe("resolveThreadDetailsAccountBadge", () => {
  it("resolves account prefixes for Antigravity and Codex while avoiding duplicates", () => {
    const agyLimits: ServerProviderUsageLimits = {
      ...limitsAt(24),
      accountEmailPrefix: "atlas",
    };
    const agyProvider: ServerProvider = {
      ...claudeInstance(agyLimits),
      instanceId: ProviderInstanceId.make("antigravity"),
      driver: antigravity,
      auth: { status: "authenticated" },
    };
    expect(
      resolveThreadDetailsAccountBadge({
        driver: antigravity,
        label: "Antigravity",
        accountLabel: undefined,
        pool: null,
        provider: agyProvider,
        limits: agyLimits,
      }),
    ).toBe("atlas");

    const codexProvider: ServerProvider = {
      ...claudeInstance(limitsAt(15)),
      instanceId: ProviderInstanceId.make("codex"),
      driver: codex,
      auth: { status: "authenticated", email: "alice@example.com" },
    };
    expect(
      resolveThreadDetailsAccountBadge({
        driver: codex,
        label: "Codex",
        accountLabel: undefined,
        pool: null,
        provider: codexProvider,
        limits: codexProvider.usageLimits,
      }),
    ).toBe("alice");

    expect(
      resolveThreadDetailsAccountBadge({
        driver: codex,
        label: "Alice",
        accountLabel: undefined,
        pool: null,
        provider: codexProvider,
        limits: codexProvider.usageLimits,
      }),
    ).toBeUndefined();

    expect(
      resolveThreadDetailsAccountBadge({
        driver: codex,
        label: "alice@example.com",
        accountLabel: undefined,
        pool: null,
        provider: codexProvider,
        limits: codexProvider.usageLimits,
      }),
    ).toBeUndefined();

    expect(
      resolveThreadDetailsAccountBadge({
        driver: claude,
        label: "Claude",
        accountLabel: undefined,
        pool: null,
        provider: {
          ...claudeInstance(limitsAt(15)),
          auth: { status: "authenticated", email: "alice@example.com" },
        },
        limits: limitsAt(15),
      }),
    ).toBeUndefined();

    expect(
      resolveThreadDetailsAccountBadge({
        driver: codex,
        label: "Codex",
        accountLabel: "HTTP Quota",
        pool: null,
        provider: codexProvider,
        limits: codexProvider.usageLimits,
      }),
    ).toBeUndefined();
  });

  it("resolves a single-account hub pool badge and skips multi-account pools", () => {
    const singleSource = [
      hub("Hub", [{ id: "c.json", driver: codex, models: ["gpt-5.6-sol"], limits: limitsAt(30) }]),
    ].map((source) => ({
      ...source,
      accounts: source.accounts.map((account) => ({ ...account, email: "work@example.com" })),
    }));
    const singleResolved = resolveThreadDetailsLimits(
      instanceId,
      "gpt-5.6-sol",
      [claudeInstance(unsupported)],
      singleSource,
      now,
    );
    expect(singleResolved?.kind).toBe("pool");
    const singlePool = singleResolved?.kind === "pool" ? singleResolved.windows[0]! : null;
    expect(
      resolveThreadDetailsAccountBadge({
        driver: codex,
        label: "Codex",
        accountLabel: undefined,
        pool: singlePool,
        provider: undefined,
        limits: undefined,
      }),
    ).toBe("work");

    const multiSource = [
      hub("Hub", [
        { id: "c1.json", driver: codex, models: ["gpt-5.6-sol"], limits: limitsAt(30) },
        { id: "c2.json", driver: codex, models: ["gpt-5.6-sol"], limits: limitsAt(50) },
      ]),
    ].map((source) => ({
      ...source,
      accounts: source.accounts.map((account, index) => ({
        ...account,
        email: `work${index}@example.com`,
      })),
    }));
    const multiResolved = resolveThreadDetailsLimits(
      instanceId,
      "gpt-5.6-sol",
      [claudeInstance(unsupported)],
      multiSource,
      now,
    );
    expect(multiResolved?.kind).toBe("pool");
    const multiPool = multiResolved?.kind === "pool" ? multiResolved.windows[0]! : null;
    expect(
      resolveThreadDetailsAccountBadge({
        driver: codex,
        label: "Codex",
        accountLabel: undefined,
        pool: multiPool,
        provider: undefined,
        limits: undefined,
      }),
    ).toBeUndefined();
  });
});
