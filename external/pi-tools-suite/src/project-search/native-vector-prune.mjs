import { digest } from "./native-embedding-provider.mjs";

const MAX_DOCUMENT_CHARS = 8192;

/** The embedded text of a chunk and its cache key. Retrieval and pruning must agree on both. */
export function documentInput(path, title, content) {
  const text = `${path}\n${title}\n${content}`.slice(0, MAX_DOCUMENT_CHARS);
  return { text, digest: digest("document\0" + text) };
}

/** Decide which vectors the next snapshot still uses. Runs before the writer lock because
 * hashing every chunk is slow; the publisher's generation check proves the rows read here
 * are still current. Without a configured identity, vectors of every model are kept. */
export function planVectorPrune(db, previous, scan, { changed, identity }) {
  if (!db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='vectors'").get()) return undefined;
  const otherModel = identity && db.prepare("SELECT 1 FROM vectors WHERE identity<>? LIMIT 1").get(identity);
  if (!changed && !otherModel) return undefined;
  const live = new Set();
  for (const row of db.prepare("SELECT path,title,content FROM pix_native_chunks").iterate()) {
    if (scan.files.get(row.path)?.hash === previous.files.get(row.path)) {
      live.add(documentInput(row.path, row.title, row.content).digest);
    }
  }
  for (const [name, file] of scan.files) {
    if (previous.files.get(name) === file.hash) continue;
    for (const chunk of file.chunks) live.add(documentInput(name, chunk.title, chunk.content).digest);
  }
  return { live, identity };
}

/** Call inside the publication transaction. Cached query vectors are dropped too:
 * their keys cannot be told apart from those of removed documents. */
export function pruneVectors(db, { live, identity }) {
  const remove = db.prepare("DELETE FROM vectors WHERE identity=? AND digest=?");
  for (const row of db.prepare("SELECT identity,digest FROM vectors").all()) {
    if (!live.has(row.digest) || (identity && row.identity !== identity)) remove.run(row.identity, row.digest);
  }
}
