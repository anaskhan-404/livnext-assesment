import { z } from "zod";
import { citationSchema, type AgentProfile, type Citation, type PublishedClaim } from "../../lib/contracts";

const timestamp = z.iso.datetime();
const identifier = z.uuid();

export const claimedJobSchema = z.strictObject({
  tenantId: identifier,
  runId: identifier,
  businessId: identifier,
  leaseToken: identifier,
  generation: z.number().int().positive(),
  acceptedAt: timestamp,
  deadlineAt: timestamp,
  leaseExpiresAt: timestamp,
  websiteUrl: z.string(),
  businessNameHint: z.string().optional(),
  locationHint: z.string().optional(),
});
export type ClaimedJob = z.infer<typeof claimedJobSchema>;

export const coverageSchema = z.strictObject({
  missing: z.array(z.string().max(500)).max(24),
  limitations: z.array(z.string().max(500)).max(24),
});
export type Coverage = z.infer<typeof coverageSchema>;

const publishEvidenceSchema = z.strictObject({
  id: identifier,
  source: citationSchema.extend({ provider: z.string().min(1).max(80) }),
  text: z.string().min(1).max(10000),
  permissions: z.strictObject({
    display: z.boolean(),
    process: z.boolean(),
    retain: z.boolean(),
    export: z.boolean(),
    index: z.boolean(),
  }),
});
export type PublishEvidence = z.infer<typeof publishEvidenceSchema>;

const publishClaimSchema = z.strictObject({
  id: identifier,
  kind: z.string().min(1).max(80),
  statement: z.string().trim().min(1).max(2000),
  status: z.enum(["supported", "conflicting"]),
  evidenceIds: z.array(identifier).min(1).max(20),
});
export type PublishClaim = z.infer<typeof publishClaimSchema>;

export const publishRevisionSchema = z.strictObject({
  status: z.enum(["ready", "partial"]),
  businessName: z.string().trim().min(1).max(200),
  locationName: z.string().trim().min(1).max(200).nullable(),
  coverage: coverageSchema,
  chatAvailable: z.boolean(),
  evidence: z.array(publishEvidenceSchema).max(100),
  claims: z.array(publishClaimSchema).max(100),
});
export type PublishRevision = z.infer<typeof publishRevisionSchema>;

export type ChatContext =
  | { chatAvailable: false }
  | {
      chatAvailable: true;
      snapshotId: string;
      businessName: string;
      locationName: string | null;
      locationId: string | null;
      profile: AgentProfile;
      profileVersion: number;
      claims: PublishedClaim[];
      passages: { text: string; citation: Citation; claimIds?: string[] }[];
    };
