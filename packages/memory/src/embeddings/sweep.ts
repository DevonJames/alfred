import type { OipLocalMemoryProvider } from "../oip-local/provider.js";
import { isPersonalRevision, projectIdsOf } from "../projects.js";
import { readEmbeddingChoice } from "./choice.js";
import { embedTexts } from "./embed.js";
import { isLocalOnly } from "@alfred/core";

/**
 * Embed records that have no vector for the active model.
 * Chat turns land here; document ingest embeds its own chunks immediately.
 */
export async function sweepMissingEmbeddings(
  provider: OipLocalMemoryProvider,
  opts?: { limit?: number },
): Promise<{ embedded: number }> {
  const limit = opts?.limit ?? 32;
  const choice = await readEmbeddingChoice(provider.rootDir);
  const active = isLocalOnly() ? "local" : choice;
  await provider.fileVectors.ensureLoaded();
  const pending: Array<{
    id: string;
    revision: string;
    text: string;
    projectIds: string[];
    personal: boolean;
  }> = [];

  for (const type of ["Observation", "Entity", "Assertion"] as const) {
    if (pending.length >= limit) break;
    for (const row of provider.sqlite.listByType(type, 4000)) {
      if (pending.length >= limit) break;
      if (provider.fileVectors.hasCurrent(row.id, active)) continue;
      const rev = await provider.packages.readCurrent(row.logical_id);
      if (!rev) continue;
      const text = `${rev.name ?? ""} ${rev.text ?? ""}`.replace(/\s+/g, " ").trim();
      if (!text) continue;
      pending.push({
        id: rev.id,
        revision: rev.revision,
        text,
        projectIds: projectIdsOf(rev),
        personal: isPersonalRevision(rev),
      });
    }
  }

  if (!pending.length) return { embedded: 0 };
  const embedded = await embedTexts(
    pending.map((row) => row.text),
    { provider: choice, role: "passage" },
  );
  for (let i = 0; i < pending.length; i++) {
    const row = pending[i]!;
    const embedding = embedded.vectors[i];
    if (!embedding?.length) continue;
    await provider.fileVectors.upsertScoped({
      recordId: row.id,
      revision: row.revision,
      text: row.text,
      embedding,
      projectIds: row.projectIds,
      personal: row.personal,
      embeddingProvider: embedded.provider,
    });
  }
  await provider.fileVectors.writeStore({
    provider: embedded.provider,
    model: embedded.model || embedded.provider,
  });
  return { embedded: pending.length };
}
