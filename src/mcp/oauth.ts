import { Hono } from "hono";
import type { WorkerEnv } from "../db/types";
import { timingSafeEqualStrings } from "../worker/middleware/auth";

const AUTH_CODE_TTL_SEC = 300; // 5 minutes
const ACCESS_TOKEN_TTL_SEC = 86_400; // 24 hours
const REFRESH_TOKEN_TTL_SEC = 30 * 86_400; // 30 days

export interface SignedTokenPayload {
  typ: "code" | "access" | "refresh";
  sub: string;
  cid: string;
  scp: string;
  iat: number;
  exp: number;
  jti: string;
  uri?: string;
  ch?: string;
}

function uint8ToBase64Url(bytes: Uint8Array): string {
  let binary = "";
  for (let i = 0; i < bytes.length; i++) {
    binary += String.fromCharCode(bytes[i] ?? 0);
  }
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
}

function base64UrlToUint8(input: string): Uint8Array {
  const padded =
    input.replace(/-/g, "+").replace(/_/g, "/") + "=".repeat((4 - (input.length % 4)) % 4);
  const binary = atob(padded);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}

function randomHex(byteLength = 16): string {
  const bytes = new Uint8Array(byteLength);
  crypto.getRandomValues(bytes);
  return Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
}

async function importHmacKey(secret: string): Promise<CryptoKey> {
  return crypto.subtle.importKey(
    "raw",
    new TextEncoder().encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign", "verify"],
  );
}

export async function signStatelessToken(
  payload: SignedTokenPayload,
  secret: string,
): Promise<string> {
  const encodedPayload = uint8ToBase64Url(new TextEncoder().encode(JSON.stringify(payload)));
  const key = await importHmacKey(secret);
  const sigBuffer = await crypto.subtle.sign(
    "HMAC",
    key,
    new TextEncoder().encode(encodedPayload),
  );
  const encodedSig = uint8ToBase64Url(new Uint8Array(sigBuffer));
  return `${encodedPayload}.${encodedSig}`;
}

export async function verifyStatelessToken(
  token: string,
  secret: string,
  expectedType: SignedTokenPayload["typ"],
): Promise<SignedTokenPayload | null> {
  const parts = token.split(".");
  if (parts.length !== 2) return null;
  const [encodedPayload, encodedSig] = parts;
  if (!encodedPayload || !encodedSig) return null;

  try {
    const key = await importHmacKey(secret);
    const sigBytes = base64UrlToUint8(encodedSig);
    const valid = await crypto.subtle.verify(
      "HMAC",
      key,
      sigBytes as BufferSource,
      new TextEncoder().encode(encodedPayload),
    );
    if (!valid) return null;

    const json = new TextDecoder().decode(base64UrlToUint8(encodedPayload));
    const payload = JSON.parse(json) as SignedTokenPayload;
    const nowSec = Math.floor(Date.now() / 1000);

    if (payload.typ !== expectedType) return null;
    if (typeof payload.exp !== "number" || payload.exp <= nowSec) return null;
    return payload;
  } catch {
    return null;
  }
}

export async function computePkceS256Challenge(verifier: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(verifier));
  return uint8ToBase64Url(new Uint8Array(digest));
}

export async function verifyPkceS256(verifier: string, expectedChallenge: string): Promise<boolean> {
  if (!verifier || verifier.length < 43 || verifier.length > 128) {
    return false;
  }
  const computed = await computePkceS256Challenge(verifier);
  return timingSafeEqualStrings(computed, expectedChallenge);
}

/**
 * Strict redirect URI validation for Gemini Connectors and local MCP testing.
 */
export function isAllowedRedirectUri(uri: string, extraAllowedCsv?: string): boolean {
  let parsed: URL;
  try {
    parsed = new URL(uri);
  } catch {
    return false;
  }

  // OAuth 2.0 forbids URL fragments in redirect_uri
  if (parsed.hash) return false;

  // Check explicit user-configured allowlist first
  if (extraAllowedCsv) {
    const entries = extraAllowedCsv
      .split(",")
      .map((s) => s.trim())
      .filter(Boolean);
    for (const entry of entries) {
      if (uri === entry || (entry.endsWith("/") && uri.startsWith(entry))) {
        return true;
      }
    }
  }

  // Allow localhost / 127.0.0.1 for local MCP Inspector / testing
  if (
    (parsed.protocol === "http:" || parsed.protocol === "https:") &&
    (parsed.hostname === "localhost" || parsed.hostname === "127.0.0.1")
  ) {
    return true;
  }

  if (parsed.protocol !== "https:") {
    return false;
  }

  const host = parsed.hostname.toLowerCase();
  const exactHosts = new Set([
    "gemini.google.com",
    "aistudio.google.com",
    "oauth.google.com",
    "developers.google.com",
    "claude.ai",
  ]);
  if (exactHosts.has(host)) return true;

  if (host.endsWith(".googleusercontent.com") || host.endsWith(".gemini.google.com")) {
    return true;
  }

  return false;
}

