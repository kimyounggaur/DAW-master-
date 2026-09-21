// @vitest-environment happy-dom

import { afterEach, describe, expect, it } from "vitest";
import { DEFAULT_LOCALE, getLocale, initializeI18n, setLocale, t } from "@/i18n";

describe("i18n", () => {
  afterEach(() => initializeI18n());

  it("uses Korean by default and keeps the document language in sync", () => {
    document.documentElement.lang = "en";

    initializeI18n();

    expect(DEFAULT_LOCALE).toBe("ko");
    expect(getLocale()).toBe("ko");
    expect(document.documentElement.lang).toBe("ko");
  });

  it("formats typed messages without dropping unknown placeholders", () => {
    expect(t("common.percent", { value: 72 })).toBe("72 퍼센트");
    expect(t("common.percent")).toBe("{value} 퍼센트");
  });

  it("synchronizes the document language whenever the locale changes", () => {
    setLocale("ko");

    expect(document.documentElement.lang).toBe("ko");
  });
});
