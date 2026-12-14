/** Prefix root-absolute src/href so proxied HTML keeps loading through /proxy/:id. */
export function prefixHtmlForProxy(html: string, prefix: string): string {
  const base = prefix.replace(/\/+$/, "");
  if (!base.startsWith("/proxy/")) return html;
  if (html.includes(`${base}/alfred-base.js`)) return html;
  return html.replace(/(src|href)=(["'])\/(?!\/)/gi, (_match, attr: string, quote: string) => {
    return `${attr}=${quote}${base}/`;
  });
}

export function relayFetchTimeoutMs(path: string): number {
  if (/brief-me/.test(path)) return 90_000;
  if (/^\/notes(\/|$)/.test(path) || /^\/api\/notes(\/|$)/.test(path) || /^\/api\/v1\/notes(\/|$)/.test(path)) {
    return 60_000;
  }
  return 25_000;
}

/** Hub HTML rewrite can double `/proxy/:id` onto already-prefixed paths. */
export function stripRelayProxyPrefix(path: string): string {
  let next = path || "/";
  for (let i = 0; i < 4; i += 1) {
    if (next.startsWith("//")) {
      next = next.slice(1);
      continue;
    }
    if (!next.startsWith("/proxy/")) break;
    next = next.replace(/^\/proxy\/[^/]+/, "") || "/";
  }
  return next.startsWith("/") ? next : `/${next}`;
}
