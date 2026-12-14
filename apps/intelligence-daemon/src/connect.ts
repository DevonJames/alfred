/**
 * Reach Alfred the same way a phone does: LAN first, then the relay.
 * The daemon never needs an inbound port. It discovers Alfred and holds
 * an outbound long-poll. Alfred uses a direct URL only when one answers.
 */

export type DiscoverOptions = {
  directUrl?: string;
  serverId?: string;
  claimSecret?: string;
  cloudUrl?: string;
  fetchImpl?: typeof fetch;
  timeoutMs?: number;
};

export type DiscoveredAlfred = {
  baseUrl: string;
  cloudToken?: string;
  via: "direct" | "lan" | "wan" | "relay";
};

type Candidate = { type: string; url: string; priority?: number };

function trimSlash(url: string): string {
  return url.replace(/\/$/, "");
}

async function probe(url: string, cloudToken: string | undefined, timeoutMs: number, fetchImpl: typeof fetch): Promise<boolean> {
  const headers: Record<string, string> = {};
  if (cloudToken && url.includes("/proxy/")) headers["x-cloud-token"] = `Bearer ${cloudToken}`;
  try {
    const res = await fetchImpl(`${trimSlash(url)}/connect/health`, {
      headers,
      signal: AbortSignal.timeout(timeoutMs),
    });
    return res.ok;
  } catch {
    return false;
  }
}

export async function discoverAlfred(opts: DiscoverOptions): Promise<DiscoveredAlfred | null> {
  const fetchImpl = opts.fetchImpl ?? fetch;
  const timeoutMs = opts.timeoutMs ?? 4_000;
  const direct = opts.directUrl?.trim();
  if (direct && (await probe(direct, undefined, timeoutMs, fetchImpl))) {
    return { baseUrl: trimSlash(direct), via: "direct" };
  }

  const serverId = opts.serverId?.trim();
  const claimSecret = opts.claimSecret?.trim().toUpperCase();
  if (!serverId || !claimSecret) return null;
  const cloudUrl = trimSlash(opts.cloudUrl?.trim() || "https://api.alfrd.net");
  let token = "";
  let candidates: Candidate[] = [];
  try {
    const res = await fetchImpl(`${cloudUrl}/servers/link`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ serverId, claimSecret }),
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (!res.ok) return null;
    const body = (await res.json()) as { token?: string; connectionCandidates?: Candidate[] };
    token = body.token?.trim() || "";
    candidates = Array.isArray(body.connectionCandidates) ? body.connectionCandidates : [];
  } catch {
    return null;
  }
  if (!candidates.some((candidate) => candidate.type === "relay")) {
    candidates.push({ type: "relay", url: `${cloudUrl}/proxy/${serverId}`, priority: 100 });
  }
  const ordered = [...candidates].sort((a, b) => (a.priority ?? 100) - (b.priority ?? 100));
  for (const candidate of ordered) {
    if (!candidate.url) continue;
    const via = candidate.type === "lan" || candidate.type === "wan" || candidate.type === "relay" ? candidate.type : "relay";
    if (await probe(candidate.url, token, timeoutMs, fetchImpl)) {
      return { baseUrl: trimSlash(candidate.url), cloudToken: token || undefined, via };
    }
  }
  return null;
}
