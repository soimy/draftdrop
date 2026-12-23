import { Hono } from "hono";
import { canAdmin, resolveActor } from "./lib/auth";
import { runDailyMaintenance } from "./lib/storage";
import { authRoutes } from "./routes/auth";
import { commentRoutes } from "./routes/comments";
import { itemRoutes } from "./routes/items";
import { cdnMediaRoutes, mediaRoutes } from "./routes/media";
import { projectRoutes } from "./routes/projects";
import { relationRoutes } from "./routes/relations";

const app = new Hono<{ Bindings: Env }>();

// Default anti-crawler & security headers on all Worker-handled responses
app.use("*", async (c, next) => {
  await next();
  c.header("X-Robots-Tag", "noindex, nofollow");
  c.header("X-Content-Type-Options", "nosniff");
});

app.get("/robots.txt", (c) => {
  return c.text("User-agent: *\nDisallow: /p/\nDisallow: /api/\nDisallow: /media/\nDisallow: /cdn-media/\n");
});

app.get("/api/health", (c) => c.json({ ok: true, service: "draftdrop" }));

app.post("/api/admin/maintenance", async (c) => {
  const actor = await resolveActor(c.req.raw, c.env, c.executionCtx);
  if (!canAdmin(actor)) {
    return c.json({ error: "Admin authorization required" }, 403);
  }
  const summary = await runDailyMaintenance(c.env);
  return c.json({ ok: true, summary });
});

app.route("/api/auth", authRoutes);
app.route("/api/projects", projectRoutes);
app.route("/api/projects", itemRoutes);
app.route("/api/projects", relationRoutes);
app.route("/api/projects", commentRoutes);
app.route("/media", mediaRoutes);
app.route("/cdn-media", cdnMediaRoutes);

app.all("/api/*", (c) => c.json({ error: "Not found" }, 404));

app.all("*", async (c) => {
  return c.env.ASSETS.fetch(c.req.raw);
});

app.onError((err, c) => {
  const message = err instanceof Error ? err.message : String(err);
  console.error(
    JSON.stringify({
      event: "unhandled_worker_error",
      path: new URL(c.req.url).pathname,
      method: c.req.method,
      error: message,
    }),
  );
  return c.json({ error: "Internal server error" }, 500);
});

export default {
  async fetch(request: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
    return app.fetch(request, env, ctx);
  },
  async scheduled(_controller: ScheduledController, env: Env, ctx: ExecutionContext): Promise<void> {
    ctx.waitUntil(runDailyMaintenance(env));
  },
} satisfies ExportedHandler<Env>;
