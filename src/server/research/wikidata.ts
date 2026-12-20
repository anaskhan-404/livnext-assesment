import { randomUUID } from "node:crypto";
import { z } from "zod";
import { publicWebsiteUrlSchema, type ResearchRequest } from "../../lib/contracts";
import type { PublishEvidence } from "../db/repository";
import { checkProviderResponse, readBody, ResearchError } from "./responses";

const entityId = z.string().regex(/^Q[1-9][0-9]*$/);
const searchResult = z.object({ search: z.array(z.object({ id: entityId })).max(5) });
const statement = z.object({
  rank: z.enum(["normal", "preferred", "deprecated"]),
  mainsnak: z.object({ datavalue: z.object({ value: z.unknown() }).optional() }),
});
const entitiesResult = z.object({ entities: z.record(entityId, z.object({
  labels: z.object({ en: z.object({ value: z.string().max(300) }).optional() }).optional(),
  claims: z.record(z.string(), z.array(statement)).optional(),
  lastrevid: z.int().positive().optional(),
})) });

async function api(parameters: Record<string, string>, signal: AbortSignal) {
  const url = new URL("https://www.wikidata.org/w/api.php");
  url.search = new URLSearchParams({ format: "json", formatversion: "2", ...parameters }).toString();
  const response = await fetch(url, {
    signal, redirect: "error", cache: "no-store",
    headers: { "User-Agent": "LivnextResearch/1.0 (https://github.com/anaskhan-404/livnext-assesment)", Accept: "application/json" },
  });
  await checkProviderResponse(response);
  const data = await readBody(response);
  if (z.object({ error: z.unknown().optional() }).safeParse(data).data?.error) throw new ResearchError("provider_unavailable");
  return data;
}

type Entity = z.infer<typeof entitiesResult>["entities"][string];
function values(entity: Entity, property: string) {
  const usable = (entity.claims?.[property] ?? []).filter((item) => item.rank !== "deprecated");
  const preferred = usable.filter((item) => item.rank === "preferred");
  return (preferred.length ? preferred : usable).map((item) => item.mainsnak.datavalue?.value);
}

function label(entity: Entity | undefined) {
  return entity?.labels?.en?.value.replace(/\s+/g, " ").trim().slice(0, 160);
}

function matchingWebsite(value: unknown, target: URL) {
  const parsed = publicWebsiteUrlSchema.safeParse(value);
  if (!parsed.success) return false;
  const official = new URL(parsed.data);
  if (official.hostname.replace(/^www\./, "") !== target.hostname.replace(/^www\./, "")) return false;
  const base = official.pathname.replace(/\/$/, "");
  return (!base || target.pathname === base || target.pathname.startsWith(base + "/")) &&
    [...official.searchParams].every(([key, item]) => target.searchParams.get(key) === item);
}

export async function wikidataEvidence(input: ResearchRequest, parent: AbortSignal): Promise<PublishEvidence[]> {
  // Wikidata records cover organizations. A branch must have its own corroboration.
  if (input.locationHint) return [];
  const target = new URL(input.websiteUrl);
  const host = target.hostname.replace(/^www\./, "");
  if (["sites.google.com", "linktr.ee", "medium.com", "github.com"].includes(host)) return [];
  const query = input.businessNameHint ?? host.split(".")[0].replaceAll("-", " ");
  const signal = AbortSignal.any([parent, AbortSignal.timeout(7000)]);
  const { search } = searchResult.parse(await api({
    action: "wbsearchentities", search: query, language: "en", type: "item", limit: "5",
  }, signal));
  if (!search.length) return [];
  const { entities } = entitiesResult.parse(await api({
    action: "wbgetentities", ids: search.map((hit) => hit.id).join("|"), props: "labels|claims|info", languages: "en",
  }, signal));
  const matches = Object.entries(entities).filter(([, item]) => values(item, "P856").some((url) => matchingWebsite(url, target)));
  if (matches.length !== 1) return [];
  const [[id, item]] = matches;
  const name = label(item);
  if (!name) return [];
  const years = [...new Set(values(item, "P571").flatMap((value) => {
    const parsed = z.object({ time: z.string(), precision: z.int().min(9) }).safeParse(value);
    const year = parsed.success ? /^\+(\d{4})-/.exec(parsed.data.time)?.[1] : undefined;
    return year && Number(year) > 0 && Number(year) <= new Date().getUTCFullYear() ? [year] : [];
  }))];
  const properties = [{ key: "P159", phrase: "is listed with headquarters in" }, { key: "P452", phrase: "is classified under" }];
  const facts = properties.flatMap(({ key, phrase }) => {
    const ids = [...new Set(values(item, key).flatMap((value) => {
      const parsed = z.object({ id: entityId }).safeParse(value);
      return parsed.success ? [parsed.data.id] : [];
    }))];
    return ids.length === 1 ? [{ id: ids[0], phrase }] : [];
  });
  const text = years.length === 1 ? [`${name} was founded in ${years[0]}.`] : [];
  if (facts.length) {
    const result = await api({
      action: "wbgetentities", ids: facts.map((fact) => fact.id).join("|"), props: "labels", languages: "en",
    }, signal).then((data) => entitiesResult.parse(data)).catch(() => null);
    for (const fact of facts) {
      const detail = label(result?.entities[fact.id]);
      if (detail) text.push(`${name} ${fact.phrase} ${detail}.`);
    }
  }
  if (!text.length) return [];
  const source: PublishEvidence["source"] = {
    sourceId: randomUUID(),
    url: item.lastrevid ? `https://www.wikidata.org/w/index.php?oldid=${item.lastrevid}` : `https://www.wikidata.org/wiki/${id}`,
    title: `${name} | Wikidata`, kind: "directory", observedAt: null,
    retrievedAt: new Date().toISOString(), provider: "wikidata",
  };
  return [`${name} lists ${host} as its official website.`, ...text].map((line) => ({
    id: randomUUID(), source, text: line,
    permissions: { process: true, retain: true, display: true, index: true, export: true },
  }));
}
