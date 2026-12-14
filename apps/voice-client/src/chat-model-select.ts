import {
  CHAT_MODELS,
  DEFAULT_CHAT_MODEL_ID,
  formatChatModelOption,
  resolveChatModelId,
  type ChatModel,
} from "@alfred/contracts";

const STORAGE_KEY = "alfred.chatModel";

export function loadStoredChatModel(): string {
  try {
    return resolveChatModelId(globalThis.localStorage?.getItem(STORAGE_KEY) ?? undefined);
  } catch {
    return DEFAULT_CHAT_MODEL_ID;
  }
}

export function persistChatModel(id: string): void {
  try {
    globalThis.localStorage?.setItem(STORAGE_KEY, resolveChatModelId(id));
  } catch {
    /* quota / private mode */
  }
}

async function alignStoredModel(models: ChatModel[]): Promise<void> {
  try {
    const named = (globalThis as { alfredUrl?: (path: string) => string }).alfredUrl;
    const proxy = globalThis.location?.pathname.match(/^(\/proxy\/[^/]+)/)?.[1] ?? "";
    const base = named
      ? named("/settings/interface/providers")
      : `${proxy}/settings/interface/providers`;
    const res = await fetch(base);
    if (!res.ok) return;
    const body = (await res.json()) as {
      primary?: { provider?: string; model?: string };
      secondary?: { provider?: string };
    };
    const allowed = new Set(
      [body.primary?.provider, body.secondary?.provider].filter((provider) => provider),
    );
    const stored = globalThis.localStorage?.getItem(STORAGE_KEY);
    const storedModel = models.find((model) => model.id === stored);
    if (storedModel && allowed.has(storedModel.provider)) return;
    if (body.primary?.model) persistChatModel(body.primary.model);
  } catch {
    /* settings are optional; the stored chat model still applies */
  }
}

export async function fillChatModelSelect(select: HTMLSelectElement): Promise<string> {
  let models: ChatModel[] = [...CHAT_MODELS];
  try {
    const named = (globalThis as { alfredUrl?: (path: string) => string }).alfredUrl;
    const proxy = globalThis.location?.pathname.match(/^(\/proxy\/[^/]+)/)?.[1] ?? "";
    const base = named ? named("/intelligence/api/chat-models") : `${proxy}/intelligence/api/chat-models`;
    const res = await fetch(base);
    if (res.ok) {
      const body = (await res.json()) as { models?: ChatModel[]; localOnly?: boolean };
      if (Array.isArray(body.models)) models = body.models;
    }
  } catch {
    /* the static catalog still works offline from the desktop API */
  }
  await alignStoredModel(models);
  const selected = loadStoredChatModel();
  select.replaceChildren();
  if (!models.length) {
    const option = document.createElement("option");
    option.value = "";
    option.textContent = "Start a model in Intelligence Box";
    select.appendChild(option);
    return selected;
  }
  const groups = new Map<string, ChatModel[]>();
  for (const model of models) {
    const label =
      model.provider === "openai"
        ? "OpenAI"
        : model.provider === "xai"
          ? "xAI"
          : model.provider === "venice"
            ? "Venice"
            : "Local";
    const list = groups.get(label) ?? [];
    list.push(model);
    groups.set(label, list);
  }
  for (const [label, models] of groups) {
    const group = document.createElement("optgroup");
    group.label = label;
    for (const model of models) {
      const option = document.createElement("option");
      option.value = model.id;
      option.textContent = formatChatModelOption(model);
      group.appendChild(option);
    }
    select.appendChild(group);
  }
  const known = models.some((model) => model.id === selected);
  select.value = known ? selected : models[0]!.id;
  if (!known && models[0]) persistChatModel(models[0].id);
  return select.value;
}
