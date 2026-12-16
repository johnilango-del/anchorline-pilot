import { createHash, timingSafeEqual } from "node:crypto";
import { env } from "./config";
import { runPilot } from "./run";
import type { RunKind } from "./types";

const hash = (s: string) => createHash("sha256").update(s).digest();

export async function handleCron(req: Request, kind: RunKind): Promise<Response> {
  let secret: string;
  try {
    secret = env("CRON_SECRET");
  } catch {
    return Response.json({ error: "CRON_SECRET is not set" }, { status: 500 });
  }
  if (!timingSafeEqual(hash(req.headers.get("authorization") ?? ""), hash(`Bearer ${secret}`))) {
    return Response.json({ error: "Not allowed" }, { status: 401 });
  }
  const result = await runPilot(kind);
  return Response.json(result, { status: result.status === "failed" ? 500 : 200 });
}
