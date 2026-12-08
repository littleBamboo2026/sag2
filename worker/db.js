// D1 access for the knowledge base. Every statement is small: a chunk row holds
// at most CHUNK_SIZE characters, so nothing approaches D1's value limits.

const BATCH = 50;

const FILE_COLUMNS = 'id, name, size, type, chunks, created_at AS createdAt, updated_at AS updatedAt';

async function runBatch(db, statements) {
  for (let start = 0; start < statements.length; start += BATCH) {
    await db.batch(statements.slice(start, start + BATCH));
  }
}

export function createDb(db) {
  if (!db) throw new Error('缺少 DB 绑定（D1 数据库）');

  return {
    async listFiles() {
      const { results } = await db.prepare(`SELECT ${FILE_COLUMNS} FROM files ORDER BY name`).all();
      return results || [];
    },

    async getFile(id) {
      return db.prepare(`SELECT ${FILE_COLUMNS} FROM files WHERE id = ?`).bind(id).first();
    },

    /** Insert the record and its chunk rows. */
    async insertFile(file, texts) {
      const statements = [
        db.prepare(
          'INSERT INTO files (id, name, size, type, chunks, created_at, updated_at)'
          + ' VALUES (?, ?, ?, ?, ?, ?, ?)',
        ).bind(file.id, file.name, file.size, file.type, texts.length, file.createdAt, file.updatedAt),
        ...texts.map((text, index) => db
          .prepare('INSERT INTO chunks (file_id, idx, text) VALUES (?, ?, ?)')
          .bind(file.id, index, text)),
      ];
      await runBatch(db, statements);
    },

    async updateFile(id, { chunks, updatedAt }) {
      await db.prepare('UPDATE files SET chunks = ?, updated_at = ? WHERE id = ?')
        .bind(chunks, updatedAt, id).run();
    },

    async deleteFile(id) {
      await db.batch([
        db.prepare('DELETE FROM chunks WHERE file_id = ?').bind(id),
        db.prepare('DELETE FROM files WHERE id = ?').bind(id),
      ]);
    },

    /** @returns {Promise<string[]>} the stored text segments, in order */
    async readChunks(id) {
      const { results } = await db
        .prepare('SELECT text FROM chunks WHERE file_id = ? ORDER BY idx')
        .bind(id)
        .all();
      return (results || []).map((row) => row.text);
    },

    /**
     * Every stored chunk with its file name, newest files first. Bounded, so
     * the keyword fallback cannot pull an unbounded knowledge base into memory.
     */
    async allChunks(limit = 500) {
      const { results } = await db
        .prepare(
          'SELECT c.file_id AS fileId, f.name AS name, c.text AS text'
          + ' FROM chunks c JOIN files f ON f.id = c.file_id'
          + ' ORDER BY f.created_at DESC, c.idx ASC LIMIT ?',
        )
        .bind(limit)
        .all();
      return results || [];
    },
  };
}
