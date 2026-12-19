import { z } from "zod";
import {
  CompartmentIdSchema,
  IdSchema,
  NonNegativeEpochMsSchema,
  SpaceIdSchema,
} from "./common.ts";

export const PROVENANCE_RELATIONS = [
  "derived_from",
  "supersedes",
  "supports",
  "contradicts",
] as const;

export const ProvenanceRelationSchema = z.enum(PROVENANCE_RELATIONS);
export type ProvenanceRelation = z.infer<typeof ProvenanceRelationSchema>;

export const MemoryProvenanceLinkInputSchema = z
  .object({
    targetMemoryId: IdSchema,
    relation: ProvenanceRelationSchema,
    andGroup: z.number().int().min(0).max(32).default(0),
  })
  .strict();
export type MemoryProvenanceLinkInput = z.infer<typeof MemoryProvenanceLinkInputSchema>;

export const MemoryProvenanceEdgeSchema = z
  .object({
    id: IdSchema,
    compartmentId: CompartmentIdSchema,
    srcKind: z.literal("memory"),
    srcId: IdSchema,
    srcLineageId: IdSchema,
    dstKind: z.literal("memory"),
    dstId: IdSchema,
    dstCompartmentId: CompartmentIdSchema,
    relation: ProvenanceRelationSchema,
    andGroup: z.number().int().min(0).max(32),
    truthRecordId: IdSchema.nullable(),
    createdAtMs: NonNegativeEpochMsSchema,
  })
  .strict();
export type MemoryProvenanceEdge = z.infer<typeof MemoryProvenanceEdgeSchema>;

export const CreateMemoryLineageInputSchema = z
  .object({
    sourceMemoryId: IdSchema,
    spaceId: SpaceIdSchema.nullable().optional(),
    links: z.array(MemoryProvenanceLinkInputSchema).min(1).max(16),
    inheritPriorLinks: z.boolean().default(true),
    note: z.string().trim().min(1).max(500).optional(),
  })
  .strict();
export type CreateMemoryLineageInput = z.infer<typeof CreateMemoryLineageInputSchema>;

export const MemoryClosureResultSchema = z
  .object({
    memoryId: IdSchema,
    truthRecordId: IdSchema.nullable(),
    verifiedTruth: z.boolean(),
    justified: z.boolean(),
    clean: z.boolean(),
    authorized: z.boolean(),
    publishable: z.boolean(),
    forbiddenAncestorsDetected: z.number().int().nonnegative(),
    note: z.string().trim().min(1).max(500),
  })
  .strict();
export type MemoryClosureResult = z.infer<typeof MemoryClosureResultSchema>;
