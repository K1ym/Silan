import * as Layer from "effect/Layer";

import * as AuthSessions from "../persistence/AuthSessions.ts";
import * as AliceOutbox from "./foundation/AliceOutbox.ts";
import * as AliceRunStore from "./foundation/AliceRunStore.ts";
import * as AliceStore from "./foundation/AliceStore.ts";
import * as AliceModelDriver from "./model/AliceModelDriver.ts";
import * as AliceRuntime from "./runtime/AliceRuntime.ts";
import * as AliceService from "./runtime/AliceService.ts";

export const layerServices = Layer.merge(AliceService.layer, AliceRuntime.layer).pipe(
  Layer.provideMerge(AliceStore.layer.pipe(Layer.provideMerge(AuthSessions.layer))),
  Layer.provideMerge(Layer.merge(AliceRunStore.layer, AliceOutbox.layer)),
);

export const layer = layerServices.pipe(Layer.provide(AliceModelDriver.layer));
