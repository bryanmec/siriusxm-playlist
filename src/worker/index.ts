import { Hono } from "hono";
import type { WorkerEnv } from "../db/types";
import { runScheduledSync } from "../ingest/sync";
import { oauthRoutes } from "../mcp/oauth";
import { mcpRoutes } from "../mcp/server";
import { apiAuthMiddleware } from "./middleware/auth";
import { channelsRoutes } from "./routes/channels";
import { chartsRoutes } from "./routes/charts";
import { healthRoutes } from "./routes/health";
import { playsRoutes } from "./routes/plays";

const app = new Hono<{ Bindings: WorkerEnv }>();

app.onError((err, c) => {
  const message = err instanceof Error ? err.message : String(err);
  console.error(
    JSON.stringify({
      message: "unhandled worker error",
      path: new URL(c.req.url).pathname,
      method: c.req.method,
      error: message,
    }),
  );
  return c.json({ error: "Internal Server Error" }, 500);
});

// OAuth 2.0 discovery & PKCE endpoints + Streamable HTTP MCP endpoint
app.route("/", oauthRoutes);
app.route("/", mcpRoutes);

// Authenticated Web UI API endpoints
app.use("/api/*", apiAuthMiddleware);
app.route("/api", healthRoutes);
app.route("/api", playsRoutes);
app.route("/api", chartsRoutes);
app.route("/api", channelsRoutes);

app.all("/api/*", (c) => c.json({ error: "Not Found" }, 404));

// Fallback to Cloudflare Workers Static Assets (React SPA)
app.all("*", (c) => {
  return c.env.ASSETS.fetch(c.req.raw);
});

export default {
  fetch: app.fetch,
  async scheduled(
    controller: ScheduledController,
    env: WorkerEnv,
    ctx: ExecutionContext,
  ): Promise<void> {
    console.log(
      JSON.stringify({
        message: "cron triggered",
        cron: controller.cron,
        scheduled_time: controller.scheduledTime,
      }),
    );
    ctx.waitUntil(runScheduledSync(env));
  },
} satisfies ExportedHandler<WorkerEnv>;
