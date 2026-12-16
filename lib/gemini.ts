import { GoogleGenAI, ThinkingLevel } from "@google/genai";
import { env, GEMINI_FALLBACK_MODEL, GEMINI_MODEL, GEMINI_PRICE_PER_MILLION, safeError } from "./config";
import { db, must } from "./db";
import { sleep } from "./http";

/** One JSON-only question to Gemini. Records its cost; retries temporary failures. */
export async function askJson<T>(o: {
  purpose: string; system: string; input: string; schema: object;
  runId: number | null; thinking: "low" | "medium"; deadline: number;
}): Promise<T> {
  const ai = new GoogleGenAI({ apiKey: env("GEMINI_API_KEY") });
  const models = [GEMINI_MODEL, GEMINI_MODEL, GEMINI_FALLBACK_MODEL];
  let last: unknown = new Error("no time left for the AI call");
  for (let i = 0; i < models.length; i++) {
    const timeLeft = o.deadline - Date.now();
    if (timeLeft < 8_000) break;
    if (i) await sleep(2000 * i);
    try {
      const res = await ai.models.generateContent({
        model: models[i],
        contents: o.input,
        config: {
          systemInstruction: o.system,
          responseMimeType: "application/json",
          responseJsonSchema: o.schema,
          maxOutputTokens: 30_000,
          thinkingConfig: { thinkingLevel: o.thinking === "low" ? ThinkingLevel.LOW : ThinkingLevel.MEDIUM },
          abortSignal: AbortSignal.timeout(Math.min(75_000, timeLeft)),
        },
      });
      const u = res.usageMetadata;
      const input = u?.promptTokenCount ?? 0;
      const output = (u?.candidatesTokenCount ?? 0) + (u?.thoughtsTokenCount ?? 0);
      const cost = (input * GEMINI_PRICE_PER_MILLION.input + output * GEMINI_PRICE_PER_MILLION.output) / 1e6;
      if (o.runId !== null) {
        // A problem recording the cost must not throw away the answer.
        await must(db().from("costs").insert({
          run_id: o.runId, purpose: o.purpose, model: models[i],
          input_tokens: input, output_tokens: output, est_cost_usd: cost,
        }).select("id")).catch((e) => console.error("cost not recorded", safeError(e)));
      }
      return JSON.parse(res.text ?? "") as T;
    } catch (e) {
      last = e;
      console.error(`Gemini attempt ${i + 1} failed:`, safeError(e));
    }
  }
  throw new Error(`Gemini: ${safeError(last)}`);
}
