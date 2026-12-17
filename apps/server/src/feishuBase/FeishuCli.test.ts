import { expect, it } from "vite-plus/test";

import { cliIdentity } from "./FeishuCli.ts";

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
