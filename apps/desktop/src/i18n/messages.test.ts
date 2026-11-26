import { assert, describe, it } from "@effect/vitest";
import { SYSTEM_LANGUAGE } from "@t3tools/client-runtime/locales";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";

import * as ElectronApp from "../electron/ElectronApp.ts";
import { applyLanguage, m } from "./messages.ts";

const layerElectronAppWithLanguages = (preferredSystemLanguages: ReadonlyArray<string>) =>
  Layer.succeed(ElectronApp.ElectronApp, {
    metadata: Effect.die("unexpected metadata read"),
    name: Effect.succeed("Silan"),
    systemLocale: Effect.succeed("en-US"),
    preferredSystemLanguages: Effect.succeed(preferredSystemLanguages),
    whenReady: Effect.void,
    requestSingleInstanceLock: Effect.succeed(true),
    quit: Effect.void,
    exit: () => Effect.void,
    relaunch: () => Effect.void,
    setPath: () => Effect.void,
    setName: () => Effect.void,
    setAboutPanelOptions: () => Effect.void,
    setAppUserModelId: () => Effect.void,
    getAppMetrics: Effect.succeed([]),
    setAsDefaultProtocolClient: () => Effect.succeed(true),
    setDesktopName: () => Effect.void,
    setDockIcon: () => Effect.void,
    appendCommandLineSwitch: () => Effect.void,
    onBeforeQuitForUpdate: () => Effect.void,
    removeCommandLineSwitch: () => Effect.void,
    on: () => Effect.void,
  } satisfies ElectronApp.ElectronApp["Service"]);

describe("desktop i18n applyLanguage (Silan 1: en + zh)", () => {
  it.effect("follows OS preferred language order and restricts catalogs to en and zh", () =>
    Effect.gen(function* () {
      yield* applyLanguage(SYSTEM_LANGUAGE).pipe(
        Effect.provide(layerElectronAppWithLanguages(["zh-CN", "en-US"])),
      );
      assert.equal(m("Quit"), "退出");

      yield* applyLanguage(SYSTEM_LANGUAGE).pipe(
        Effect.provide(layerElectronAppWithLanguages(["fr-FR", "de-DE"])),
      );
      assert.equal(m("Quit"), "Quit");

      yield* applyLanguage(SYSTEM_LANGUAGE).pipe(
        Effect.provide(layerElectronAppWithLanguages(["zh-TW"])),
      );
      assert.equal(m("Quit"), "退出");

      yield* applyLanguage("en").pipe(Effect.provide(layerElectronAppWithLanguages(["zh-CN"])));
      assert.equal(m("Quit"), "Quit");

      yield* applyLanguage("fr").pipe(Effect.provide(layerElectronAppWithLanguages(["fr-FR"])));
      assert.equal(m("Quit"), "Quit");
    }).pipe(
      Effect.ensuring(
        applyLanguage("en").pipe(Effect.provide(layerElectronAppWithLanguages(["en-US"]))),
      ),
    ),
  );
});
