import { describe, expect, it } from "vitest";
import {
  computeShowWindowUtcRanges,
  localDateTimeToUtcMs,
  matchesShowWindow,
  sanitizeFtsQuery,
} from "../src/db/queries";
import {
  buildDedupeKey,
  fetchXmplaylistJson,
  HttpStatusError,
  parseFeedCatalog,
  parseStationPayload,
  parseTimestampMs,
} from "../src/ingest/xmplaylist";
import {
  computePkceS256Challenge,
  isAllowedRedirectUri,
  signStatelessToken,
  verifyPkceS256,
  verifyStatelessToken,
} from "../src/mcp/oauth";
import { escapeCsvCell } from "../src/worker/routes/plays";

describe("xmplaylist defensive parser", () => {
  it("normalizes ISO strings, epoch seconds, and epoch milliseconds", () => {
    expect(parseTimestampMs("2026-07-04T21:30:00Z")).toBe(Date.parse("2026-07-04T21:30:00Z"));
    expect(parseTimestampMs(1783200600)).toBe(1783200600000);
    expect(parseTimestampMs(1783200600000)).toBe(1783200600000);
    expect(parseTimestampMs("not-a-date")).toBeNull();
  });

  it("extracts tracks, Spotify IDs/URIs, album art, and stable dedupe keys", () => {
    const payload = {
      channel: { name: "SiriusXMU" },
      next: "https://xmplaylist.com/api/station/siriusxmu?last=1783200000000",
      results: [
        {
          timestamp: "2026-07-04T21:30:00.000Z",
          track: {
            artists: [{ name: "Alvvays" }, { name: "Molly Rankin" }],
            title: "Archie, Marry Me",
          },
          spotify: {
            id: "1234567890abcdefghijKL",
            cover: "https://i.scdn.co/image/example",
          },
        },
        {
          played_at: 1783200000,
          artist: "  Radiohead  ",
          title: "Weird Fishes / Arpeggi",
          spotify_url: "https://open.spotify.com/track/ABCDEFGHIJ1234567890ab?si=xyz",
        },
        {
          // Malformed entry missing title should be skipped safely
          timestamp: "2026-07-04T21:00:00Z",
          artist: "Incomplete",
        },
      ],
    };

    const parsed = parseStationPayload("SiriusXMU", payload);
    expect(parsed.channelName).toBe("SiriusXMU");
    expect(parsed.nextCursor).toBe("1783200000000");
    expect(parsed.plays).toHaveLength(2);

    const [first, second] = parsed.plays;
    expect(first?.artist).toBe("Alvvays, Molly Rankin");
    expect(first?.spotify_id).toBe("1234567890abcdefghijKL");
    expect(first?.spotify_uri).toBe("spotify:track:1234567890abcdefghijKL");
    expect(first?.album_art_url).toBe("https://i.scdn.co/image/example");
    expect(first?.dedupe_key).toBe(
      buildDedupeKey("siriusxmu", Date.parse("2026-07-04T21:30:00.000Z"), "Alvvays, Molly Rankin", "Archie, Marry Me"),
    );

    expect(second?.artist).toBe("Radiohead");
    expect(second?.spotify_id).toBe("ABCDEFGHIJ1234567890ab");
    expect(second?.spotify_uri).toBe("spotify:track:ABCDEFGHIJ1234567890ab");
  });

  it("parses live /api/station catalog entries with friendly names and ignores UUID id fields", () => {
    const entries = parseFeedCatalog({
      results: [
        {
          id: "194adbca-34d6-cb94-b153-3488ee563308",
          name: "SiriusXM Hits 1",
          number: "2",
          deeplink: "siriusxmhits1",
          genres: ["pop"],
        },
        {
          id: "f49737db-bea3-0c13-9834-b879fb1894c4",
          name: "SiriusXMU",
          number: "35",
          deeplink: "SiriusXMU",
          genres: ["rock"],
        },
        {
          // Entry with only a UUID id and no deeplink/slug must be skipped
          id: "6bf17a78-4d94-b359-b7ec-549592478485",
        },
      ],
    });
    expect(entries).toHaveLength(2);
    expect(entries[0]).toEqual({
      slug: "siriusxmhits1",
      display_name: "SiriusXM Hits 1",
      channel_number: "2",
      genre: "pop",
    });
    expect(entries[1]).toEqual({
      slug: "siriusxmu",
      display_name: "SiriusXMU",
      channel_number: "35",
      genre: "rock",
    });
  });

  it("extracts albumImageMedium and Spotify links array from live station plays", () => {
    const parsed = parseStationPayload("siriusxmu", {
      results: [
        {
          id: "61b67e5f-d043-df6a-3651-ff9537f17f31",
          timestamp: "2026-12-22T03:01:03.976Z",
          track: { title: "Girl Problems", artists: ["Holidays in United States"] },
          spotify: {
            id: "73WVkxADucgcm9tniaMTEH",
            albumImageSmall: "https://i.scdn.co/image/small",
            albumImageMedium: "https://i.scdn.co/image/medium",
            albumImageLarge: "https://i.scdn.co/image/large",
          },
          links: [
            { site: "spotify", url: "https://open.spotify.com/track/73WVkxADucgcm9tniaMTEH" },
          ],
        },
      ],
    });
    expect(parsed.plays).toHaveLength(1);
    expect(parsed.plays[0]?.album_art_url).toBe("https://i.scdn.co/image/medium");
    expect(parsed.plays[0]?.spotify_uri).toBe("spotify:track:73WVkxADucgcm9tniaMTEH");
  });
  it("does not retry non-retryable HTTP 403 responses", async () => {
    let attempts = 0;
    const mockFetch = (async () => {
      attempts += 1;
      return new Response("Forbidden", { status: 403 });
    }) as typeof fetch;

    await expect(
      fetchXmplaylistJson("https://xmplaylist.com/api/station/siriusxmu?last=123", {
        fetchImpl: mockFetch,
        maxRetries: 3,
        baseDelayMs: 1,
      }),
    ).rejects.toBeInstanceOf(HttpStatusError);

    expect(attempts).toBe(1);
  });
});

