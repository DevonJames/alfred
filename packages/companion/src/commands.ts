/**
 * The game offers a command catalog. The model may choose one of those
 * commands in a JSON side channel. The spoken line never includes that JSON.
 */

export interface CompanionCommandOffer {
  name: string;
  description: string;
  args?: string[];
}

export interface CompanionCommandChoice {
  name: string;
  args?: Record<string, string>;
}

export interface CompanionReply {
  text: string;
  command: CompanionCommandChoice | null;
}

export function formatCommandCatalog(commands: readonly CompanionCommandOffer[]): string {
  const lines = commands.map((offer) => {
    const args = offer.args?.length ? ` args: ${offer.args.join(", ")}` : "";
    return `- ${offer.name}: ${offer.description}${args}`;
  });
  return [
    "COMMAND CATALOG",
    "You may choose at most one command from this list, or none.",
    "Speak the reply as prose. After the spoken line, add one JSON object on its own line:",
    '{"command":null} or {"command":{"name":"<one listed name>","args":{"<listed arg>":"<string>"}}}',
    "That JSON is not speech. Do not say the command name, and do not invent a name that is not listed.",
    ...lines,
  ].join("\n");
}

export function takeCommandChoice(
  raw: string,
  catalog: readonly CompanionCommandOffer[],
): CompanionReply {
  const split = splitCommandPayload(raw);
  return {
    text: split.text,
    command: catalog.length === 0 ? null : acceptChoice(split.command, catalog),
  };
}

function splitCommandPayload(raw: string): { text: string; command: unknown } {
  const trimmed = raw.trim();
  const whole = parseCommandJson(trimmed);
  if (whole) {
    const text = typeof whole.value.text === "string" ? whole.value.text : "";
    return { text: cleanSpoken(text), command: whole.value.command };
  }
  const side = findSideChannel(raw);
  if (!side) return { text: cleanSpoken(raw), command: null };
  const spoken = cleanSpoken(raw.slice(0, side.start) + raw.slice(side.end));
  return { text: spoken, command: side.value.command };
}

function findSideChannel(raw: string): { start: number; end: number; value: Record<string, unknown> } | null {
  let found: { start: number; end: number; value: Record<string, unknown> } | null = null;
  for (let i = 0; i < raw.length; i += 1) {
    if (raw[i] !== "{") continue;
    const end = matchingBrace(raw, i);
    if (end == null) continue;
    const parsed = parseCommandJson(raw.slice(i, end + 1));
    if (parsed) found = { start: i, end: end + 1, value: parsed.value };
  }
  return found;
}

function parseCommandJson(source: string): { value: Record<string, unknown> } | null {
  const stripped = source
    .trim()
    .replace(/^```(?:json)?\s*/i, "")
    .replace(/\s*```$/, "")
    .trim();
  if (!stripped.startsWith("{")) return null;
  try {
    const value = JSON.parse(stripped) as unknown;
    if (!value || typeof value !== "object" || Array.isArray(value) || !("command" in value)) return null;
    return { value: value as Record<string, unknown> };
  } catch {
    return null;
  }
}

function matchingBrace(source: string, open: number): number | null {
  let depth = 0;
  let quote = false;
  let escape = false;
  for (let i = open; i < source.length; i += 1) {
    const char = source[i];
    if (quote) {
      if (escape) escape = false;
      else if (char === "\\") escape = true;
      else if (char === '"') quote = false;
      continue;
    }
    if (char === '"') quote = true;
    else if (char === "{") depth += 1;
    else if (char === "}") {
      depth -= 1;
      if (depth === 0) return i;
    }
  }
  return null;
}

function acceptChoice(
  command: unknown,
  catalog: readonly CompanionCommandOffer[],
): CompanionCommandChoice | null {
  if (command == null) return null;
  if (!command || typeof command !== "object" || Array.isArray(command)) return null;
  const record = command as Record<string, unknown>;
  const name = typeof record.name === "string" ? record.name.trim() : "";
  const offer = catalog.find((item) => item.name === name);
  if (!offer) return null;
  const allowed = new Set(offer.args ?? []);
  const args: Record<string, string> = {};
  if (record.args && typeof record.args === "object" && !Array.isArray(record.args)) {
    for (const [key, value] of Object.entries(record.args)) {
      if (!allowed.has(key)) continue;
      if (typeof value === "string") args[key] = value;
      else if (typeof value === "number" || typeof value === "boolean") args[key] = String(value);
    }
  }
  return Object.keys(args).length > 0 ? { name, args } : { name };
}

function cleanSpoken(text: string): string {
  return text.replace(/[ \t]+\n/g, "\n").replace(/\n{3,}/g, "\n\n").trim();
}
