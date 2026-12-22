import type { Context, MiddlewareHandler } from "hono";
import type { WorkerEnv } from "../../db/types";

interface JwkKey extends JsonWebKey {
  kid?: string;
  alg?: string;
}

interface JwksCacheEntry {
  keys: JwkKey[];
  expiresAt: number;
}

const jwksCache = new Map<string, JwksCacheEntry>();

export async function timingSafeEqualStrings(a: string, b: string): Promise<boolean> {
  const enc = new TextEncoder();
  const [hashA, hashB] = await Promise.all([
    crypto.subtle.digest("SHA-256", enc.encode(a)),
    crypto.subtle.digest("SHA-256", enc.encode(b)),
  ]);
  const bytesA = new Uint8Array(hashA);
  const bytesB = new Uint8Array(hashB);

  let diff = 0;
  for (let i = 0; i < bytesA.length; i++) {
    diff |= (bytesA[i] ?? 0) ^ (bytesB[i] ?? 0);
  }
  return diff === 0;
}

function base64UrlToUint8Array(input: string): Uint8Array {
  const padded = input.replace(/-/g, "+").replace(/_/g, "/") + "=".repeat((4 - (input.length % 4)) % 4);
  const binary = atob(padded);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}

function getCookieValue(cookieHeader: string | undefined, name: string): string | null {
  if (!cookieHeader) return null;
  const parts = cookieHeader.split(";");
  for (const part of parts) {
    const [rawKey, ...rest] = part.trim().split("=");
    if (rawKey === name) {
      return rest.join("=") || null;
    }
  }
  return null;
}

async function fetchAccessJwks(teamDomain: string): Promise<JwkKey[]> {
  const cleanDomain = teamDomain.replace(/^https?:\/\//i, "").replace(/\/+$/, "");
  const now = Date.now();
  const cached = jwksCache.get(cleanDomain);
  if (cached && cached.expiresAt > now) {
    return cached.keys;
  }

  const res = await fetch(`https://${cleanDomain}/cdn-cgi/access/certs`, {
    headers: { Accept: "application/json" },
  });
  if (!res.ok) {
    throw new Error(`Failed to fetch Cloudflare Access certs (HTTP ${res.status})`);
  }
  const body = (await res.json()) as { keys?: JwkKey[] };
  const keys = Array.isArray(body.keys) ? body.keys : [];
  jwksCache.set(cleanDomain, { keys, expiresAt: now + 10 * 60_000 });
  return keys;
}

async function verifyCloudflareAccessJwt(
  token: string,
  teamDomain: string,
  expectedAud: string,
): Promise<boolean> {
  const segments = token.split(".");
  if (segments.length !== 3) return false;
  const [headerB64, payloadB64, sigB64] = segments;
  if (!headerB64 || !payloadB64 || !sigB64) return false;

  try {
    const header = JSON.parse(new TextDecoder().decode(base64UrlToUint8Array(headerB64))) as {
      alg?: string;
      kid?: string;
    };
    const payload = JSON.parse(new TextDecoder().decode(base64UrlToUint8Array(payloadB64))) as {
      aud?: string | string[];
      exp?: number;
      nbf?: number;
    };

    if (header.alg !== "RS256") return false;

    const nowSec = Math.floor(Date.now() / 1000);
    if (typeof payload.exp !== "number" || payload.exp <= nowSec) return false;
    if (typeof payload.nbf === "number" && payload.nbf > nowSec + 60) return false;

    const audList = Array.isArray(payload.aud)
      ? payload.aud
      : typeof payload.aud === "string"
        ? [payload.aud]
        : [];
    if (!audList.includes(expectedAud)) return false;

    const keys = await fetchAccessJwks(teamDomain);
    const matchingKeys = header.kid ? keys.filter((k) => k.kid === header.kid) : keys;
    const data = new TextEncoder().encode(`${headerB64}.${payloadB64}`);
    const signature = base64UrlToUint8Array(sigB64);

    for (const jwk of matchingKeys) {
      try {
        const cryptoKey = await crypto.subtle.importKey(
          "jwk",
          jwk,
          { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" },
          false,
          ["verify"],
        );
        const valid = await crypto.subtle.verify(
          "RSASSA-PKCS1-v1_5",
          cryptoKey,
          signature as BufferSource,
          data,
        );
        if (valid) return true;
      } catch {
        continue;
      }
    }
    return false;
  } catch {
    return false;
  }
}

function isLocalhostRequest(c: Context<{ Bindings: WorkerEnv }>): boolean {
  try {
    const url = new URL(c.req.url);
    return url.hostname === "localhost" || url.hostname === "127.0.0.1" || url.hostname === "::1";
  } catch {
    return false;
  }
}

export const apiAuthMiddleware: MiddlewareHandler<{ Bindings: WorkerEnv }> = async (c, next) => {
  const cfTeamDomain = c.env.CF_ACCESS_TEAM_DOMAIN?.trim();
  const cfAud = c.env.CF_ACCESS_AUD?.trim();
  const adminToken = c.env.ADMIN_API_TOKEN?.trim();

  // 1. Check Cloudflare Access JWT if configured
  if (cfTeamDomain && cfAud) {
    const jwt =
      c.req.header("Cf-Access-Jwt-Assertion") ??
      getCookieValue(c.req.header("Cookie"), "CF_Authorization");
    if (jwt && (await verifyCloudflareAccessJwt(jwt, cfTeamDomain, cfAud))) {
      await next();
      return;
    }
  }

  // 2. Check optional ADMIN_API_TOKEN fallback (local dev / CLI)
  if (adminToken) {
    const authHeader = c.req.header("Authorization") ?? "";
    const bearer = authHeader.startsWith("Bearer ") ? authHeader.slice(7).trim() : "";
    const headerToken = c.req.header("X-Admin-Token")?.trim() ?? "";
    const candidate = bearer || headerToken;
    if (candidate && (await timingSafeEqualStrings(candidate, adminToken))) {
      await next();
      return;
    }
  }

  // 3. If neither auth method is configured, allow localhost only (fail closed in production)
  if (!cfAud && !adminToken) {
    if (isLocalhostRequest(c)) {
      await next();
      return;
    }
    return c.json(
      {
        error: "Server authentication is not configured (set CF_ACCESS_TEAM_DOMAIN/CF_ACCESS_AUD or ADMIN_API_TOKEN).",
      },
      500,
    );
  }

  return c.json({ error: "Unauthorized" }, 401);
};
