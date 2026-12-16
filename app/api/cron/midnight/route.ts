import { handleCron } from "@/lib/cron";

export const maxDuration = 300;
export const dynamic = "force-dynamic";

export const GET = (req: Request) => handleCron(req, "midnight");
