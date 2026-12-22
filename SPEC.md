# Project Specification: xm-sync (Self-Hosted xmplaylist Clone + Gemini MCP)

## 1. Overview
`xm-sync` is a self-hosted SiriusXM play-history archiver, web UI, and Gemini MCP server modeled after `xmplaylist.com`, running on a single **Cloudflare Workers Paid** deployment with **Cloudflare D1**.

### Core Capabilities
1. **Easy Multi-Channel Sync Management:** Starts with `siriusxmu` enabled, with a simple UI and MCP interface to add or remove channels at any time.
2. **Automatic Maximum History Backfill:** Adding a channel automatically walks backward through `xmplaylist.com`'s available history until the oldest available play is captured, while continuing to collect new plays going forward.
3. **Non-Destructive Channel Removal:** Removing a channel stops all future polling and backfilling for that channel while keeping 100% of its collected history intact and searchable.
4. **xmplaylist-Style Web UI:** Dark-mode-first interface to browse plays, run instant full-text search (FTS5), filter by channel, date range, or recurring show windows (e.g., Saturday Night Dive), view Top Tracks / Top Artists charts, and export CSVs.
5. **Gemini MCP Server:** Authenticated Streamable HTTP MCP endpoint (`/mcp`) for querying plays, pulling show-window tracklists with Spotify URIs, viewing charts, and managing synced channels from Gemini.

---

## 2. Project Structure
```text
xm-sync/
├── GEMINI.md
├── SPEC.md
├── package.json
├── tsconfig.json
├── vite.config.ts
├── wrangler.toml
├── .dev.vars.example
├── migrations/
│   └── 0001_init.sql
└── src/
    ├── worker/
    │   ├── index.ts          # Hono app + scheduled() Cron handler
    │   ├── routes/
    │   │   ├── plays.ts      # GET /api/plays, GET /api/export/csv
    │   │   ├── charts.ts     # GET /api/charts
    │   │   ├── channels.ts   # GET/POST/PATCH/DELETE /api/channels + sync/backfill
    │   │   └── health.ts     # GET /api/health
    │   └── middleware/
    │       └── auth.ts       # Cloudflare Access JWT / local dev token guard
    ├── ingest/
    │   ├── xmplaylist.ts     # API client, defensive parser, polite delay & backoff
    │   └── sync.ts           # Incremental forward sync + cursor-based deep backfill
    ├── db/
    │   ├── queries.ts        # Parameterized D1 + FTS5 + DST-safe show-window queries
    │   └── types.ts          # Shared TypeScript interfaces
    ├── mcp/
    │   ├── oauth.ts          # Stateless HMAC-SHA256 OAuth 2.0 + PKCE
    │   ├── server.ts         # Streamable HTTP JSON-RPC 2.0 dispatcher
    │   └── tools.ts          # MCP tool definitions & handlers
    └── web/
        ├── index.html
        ├── main.tsx
        ├── App.tsx
        ├── api.ts            # Typed fetch client for /api/*
        └── components/
            ├── PlaysTable.tsx
            ├── FilterBar.tsx
            ├── ChartsView.tsx
            └── ChannelsManager.tsx