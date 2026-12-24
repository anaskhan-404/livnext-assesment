import {
  chatResultSchema, publishedClaimSchema,
  type ChatRequest, type ChatResult, type Citation, type PublishedClaim,
} from "../../lib/contracts";
import type { ChatContext } from "../db/types";

type AvailableContext = Extract<ChatContext, { chatAvailable: true }>;

const copy = {
  en: {
    warm: "Happy to help.", formal: "According to the published research,",
    missing: "I don’t have verified information to answer that question.",
    conflict: "The sources disagree. Please confirm these details with the business.",
    location: "Which branch or location do you mean?",
  },
  es: {
    warm: "Con gusto.", formal: "Según la investigación publicada,",
    missing: "No tengo información verificada para responder a esa pregunta.",
    conflict: "Las fuentes discrepan. Confirme los detalles con la empresa.",
    location: "¿A qué sucursal se refiere?",
  },
  fr: {
    warm: "Avec plaisir.", formal: "Selon les recherches publiées,",
    missing: "Je n’ai pas de données vérifiées pour répondre à cette question.",
    conflict: "Les sources se contredisent. Veuillez confirmer ces détails auprès de l’entreprise.",
    location: "De quel établissement s’agit-il ?",
  },
  ur: {
    warm: "ضرور۔", formal: "شائع شدہ تحقیق کے مطابق،",
    missing: "اس سوال کا جواب دینے کے لیے تصدیق شدہ معلومات دستیاب نہیں ہیں۔",
    conflict: "ذرائع میں اختلاف ہے۔ براہ کرم کاروبار سے تصدیق کریں۔",
    location: "آپ کی مراد کون سی شاخ یا جگہ ہے؟",
  },
};

const topics = {
  hours: /\b(hours?|opening|open|close[sd]?|closing|schedule|times?|horarios?|horaires?)\b/i,
  pricing: /\b(pric(?:e|es|ing)|costs?|fees?|rates?|charge[sd]?|much|precios?|prix)\b/i,
  contact: /\b(contact|phone|telephone|call|email|reach|number|teléfono|téléphone)\b/i,
  location: /\b(where|address|located|locations?|branch(?:es)?|directions?|dirección|adresse)\b/i,
  services: /\b(services?|offer(?:ings?|s)?|provide[sd]?|servicios?)\b/i,
  products: /\b(products?|sell[sd]?|menu|productos?|produits?)\b/i,
};

function words(text: string) {
  return text.normalize("NFKC").toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [];
}

function singular(word: string) {
  if (/^[a-z]{3,}ies$/.test(word)) return word.slice(0, -3) + "y";
  if (/^[a-z]{4,}(?:ches|shes|sses|xes|zes)$/.test(word)) return word.slice(0, -2);
  if (/^[a-z]{4,}[^sui]s$/.test(word)) return word.slice(0, -1);
  return word;
}

const common = new Set(words(
  "can could would will should you please about find tell show more details information business company their they that what whats this which does have has offer there your with from when how are the and for any who available where give know help want need overview summary its list",
));

function rankClaims(context: AvailableContext, message: string) {
  const sought = Object.entries(topics).filter(([, pattern]) => pattern.test(message));
  const ignored = new Set([...common, ...words(context.businessName), ...words(context.locationName ?? "")]);
  const keywords = Array.from(new Set(words(message).filter((w) =>
    w.length > 2 && !ignored.has(w) && !sought.some(([, pattern]) => pattern.test(w)),
  ).map(singular)));
  const overview = !sought.length && !keywords.length && /\b(about|what|who|overview|summary|business|company)\b/i.test(message);
  const candidates: { claim: PublishedClaim; score: number }[] = [];
  for (const raw of context.claims) {
    const checked = publishedClaimSchema.safeParse(raw);
    if (!checked.success) continue;
    const claim = checked.data;
    const tokens = new Set(words(claim.statement).map(singular));
    const matches = keywords.filter((w) => tokens.has(w)).length;
    const topical = sought.some(([kind, pattern]) => kind === claim.kind || pattern.test(claim.statement));
    if (sought.length && !topical) continue;
    if (keywords.length && matches !== keywords.length) continue;
    if (!overview && !topical && !matches) continue;
    const passage = context.passages.some((p) => p.text === claim.statement &&
      claim.citations.some((c) => c.sourceId === p.citation.sourceId));
    candidates.push({ claim, score: matches + Number(topical) * 2 + Number(claim.kind === "description") + Number(passage) });
  }
  return candidates.sort((a, b) => b.score - a.score).map((entry) => entry.claim);
}

function chatLabels(context: AvailableContext) {
  const lang = context.profile.language.toLowerCase().split("-")[0];
  return copy[lang as keyof typeof copy] ?? copy.en;
}

export function chatStatusReply(context: AvailableContext, status: Exclude<ChatResult["status"], "answered">) {
  const key = { insufficient_evidence: "missing", needs_location: "location", conflicting_evidence: "conflict" } as const;
  return chatLabels(context)[key[status]];
}

export function composeAnswer(context: AvailableContext, request: ChatRequest): ChatResult {
  const profile = context.profile;
  const labels = chatLabels(context);
  const citations: Citation[] = [];
  const result = (status: ChatResult["status"], answer: string) => chatResultSchema.parse({
    status, answer, snapshotId: context.snapshotId, agentProfileVersion: context.profileVersion, citations,
  });
  if ((request.locationId && request.locationId !== context.locationId) ||
      (!context.locationId && /\b(nearest|near me|local branch|this branch|which branch)\b/i.test(request.message))) {
    return result("needs_location", labels.location);
  }
  const ranked = rankClaims(context, request.message);
  if (!ranked.length) return result("insufficient_evidence", labels.missing);
  const conflicting = ranked.filter((claim) => claim.status === "conflicting");
  const count = { concise: 1, balanced: 3, detailed: 6 }[profile.verbosity];
  const selected = conflicting.length ? context.claims.filter((claim) =>
    claim.status === "conflicting" && conflicting.some((c) => c.kind === claim.kind),
  ) : ranked.slice(0, count);
  const bullets = selected.length > 1 && /\b(bullet|list|bullets)\b/i.test(profile.styleGuidance);
  const lines = selected.map((claim) => {
    const markers = claim.citations.map((citation) => {
      let index = citations.findIndex((c) => c.sourceId === citation.sourceId);
      if (index === -1) index = citations.push(citation) - 1;
      return "[" + (index + 1) + "]";
    });
    return (bullets ? "• " : "") + claim.statement + " " + markers.join(" ");
  });
  if (conflicting.length) return result("conflicting_evidence", [labels.conflict, ...lines].join("\n"));
  if (profile.tone === "warm") lines.unshift(labels.warm);
  else if (profile.tone !== "direct" && profile.formality === "formal") lines.unshift(labels.formal);
  return result("answered", lines.join("\n"));
}
