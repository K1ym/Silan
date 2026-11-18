import * as Layer from "effect/Layer";

import * as AuthSessions from "../persistence/AuthSessions.ts";
import * as AliceStore from "./foundation/AliceStore.ts";
import * as AliceService from "./runtime/AliceService.ts";

export const layer = AliceService.layer.pipe(
  Layer.provideMerge(AliceStore.layer.pipe(Layer.provide(AuthSessions.layer))),
);