describe("DST-safe show window & FTS5 helpers", () => {
  it("matches Saturday Night Dive across both CDT (summer) and CST (winter)", () => {
    const window = {
      dayOfWeek: 6, // Saturday
      startMinute: 21 * 60, // 21:00
      endMinute: 23 * 60 + 59, // 23:59
      timezone: "America/Chicago",
    };

    // Summer CDT (UTC-5): 2026-07-04 21:30 America/Chicago === 2026-07-05T02:30:00Z
    const summerHit = Date.parse("2026-07-05T02:30:00Z");
    const summerBefore = Date.parse("2026-07-05T01:45:00Z"); // 20:45 CDT
    expect(matchesShowWindow(summerHit, window)).toBe(true);
    expect(matchesShowWindow(summerBefore, window)).toBe(false);

    // Winter CST (UTC-6): 2026-01-10 21:30 America/Chicago === 2026-01-11T03:30:00Z
    const winterHit = Date.parse("2026-01-11T03:30:00Z");
    const winterBefore = Date.parse("2026-01-11T02:45:00Z"); // 20:45 CST
    expect(matchesShowWindow(winterHit, window)).toBe(true);
    expect(matchesShowWindow(winterBefore, window)).toBe(false);

    // Verify exact UTC interval expansion catches summerHit
    const intervals = computeShowWindowUtcRanges(
      Date.parse("2026-07-01T00:00:00Z"),
      Date.parse("2026-07-10T00:00:00Z"),
      window,
    );
    expect(intervals).not.toBeNull();
    expect(intervals).toHaveLength(1);
    const [startMs, endMs] = intervals![0]!;
    expect(summerHit).toBeGreaterThanOrEqual(startMs);
    expect(summerHit).toBeLessThanOrEqual(endMs);
  });

  it("matches overnight show windows wrapping past midnight", () => {
    const overnight = {
      dayOfWeek: 6, // Saturday 22:00 -> Sunday 02:00
      startMinute: 22 * 60,
      endMinute: 2 * 60,
      timezone: "America/Chicago",
    };

    const satLate = localDateTimeToUtcMs(2026, 7, 4, 23, 15, "America/Chicago");
    const sunEarly = localDateTimeToUtcMs(2026, 7, 5, 1, 30, "America/Chicago");
    const sunAfter = localDateTimeToUtcMs(2026, 7, 5, 2, 15, "America/Chicago");

    expect(matchesShowWindow(satLate, overnight)).toBe(true);
    expect(matchesShowWindow(sunEarly, overnight)).toBe(true);
    expect(matchesShowWindow(sunAfter, overnight)).toBe(false);
  });

  it("sanitizes FTS5 queries safely without syntax hazards", () => {
    expect(sanitizeFtsQuery('radiohead "weird-fishes" OR NOT')).toBe(
      '"radiohead"* "weird-fishes"* "OR"* "NOT"*',
    );
    expect(sanitizeFtsQuery("   ---   ")).toBeNull();
    expect(sanitizeFtsQuery("")).toBeNull();
  });
});

