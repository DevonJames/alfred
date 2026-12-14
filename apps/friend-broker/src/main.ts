/**
 * Owner-side broker. Holds OPENAI_API_KEY and LIVEKIT_* and never puts them
 * in the zip sent to friends. Friends exchange a code for a session token.
 * OpenAI traffic is proxied. LiveKit's worker still receives the project
 * secret in memory because that worker has to sign in from their Mac.
 */
import { config as loadEnv } from "dotenv";
import http from "node:http";
import { resolve } from "node:path";
import {
  lookupFriendCode,
  newSessionToken,
  saveSession,
  validSession,
} from "./codes.js";
import { attachLiveSocket, bearerToken, createSocketServer, proxyOpenAI, publicBase } from "./proxy.js";

loadEnv({ path: resolve(process.cwd(), "../../.env") });
loadEnv();

const port = Number(process.env.FRIEND_BROKER_PORT ?? 8787);
const host = process.env.FRIEND_BROKER_HOST?.trim() || "127.0.0.1";
const openaiKey = process.env.OPENAI_API_KEY?.trim() ?? "";
const livekitUrl = process.env.LIVEKIT_URL?.trim() ?? "";
const livekitKey = process.env.LIVEKIT_API_KEY?.trim() ?? "";
const livekitSecret = process.env.LIVEKIT_API_SECRET?.trim() ?? "";
const sessionMs = 24 * 60 * 60 * 1000;
const sockets = createSocketServer();

function send(res: http.ServerResponse, status: number, body: unknown): void {
  const payload = JSON.stringify(body);
  res.writeHead(status, {
    "Content-Type": "application/json; charset=utf-8",
    "Content-Length": Buffer.byteLength(payload),
  });
  res.end(payload);
}

async function readBody(req: http.IncomingMessage): Promise<string> {
  const chunks: Buffer[] = [];
  for await (const chunk of req) chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
  return Buffer.concat(chunks).toString("utf8");
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url ?? "/", "http://127.0.0.1");
  if (req.method === "GET" && url.pathname === "/health") {
    send(res, 200, {
      ok: true,
      openai: Boolean(openaiKey),
      livekit: Boolean(livekitUrl && livekitKey && livekitSecret),
    });
    return;
  }
  if (req.method === "POST" && url.pathname === "/v1/exchange") {
    if (!openaiKey || !livekitUrl || !livekitKey || !livekitSecret) {
      send(res, 503, { error: "The owner has not finished configuring model access." });
      return;
    }
    let code = "";
    try {
      code = String((JSON.parse(await readBody(req)) as { code?: string }).code ?? "");
    } catch {
      send(res, 400, { error: "Send the friend code as JSON." });
      return;
    }
    const friend = await lookupFriendCode(code);
    if (!friend) {
      send(res, 403, { error: "That friend code is not active." });
      return;
    }
    const token = newSessionToken();
    const expiresAt = new Date(Date.now() + sessionMs).toISOString();
    await saveSession({ token, label: friend.label, expiresAt });
    send(res, 200, {
      token,
      expiresAt,
      openaiBaseUrl: `${publicBase(req)}/openai/v1`,
      livekit: { url: livekitUrl, apiKey: livekitKey, apiSecret: livekitSecret },
    });
    console.log(`[friend-broker] session for ${friend.label} until ${expiresAt}`);
    return;
  }
  if (url.pathname.startsWith("/openai/")) {
    const token = bearerToken(req.headers.authorization);
    if (!(await validSession(token))) {
      send(res, 401, { error: "Model access was refused." });
      return;
    }
    proxyOpenAI(req, res, openaiKey);
    return;
  }
  send(res, 404, { error: "Not found." });
});

server.on("upgrade", async (req, socket, head) => {
  const url = req.url ?? "";
  if (!url.startsWith("/openai/")) {
    socket.destroy();
    return;
  }
  const token = bearerToken(req.headers.authorization);
  if (!(await validSession(token)) || !openaiKey) {
    socket.destroy();
    return;
  }
  sockets.handleUpgrade(req, socket, head, (client) => {
    attachLiveSocket(client, url, openaiKey);
  });
});

server.listen(port, host, () => {
  console.log(`Alfred friend broker on http://${host}:${port}`);
  console.log("  Issue a code:  pnpm friend-code -- Maya");
  console.log("  Revoke a code: pnpm friend-revoke -- ABCD-EFGH-JKLM");
  console.log("  Friends reach this through the URL you bake into their zip.");
  if (!openaiKey || !livekitUrl || !livekitKey || !livekitSecret) {
    console.warn("  Missing OPENAI_API_KEY or LIVEKIT_URL / LIVEKIT_API_KEY / LIVEKIT_API_SECRET in .env");
  }
});
