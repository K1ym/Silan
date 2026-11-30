// @effect-diagnostics anyUnknownInErrorContext:off layerMergeAllWithDependencies:off - Alchemy provider helpers expose framework-owned any requirements.
import * as Alchemy from "alchemy";
import * as Output from "alchemy/Output";
import * as Axiom from "@alchemy.run/axiom";
import * as Cloudflare from "@alchemy.run/cloudflare";
import * as Drizzle from "@alchemy.run/drizzle";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Planetscale from "@alchemy.run/planetscale";

import { PublishClientConfig, tokenDigest } from "./src/clientConfig.ts";
import * as RelayDb from "./src/db.ts";
import { MobileSourceMapsUploadCredentials, RelayObservability } from "./src/observability.ts";
import { isPreviewStage } from "./src/previewStages.ts";
import { PreviewTunnelSweep, PreviewTunnelSweepProvider } from "./src/previewTunnelSweep.ts";
import { ManagedEndpointZone, RelayApiZone, RelayDeploymentConfig } from "./src/zone.ts";
import * as RelayWorker from "./src/worker.ts";

export default Alchemy.Stack(
  "T3CodeRelay",
  {
    providers: Layer.mergeAll(
      Axiom.providers(),
      Cloudflare.providers(),
      Drizzle.providers(),
      Planetscale.providers(),
      PreviewTunnelSweepProvider(),
    ),
    state: Cloudflare.state(),
  },
  Effect.gen(function* () {
    const { stage } = yield* Alchemy.Stack;
    const db = yield* RelayDb.RelayDatabaseBackend;
    const managedEndpointZone = yield* ManagedEndpointZone.pipe(Effect.orDie);
    const relayApiZone = yield* RelayApiZone.pipe(Effect.orDie);
    const observability = yield* RelayObservability;
    const mobileSourceMapsUploadCredentials = yield* MobileSourceMapsUploadCredentials;
    const api = yield* RelayWorker.Api;
    if (isPreviewStage(stage)) {
      const { managedEndpointZoneName } = yield* RelayDeploymentConfig;
      yield* PreviewTunnelSweep("PreviewTunnelSweep", {
        stage,
        tunnelZoneName: managedEndpointZoneName,
        workerName: api.workerName,
      });
    }
    const axiomOutputs = Option.isSome(observability.axiom)
      ? {
          mobileTracingUrl: observability.axiom.value.traces.otelTracesEndpoint,
          mobileTracingDataset: observability.axiom.value.traces.name,
          mobileTracingToken: observability.axiom.value.mobileIngestToken.token,
          clientTracingUrl: observability.axiom.value.traces.otelTracesEndpoint,
          clientTracingDataset: observability.axiom.value.traces.name,
          clientTracingToken: observability.axiom.value.clientIngestToken.token,
        }
      : undefined;
    yield* PublishClientConfig(
      axiomOutputs
        ? {
            url: api.url,
            ...axiomOutputs,
            tokenDigest: Output.map(
              Output.all(axiomOutputs.mobileTracingToken, axiomOutputs.clientTracingToken),
              tokenDigest,
            ),
          }
        : {
            url: api.url,
            tokenDigest: "",
          },
    );

    return {
      databaseMode: db.mode,
      databaseName: db.databaseName,
      databaseBranchName: db.databaseBranchName,
      hyperdriveName: db.hyperdrive.name,
      workerName: api.workerName,
      url: api.url,
      relayApiZoneId: relayApiZone.zoneId,
      managedEndpointZoneId: managedEndpointZone.zoneId,
      ...(axiomOutputs && Option.isSome(observability.axiom)
        ? {
            ...axiomOutputs,
            mobileLogsDataset: observability.axiom.value.mobileLogs.name,
            mobileMetricsDataset: observability.axiom.value.mobileMetrics.name,
          }
        : {}),
      ...(Option.isSome(observability.mobileSourceMaps)
        ? { mobileSourceMapsBucket: observability.mobileSourceMaps.value.bucketName }
        : {}),
      ...(Option.isSome(mobileSourceMapsUploadCredentials)
        ? { mobileSourceMapsUploadCredentials: mobileSourceMapsUploadCredentials.value }
        : {}),
    };
  }).pipe(Effect.provide(RelayWorker.layer)),
);
