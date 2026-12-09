import { isTauriRuntime } from './lanTransport';
import type { LocalDeviceInfo, SqliteExecutor, SyncDeviceRecord } from './types';

import { isRoutableLanIpv4 } from './qrPairing';

const providers = {
  tmdb: ['tmdb_api_key'],
  twitch: ['twitch_client_id', 'twitch_client_secret'],
  rawg: ['rawg_api_key'],
  steam: ['steam_api_key']
} as const;
type Provider = keyof typeof providers;
export const providerSettingKeys = new Set<string>(Object.values(providers).flat());
interface Credential {
  provider: Provider;
  revision: number;
  writer: string;
  values_json: string;
}
interface Member {
  id: string;
  name: string;
  public_key: string;
  ip: string | null;
  port: number | null;
}
interface MembershipChange {
  id: string;
  revision: number;
  removed: number;
  writer: string;
}
export interface GroupState {
  members: Member[];
  changes: MembershipChange[];
  credentials: Credential[];
}

export const groupSchema = [
  'CREATE TABLE IF NOT EXISTS group_identity (id INTEGER PRIMARY KEY CHECK(id=1), private_key TEXT NOT NULL, public_key TEXT NOT NULL)',
  'CREATE TABLE IF NOT EXISTS group_endpoint(id TEXT PRIMARY KEY, ip TEXT NOT NULL, port INTEGER NOT NULL)',
  'CREATE TABLE IF NOT EXISTS group_member (id TEXT PRIMARY KEY, public_key TEXT NOT NULL)',
  'CREATE TABLE IF NOT EXISTS group_membership (id TEXT PRIMARY KEY, revision INTEGER NOT NULL, removed INTEGER NOT NULL, writer TEXT NOT NULL)',
  'CREATE TABLE IF NOT EXISTS group_credential (provider TEXT PRIMARY KEY, revision INTEGER NOT NULL, writer TEXT NOT NULL, values_json TEXT NOT NULL)',
  ...['INSERT', 'UPDATE'].map(
    event => `CREATE TRIGGER IF NOT EXISTS group_remove_${event}
    AFTER ${event} ON group_membership WHEN NEW.removed=1 BEGIN
    DELETE FROM sync_devices WHERE device_id=NEW.id;
    DELETE FROM peer_inventory WHERE owner=NEW.id;
    DELETE FROM sync_offsets WHERE peer=NEW.id;
    DELETE FROM peer_file_cache WHERE owner=NEW.id;
    DELETE FROM group_endpoint WHERE id=NEW.id;
  END`
  ),
  ...['INSERT', 'UPDATE'].map(
    event => `CREATE TRIGGER IF NOT EXISTS group_credential_${event} AFTER ${event} ON group_credential BEGIN
    ${Object.entries(providers)
      .flatMap(([provider, keys]) =>
        keys.map(
          (key, index) =>
            `INSERT INTO settings(key,value) SELECT '${key}',json_extract(NEW.values_json,'$[${index}]') WHERE NEW.provider='${provider}'
       ON CONFLICT(key) DO UPDATE SET value=excluded.value;`
        )
      )
      .join('\n')}
  END`
  )
];

const encode = (bytes: Uint8Array) => Array.from(bytes, byte => byte.toString(16).padStart(2, '0')).join('');
function decode(hex: string) {
  if (!/^(?:[\da-f]{2})+$/i.test(hex)) throw new Error('Invalid encrypted message.');
  return Uint8Array.from(hex.match(/../g)!, b => parseInt(b, 16));
}

async function cipherKey(secret: string) {
  const material = await crypto.subtle.importKey('raw', new TextEncoder().encode(secret), 'HKDF', false, [
    'deriveKey'
  ]);
  return crypto.subtle.deriveKey(
    {
      name: 'HKDF',
      hash: 'SHA-256',
      salt: new Uint8Array(32),
      info: new TextEncoder().encode('veyview/group/v2')
    },
    material,
    { name: 'AES-GCM', length: 256 },
    false,
    ['encrypt', 'decrypt']
  );
}

export async function seal(secret: string, context: string, value: unknown) {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const ciphertext = await crypto.subtle.encrypt(
    { name: 'AES-GCM', iv, additionalData: new TextEncoder().encode(context) },
    await cipherKey(secret),
    new TextEncoder().encode(JSON.stringify(value))
  );
  const data = new Uint8Array(ciphertext);
  const chunks: string[] = [];
  for (let start = 0; start < data.length; start += 32768)
    chunks.push(String.fromCharCode(...data.subarray(start, start + 32768)));
  return { iv: encode(iv), ciphertext: btoa(chunks.join('')) };
}

