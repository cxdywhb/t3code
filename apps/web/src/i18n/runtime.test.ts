import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";

const settings = vi.hoisted(() => ({ language: "system" }));

const subscribe = vi.hoisted(() => vi.fn((_listener: () => void) => () => {}));

vi.mock("gt-react", () => ({
  getTranslationsSnapshot: async (locale: string) => ({ [locale]: { greeting: locale } }),
}));
vi.mock("../hooks/useSettings", () => ({
  getClientSettings: () => settings,
  subscribeClientSettings: subscribe,
  updateClientSettings: async () => {},
}));
vi.mock("./initializeI18n", () => ({ initializeI18n: () => {} }));
vi.mock("./messages", () => ({ setActiveLocale: () => {} }));

describe("startI18n", () => {
  let languages: string[];

  beforeEach(() => {
    vi.resetModules();
    languages = ["en-US"];
    vi.stubGlobal("window", new EventTarget());
    vi.stubGlobal("navigator", {
      get languages() {
        return languages;
      },
    });
    vi.stubGlobal("document", { documentElement: { lang: "en" } });
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("refreshes desktop languages only at startup and on languagechange", async () => {
    settings.language = "system";
    const read = vi.fn().mockReturnValueOnce(["fr"]).mockReturnValue(["de"]);
    Object.assign(window, { desktopBridge: { getPreferredSystemLanguages: read } });
    const { getI18nSnapshot, startI18n, whenLocaleReady } = await import("./runtime");
    startI18n();
    subscribe.mock.lastCall![0]();
    await whenLocaleReady();
    expect(read).toHaveBeenCalledTimes(1);
    expect(getI18nSnapshot().locale).toBe("fr");
    window.dispatchEvent(new Event("languagechange"));
    await whenLocaleReady();
    expect(read).toHaveBeenCalledTimes(2);
    expect(getI18nSnapshot().locale).toBe("de");
  });

  // A fixed language keeps its catalog, but its formatting locale still follows the browser.
  it.each([
    ["system", "fr", undefined],
    ["en", "en", "en"],
  ])(
    "with language %s, browser languagechange selects %s",
    async (language, locale, formatting) => {
      settings.language = language;
      const { getI18nSnapshot, startI18n, whenLocaleReady } = await import("./runtime");
      startI18n();
      await whenLocaleReady();
      expect(getI18nSnapshot()).toMatchObject({ locale: "en", formattingLocale: undefined });

      languages = ["fr-CA", "en-US"];
      window.dispatchEvent(new Event("languagechange"));
      await whenLocaleReady();

      expect(getI18nSnapshot()).toMatchObject({ locale, formattingLocale: formatting });
      expect(document.documentElement.lang).toBe(locale);
    },
  );
});
