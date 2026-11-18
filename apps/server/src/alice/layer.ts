import * as Layer from "effect/Layer";

import * as AuthSessions from "../persistence/AuthSessions.ts";
import * as AliceActionGate from "./execution/AliceActionGate.ts";
import * as AliceRunControl from "./runtime/AliceRunControl.ts";
import * as AliceOutbox from "./foundation/AliceOutbox.ts";
import * as AliceRunStore from "./foundation/AliceRunStore.ts";
import * as AliceStore from "./foundation/AliceStore.ts";
import * as AliceModelDriver from "./model/AliceModelDriver.ts";
import * as AliceRuntime from "./runtime/AliceRuntime.ts";
import * as AliceService from "./runtime/AliceService.ts";

export const layerServices = AliceRuntime.layer.pipe(
  Layer.provideMerge(AliceService.layer),
  Layer.provideMerge(AliceRunControl.layer),
  Layer.provideMerge(AliceActionGate.layer),
  Layer.provideMerge(AliceStore.layer.pipe(Layer.provideMerge(AuthSessions.layer))),
  Layer.provideMerge(Layer.merge(AliceRunStore.layer, AliceOutbox.layer)),
);

export const layer = layerServices.pipe(Layer.provide(AliceModelDriver.layer));
