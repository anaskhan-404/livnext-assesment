export function researchProvider() {
  if (process.env.GEMINI_API_KEY?.trim()) return "gemini";
  if (process.env.OPENAI_API_KEY?.trim()) return "openai";
  return null;
}

export function missingResearchSettings() {
  const missing = [];
  if (!process.env.DATABASE_WORKER_URL?.trim()) missing.push("DATABASE_WORKER_URL");
  if (!researchProvider()) missing.push("GEMINI_API_KEY or OPENAI_API_KEY");
  if (!process.env.RESEARCH_ALLOWED_DOMAINS?.trim()) missing.push("RESEARCH_ALLOWED_DOMAINS");
  return missing;
}
