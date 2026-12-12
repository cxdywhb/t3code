import { DEFAULT_HOSTED_APP_URL } from "@t3tools/shared/connectAuth";
import { afterEach, expect, it, vi } from "vite-plus/test";

import appleAppSiteAssociation from "../web/public/.well-known/apple-app-site-association.json";
import assetLinks from "../web/public/.well-known/assetlinks.json";

// Keep config parsing independent of local env files and build credentials.
vi.mock("../../scripts/lib/public-config.ts", () => ({
  loadRepoEnv: () => ({ ...process.env }),
}));

afterEach(() => {
  vi.unstubAllEnvs();
});

async function loadConfig(variant: string | undefined) {
  vi.resetModules();
  vi.stubEnv("APP_VARIANT", variant);
  return (await import("./app.config.ts")).default;
}

it.each(["prod"])("rejects APP_VARIANT=%j before selecting production IDs", async (value) => {
  await expect(loadConfig(value)).rejects.toThrow(
    "APP_VARIANT must be development, preview, or production.",
  );
});

it.each([
  ["production", "com.cxdywhb.xcode", "X Code"],
  ["preview", "com.cxdywhb.xcode.preview", "X Code Preview"],
])("gives the %s APK a distinct install identity and build number", async (variant, id, name) => {
  vi.stubEnv("XCODE_ANDROID_VERSION_CODE", "1001101");
  vi.stubEnv("T3CODE_MOBILE_VERSION", "3.1.37");
  const config = await loadConfig(variant);
  expect(config.name).toBe(name);
  expect(config.version).toBe("3.1.37");
  expect(config.android).toMatchObject({
    package: id,
    versionCode: 1001101,
    icon: "../../assets/code/icon-1024.png",
    adaptiveIcon: {
      foregroundImage: "./assets/xcode-android-foreground.png",
      monochromeImage: "./assets/xcode-android-mark.png",
    },
  });
  expect(config.extra?.xcodeAndroid).toBe(true);
});

it.each([
  [undefined, "com.t3tools.t3code"],
  ["production", "com.t3tools.t3code"],
])("keeps the iOS and Android identifiers for APP_VARIANT=%j", async (value, identifier) => {
  const config = await loadConfig(value);
  expect(config.ios?.bundleIdentifier).toBe(identifier);
  expect(config.android?.package).toBe(identifier);
  expect(config.android?.adaptiveIcon?.foregroundImage).toBe(
    "./assets/android-icon-foreground.png",
  );
  // Copied thread links open this app only while app.t3.codes lists it.
  const host = new URL(DEFAULT_HOSTED_APP_URL).host;
  expect(config.ios?.associatedDomains).toContain(`applinks:${host}`);
  expect(appleAppSiteAssociation.applinks.details[0]?.appIDs).toContain(
    `${config.ios?.appleTeamId}.${identifier}`,
  );
  expect(config.android?.intentFilters?.[0]?.data).toEqual([
    { scheme: "https", host, pathPrefix: "/threads/" },
  ]);
  expect(assetLinks.map((link) => link.target.package_name)).toContain(identifier);
});
