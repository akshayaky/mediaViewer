import {
  type RemoteMediaFileInfo,
  SYNC_TABLES,
  type LocalDeviceInfo,
  type SqliteExecutor,
  type SyncDeltaPayload,
  type SyncTableName
} from './types';

export async function installJournal(db: SqliteExecutor) {
  await db.execute(
    'CREATE TABLE IF NOT EXISTS sync_change(seq INTEGER PRIMARY KEY AUTOINCREMENT, table_name TEXT NOT NULL, body TEXT NOT NULL)'
  );
  await db.execute(
    "CREATE INDEX IF NOT EXISTS sync_change_key ON sync_change(table_name,json_extract(body,'$.id'),seq)"
  );
  // Keep the first event for dependency order during bootstrap and the latest for incremental readers.
  await db.execute(`CREATE TRIGGER IF NOT EXISTS sync_compact AFTER INSERT ON sync_change BEGIN
    DELETE FROM sync_change WHERE table_name=NEW.table_name AND json_extract(body,'$.id')=json_extract(NEW.body,'$.id')
    AND seq<NEW.seq AND seq>(SELECT min(seq) FROM sync_change WHERE table_name=NEW.table_name
      AND json_extract(body,'$.id')=json_extract(NEW.body,'$.id')); END`);
  await db.execute(
    'CREATE TABLE IF NOT EXISTS sync_offsets(peer TEXT PRIMARY KEY, sent INTEGER DEFAULT 0, received INTEGER DEFAULT 0)'
  );
  await db.execute(
    'CREATE TABLE IF NOT EXISTS peer_inventory(owner TEXT NOT NULL, file_id TEXT NOT NULL, media_id TEXT, metadata TEXT, seq INTEGER NOT NULL, PRIMARY KEY(owner,file_id))'
  );
  await db.execute('CREATE INDEX IF NOT EXISTS peer_inventory_media ON peer_inventory(media_id,owner)');
  await db.execute(`CREATE TRIGGER IF NOT EXISTS inventory_cache_insert AFTER INSERT ON peer_inventory BEGIN
    DELETE FROM peer_file_cache WHERE owner=NEW.owner AND media_id=NEW.media_id; END`);
  await db.execute(`CREATE TRIGGER IF NOT EXISTS inventory_cache_update AFTER UPDATE ON peer_inventory BEGIN
    DELETE FROM peer_file_cache WHERE owner=NEW.owner AND media_id IN (OLD.media_id,NEW.media_id); END`);
  for (const table of SYNC_TABLES) {
    const [installed] = await db.select<unknown[]>(
      "SELECT 1 FROM sqlite_master WHERE type='trigger' AND name=?",
      ['journal_insert_' + table]
    );
    if (installed) continue;
    const columns = await db.select<Array<{ name: string }>>('PRAGMA table_info(' + table + ')');
    const body = (prefix: string, deleted = false) =>
      'json_object(' +
      columns
        .map(({ name }) => {
          const value =
            deleted && (name === 'updated_at' || name === 'deleted_at')
              ? "strftime('%Y-%m-%dT%H:%M:%fZ','now')"
              : prefix + '"' + name + '"';
          return "'" + name + "'," + value;
        })
        .join(',') +
      ')';
    // Install insert last. Interrupted migration can replay the seed safely.
    for (const op of ['UPDATE', 'DELETE']) {
      await db.execute(`CREATE TRIGGER IF NOT EXISTS journal_${op.toLowerCase()}_${table} AFTER ${op} ON ${table} BEGIN
        INSERT INTO sync_change(table_name,body) VALUES('${table}',${body(op === 'DELETE' ? 'OLD.' : 'NEW.', op === 'DELETE')}); END`);
    }
    await db.execute(`INSERT INTO sync_change(table_name,body) SELECT '${table}',${body('')} FROM ${table}`);
    await db.execute(`CREATE TRIGGER journal_insert_${table} AFTER INSERT ON ${table} BEGIN
      INSERT INTO sync_change(table_name,body) VALUES('${table}',${body('NEW.')}); END`);
  }
  const [inventory] = await db.select<unknown[]>(
    "SELECT 1 FROM sqlite_master WHERE type='trigger' AND name='inventory_insert'"
  );
  if (!inventory) {
    const fields = [
      'id',
      'media_id',
      'filename',
      'extension',
      'size',
      'file_type',
      'season',
      'episode',
      'end_episode',
      'parsed_title',
      'parsed_year'
    ];
    const metadata = (prefix: string) =>
      'json_object(' + fields.map(key => "'" + key + "'," + prefix + key).join(',') + ')';
    const update =
      "INSERT INTO sync_change(table_name,body) VALUES('inventory',CASE WHEN NEW.file_exists=1 AND NEW.media_id IS NOT NULL THEN " +
      metadata('NEW.') +
      " ELSE json_object('id',NEW.id) END);";
    await db.execute(
      'CREATE TRIGGER IF NOT EXISTS inventory_update AFTER UPDATE ON local_file BEGIN ' + update + ' END'
    );
    await db.execute(
      "CREATE TRIGGER IF NOT EXISTS inventory_delete AFTER DELETE ON local_file BEGIN INSERT INTO sync_change(table_name,body) VALUES('inventory',json_object('id',OLD.id)); END"
    );
    await db.execute(
      "INSERT INTO sync_change(table_name,body) SELECT 'inventory'," +
        metadata('') +
        ' FROM local_file WHERE file_exists=1 AND media_id IS NOT NULL'
    );
    await db.execute('CREATE TRIGGER inventory_insert AFTER INSERT ON local_file BEGIN ' + update + ' END');
  }
}

