import { Hono } from "hono";
import type { WorkerEnv } from "../db/types";
import { verifyStatelessToken } from "./oauth";
import { executeMcpTool, MCP_TOOLS } from "./tools";

const SUPPORTED_PROTOCOL_VERSIONS = ["2025-06-18", "2025-03-26", "2024-11-05"];

interface JsonRpcRequest {
  jsonrpc?: string;
  id?: string | number | null;
  method?: string;
  params?: Record<string, unknown>;
}

interface JsonRpcResponse {
  jsonrpc: "2.0";
  id: string | number | null;
  result?: unknown;
  error?: {
    code: number;
    message: string;
    data?: unknown;
  };
}

function makeRpcError(
  id: string | number | null,
  code: number,
  message: string,
): JsonRpcResponse {
  return {
    jsonrpc: "2.0",
    id,
    error: { code, message },
  };
}

async function handleJsonRpcMessage(
  msg: JsonRpcRequest,
  env: WorkerEnv,
): Promise<JsonRpcResponse | null> {
  const isNotification = msg.id === undefined;
  const id = msg.id ?? null;

  if (msg.jsonrpc !== "2.0" || typeof msg.method !== "string") {
    return makeRpcError(id, -32600, "Invalid JSON-RPC 2.0 request.");
  }

  if (msg.method === "notifications/initialized" || msg.method === "notifications/cancelled") {
    return null;
  }

  switch (msg.method) {
    case "initialize": {
      const requestedVersion =
        typeof msg.params?.protocolVersion === "string" ? msg.params.protocolVersion : "";
      const protocolVersion = SUPPORTED_PROTOCOL_VERSIONS.includes(requestedVersion)
        ? requestedVersion
        : SUPPORTED_PROTOCOL_VERSIONS[0]!;

      return {
        jsonrpc: "2.0",
        id,
        result: {
          protocolVersion,
          capabilities: {
            tools: { listChanged: false },
          },
          serverInfo: {
            name: "xm-sync",
            version: "0.1.0",
          },
        },
      };
    }

    case "ping": {
      return {
        jsonrpc: "2.0",
        id,
        result: {},
      };
    }

    case "tools/list": {
      return {
        jsonrpc: "2.0",
        id,
        result: {
          tools: MCP_TOOLS,
        },
      };
    }

    case "tools/call": {
      const toolName = typeof msg.params?.name === "string" ? msg.params.name : "";
      const rawArgs = msg.params?.arguments;
      const toolArgs =
        typeof rawArgs === "object" && rawArgs !== null && !Array.isArray(rawArgs)
          ? (rawArgs as Record<string, unknown>)
          : {};

      if (!toolName) {
        return makeRpcError(id, -32602, "Missing tool name in tools/call params.");
      }

      try {
        const output = await executeMcpTool(toolName, toolArgs, env);
        return {
          jsonrpc: "2.0",
          id,
          result: {
            content: [
              {
                type: "text",
                text: JSON.stringify(output, null, 2),
              },
            ],
            structuredContent: output,
            isError: false,
          },
        };
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        return {
          jsonrpc: "2.0",
          id,
          result: {
            content: [
              {
                type: "text",
                text: JSON.stringify({ error: message }),
              },
            ],
            isError: true,
          },
        };
      }
    }

    default: {
      if (isNotification) return null;
      return makeRpcError(id, -32601, `Method not found: ${msg.method}`);
    }
  }
}

export const mcpRoutes = new Hono<{ Bindings: WorkerEnv }>();

// Streamable HTTP transport: explicitly disable legacy GET SSE stream
mcpRoutes.get("/mcp", (c) => {
  return c.json(
    { error: "Method Not Allowed. Use POST /mcp with MCP Streamable HTTP (JSON-RPC 2.0)." },
    405,
    { Allow: "POST, DELETE" },
  );
});

mcpRoutes.delete("/mcp", (c) => {
  return c.body(null, 204);
});

mcpRoutes.post("/mcp", async (c) => {
  const origin = new URL(c.req.url).origin;
  const secret = c.env.MCP_OAUTH_SECRET?.trim();
  if (!secret) {
    return c.json(
      makeRpcError(null, -32603, "MCP_OAUTH_SECRET is not configured on this server."),
      500,
    );
  }

  const authHeader = c.req.header("Authorization") ?? "";
  const token = authHeader.startsWith("Bearer ") ? authHeader.slice(7).trim() : "";
  const verified = token ? await verifyStatelessToken(token, secret, "access") : null;

  if (!verified) {
    return c.json(
      { error: "Unauthorized" },
      401,
      {
        "WWW-Authenticate": `Bearer realm="xm-sync", resource_metadata="${origin}/.well-known/oauth-protected-resource"`,
      },
    );
  }

  let body: unknown;
  try {
    body = await c.req.json();
  } catch {
    return c.json(makeRpcError(null, -32700, "Parse error: invalid JSON."), 400);
  }

  if (Array.isArray(body)) {
    if (body.length === 0) {
      return c.json(makeRpcError(null, -32600, "Empty JSON-RPC batch."), 400);
    }
    const responses: JsonRpcResponse[] = [];
    for (const item of body) {
      const res = await handleJsonRpcMessage(item as JsonRpcRequest, c.env);
      if (res !== null) responses.push(res);
    }
    if (responses.length === 0) {
      return c.body(null, 202);
    }
    return c.json(responses, 200, { "MCP-Protocol-Version": SUPPORTED_PROTOCOL_VERSIONS[0]! });
  }

  if (typeof body !== "object" || body === null) {
    return c.json(makeRpcError(null, -32600, "Invalid JSON-RPC payload."), 400);
  }

  const response = await handleJsonRpcMessage(body as JsonRpcRequest, c.env);
  if (response === null) {
    return c.body(null, 202);
  }
  return c.json(response, 200, { "MCP-Protocol-Version": SUPPORTED_PROTOCOL_VERSIONS[0]! });
});
