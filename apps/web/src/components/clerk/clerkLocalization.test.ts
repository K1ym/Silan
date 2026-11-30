import { describe, expect, it } from "vite-plus/test";

import {
  buildClerkLocalization,
  type ClerkLocalizationResource,
  isChineseClerkLocale,
  loadClerkZhCNLocalization,
} from "./clerkLocalization";

describe("clerkLocalization", () => {
  it("recognizes Chinese locale tags and keeps English on default", () => {
    expect(isChineseClerkLocale("zh")).toBe(true);
    expect(isChineseClerkLocale("zh-CN")).toBe(true);
    expect(isChineseClerkLocale("ZH-Hans")).toBe(true);
    expect(isChineseClerkLocale("en")).toBe(false);
    expect(isChineseClerkLocale("en-US")).toBe(false);
  });

  it("merges Silan sign-in copy over Clerk's zh-CN resource without losing other Chinese keys", async () => {
    const zhCN = await loadClerkZhCNLocalization();
    const localized = buildClerkLocalization({
      locale: "zh",
      zhCNBase: zhCN,
      signInTitle: "登录 Silan",
      signInSubtitle: "登录后，从任何地方连到你装了 Silan 的电脑。",
    });

    expect(localized.locale).toBe("zh-CN");
    expect(localized.signIn?.start?.title).toBe("登录 Silan");
    expect(localized.signIn?.start?.titleCombined).toBe("登录 Silan");
    expect(localized.signIn?.start?.subtitle).toBe("登录后，从任何地方连到你装了 Silan 的电脑。");
    expect(localized.formButtonPrimary).toBe(zhCN.formButtonPrimary);
    expect(localized.signIn?.start?.actionText).toBe(zhCN.signIn?.start?.actionText);
  });

  it("returns an explicit en-US resource when switching back to English", () => {
    const stubZh: ClerkLocalizationResource = {
      locale: "zh-CN",
      formButtonPrimary: "继续",
    };
    const localized = buildClerkLocalization({
      locale: "en",
      zhCNBase: stubZh,
      signInTitle: "Sign in to Silan",
      signInSubtitle: "Sign in to reach your computers running Silan from anywhere.",
    });

    expect(localized.locale).toBe("en-US");
    expect(localized.formButtonPrimary).toBeUndefined();
    expect(localized.signIn?.start?.title).toBe("Sign in to Silan");
    expect(localized.signIn?.start?.subtitle).toBe(
      "Sign in to reach your computers running Silan from anywhere.",
    );
  });
});