export async function applyInventory(db: SqliteExecutor, owner: string, page: ChangePage) {
  for (const { file, seq } of page.files) {
    await db.execute(
      `INSERT INTO peer_inventory(owner,file_id,media_id,metadata,seq) VALUES(?,?,?,?,?)
      ON CONFLICT(owner,file_id) DO UPDATE SET media_id=excluded.media_id,metadata=excluded.metadata,seq=excluded.seq
      WHERE excluded.seq>seq`,
      [owner, file.id, file.media_id ?? null, file.media_id ? JSON.stringify(file) : null, seq]
    );
  }
}

export interface ChangePage {
  delta: SyncDeltaPayload;
  files: Array<{ seq: number; file: RemoteMediaFileInfo }>;
  end: number;
  more: boolean;
}
export async function changePage(
  db: SqliteExecutor,
  local: LocalDeviceInfo,
  after: number
): Promise<ChangePage> {
  const sizes = await db.select<Array<{ seq: number; size: number }>>(
    'SELECT seq,length(CAST(body AS BLOB)) size FROM sync_change WHERE seq>? ORDER BY seq LIMIT 129',
    [after]
  );
  const delta: SyncDeltaPayload = {
    version: 1,
    sourceDeviceId: local.deviceId,
    sourceDeviceName: local.deviceName,
    generatedAt: new Date().toISOString(),
    since: null,
    tables: {
      media: [],
      media_history: [],
      external_ids: [],
      playback_progress: [],
      media_skip_segments: [],
      availability: [],
      game_sessions: []
    }
  };
  const files: Array<{ seq: number; file: RemoteMediaFileInfo }> = [];
  let bytes = 0;
  let end = after;
  for (const { seq, size } of sizes.slice(0, 128)) {
    if (size > 12 * 1024 * 1024) throw new Error('One library record exceeds the sync message limit.');
    if (bytes && bytes + size > 4 * 1024 * 1024) break;
    bytes += size;
    end = seq;
  }
  const rows = await db.select<Array<{ seq: number; table_name: SyncTableName | 'inventory'; body: string }>>(
    'SELECT seq,table_name,body FROM sync_change WHERE seq>? AND seq<=? ORDER BY seq',
    [after, end]
  );
  for (const entry of rows) {
    if (entry.table_name === 'inventory') files.push({ seq: entry.seq, file: JSON.parse(entry.body) });
    else delta.tables[entry.table_name].push(JSON.parse(entry.body));
  }
  return { delta, files, end, more: sizes.some(row => row.seq > end) };
}

export async function offsets(db: SqliteExecutor, peer: string) {
  const [row] = await db.select<Array<{ sent: number; received: number }>>(
    'SELECT sent,received FROM sync_offsets WHERE peer=?',
    [peer]
  );
  return row ?? { sent: 0, received: 0 };
}
export async function acknowledge(db: SqliteExecutor, peer: string, sent: number, received: number) {
  await db.execute(
    `INSERT INTO sync_offsets(peer,sent,received) VALUES(?,?,?) ON CONFLICT(peer) DO UPDATE SET
    sent=max(sent,excluded.sent), received=max(received,excluded.received)`,
    [peer, sent, received]
  );
}
