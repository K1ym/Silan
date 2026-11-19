import * as Layer from "effect/Layer";

import * as ServerSecretStore from "../auth/ServerSecretStore.ts";
import * as AliceMcp from "./execution/AliceMcp.ts";
import * as AuthSessions from "../persistence/AuthSessions.ts";
import * as AliceDelegation from "./execution/AliceDelegationService.ts";
import * as AliceWorkPolicy from "./execution/AliceWorkPolicy.ts";
import * as AliceWorkerScheduler from "./execution/AliceWorkerScheduler.ts";
import * as AliceActionGate from "./execution/AliceActionGate.ts";
import * as AliceHooks from "./runtime/AliceHooks.ts";
import * as AliceRunControl from "./runtime/AliceRunControl.ts";
import * as AliceOutbox from "./foundation/AliceOutbox.ts";
import * as AliceRunStore from "./foundation/AliceRunStore.ts";
import * as AliceStore from "./foundation/AliceStore.ts";
import * as AliceModelDriver from "./model/AliceModelDriver.ts";
import * as AliceRuntime from "./runtime/AliceRuntime.ts";
import * as AliceService from "./runtime/AliceService.ts";

import * as AlicePrompts from "./context/AlicePrompts.ts";
import * as AliceExperiences from "./memory/AliceExperiences.ts";
import * as AliceUnderstanding from "./memory/AliceUnderstanding.ts";
import * as AliceMatters from "./memory/AliceMatters.ts";
import * as AliceMemory from "./memory/AliceMemory.ts";
import * as AliceMemoryIndex from "./memory/AliceMemoryIndex.ts";

import * as AliceNotes from "./workspace/AliceNotes.ts";
import * as AliceWorkObjects from "./workspace/AliceWorkObjects.ts";

const layerRuntime = AliceRuntime.layer.pipe(
  Layer.provideMerge(AliceService.layer),
  Layer.provideMerge(AliceRunControl.layer),
  Layer.provideMerge(AliceActionGate.layer),
  Layer.provideMerge(AliceHooks.layer),
);

const providePersistence = <A, E, R>(layer: Layer.Layer<A, E, R>) =>
  layer.pipe(
    Layer.provideMerge(AliceWorkPolicy.layer),
    Layer.provide(AliceWorkerScheduler.layer),
    Layer.provideMerge(AliceNotes.layer.pipe(Layer.provide(AliceWorkObjects.layer))),
    Layer.provideMerge(
      Layer.mergeAll(AliceUnderstanding.layer, AliceMemory.layer, AliceMatters.layer),
    ),
    Layer.provideMerge(Layer.merge(AliceExperiences.layer, AliceMemoryIndex.layer)),
    Layer.provide(AlicePrompts.layer),
    Layer.provideMerge(AliceStore.layer.pipe(Layer.provideMerge(AuthSessions.layer))),
    Layer.provideMerge(Layer.merge(AliceRunStore.layer, AliceOutbox.layer)),
  );

export const layerServices = providePersistence(layerRuntime);

export const layerServicesWithDelegation = providePersistence(
  layerRuntime.pipe(Layer.provideMerge(AliceDelegation.layer)),
);

export const layer = layerServicesWithDelegation.pipe(
  Layer.provide(AliceModelDriver.layer),
  Layer.provide(
    AliceMcp.layer.pipe(
      Layer.provide(AliceMcp.layerConnector),
      Layer.provide(ServerSecretStore.layer),
    ),
  ),
);
