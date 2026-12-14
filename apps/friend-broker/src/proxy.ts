import https from "node:https";
import type { IncomingMessage, ServerResponse } from "node:http";
import { WebSocket, WebSocketServer } from "ws";

const OPENAI_HOST = "api.openai.com";

export function bearerToken(header: string | undefined): string {
  if (!header) return "";
  const match = /^Bearer\s+(\S+)/i.exec(header);
  return match?.[1] ?? "";
}

export function proxyOpenAI(req: IncomingMessage, res: ServerResponse, apiKey: string): void {
  const url = new URL(req.url ?? "/", "http://127.0.0.1");
  const path = `${url.pathname.replace(/^\/openai/, "")}${url.search}`;
  const headers = { ...req.headers, host: OPENAI_HOST, authorization: `Bearer ${apiKey}` };
  const upstream = https.request(
    { hostname: OPENAI_HOST, path, method: req.method, headers },
    (up) => {
      res.writeHead(up.statusCode ?? 502, up.headers);
      up.pipe(res);
    },
  );
  upstream.on("error", () => {
    if (!res.headersSent) res.writeHead(502);
    res.end("The model provider could not be reached.");
  });
  req.pipe(upstream);
}

export function attachLiveSocket(client: WebSocket, requestUrl: string, apiKey: string): void {
  const url = new URL(requestUrl, "http://127.0.0.1");
  const path = url.pathname.replace(/^\/openai/, "");
  const upstream = new WebSocket(`wss://${OPENAI_HOST}${path}`, {
    headers: { Authorization: `Bearer ${apiKey}`, "User-Agent": "Alfred Friend Broker" },
  });
  const pending: Array<{ data: Buffer; binary: boolean }> = [];
  upstream.on("open", () => {
    for (const message of pending) upstream.send(message.data, { binary: message.binary });
    pending.length = 0;
  });
  client.on("message", (data, isBinary) => {
    const payload = Buffer.isBuffer(data) ? data : Buffer.from(data as ArrayBuffer);
    if (upstream.readyState === WebSocket.OPEN) upstream.send(payload, { binary: isBinary });
    else pending.push({ data: payload, binary: isBinary });
  });
  upstream.on("message", (data, isBinary) => {
    if (client.readyState === WebSocket.OPEN) client.send(data, { binary: isBinary });
  });
  const closeBoth = () => {
    if (client.readyState === WebSocket.OPEN) client.close();
    if (upstream.readyState === WebSocket.OPEN) upstream.close();
  };
  client.on("close", closeBoth);
  upstream.on("close", closeBoth);
  upstream.on("error", closeBoth);
  client.on("error", closeBoth);
}

export function createSocketServer(): WebSocketServer {
  return new WebSocketServer({ noServer: true });
}

export function publicBase(req: IncomingMessage): string {
  const forwarded = headerOne(req.headers["x-forwarded-proto"]);
  const host = headerOne(req.headers["x-forwarded-host"]) || headerOne(req.headers.host) || "127.0.0.1";
  const proto =
    forwarded || (host.startsWith("localhost") || host.startsWith("127.0.0.1") ? "http" : "https");
  return `${proto}://${host}`;
}

function headerOne(value: string | string[] | undefined): string {
  if (Array.isArray(value)) return value[0] ?? "";
  return value ?? "";
}