export async function openEnvelope<T>(
  secret: string,
  context: string,
  envelope: Awaited<ReturnType<typeof seal>>
): Promise<T> {
  const bytes = await crypto.subtle.decrypt(
    { name: 'AES-GCM', iv: decode(envelope.iv), additionalData: new TextEncoder().encode(context) },
    await cipherKey(secret),
    Uint8Array.from(atob(envelope.ciphertext), c => c.charCodeAt(0))
  );
  return JSON.parse(new TextDecoder().decode(bytes));
}

async function identity(db: SqliteExecutor) {
  const query = () =>
    db.select<Array<{ private_key: string; public_key: string }>>('SELECT * FROM group_identity WHERE id=1');
  const [existing] = await query();
  if (existing) return existing;
  const keys = await crypto.subtle.generateKey({ name: 'ECDH', namedCurve: 'P-256' }, true, ['deriveBits']);
  await db.execute('INSERT OR IGNORE INTO group_identity VALUES(1,?,?)', [
    JSON.stringify(await crypto.subtle.exportKey('jwk', keys.privateKey)),
    encode(new Uint8Array(await crypto.subtle.exportKey('raw', keys.publicKey)))
  ]);
  return (await query())[0];
}

export async function saveProviderSettings(
  db: SqliteExecutor,
  writer: string,
  values: Record<string, string>
) {
  for (const [provider, keys] of Object.entries(providers)) {
    if (!keys.some(key => typeof values[key] === 'string')) continue;
    // Read the other half of a partial Twitch edit in the same SQLite statement.
    const args: string[] = [];
    const fields = keys.map(key => {
      if (typeof values[key] === 'string') {
        args.push(values[key]);
        return '?';
      }
      args.push(key);
      return "coalesce((SELECT value FROM settings WHERE key=?),'')";
    });
    await db.execute(
      `WITH candidate(v) AS (SELECT json_array(${fields.join(',')}))
      INSERT INTO group_credential(provider,revision,writer,values_json)
      SELECT ?,1,?,v FROM candidate WHERE v<>? OR EXISTS(
        SELECT 1 FROM settings WHERE key IN (${keys.map(() => '?').join(',')}) AND value<>'')
      ON CONFLICT(provider) DO UPDATE SET revision=revision+1,writer=excluded.writer,values_json=excluded.values_json
      WHERE values_json<>excluded.values_json`,
      [...args, provider, writer, JSON.stringify(keys.map(() => '')), ...keys]
    );
  }
}

export async function readGroup(
  db: SqliteExecutor,
  local: LocalDeviceInfo,
  ip: string | undefined,
  port: number | null
): Promise<GroupState> {
  const keys = await identity(db);
  const members = await db.select<
    Member[]
  >(`SELECT m.id,d.device_name name,m.public_key,d.last_ip ip,d.last_port port
    FROM group_member m JOIN sync_devices d ON m.id=d.device_id`);
  members.push({
    id: local.deviceId,
    name: local.deviceName,
    public_key: keys.public_key,
    ip: ip ?? null,
    port
  });
  for (const [provider, names] of Object.entries(providers)) {
    const rows = await db.select<Array<{ key: string; value: string }>>(
      `SELECT key,value FROM settings WHERE key IN (${names.map(() => '?').join(',')})`,
      [...names]
    );
    const values = names.map(name => rows.find(row => row.key === name)?.value ?? '');
    if (values.some(Boolean))
      await db.execute('INSERT OR IGNORE INTO group_credential VALUES(?,0,?,?)', [
        provider,
        local.deviceId,
        JSON.stringify(values)
      ]);
  }
  return {
    members,
    changes: await db.select<MembershipChange[]>('SELECT * FROM group_membership'),
    credentials: await db.select<Credential[]>('SELECT * FROM group_credential')
  };
}

