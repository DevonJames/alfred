import { defaultOipMemoryRoot } from "../oip-local/paths.js";
import { OipLocalMemoryProvider } from "../oip-local/provider.js";
import type { MemoryRevision } from "../oip-local/schemas.js";
import { loadDocsLedger } from "./ledger.js";
import { upsertFolderEntity } from "./oip-write.js";
import { renameDocsSource } from "./sources.js";
import type { DocsLedgerEntry, DocsSource } from "./types.js";

export interface DocsFolderRenameResult {
  source: DocsSource;
  previousLabel: string;
  hubDid?: string;
  updated: number;
}

export function rewriteCopiedFolderLabel(
  value: unknown,
  oldLabel: string,
  newLabel: string,
): string | undefined {
  if (typeof value !== "string" || !oldLabel || value === newLabel) return undefined;
  if (value === oldLabel) return newLabel;
  const suffix = ` in ${oldLabel}`;
  if (value.endsWith(suffix)) return `${value.slice(0, -suffix.length)} in ${newLabel}`;
  return undefined;
}

export async function renameDocsFolderLabel(opts: {
  id: string;
  label: string;
  profileId?: string;
  provider?: OipLocalMemoryProvider;
}): Promise<DocsFolderRenameResult> {
  const profileId = opts.profileId ?? process.env.ALFRED_PROFILE_ID ?? "profile.default";
  const renamed = await renameDocsSource(profileId, opts.id, opts.label);
  if (!renamed) throw new Error(`No watched folder matching "${opts.id}"`);
  const { source, previousLabel } = renamed;
  if (previousLabel === source.label) {
    return { source, previousLabel, updated: 0 };
  }

  const ledger = await loadDocsLedger(profileId);
  const entries = ledgerEntriesForSource(source, ledger);
  if (!entries.length) {
    return { source, previousLabel, updated: 0 };
  }

  const provider = opts.provider ?? new OipLocalMemoryProvider(defaultOipMemoryRoot(profileId));
  const ids = collectRecordIds(entries);
  const folderDid = entries.find((e) => e.folderDid)?.folderDid;
  const learnedAt = new Date().toISOString();
  const hub = await upsertFolderEntity(provider, source, learnedAt, folderDid);
  ids.add(hub.id);

  let updated = 1;
  for (const id of ids) {
    if (id === hub.id) continue;
    const rec = await provider.resolveRef(id);
    if (!rec) continue;
    if (await patchCopiedFolderLabel(provider, rec, previousLabel, source.label)) updated += 1;
  }

  return { source, previousLabel, hubDid: hub.id, updated };
}

function ledgerEntriesForSource(
  source: DocsSource,
  ledger: Map<string, DocsLedgerEntry>,
): DocsLedgerEntry[] {
  const prefix = source.path.endsWith("/") ? source.path : `${source.path}/`;
  return [...ledger.values()].filter(
    (entry) => entry.path === source.path || entry.path.startsWith(prefix),
  );
}

function collectRecordIds(entries: DocsLedgerEntry[]): Set<string> {
  const ids = new Set<string>();
  for (const entry of entries) {
    if (entry.folderDid) ids.add(entry.folderDid);
    if (entry.fileDid) ids.add(entry.fileDid);
    for (const did of Object.values(entry.sectionKeys)) if (did) ids.add(did);
    for (const did of entry.extractDids) if (did) ids.add(did);
  }
  return ids;
}

async function patchCopiedFolderLabel(
  provider: OipLocalMemoryProvider,
  rec: MemoryRevision,
  oldLabel: string,
  newLabel: string,
): Promise<boolean> {
  const patch: Partial<MemoryRevision> = {};
  const nextName = rewriteCopiedFolderLabel(rec.name, oldLabel, newLabel);
  if (nextName !== undefined) patch.name = nextName;
  const nextText = rewriteCopiedFolderLabel(rec.text, oldLabel, newLabel);
  if (nextText !== undefined) patch.text = nextText;

  const schema = rec.schema && typeof rec.schema === "object" ? { ...rec.schema } : {};
  const nextSchemaName = rewriteCopiedFolderLabel(schema.name, oldLabel, newLabel);
  if (nextSchemaName !== undefined) {
    schema.name = nextSchemaName;
    patch.schema = schema;
  }

  if (rec.provenance?.folderLabel === oldLabel) {
    patch.provenance = { folderLabel: newLabel };
  }

  if (!Object.keys(patch).length) return false;
  await provider.updateRecord(rec.id, patch, { reindex: true });
  return true;
}
