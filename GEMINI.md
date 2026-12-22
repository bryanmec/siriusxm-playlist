# Workspace Rules — xm-sync (Self-Hosted xmplaylist Clone)

## Target Environment & Stack
- **Project Name:** `xm-sync`
- **OS / Shell:** Windows 11 using Windows PowerShell. Provide all CLI commands in PowerShell-compatible syntax (no bash-only `&&`, `export`, or heredocs).
- **Platform:** Cloudflare Workers Paid ($5/mo), Cloudflare D1 (SQLite + FTS5), Workers Static Assets, and Cron Triggers.
- **Language:** TypeScript (strict mode) for both Worker backend and frontend.
- **Router:** Use `hono` for routing across `/api/*`, `/mcp`, and OAuth endpoints.
- **Frontend:** React + Vite + Tailwind CSS built into `dist/` and served via Workers Static Assets (`[assets]` in `wrangler.toml`).

## Hard Guardrails
1. **Cost & CPU Safety:** Always configure `limits = { cpu_ms = 5000 }` in `wrangler.toml` so no loop or bad request can trigger unexpected overages.
2. **xmplaylist API Etiquette:**
   - Always send the header `User-Agent: xm-sync/1.0`.
   - Never scrape HTML pages; use only public JSON endpoints (`/api/station/{slug}` and `/api/feed`).
   - Implement exponential backoff on HTTP `429` or `5xx` responses, add a polite delay (~250–500 ms) between paginated backfill requests, and cap per-run pagination so a single Cron invocation never hammers the upstream API.
   - Parse payloads defensively (timestamps, artist/title strings, album art, and optional Spotify IDs/URLs).
3. **Non-Destructive Channel History:**
   - Removing a channel MUST ONLY disable syncing (`sync_enabled = 0`, `removed_at = <now>`). Never delete historical rows from `plays` when a channel is removed.
   - Archived channels must remain queryable in `/api/plays`, `/api/charts`, CSV exports, and MCP tools.
4. **Database Hygiene:**
   - All D1 queries must use parameterized bindings (`.bind(...)`). Never interpolate user input into SQL.
   - Store all timestamps in UTC epoch milliseconds (`INTEGER`) in D1. Handle timezone conversions (default `America/Chicago`) in query helpers and UI display.
   - Keep `plays_fts` synchronized automatically via SQLite triggers, never manual dual-writes.
5. **MCP Protocol Requirements:**
   - Implement MCP over **Streamable HTTP** (`POST /mcp`, JSON-RPC 2.0). Do NOT use legacy SSE transport.
   - Secure `/mcp` with stateless Web Crypto HMAC-SHA256 single-user OAuth 2.0 + PKCE (`S256`), passphrase verification, and strict redirect URI validation for Gemini Connectors.
6. **Security & Secrets:**
   - Never hardcode secrets in `wrangler.toml` or source code. Use `.dev.vars` locally (gitignored) and `wrangler secret put` in production.
   - Design the Web UI and `/api/*` routes to sit behind Cloudflare Access in production, with an optional `ADMIN_API_TOKEN` fallback for local development.

## Coding & Verification Standards
- Keep modules cleanly separated: `src/worker/` (HTTP/Cron), `src/db/` (D1 queries), `src/ingest/` (xmplaylist client & backfill engine), `src/mcp/` (OAuth + MCP tools), and `src/web/` (React UI).
- Before finishing any phase, verify TypeScript compiles (`npm run typecheck`), D1 migrations apply cleanly locally (`npx wrangler d1 migrations apply xm-sync-db --local`), and smoke tests pass.