export async function applyGroup(
  db: SqliteExecutor,
  local: LocalDeviceInfo,
  sender: SyncDeviceRecord,
  state: GroupState
) {
  let membershipChanged = false;
  for (const change of state.changes) {
    if (change.id === local.deviceId || !Number.isSafeInteger(change.revision) || change.revision < 1)
      continue;
    if (change.removed !== 0 && change.removed !== 1) continue;
    const result = await db.execute(
      `INSERT INTO group_membership VALUES(?,?,?,?) ON CONFLICT(id) DO UPDATE SET
      revision=excluded.revision,removed=excluded.removed,writer=excluded.writer
      WHERE (excluded.revision,excluded.removed,excluded.writer)>(revision,removed,writer)`,
      [change.id, change.revision, change.removed, change.writer]
    );
    membershipChanged ||= Boolean(result.rowsAffected);
    if (change.removed && result.rowsAffected) await revokeStreamAccess(change.id);
  }
  const revoked = new Set(
    (await db.select<Array<{ id: string }>>('SELECT id FROM group_membership WHERE removed=1')).map(
      row => row.id
    )
  );
  if (revoked.has(sender.device_id)) throw new Error('Member was removed.');
  const known = new Map(
    (
      await db.select<
        Array<{ id: string; public_key: string | null; ip: string | null; port: number | null }>
      >(
        `SELECT d.device_id id,m.public_key,e.ip,e.port FROM sync_devices d
       LEFT JOIN group_member m ON m.id=d.device_id LEFT JOIN group_endpoint e ON e.id=d.device_id`
      )
    ).map(row => [row.id, row])
  );
  for (const member of state.members) {
    if (member.id === local.deviceId || revoked.has(member.id)) continue;
    const existing = known.get(member.id);
    const pinned = existing?.public_key;
    if (pinned && pinned !== member.public_key) continue;
    if (existing && !pinned && member.id !== sender.device_id) continue;
    if (
      (existing?.ip !== member.ip || existing?.port !== member.port) &&
      member.ip &&
      isRoutableLanIpv4(member.ip) &&
      Number.isInteger(member.port) &&
      member.port! > 0 &&
      member.port! <= 65535
    ) {
      await db.execute('INSERT OR REPLACE INTO group_endpoint VALUES(?,?,?)', [
        member.id,
        member.ip,
        member.port
      ]);
    }
    if (!existing) {
      const keys = await identity(db);
      const privateKey = await crypto.subtle.importKey(
        'jwk',
        JSON.parse(keys.private_key),
        { name: 'ECDH', namedCurve: 'P-256' },
        false,
        ['deriveBits']
      );
      const publicKey = await crypto.subtle.importKey(
        'raw',
        decode(member.public_key),
        { name: 'ECDH', namedCurve: 'P-256' },
        false,
        []
      );
      const shared = await crypto.subtle.deriveBits({ name: 'ECDH', public: publicKey }, privateKey, 256);
      const now = new Date().toISOString();
      await db.execute(
        `INSERT OR IGNORE INTO sync_devices(device_id,device_name,shared_secret,last_ip,last_port,paired_at,updated_at)
        SELECT ?,?,?,?,?,?,? WHERE NOT EXISTS(SELECT 1 FROM group_membership WHERE id=? AND removed=1)`,
        [
          member.id,
          member.name,
          encode(new Uint8Array(shared)),
          member.ip && isRoutableLanIpv4(member.ip) ? member.ip : null,
          member.port,
          now,
          now,
          member.id
        ]
      );
    }
    if (!pinned) {
      const added = await db.execute('INSERT OR IGNORE INTO group_member VALUES(?,?)', [
        member.id,
        member.public_key
      ]);
      membershipChanged ||= Boolean(added.rowsAffected);
    }
  }
  const changed: string[] = [];
  for (const entry of state.credentials) {
    if (
      !Object.prototype.hasOwnProperty.call(providers, entry.provider) ||
      !Number.isSafeInteger(entry.revision) ||
      entry.revision < 0
    )
      continue;
    const values = JSON.parse(entry.values_json);
    const names = providers[entry.provider];
    if (!Array.isArray(values) || values.length !== names.length || values.some(v => typeof v !== 'string'))
      continue;
    const result = await db.execute(
      `INSERT INTO group_credential VALUES(?,?,?,?)
      ON CONFLICT(provider) DO UPDATE SET revision=excluded.revision,writer=excluded.writer,values_json=excluded.values_json
      WHERE excluded.revision>revision OR (excluded.revision=revision AND excluded.writer>writer)`,
      [entry.provider, entry.revision, entry.writer, entry.values_json]
    );
    if (result.rowsAffected) changed.push(...names);
  }
  if (changed.length && typeof window !== 'undefined')
    window.dispatchEvent(new CustomEvent('veyview:credentials', { detail: changed }));
  return membershipChanged;
}

export async function admitPairedMember(db: SqliteExecutor, id: string, writer: string) {
  // Only a fresh QR handshake can supersede a known removal.
  await db.execute(
    'UPDATE group_membership SET removed=0,revision=revision+1,writer=? WHERE id=? AND removed=1',
    [writer, id]
  );
}
export async function revokeMember(db: SqliteExecutor, id: string, writer: string) {
  await db.execute(
    `INSERT INTO group_membership VALUES(?,1,1,?) ON CONFLICT(id) DO UPDATE SET
    removed=1,revision=revision+1,writer=excluded.writer`,
    [id, writer]
  );
  await revokeStreamAccess(id);
}
async function revokeStreamAccess(id: string) {
  if (isTauriRuntime()) {
    const { invoke } = await import('@tauri-apps/api/core');
    await invoke('revoke_stream_grants', { deviceId: id });
  }
}
