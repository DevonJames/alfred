import { Worker } from "node:worker_threads";
import { toFtsQuery } from "./indexes/sqlite-index.js";

const WORKER_SOURCE = `
const { parentPort, workerData } = require("node:worker_threads");
const { DatabaseSync } = require("node:sqlite");
try {
  const db = new DatabaseSync(workerData.dbPath);
  const rows = db.prepare(
    "SELECT record_id, bm25(records_fts) AS rank FROM records_fts WHERE records_fts MATCH ? ORDER BY rank LIMIT ?",
  ).all(workerData.match, workerData.limit);
  db.close();
  parentPort.postMessage({ ok: true, rows });
} catch (err) {
  parentPort.postMessage({ ok: false, error: err && err.message ? err.message : String(err) });
}
`;

/** Full-text search on a second read-only connection so it can overlap the relationship walk. */
export function searchFtsOffThread(
  dbPath: string,
  text: string,
  limit: number,
): Promise<Array<{ record_id: string }> | null> {
  const match = toFtsQuery(text);
  if (!match) return Promise.resolve([]);
  return new Promise((resolve) => {
    let settled = false;
    const finish = (rows: Array<{ record_id: string }> | null) => {
      if (settled) return;
      settled = true;
      resolve(rows);
    };
    let worker: Worker;
    try {
      worker = new Worker(WORKER_SOURCE, {
        eval: true,
        workerData: { dbPath, match, limit },
      });
    } catch {
      finish(null);
      return;
    }
    const timer = setTimeout(() => {
      void worker.terminate();
      finish(null);
    }, 2500);
    worker.once("message", (message: { ok?: boolean; rows?: Array<{ record_id: string }> }) => {
      clearTimeout(timer);
      void worker.terminate();
      finish(message?.ok && Array.isArray(message.rows) ? message.rows : null);
    });
    worker.once("error", () => {
      clearTimeout(timer);
      void worker.terminate();
      finish(null);
    });
  });
}