function escapeHtml(input: string): string {
  return input
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function renderAuthorizePage(params: {
  clientId: string;
  redirectUri: string;
  state: string;
  codeChallenge: string;
  codeChallengeMethod: string;
  scope: string;
  error?: string;
}): string {
  const errHtml = params.error
    ? `<div class="err">${escapeHtml(params.error)}</div>`
    : "";

  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width,initial-scale=1" />
  <title>Authorize xm-sync MCP</title>
  <style>
    body { margin:0; font-family: system-ui, -apple-system, sans-serif; background:#09090b; color:#f4f4f5; display:grid; place-items:center; min-height:100vh; padding:1rem; }
    .card { width:100%; max-width:420px; background:#18181b; border:1px solid #27272a; border-radius:14px; padding:1.75rem; box-shadow:0 20px 50px rgba(0,0,0,.45); }
    h1 { margin:0 0 .5rem; font-size:1.25rem; }
    p { margin:0 0 1.25rem; color:#a1a1aa; font-size:.9rem; line-height:1.45; }
    .meta { background:#09090b; border:1px solid #27272a; border-radius:8px; padding:.75rem; margin-bottom:1.25rem; font-size:.8rem; color:#d4d4d8; word-break:break-all; }
    .meta div { margin:.25rem 0; }
    .meta span { color:#71717a; }
    label { display:block; font-size:.85rem; margin-bottom:.4rem; color:#e4e4e7; }
    input[type=password] { width:100%; box-sizing:border-box; background:#09090b; color:#f4f4f5; border:1px solid #3f3f46; border-radius:8px; padding:.65rem .75rem; font-size:.95rem; margin-bottom:1rem; }
    input[type=password]:focus { outline:none; border-color:#22d3ee; }
    button { width:100%; background:#06b6d4; color:#09090b; font-weight:600; border:none; border-radius:8px; padding:.7rem; font-size:.95rem; cursor:pointer; }
    button:hover { background:#22d3ee; }
    .err { background:#450a0a; border:1px solid #991b1b; color:#fecaca; padding:.65rem .75rem; border-radius:8px; font-size:.85rem; margin-bottom:1rem; }
  </style>
</head>
<body>
  <div class="card">
    <h1>Authorize xm-sync MCP</h1>
    <p>Enter your xm-sync passphrase to grant this MCP client access to your SiriusXM play archive and channel controls.</p>
    ${errHtml}
    <div class="meta">
      <div><span>Client:</span> ${escapeHtml(params.clientId)}</div>
      <div><span>Scope:</span> ${escapeHtml(params.scope)}</div>
      <div><span>Redirect:</span> ${escapeHtml(params.redirectUri)}</div>
    </div>
    <form method="POST" action="/oauth/authorize">
      <input type="hidden" name="response_type" value="code" />
      <input type="hidden" name="client_id" value="${escapeHtml(params.clientId)}" />
      <input type="hidden" name="redirect_uri" value="${escapeHtml(params.redirectUri)}" />
      <input type="hidden" name="state" value="${escapeHtml(params.state)}" />
      <input type="hidden" name="code_challenge" value="${escapeHtml(params.codeChallenge)}" />
      <input type="hidden" name="code_challenge_method" value="${escapeHtml(params.codeChallengeMethod)}" />
      <input type="hidden" name="scope" value="${escapeHtml(params.scope)}" />
      <label for="passphrase">Passphrase</label>
      <input id="passphrase" name="passphrase" type="password" autocomplete="current-password" required autofocus />
      <button type="submit">Approve &amp; Connect</button>
    </form>
  </div>
</body>
</html>`;
}

export const oauthRoutes = new Hono<{ Bindings: WorkerEnv }>();

oauthRoutes.get("/.well-known/oauth-protected-resource", (c) => {
  const origin = new URL(c.req.url).origin;
  return c.json({
    resource: `${origin}/mcp`,
    authorization_servers: [origin],
    bearer_methods_supported: ["header"],
    scopes_supported: ["mcp:read", "mcp:write"],
  });
});

oauthRoutes.get("/.well-known/oauth-authorization-server", (c) => {
  const origin = new URL(c.req.url).origin;
  return c.json({
    issuer: origin,
    authorization_endpoint: `${origin}/oauth/authorize`,
    token_endpoint: `${origin}/oauth/token`,
    registration_endpoint: `${origin}/oauth/register`,
    response_types_supported: ["code"],
    grant_types_supported: ["authorization_code", "refresh_token"],
    token_endpoint_auth_methods_supported: ["none"],
    code_challenge_methods_supported: ["S256"],
    scopes_supported: ["mcp:read", "mcp:write"],
  });
});

oauthRoutes.post("/oauth/register", async (c) => {
  let body: { client_name?: string; redirect_uris?: unknown };
  try {
    body = await c.req.json();
  } catch {
    return c.json({ error: "invalid_client_metadata", error_description: "Invalid JSON body." }, 400);
  }

  if (!Array.isArray(body.redirect_uris) || body.redirect_uris.length === 0) {
    return c.json(
      { error: "invalid_redirect_uri", error_description: "redirect_uris must be a non-empty array." },
      400,
    );
  }

  const validUris: string[] = [];
  for (const candidate of body.redirect_uris) {
    if (typeof candidate !== "string" || !isAllowedRedirectUri(candidate, c.env.MCP_ALLOWED_REDIRECT_URIS)) {
      return c.json(
        { error: "invalid_redirect_uri", error_description: `Redirect URI not permitted: ${String(candidate)}` },
        400,
      );
    }
    validUris.push(candidate);
  }

  const clientId = `xm-mcp-${randomHex(12)}`;
  return c.json(
    {
      client_id: clientId,
      client_id_issued_at: Math.floor(Date.now() / 1000),
      client_name: typeof body.client_name === "string" ? body.client_name.slice(0, 120) : "MCP Client",
      redirect_uris: validUris,
      grant_types: ["authorization_code", "refresh_token"],
      response_types: ["code"],
      token_endpoint_auth_method: "none",
    },
    201,
  );
});

oauthRoutes.get("/oauth/authorize", (c) => {
  const responseType = c.req.query("response_type") ?? "";
  const clientId = c.req.query("client_id") ?? "";
  const redirectUri = c.req.query("redirect_uri") ?? "";
  const state = c.req.query("state") ?? "";
  const codeChallenge = c.req.query("code_challenge") ?? "";
  const codeChallengeMethod = c.req.query("code_challenge_method") ?? "";
  const scope = c.req.query("scope") || "mcp:read mcp:write";

  if (responseType !== "code") {
    return c.text("Unsupported response_type (expected 'code').", 400);
  }
  if (!clientId) {
    return c.text("Missing client_id.", 400);
  }
  if (!isAllowedRedirectUri(redirectUri, c.env.MCP_ALLOWED_REDIRECT_URIS)) {
    return c.text("Invalid or disallowed redirect_uri.", 400);
  }
  if (!codeChallenge || codeChallengeMethod !== "S256") {
    return c.text("PKCE with code_challenge_method=S256 is required.", 400);
  }

  return c.html(
    renderAuthorizePage({
      clientId,
      redirectUri,
      state,
      codeChallenge,
      codeChallengeMethod,
      scope,
    }),
  );
});

oauthRoutes.post("/oauth/authorize", async (c) => {
  const secret = c.env.MCP_OAUTH_SECRET?.trim();
  const passphrase = c.env.MCP_OAUTH_PASSPHRASE?.trim();
  if (!secret || !passphrase) {
    return c.text("MCP OAuth secrets are not configured on this server.", 500);
  }

  const form = await c.req.parseBody();
  const str = (key: string) => (typeof form[key] === "string" ? form[key] : "");

  const clientId = str("client_id");
  const redirectUri = str("redirect_uri");
  const state = str("state");
  const codeChallenge = str("code_challenge");
  const codeChallengeMethod = str("code_challenge_method");
  const scope = str("scope") || "mcp:read mcp:write";
  const submittedPassphrase = str("passphrase");

  if (!clientId || !isAllowedRedirectUri(redirectUri, c.env.MCP_ALLOWED_REDIRECT_URIS)) {
    return c.text("Invalid client_id or disallowed redirect_uri.", 400);
  }
  if (!codeChallenge || codeChallengeMethod !== "S256") {
    return c.text("PKCE S256 is required.", 400);
  }

  const passphraseValid = await timingSafeEqualStrings(submittedPassphrase, passphrase);
  if (!passphraseValid) {
    return c.html(
      renderAuthorizePage({
        clientId,
        redirectUri,
        state,
        codeChallenge,
        codeChallengeMethod,
        scope,
        error: "Invalid passphrase. Please try again.",
      }),
      401,
    );
  }

  const nowSec = Math.floor(Date.now() / 1000);
  const code = await signStatelessToken(
    {
      typ: "code",
      sub: "owner",
      cid: clientId,
      scp: scope,
      uri: redirectUri,
      ch: codeChallenge,
      iat: nowSec,
      exp: nowSec + AUTH_CODE_TTL_SEC,
      jti: randomHex(12),
    },
    secret,
  );

  const redirect = new URL(redirectUri);
  redirect.searchParams.set("code", code);
  if (state) {
    redirect.searchParams.set("state", state);
  }
  return c.redirect(redirect.toString(), 302);
});

oauthRoutes.post("/oauth/token", async (c) => {
  const secret = c.env.MCP_OAUTH_SECRET?.trim();
  if (!secret) {
    return c.json({ error: "server_error", error_description: "MCP_OAUTH_SECRET not configured." }, 500);
  }

  const contentType = c.req.header("Content-Type") ?? "";
  let params: Record<string, string> = {};
  if (contentType.includes("application/json")) {
    try {
      const json = (await c.req.json()) as Record<string, unknown>;
      for (const [k, v] of Object.entries(json)) {
        if (typeof v === "string") params[k] = v;
      }
    } catch {
      return c.json({ error: "invalid_request" }, 400);
    }
  } else {
    const form = await c.req.parseBody();
    for (const [k, v] of Object.entries(form)) {
      if (typeof v === "string") params[k] = v;
    }
  }

  const grantType = params.grant_type ?? "";
  const nowSec = Math.floor(Date.now() / 1000);

  if (grantType === "authorization_code") {
    const code = params.code ?? "";
    const redirectUri = params.redirect_uri ?? "";
    const clientId = params.client_id ?? "";
    const codeVerifier = params.code_verifier ?? "";

    const payload = await verifyStatelessToken(code, secret, "code");
    if (!payload) {
      return c.json({ error: "invalid_grant", error_description: "Invalid or expired authorization code." }, 400);
    }
    if (clientId && payload.cid !== clientId) {
      return c.json({ error: "invalid_grant", error_description: "client_id mismatch." }, 400);
    }
    if (!payload.uri || payload.uri !== redirectUri) {
      return c.json({ error: "invalid_grant", error_description: "redirect_uri mismatch." }, 400);
    }
    if (!payload.ch || !(await verifyPkceS256(codeVerifier, payload.ch))) {
      return c.json({ error: "invalid_grant", error_description: "PKCE S256 verification failed." }, 400);
    }

    const [accessToken, refreshToken] = await Promise.all([
      signStatelessToken(
        {
          typ: "access",
          sub: payload.sub,
          cid: payload.cid,
          scp: payload.scp,
          iat: nowSec,
          exp: nowSec + ACCESS_TOKEN_TTL_SEC,
          jti: randomHex(12),
        },
        secret,
      ),
      signStatelessToken(
        {
          typ: "refresh",
          sub: payload.sub,
          cid: payload.cid,
          scp: payload.scp,
          iat: nowSec,
          exp: nowSec + REFRESH_TOKEN_TTL_SEC,
          jti: randomHex(12),
        },
        secret,
      ),
    ]);

    return c.json(
      {
        access_token: accessToken,
        token_type: "Bearer",
        expires_in: ACCESS_TOKEN_TTL_SEC,
        refresh_token: refreshToken,
        scope: payload.scp,
      },
      200,
      { "Cache-Control": "no-store", Pragma: "no-cache" },
    );
  }

  if (grantType === "refresh_token") {
    const refresh = params.refresh_token ?? "";
    const clientId = params.client_id ?? "";
    const payload = await verifyStatelessToken(refresh, secret, "refresh");
    if (!payload || (clientId && payload.cid !== clientId)) {
      return c.json({ error: "invalid_grant", error_description: "Invalid or expired refresh token." }, 400);
    }

    const [accessToken, nextRefresh] = await Promise.all([
      signStatelessToken(
        {
          typ: "access",
          sub: payload.sub,
          cid: payload.cid,
          scp: payload.scp,
          iat: nowSec,
          exp: nowSec + ACCESS_TOKEN_TTL_SEC,
          jti: randomHex(12),
        },
        secret,
      ),
      signStatelessToken(
        {
          typ: "refresh",
          sub: payload.sub,
          cid: payload.cid,
          scp: payload.scp,
          iat: nowSec,
          exp: nowSec + REFRESH_TOKEN_TTL_SEC,
          jti: randomHex(12),
        },
        secret,
      ),
    ]);

    return c.json(
      {
        access_token: accessToken,
        token_type: "Bearer",
        expires_in: ACCESS_TOKEN_TTL_SEC,
        refresh_token: nextRefresh,
        scope: payload.scp,
      },
      200,
      { "Cache-Control": "no-store", Pragma: "no-cache" },
    );
  }

  return c.json({ error: "unsupported_grant_type" }, 400);
});
