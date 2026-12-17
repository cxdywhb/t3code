import { expect, it } from "vite-plus/test";

import { cliIdentity, selectCliProfile } from "./FeishuCli.ts";

it("requires a verified user even when the app identity is verified", () => {
  const bot = { available: true, verified: true, appName: "Test application" };
  for (const user of [
    { available: false },
    { available: true },
    { available: true, verified: false },
  ]) {
    expect(cliIdentity({ verified: true, identities: { bot, user } })).toEqual({
      status: "disconnected",
      appName: bot.appName,
      authorizationUrl: null,
      error: null,
    });
  }
  expect(
    cliIdentity({ identities: { bot, user: { available: true, verified: true } } }).status,
  ).toBe("ready");
  expect(cliIdentity({ verified: true }).status).toBe("unavailable");
});

it("prefers verified profiles but never replaces an explicit selection with another identity", () => {
  const local = {
    name: "local",
    active: true,
    auth: cliIdentity({ identities: { user: { available: false } } }),
  };
  const work = {
    name: "work",
    active: false,
    auth: cliIdentity({ identities: { user: { available: true, verified: true } } }),
  };
  expect(selectCliProfile([local, work])).toBe(work);
  expect(selectCliProfile([local, work], "local")).toBe(local);
  expect(selectCliProfile([local, work], "removed")).toBeUndefined();
  const activeWork = { ...work, active: true };
  expect(selectCliProfile([{ ...work, name: "another" }, activeWork])).toBe(activeWork);
});
