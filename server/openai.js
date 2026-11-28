import { getSetting } from "./db.js";
import { HttpError } from "./errors.js";
import { openSecret } from "./security.js";

export const DEFAULT_OPENAI_MODEL = "gpt-5.6-luna";

export function getOpenAIConfig(db) {
  const sealed = getSetting(db, "openai_api_key");
  const dashboardKey = sealed ? openSecret(sealed) : "";
  const environmentKey = String(process.env.OPENAI_API_KEY || "").trim();
  const key = dashboardKey || environmentKey;
  const model = String(getSetting(db, "openai_model") || process.env.OPENAI_MODEL || DEFAULT_OPENAI_MODEL).trim();
  return {
    key,
    model: model || DEFAULT_OPENAI_MODEL,
    source: dashboardKey ? "dashboard" : environmentKey ? "server environment" : "not configured",
  };
}

export async function requestOpenAI({ key, model, instructions, input, maxOutputTokens = 1000, fetcher = globalThis.fetch }) {
  let response;
  try {
    response = await fetcher("https://api.openai.com/v1/responses", {
      method: "POST",
      headers: { Authorization: `Bearer ${key}`, "Content-Type": "application/json" },
      signal: AbortSignal.timeout(25000),
      body: JSON.stringify({
        model,
        instructions,
        input,
        reasoning: { effort: "low" },
        max_output_tokens: maxOutputTokens,
        store: false,
      }),
    });
  } catch {
    throw new HttpError(502, "Could not reach OpenAI. Check portal internet access and try again.");
  }
  if (!response.ok) {
    if (response.status === 401 || response.status === 403) throw new HttpError(502, "OpenAI rejected the configured API key or project permissions.");
    if (response.status === 429) throw new HttpError(429, "OpenAI rate or usage limit reached. Check the API project quota and try again later.");
    throw new HttpError(502, `OpenAI returned an error (${response.status}). Try again later.`);
  }
  let result;
  try {
    result = await response.json();
  } catch {
    throw new HttpError(502, "OpenAI returned an unreadable response. Try again later.");
  }
  const text = typeof result?.output_text === "string"
    ? result.output_text.trim()
    : (result?.output || []).flatMap((item) => item.content || [])
      .filter((part) => part.type === "output_text" || part.type === "text")
      .map((part) => part.text || "").join("\n").trim();
  if (!text) throw new HttpError(502, "OpenAI did not return a text response. Try again.");
  return { text, result };
}
