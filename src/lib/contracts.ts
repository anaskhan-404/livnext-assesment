import { z } from "zod";

const reservedSuffixes = new Set(["example", "internal", "invalid", "local", "localhost", "onion", "test"]);

export const publicWebsiteUrlSchema = z.string().trim().max(2048).transform((value, ctx) => {
  try {
    const url = new URL(value);
    const host = url.hostname.replace(/\.$/, "");
    const labels = host.split(".");
    const suffix = labels.at(-1) ?? "";
    if (
      ["http:", "https:"].includes(url.protocol) && !url.username && !url.password && !url.port &&
      labels.length > 1 && /^[a-z][a-z0-9-]+$/i.test(suffix) && !reservedSuffixes.has(suffix) &&
      labels.every((label) => /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/i.test(label))
    ) {
      url.hostname = host;
      url.hash = "";
      return url.href;
    }
  } catch {
    // Malformed URLs use the same validation message.
  }
  ctx.addIssue({ code: "custom", message: "Enter a public HTTP or HTTPS website URL." });
  return z.NEVER;
});

export const agentTones = ["neutral", "warm", "direct"] as const;
export const agentFormalities = ["professional", "casual", "formal"] as const;
export const agentVerbosities = ["concise", "balanced", "detailed"] as const;

export const agentProfileSchema = z.strictObject({
  displayName: z.string().trim().min(1).max(80),
  language: z.string().trim().regex(/^[A-Za-z]{2,8}(?:-[A-Za-z0-9]{1,8}){0,4}$/),
  tone: z.enum(agentTones),
  formality: z.enum(agentFormalities),
  verbosity: z.enum(agentVerbosities),
  styleGuidance: z.string().trim().max(500),
});
export type AgentProfile = z.infer<typeof agentProfileSchema>;
export const defaultAgentProfile: AgentProfile = {
  displayName: "Research Assistant",
  language: "en",
  tone: "neutral",
  formality: "professional",
  verbosity: "balanced",
  styleGuidance: "",
};

export const agentProfilePatchSchema = agentProfileSchema.partial().extend({
  expectedVersion: z.number().int().positive(),
}).refine(({ expectedVersion, ...patch }) => expectedVersion > 0 && Object.keys(patch).length > 0, {
  message: "Include at least one profile field to update.",
});

export const researchRequestSchema = z.strictObject({
  websiteUrl: publicWebsiteUrlSchema,
  businessNameHint: z.string().trim().min(1).max(160).optional(),
  locationHint: z.string().trim().min(1).max(160).optional(),
  agentProfile: agentProfileSchema.partial().optional(),
});
export type ResearchRequest = z.infer<typeof researchRequestSchema>;

const dateTime = z.iso.datetime();
export const runStateSchema = z.enum(["queued", "running", "ready", "partial", "needs_input", "failed"]);
export const researchAdmissionSchema = z.strictObject({
  runId: z.uuid(),
  businessId: z.uuid(),
  websiteUrl: z.string(),
  businessNameHint: z.string().nullable(),
  locationHint: z.string().nullable(),
  acceptedAt: dateTime,
  deadlineAt: dateTime,
  status: runStateSchema,
});
export type ResearchAdmission = z.infer<typeof researchAdmissionSchema>;

export const sourceKindSchema = z.enum(["official", "directory", "publication", "review", "other"]);
export type SourceKind = z.infer<typeof sourceKindSchema>;
export const citationSchema = z.strictObject({
  sourceId: z.uuid(),
  url: publicWebsiteUrlSchema,
  title: z.string(),
  kind: sourceKindSchema,
  observedAt: z.string().nullable(),
  retrievedAt: dateTime,
});
export type Citation = z.infer<typeof citationSchema>;

export const publishedClaimSchema = z.strictObject({
  id: z.uuid(),
  kind: z.string().min(1).max(80),
  statement: z.string(),
  status: z.enum(["supported", "conflicting"]),
  citations: z.array(citationSchema).min(1),
});
export type PublishedClaim = z.infer<typeof publishedClaimSchema>;

export const connectorOutcomeSchema = z.strictObject({
  status: z.enum(["pending", "running", "succeeded", "timed_out", "unavailable", "skipped"]),
  evidenceCount: z.number().int().nonnegative(),
  reasonCode: z.string().optional(),
});
export type ConnectorOutcome = z.infer<typeof connectorOutcomeSchema>;

export const researchRunStatusSchema = researchAdmissionSchema.extend({
  connectors: z.strictObject({ official: connectorOutcomeSchema, external: connectorOutcomeSchema }),
  coverage: z.strictObject({ missing: z.array(z.string()), limitations: z.array(z.string()) }),
  snapshot: z.strictObject({
    snapshotId: z.uuid(),
    businessName: z.string(),
    locationId: z.uuid().nullable(),
    locationName: z.string().nullable(),
    publishedAt: dateTime,
    claims: z.array(publishedClaimSchema),
    citations: z.array(citationSchema),
    chatAvailable: z.boolean(),
    pdfStatus: z.enum(["pending", "ready", "failed"]),
  }).optional(),
  agentProfile: z.strictObject({ profile: agentProfileSchema, version: z.number().int().positive() }),
});
export type ResearchRunStatus = z.infer<typeof researchRunStatusSchema>;

export const chatHistoryLimit = 3;
export const chatHistoryQuestionLimit = 200;

export const chatRequestSchema = z.strictObject({
  message: z.string().trim().min(1).max(2000),
  previousQuestions: z.array(z.string().trim().min(1).max(chatHistoryQuestionLimit)).max(chatHistoryLimit).optional(),
  snapshotId: z.uuid().optional(),
  locationId: z.uuid().optional(),
});
export type ChatRequest = z.infer<typeof chatRequestSchema>;

export const chatResultSchema = z.strictObject({
  answer: z.string(),
  status: z.enum(["answered", "insufficient_evidence", "conflicting_evidence", "needs_location"]),
  snapshotId: z.uuid(),
  agentProfileVersion: z.number().int().positive(),
  citations: z.array(citationSchema),
});
export type ChatResult = z.infer<typeof chatResultSchema>;

export const workspaceChatRequestSchema = chatRequestSchema.pick({ message: true, previousQuestions: true }).extend({
  contextSnapshotId: z.uuid().optional(),
});
export type WorkspaceChatRequest = z.infer<typeof workspaceChatRequestSchema>;

export const workspaceChatResultSchema = z.discriminatedUnion("kind", [
  z.strictObject({ kind: z.literal("clarification"), message: z.string() }),
  z.strictObject({
    kind: z.literal("result"),
    result: chatResultSchema,
    report: z.strictObject({
      businessId: z.uuid(), businessName: z.string(), locationName: z.string().nullable(),
      publishedAt: dateTime, downloadAvailable: z.boolean(),
    }),
  }),
]);
export type WorkspaceChatResult = z.infer<typeof workspaceChatResultSchema>;