describe("MCP stateless HMAC-SHA256 OAuth + PKCE S256", () => {
  it("signs and verifies stateless tokens and rejects tampered or mismatched types", async () => {
    const secret = "test-super-secret-signing-key";
    const now = Math.floor(Date.now() / 1000);
    const token = await signStatelessToken(
      {
        typ: "access",
        sub: "owner",
        cid: "xm-mcp-test",
        scp: "mcp:read mcp:write",
        iat: now,
        exp: now + 3600,
        jti: "abc123",
      },
      secret,
    );

    const verified = await verifyStatelessToken(token, secret, "access");
    expect(verified?.sub).toBe("owner");
    expect(await verifyStatelessToken(token, secret, "refresh")).toBeNull();
    expect(await verifyStatelessToken(`${token}x`, secret, "access")).toBeNull();
    expect(await verifyStatelessToken(token, "wrong-secret", "access")).toBeNull();
  });

  it("verifies PKCE S256 verifier against challenge", async () => {
    const verifier = "dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk_extra_chars_12345";
    const challenge = await computePkceS256Challenge(verifier);
    expect(await verifyPkceS256(verifier, challenge)).toBe(true);
    expect(await verifyPkceS256(`${verifier}tampered`, challenge)).toBe(false);
    expect(await verifyPkceS256("too-short", challenge)).toBe(false);
  });

  it("enforces strict redirect URI allowlist", () => {
    expect(isAllowedRedirectUri("https://gemini.google.com/oauth/callback")).toBe(true);
    expect(isAllowedRedirectUri("https://abc123.googleusercontent.com/callback")).toBe(true);
    expect(isAllowedRedirectUri("http://localhost:6274/oauth/callback")).toBe(true);
    expect(isAllowedRedirectUri("https://evil.example.com/steal")).toBe(false);
    expect(isAllowedRedirectUri("https://gemini.google.com/cb#fragment")).toBe(false);
    expect(
      isAllowedRedirectUri(
        "https://custom.example.org/cb",
        "https://custom.example.org/cb",
      ),
    ).toBe(true);
  });
});

describe("CSV escaping", () => {
  it("escapes quotes, commas, and newlines per RFC 4180", () => {
    expect(escapeCsvCell("Plain")).toBe("Plain");
    expect(escapeCsvCell('Track, "Remix"')).toBe('"Track, ""Remix"""');
    expect(escapeCsvCell("Line1\nLine2")).toBe('"Line1\nLine2"');
    expect(escapeCsvCell(null)).toBe("");
  });
});
