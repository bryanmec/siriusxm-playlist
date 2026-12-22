import { Hono } from "hono";
import { getHealthSummary } from "../../db/queries";
import type { WorkerEnv } from "../../db/types";

export const healthRoutes = new Hono<{ Bindings: WorkerEnv }>();

healthRoutes.get("/health", async (c) => {
  try {
    const summary = await getHealthSummary(c.env.DB);
    return c.json(summary);
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    console.error(JSON.stringify({ message: "health check failed", error: message }));
    return c.json(
      {
        ok: false,
        db_connected: false,
        error: message,
      },
      500,
    );
  }
});
