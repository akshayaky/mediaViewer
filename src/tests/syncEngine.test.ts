import { TMDBProvider } from '../providers/TMDBProvider';
import { dbService } from '../services/DatabaseService';
import { installJournal } from '../sync/changeJournal';
import { groupSchema, saveProviderSettings } from '../sync/groupState';
import initSqlJs from 'sql.js';
import type { Database } from 'sql.js';
import { resolve } from 'node:path';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  LanHttpResponse,
  LanRequestHandler,
  LanTransportAdapter,
  tryRequestAcrossCandidateIps,
} from '../sync/lanTransport';
import { SyncEngine } from '../sync/syncEngine';
import { applyDelta, exportDeltaSince, setLocalDeviceName } from '../sync/sqliteDelta';
import { SqliteExecutor, SyncDeltaPayload, SyncStatus } from '../sync/types';

/**
 * Isolated in-memory SQLite database replicating Veyview's schema for
 * multi-device sync integration testing.
 */
async function createIsolatedExecutor(): Promise<SqliteExecutor> {
  const SQL = await initSqlJs({
    locateFile: file => resolve('node_modules/sql.js/dist', file),
  });
  const db: Database = new SQL.Database();

  const statements = [
    `CREATE TABLE media (
      id TEXT PRIMARY KEY,
      type TEXT NOT NULL,
      title TEXT NOT NULL,
      original_title TEXT,
      release_year INTEGER,
      language TEXT,
      description TEXT,
      genres TEXT NOT NULL,
      runtime INTEGER,
      poster TEXT,
      backdrop TEXT,
      logo TEXT,
      metadata_source TEXT,
      metadata_refreshed_at TEXT,
      publisher TEXT,
      developer TEXT,
      cast TEXT,
      seasons TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      accent_color TEXT,
      manually_matched INTEGER DEFAULT 0,
      deleted_at TEXT,
      device_id TEXT
    )`,
    `CREATE TABLE media_history (
      id TEXT PRIMARY KEY,
      media_id TEXT NOT NULL,
      started_at TEXT,
      completed_at TEXT,
      status TEXT NOT NULL,
      score REAL,
      thoughts TEXT,
      context TEXT,
      source TEXT NOT NULL,
      original_source_record_id TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT,
      deleted_at TEXT,
      device_id TEXT
    )`,
    `CREATE TABLE external_ids (
      id TEXT PRIMARY KEY,
      media_id TEXT NOT NULL,
      provider TEXT NOT NULL,
      external_id TEXT NOT NULL,
      updated_at TEXT,
      deleted_at TEXT,
      device_id TEXT
    )`,
    `CREATE TABLE playback_progress (
      id TEXT PRIMARY KEY,
      media_id TEXT NOT NULL,
      season INTEGER DEFAULT 0,
      episode INTEGER DEFAULT 0,
      position_seconds REAL NOT NULL,
      duration_seconds REAL NOT NULL,
      updated_at TEXT NOT NULL,
      is_completed INTEGER DEFAULT 0,
      deleted_at TEXT,
      device_id TEXT
    )`,
    `CREATE TABLE media_skip_segments (
      id TEXT PRIMARY KEY,
      media_id TEXT,
      external_id TEXT NOT NULL,
      provider TEXT NOT NULL,
      media_type TEXT NOT NULL,
      season INTEGER DEFAULT 0,
      episode INTEGER DEFAULT 0,
      intro_start REAL,
      intro_end REAL,
      recap_start REAL,
      recap_end REAL,
      outro_start REAL,
      outro_end REAL,
      raw_data TEXT,
      status TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      deleted_at TEXT,
      device_id TEXT
    )`,
    `CREATE TABLE availability (
      id TEXT PRIMARY KEY,
      media_id TEXT NOT NULL,
      provider TEXT NOT NULL,
      country TEXT,
      availability_type TEXT NOT NULL,
      url TEXT,
      last_checked TEXT NOT NULL,
      updated_at TEXT,
      deleted_at TEXT,
      device_id TEXT
    )`,
    `CREATE TABLE game_sessions (
      id TEXT PRIMARY KEY,
      media_id TEXT NOT NULL,
      local_file_id TEXT,
      executable_path TEXT,
      process_name TEXT,
      pid INTEGER,
      process_start_time INTEGER,
      launch_source TEXT NOT NULL DEFAULT 'external',
      started_at TEXT NOT NULL,
      ended_at TEXT,
      last_heartbeat TEXT NOT NULL,
      total_duration_seconds REAL NOT NULL DEFAULT 0,
      foreground_duration_seconds REAL NOT NULL DEFAULT 0,
      status TEXT NOT NULL DEFAULT 'active',
      exit_code INTEGER,
      device_id TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      deleted_at TEXT
    )`,
    `CREATE TABLE settings (
      key TEXT PRIMARY KEY,
      value TEXT NOT NULL
    )`,
    ...groupSchema,
    `CREATE TABLE IF NOT EXISTS peer_file_cache (owner TEXT NOT NULL, media_id TEXT NOT NULL, files TEXT NOT NULL, PRIMARY KEY(owner, media_id))`,
    `CREATE TABLE sync_devices (
      device_id TEXT PRIMARY KEY,
      device_name TEXT NOT NULL,
      shared_secret TEXT,
      last_ip TEXT,
      last_port INTEGER,
      last_synced_at TEXT,
      peer_cursor TEXT,
      paired_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    )`,
    `CREATE TABLE local_file (
      id TEXT PRIMARY KEY,
      media_id TEXT,
      path TEXT NOT NULL,
      filename TEXT NOT NULL,
      extension TEXT NOT NULL,
      size INTEGER NOT NULL,
      discovered_at TEXT NOT NULL,
      last_seen_at TEXT NOT NULL,
      file_exists INTEGER NOT NULL,
      file_type TEXT NOT NULL,
      launch_info TEXT,
      season INTEGER,
      episode INTEGER,
      end_episode INTEGER,
      parsed_title TEXT,
      parsed_year INTEGER
    )`,
    `CREATE TABLE local_file_subtitles (
      id TEXT PRIMARY KEY,
      local_file_id TEXT NOT NULL,
      path TEXT NOT NULL,
      added_at TEXT NOT NULL
    )`,
    `CREATE UNIQUE INDEX idx_external_ids_provider_ext ON external_ids(provider, external_id) WHERE deleted_at IS NULL`,
    `CREATE UNIQUE INDEX idx_playback_progress_media_ep ON playback_progress(media_id, season, episode) WHERE deleted_at IS NULL`,
    `CREATE UNIQUE INDEX idx_skip_segments_lookup ON media_skip_segments(external_id, season, episode) WHERE deleted_at IS NULL`,
    `CREATE UNIQUE INDEX idx_game_sessions_natural ON game_sessions(device_id, media_id, started_at) WHERE deleted_at IS NULL AND device_id IS NOT NULL`,
  ];

  for (const sql of statements) {
    db.run(sql);
  }

  const executor = {
    execute: async (query: string, values: unknown[] = []) => {
      db.run(query, values as any[]);
      return { rowsAffected: db.getRowsModified(), lastInsertId: 0 };
    },
    select: async <T>(query: string, values: unknown[] = []): Promise<T> => {
      const stmt = db.prepare(query);
      try {
        stmt.bind(values as any[]);
        const rows: Record<string, unknown>[] = [];
        while (stmt.step()) {
          rows.push(stmt.getAsObject());
        }
        return rows as T;
      } finally {
        stmt.free();
      }
    },
  };
  await installJournal(executor);
  return executor;
}

class MemoryLanBus {
  private endpoints = new Map<string, LanRequestHandler>();
  public directory = new Map<string,Array<{ip:string;port:number}>>();
  public inspect?: (path:string,body:string,reply:LanHttpResponse)=>void;
  public offlineEndpoints = new Set<string>();

  createAdapter(ips: string[], port = 47890): LanTransportAdapter {
    let boundKeys: string[] = [];
    return {
      startServer: async (handler, preferredPort = port) => {
        boundKeys = ips.map(ip => `${ip}:${preferredPort}`);
        for (const key of boundKeys) {
          this.endpoints.set(key, handler);
        }
        return { port: preferredPort, ips };
      },
      stopServer: async () => {
        for (const key of boundKeys) {
          this.endpoints.delete(key);
        }
        boundKeys = [];
      },
      advertise: async (deviceId,port) => { this.directory.set(deviceId,ips.map(ip=>({ip,port}))); },
      resolve: async deviceId => this.directory.get(deviceId) ?? [],
      getCandidateIps: async () => ips,
      sendRequest: async (ip, targetPort, req): Promise<LanHttpResponse> => {
        const key = `${ip}:${targetPort}`;
        if (this.offlineEndpoints.has(key) || this.offlineEndpoints.has(ip)) {
          throw new Error(`Connection timed out to ${key}`);
        }
        const handler = this.endpoints.get(key);
        if (!handler) {
          throw new Error(`ECONNREFUSED ${key}`);
        }
        const reply = await handler({ ...req, remoteIp: ips[0] });
        this.inspect?.(req.path,req.body ?? '',reply);
        return reply;
      },
    };
  }
}

async function seedMedia(
  executor: SqliteExecutor,
  id: string,
  title: string,
  updatedAt: string,
  deviceId: string,
  deletedAt: string | null = null
): Promise<void> {
  const payload: SyncDeltaPayload = {
    version: 1,
    sourceDeviceId: deviceId,
    sourceDeviceName: 'Test',
    generatedAt: updatedAt,
    since: null,
    tables: {
      media: [
        {
          id,
          type: 'Film',
          title,
          original_title: null,
          release_year: 2024,
          language: 'en',
          description: null,
          genres: '["Drama"]',
          runtime: 120,
          poster: null,
          backdrop: null,
          logo: null,
          metadata_source: 'Manual',
          metadata_refreshed_at: null,
          publisher: null,
          developer: null,
          cast: null,
          seasons: null,
          created_at: updatedAt,
          updated_at: updatedAt,
          accent_color: null,
          manually_matched: 0,
          deleted_at: deletedAt,
          device_id: deviceId,
        },
      ],
      media_history: [],
      external_ids: [],
      playback_progress: [],
      media_skip_segments: [],
      availability: [],
      game_sessions: [],
    },
  };
  await applyDelta(payload, executor);
}

describe('Phase 3: LAN Transport & SyncEngine', () => {
  let bus: MemoryLanBus;
  let hostDb: SqliteExecutor;
  let clientDb: SqliteExecutor;
  let hostEngine: SyncEngine;
  let clientEngine: SyncEngine;

  beforeEach(async () => {
    bus = new MemoryLanBus();
    hostDb = await createIsolatedExecutor();
    clientDb = await createIsolatedExecutor();

    await setLocalDeviceName('Desktop Host', hostDb);
    await setLocalDeviceName('Android Phone', clientDb);

    hostEngine = new SyncEngine({
      executor: hostDb,
      transport: bus.createAdapter(['192.168.1.99', '10.0.0.25'], 47890),
    });
    clientEngine = new SyncEngine({
      executor: clientDb,
      transport: bus.createAdapter(['192.168.1.44'], 47891),
    });
  });

  it('introduces peers, streams from the owner and propagates revocation and credential clears', async () => {
    const a = hostEngine,
      b = clientEngine;
    const cDb = await createIsolatedExecutor();
    const c = new SyncEngine({ executor: cDb, transport: bus.createAdapter(['192.168.1.80']) });
    await b.startHosting();
    await c.startHosting();
    const A = (await a.getLocalDeviceInfo()).deviceId;
    const B = (await b.getLocalDeviceInfo()).deviceId;
    const C = (await c.getLocalDeviceInfo()).deviceId;
    await hostDb.execute('INSERT INTO settings VALUES(?,?)', ['tmdb_api_key', 'fixture-one']);
    await b.pairWithQrText((await a.startPairingSession()).qrText);
    await c.pairWithQrText((await b.startPairingSession()).qrText);
    await b.syncWithDevice(A);
    expect((await a.getPairedDevices()).map(d => d.device_id)).toContain(C);
    expect((await c.getPairedDevices()).map(d => d.device_id)).toContain(A);
    expect(await cDb.select("SELECT value FROM settings WHERE key='tmdb_api_key'")).toEqual([
      { value: 'fixture-one' }
    ]);
    await hostDb.execute(`INSERT INTO local_file(id,media_id,path,filename,extension,size,discovered_at,last_seen_at,file_exists,file_type,season,episode,end_episode)
        VALUES('episode','show','content://fixture','episode.mkv','mkv',100,'','',1,'episode',1,2,3)`);
    const availability = await b.queryAllPeersMediaFiles('show');
    expect(availability.find(peer => peer.device.device_id === A)?.files[0].streamUrl).toBeUndefined();
    for (const [controller, player, target] of [
      [b, c, C],
      [c, b, B]
    ] as const) {
      const events: string[] = [];
      player.onRemotePlayRequest(req => events.push(req.streamUrl ?? ''));
      await controller.triggerRemotePlay(target, {
        ownerDeviceId: A,
        fileId: 'episode',
        mediaId: 'show',
        season: 1,
        episode: 3
      });
      expect(events[0]).toContain('192.168.1.99');
    }
    // A late record can have an older content timestamp than B's last exchange with C.
    await c.syncWithDevice(B);
    await seedMedia(hostDb, 'late', 'Late arrival', '2001-01-01T00:00:00Z', A);
    await b.syncWithDevice(A);
    await c.syncWithDevice(B);
    expect(await cDb.select("SELECT title FROM media WHERE id='late'")).toEqual([{ title: 'Late arrival' }]);
    await b.stopHosting();
    expect((await c.preparePeerFile(A,'show','episode')).streamUrl).toContain('192.168.1.99');
    await saveProviderSettings(cDb, C, { tmdb_api_key: '' });
    await c.syncWithDevice(A);
    expect(await hostDb.select("SELECT value FROM settings WHERE key='tmdb_api_key'")).toEqual([{ value: '' }]);
    await b.startHosting();
    await b.unpairDevice(C);
    await b.syncWithDevice(A);
    expect((await a.getPairedDevices()).map(d => d.device_id)).not.toContain(C);
    await expect(c.syncWithDevice(A)).rejects.toThrow();
  });

  it('recovers verified endpoints when both addresses and listener ports change', async () => {
    await clientEngine.startHosting();
    await clientEngine.pairWithQrText((await hostEngine.startPairingSession()).qrText);
    const owner = (await hostEngine.getLocalDeviceInfo()).deviceId;
    await hostEngine.stopHosting();
    await clientEngine.stopHosting();
    const movedOwner = new SyncEngine({ executor: hostDb, transport: bus.createAdapter(['192.168.3.7']) });
    const movedPlayer = new SyncEngine({ executor: clientDb, transport: bus.createAdapter(['192.168.3.8']) });
    await movedOwner.startHosting(48111);
    await movedPlayer.startHosting(48112);
    await movedPlayer.syncWithDevice(owner);
    expect((await movedPlayer.getPairedDevices())[0]).toMatchObject({
      last_ip: '192.168.3.7',
      last_port: 48111
    });
    await hostDb.execute(`INSERT INTO local_file(id,media_id,path,filename,extension,size,discovered_at,last_seen_at,file_exists,file_type)
        VALUES('f','m','content://movie','movie.mkv','mkv',1,'','',1,'movie')`);
    expect((await movedPlayer.preparePeerFile(owner, 'm', 'f')).streamUrl).toContain('192.168.3.7');
  });

  it('bounds lookups across 100 known members and publishes reachable sources independently', async () => {
    for (let n = 0; n < 100; n++)
      await clientDb.execute(
        `INSERT INTO sync_devices(device_id,device_name,last_ip,shared_secret,paired_at,updated_at)
        VALUES(?,?,?,?,?,?)`,
        ['device' + n, 'device' + n, '192.168.1.' + (n + 1), 'fixture', '', '']
      );
    let active = 0,
      peak = 0;
    const query = vi.spyOn(clientEngine, 'queryPeerMediaFiles').mockImplementation(async id => {
      active++;
      peak = Math.max(peak, active);
      await new Promise(resolve => setTimeout(resolve, 1));
      active--;
      return {
        device: { device_id: id } as Awaited<ReturnType<SyncEngine['getPairedDevices']>>[number],
        online: id !== 'device1',
        files: []
      };
    });
    let partial = false;
    const results = await clientEngine.queryAllPeersMediaFiles('movie', peers => {
      partial ||= peers.some(p => p.online) && peers.some(p => p.checking);
    });
    expect(results.length).toBe(100);
    expect(query).toHaveBeenCalledTimes(100);
    expect(peak).toBe(4);
    expect(partial).toBe(true);
  });

  it('resumes a library larger than 32 MiB after a lost page acknowledgement', async () => {
    const A = (await hostEngine.getLocalDeviceInfo()).deviceId;
    const B = (await clientEngine.getLocalDeviceInfo()).deviceId;
    await clientEngine.pairWithQrText((await hostEngine.startPairingSession()).qrText);
    for (let i = 0; i < 35; i++) {
      await seedMedia(clientDb, 'large' + i, 'Movie ' + i, '2025-01-01T00:00:00Z', B);
      await clientDb.execute('UPDATE media SET description=?,updated_at=? WHERE id=?', [
        'x'.repeat(1024 * 1024),
        '2025-01-02T00:00:00Z',
        'large' + i
      ]);
    }
    await clientDb.execute(
      "INSERT INTO media_history(id,media_id,status,source,created_at,updated_at) VALUES('session','large0','completed','manual','2025-01-01','2025-01-02')"
    );
    let pages = 0;
    bus.inspect = (path, body, reply) => {
      if (path !== '/sync/v2/page') return;
      expect(Math.max(body.length, reply.body.length)).toBeLessThan(32 * 1024 * 1024);
      if (++pages === 2) throw new Error('Lost acknowledgement');
    };
    await expect(clientEngine.syncWithDevice(A)).rejects.toThrow('Lost acknowledgement');
    await clientEngine.syncWithDevice(A);
    expect(await hostDb.select('SELECT COUNT(*) n FROM media WHERE length(description)=1048576')).toEqual([
      { n: 35 }
    ]);
    expect(pages).toBeGreaterThan(2);
    expect(await hostDb.select("SELECT COUNT(*) n FROM media_history WHERE id='session'")).toEqual([{ n: 1 }]);
  }, 60000);

  it('rotates provider keys atomically, resolves concurrent edits, and makes the receiving key usable for search', async () => {
    const A = (await hostEngine.getLocalDeviceInfo()).deviceId;
    const B = (await clientEngine.getLocalDeviceInfo()).deviceId;
    await clientEngine.pairWithQrText((await hostEngine.startPairingSession()).qrText);
    await saveProviderSettings(hostDb, A, {
      tmdb_api_key: 'fixture-old',
      twitch_client_id: 'client-a',
      twitch_client_secret: 'secret-a'
    });
    await clientEngine.syncWithDevice(A);
    await saveProviderSettings(hostDb, A, {
      tmdb_api_key: 'fixture-a',
      twitch_client_id: 'client-b',
      twitch_client_secret: 'secret-b'
    });
    await saveProviderSettings(clientDb, B, { tmdb_api_key: 'fixture-b' });
    bus.inspect = (path, body, reply) => {
      if (path.startsWith('/sync/v2/')) {
        expect(body).not.toContain('fixture-');
        expect(reply.body).not.toContain('secret-b');
      }
    };
    await clientEngine.syncWithDevice(A);
    const expected = A > B ? 'fixture-a' : 'fixture-b';
    const rows = await clientDb.select<Array<{ key: string; value: string }>>('SELECT key,value FROM settings');
    const settings = Object.fromEntries(rows.map(r => [r.key, r.value]));
    expect(settings).toMatchObject({
      tmdb_api_key: expected,
      twitch_client_id: 'client-b',
      twitch_client_secret: 'secret-b'
    });
    const reader = vi.spyOn(dbService, 'getSettings').mockResolvedValue(settings);
    const fetch = vi.spyOn(globalThis, 'fetch').mockImplementation(async url => {
      expect(String(url)).toContain('api_key=' + expected);
      return new Response(
        JSON.stringify({
          results: [{ id: 42, title: 'Arrival', original_language: 'en', release_date: '2016-01-01' }]
        })
      );
    });
    try {
      const results = await new TMDBProvider().searchMedia('Arrival', 'Film');
      expect(results[0]?.title).toBe('Arrival');
      expect(fetch).toHaveBeenCalled();
    } finally {
      reader.mockRestore();
      fetch.mockRestore();
    }
  });

  it('retains v1 sync with an older peer without sending credentials', async () => {
    const A = (await hostEngine.getLocalDeviceInfo()).deviceId;
    await hostDb.execute("INSERT INTO settings VALUES('tmdb_api_key','fixture-legacy')");
    const paths: string[] = [];
    bus.inspect = (path, body, reply) => {
      paths.push(path);
      if (path === '/sync/ping') reply.body = JSON.stringify({ ok: true, deviceId: A });
      expect(body).not.toContain('fixture-legacy');
      expect(reply.body).not.toContain('fixture-legacy');
    };
    await clientEngine.pairWithQrText((await hostEngine.startPairingSession()).qrText);
    await clientEngine.syncWithDevice(A);
    expect(paths).toContain('/sync/exchange');
    expect(paths).not.toContain('/sync/v2/group');
    expect(await clientDb.select("SELECT * FROM settings WHERE key='tmdb_api_key'")).toEqual([]);
  });

  it('deduplicates a playback request and acknowledges the player event', async () => {
    const A = (await hostEngine.getLocalDeviceInfo()).deviceId;
    await clientEngine.pairWithQrText((await hostEngine.startPairingSession()).qrText);
    const id = crypto.randomUUID();
    const opened: string[] = [];
    hostEngine.onRemotePlayRequest(req => {
      opened.push(req.requestId!);
      hostEngine.reportPlayback(req.requestId, 'playing');
    });
    const command = { mediaId: 'movie', requestId: id, localFilePath: 'fixture.mkv' };
    await Promise.all([clientEngine.triggerRemotePlay(A, command), clientEngine.triggerRemotePlay(A, command)]);
    await clientEngine.waitForPlayback(A, id);
    expect(opened).toEqual([id]);
  });

  it('falls back across candidate IPs when primary IP is unreachable', async () => {
    bus.offlineEndpoints.add('192.168.1.99:47890');
    await hostEngine.startHosting(47890);

    const adapter = bus.createAdapter(['192.168.1.44']);
    const result = await tryRequestAcrossCandidateIps(
      adapter,
      ['192.168.1.99', '10.0.0.25'],
      47890,
      { method: 'GET', path: '/sync/ping', headers: {}, body: '' }
    );

    expect(result.ip).toBe('10.0.0.25');
    expect(result.response.status).toBe(200);
  });

  it('pairs via QR across IP fallback and performs bidirectional incremental delta sync', async () => {
    const statuses: SyncStatus[] = [];
    const unsubscribe = clientEngine.subscribe(snap => {
      statuses.push(snap.status);
    });

    // Host has 1 movie before pairing; client has 1 different movie
    const hostInfo = await hostEngine.getLocalDeviceInfo();
    const clientInfo = await clientEngine.getLocalDeviceInfo();
    const t1 = '2026-06-01T08:00:00.000Z';
    await seedMedia(hostDb, 'm_host_1', 'Dune: Part Two', t1, hostInfo.deviceId);
    await seedMedia(clientDb, 'm_client_1', 'Past Lives', t1, clientInfo.deviceId);

    // First host IP fails; client should automatically fall back to 10.0.0.25
    bus.offlineEndpoints.add('192.168.1.99:47890');
    const session = await hostEngine.startPairingSession();
    expect(hostEngine.getState().status).toBe('pairing');

    const pairedHost = await clientEngine.pairWithQrText(session.qrText);
    expect(pairedHost.device_id).toBe(hostInfo.deviceId);
    expect(pairedHost.last_ip).toBe('10.0.0.25');
    expect(hostEngine.getState().status).toBe('idle');

    // First sync exchanges both existing movies bidirectionally
    const sync1Stats = await clientEngine.syncWithDevice(hostInfo.deviceId);
    expect(sync1Stats.inserted).toBe(1);

    const hostRowsAfter1 = await exportDeltaSince(null, hostDb);
    const clientRowsAfter1 = await exportDeltaSince(null, clientDb);
    expect(hostRowsAfter1.tables.media.map(m => m.id).sort()).toEqual(['m_client_1', 'm_host_1']);
    expect(clientRowsAfter1.tables.media.map(m => m.id).sort()).toEqual(['m_client_1', 'm_host_1']);

    // Wait >1ms and apply an incremental update on host + soft-delete on client
    await new Promise(r => setTimeout(r, 15));
    const t2 = new Date().toISOString();
    await seedMedia(hostDb, 'm_host_1', 'Dune: Part Two (4K)', t2, hostInfo.deviceId);
    await seedMedia(clientDb, 'm_client_1', 'Past Lives', t2, clientInfo.deviceId, t2);

    const sync2Stats = await clientEngine.syncWithDevice(hostInfo.deviceId);
    expect(sync2Stats.updated).toBe(1);

    const hostFinal = await exportDeltaSince(null, hostDb);
    const clientFinal = await exportDeltaSince(null, clientDb);
    expect(hostFinal.tables.media.find(m => m.id === 'm_host_1')?.title).toBe('Dune: Part Two (4K)');
    expect(hostFinal.tables.media.find(m => m.id === 'm_client_1')?.deleted_at).toBe(t2);
    expect(clientFinal.tables.media.find(m => m.id === 'm_host_1')?.title).toBe('Dune: Part Two (4K)');

    expect(statuses).toContain('pairing');
    expect(statuses).toContain('syncing');
    expect(statuses[statuses.length - 1]).toBe('idle');
    unsubscribe();
  });

  it('transitions to offline when peer is unreachable and recovers on reconnect', async () => {
    const hostInfo = await hostEngine.getLocalDeviceInfo();
    const session = await hostEngine.startPairingSession();
    await clientEngine.pairWithQrText(session.qrText);

    // Take host offline
    bus.offlineEndpoints.add('192.168.1.99:47890');
    bus.offlineEndpoints.add('10.0.0.25:47890');

    await expect(clientEngine.syncWithDevice(hostInfo.deviceId)).rejects.toThrow(/unreachable/i);
    expect(clientEngine.getState().status).toBe('offline');
    expect(clientEngine.getState().error?.code).toBe('PEER_OFFLINE');

    // Bring second IP back online and seed new media on host
    bus.offlineEndpoints.delete('10.0.0.25:47890');
    await seedMedia(hostDb, 'm_reconnect', 'Recovered Film', new Date().toISOString(), hostInfo.deviceId);

    const stats = await clientEngine.syncWithDevice(hostInfo.deviceId, ['10.0.0.25']);
    expect(stats.inserted).toBe(1);
    expect(clientEngine.getState().status).toBe('idle');
    expect(clientEngine.getState().error).toBeNull();
  });

  it('rejects unauthenticated or tampered sync exchange requests with 401', async () => {
    await hostEngine.startHosting(47890);
    const transport = bus.createAdapter(['192.168.1.123']);

    const unauth = await transport.sendRequest('192.168.1.99', 47890, {
      method: 'POST',
      path: '/sync/exchange',
      headers: { 'x-veyview-device-id': 'dev_rogue' },
      body: JSON.stringify({
        version: 1,
        senderDeviceId: 'dev_rogue',
        senderDeviceName: 'Rogue',
        sinceForReceiver: null,
        delta: {
          version: 1,
          sourceDeviceId: 'dev_rogue',
          sourceDeviceName: 'Rogue',
          generatedAt: new Date().toISOString(),
          since: null,
          tables: {
            media: [],
            media_history: [],
            external_ids: [],
            playback_progress: [],
            media_skip_segments: [],
            availability: [],
            game_sessions: [],
          },
        },
      }),
    });

    expect(unauth.status).toBe(401);
  });

  it('queries peer media files with stream URLs and triggers remote play when file is available', async () => {
    const hostInfo = await hostEngine.getLocalDeviceInfo();
    const t1 = '2026-06-01T08:00:00.000Z';
    await seedMedia(hostDb, 'm_remote_1', 'Interstellar', t1, hostInfo.deviceId);
    await hostDb.execute(
      `INSERT INTO local_file (id, media_id, path, filename, extension, size, discovered_at, last_seen_at, file_exists, file_type)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      ['lf_1', 'm_remote_1', 'C:\\Movies\\Interstellar.mkv', 'Interstellar.mkv', 'mkv', 1024, t1, t1, 1, 'movie']
    );

    const session = await hostEngine.startPairingSession();
    await clientEngine.pairWithQrText(session.qrText);

    const avail = await clientEngine.queryPeerMediaFiles(hostInfo.deviceId, 'm_remote_1');
    expect(avail.online).toBe(true);
    expect(avail.files).toHaveLength(1);
    expect(avail.files[0].filename).toBe('Interstellar.mkv');
    expect(avail.files[0].streamUrl).toContain('/stream?token=');

    const remoteMediaIds = await clientEngine.queryAllPeersAvailableMediaIds();
    expect(remoteMediaIds.has('m_remote_1')).toBe(true);

    const receivedRemotePlays: Array<{ mediaId: string; fileId?: string }> = [];
    const unsub = hostEngine.onRemotePlayRequest(req => {
      receivedRemotePlays.push({ mediaId: req.mediaId, fileId: req.fileId });
    });

    const playResp = await clientEngine.triggerRemotePlay(hostInfo.deviceId, {
      mediaId: 'm_remote_1',
      fileId: 'lf_1',
    });
    expect(playResp.accepted).toBe(true);
    expect(receivedRemotePlays).toEqual([{ mediaId: 'm_remote_1', fileId: 'lf_1' }]);
    unsub();
  });

  it('rejects remote play when file is not available on target device', async () => {
    const hostInfo = await hostEngine.getLocalDeviceInfo();
    const session = await hostEngine.startPairingSession();
    await clientEngine.pairWithQrText(session.qrText);

    await expect(
      clientEngine.triggerRemotePlay(hostInfo.deviceId, {
        mediaId: 'm_missing',
        fileId: 'lf_missing',
      })
    ).rejects.toThrow(/not available/i);
  });

  it('triggers remote play on a peer that lacks the file by streaming from sender', async () => {
    const hostInfo = await hostEngine.getLocalDeviceInfo();
    const session = await hostEngine.startPairingSession();
    await clientEngine.pairWithQrText(session.qrText);

    const received: Array<{ mediaId: string; streamUrl?: string }> = [];
    const unsub = hostEngine.onRemotePlayRequest(req => {
      received.push({ mediaId: req.mediaId, streamUrl: req.streamUrl });
    });

    const resp = await clientEngine.triggerRemotePlay(hostInfo.deviceId, {
      mediaId: 'm_push_1',
      localFilePath: 'C:\\Movies\\PushTest.mkv',
      filename: 'PushTest.mkv',
      extension: 'mkv',
    });

    expect(resp.accepted).toBe(true);
    expect(received).toHaveLength(1);
    expect(received[0].mediaId).toBe('m_push_1');
    expect(received[0].streamUrl).toContain('http://192.168.1.44:18492/stream?token=');
    unsub();
  });

  it('includes connected external subtitles when querying peer files and triggering remote play', async () => {
    const hostInfo = await hostEngine.getLocalDeviceInfo();
    const t1 = '2026-06-01T08:00:00.000Z';
    await seedMedia(hostDb, 'm_sub_1', 'Arrival', t1, hostInfo.deviceId);
    await hostDb.execute(
      `INSERT INTO local_file (id, media_id, path, filename, extension, size, discovered_at, last_seen_at, file_exists, file_type)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      ['lf_sub_1', 'm_sub_1', 'C:\\Movies\\Arrival.mkv', 'Arrival.mkv', 'mkv', 2048, t1, t1, 1, 'movie']
    );
    await hostDb.execute(
      `INSERT INTO local_file_subtitles (id, local_file_id, path, added_at)
       VALUES (?, ?, ?, ?)`,
      ['sub_1', 'lf_sub_1', 'C:\\Subtitles\\Arrival.en.srt', t1]
    );

    const session = await hostEngine.startPairingSession();
    await clientEngine.pairWithQrText(session.qrText);

    const avail = await clientEngine.queryPeerMediaFiles(hostInfo.deviceId, 'm_sub_1');
    expect(avail.files).toHaveLength(1);
    expect(avail.files[0].subtitles).toHaveLength(1);
    expect(avail.files[0].subtitles?.[0].filename).toBe('Arrival.en.srt');
    expect(avail.files[0].subtitles?.[0].streamUrl).toContain('/subtitle/Arrival.en.srt?token=');
    expect(avail.files[0].subtitles?.[0].custom).toBe(true);

    await clientDb.execute(
      `INSERT INTO local_file (id, media_id, path, filename, extension, size, discovered_at, last_seen_at, file_exists, file_type)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      ['lf_client_sub_1', 'm_sub_1', 'C:\\Movies\\Arrival.mkv', 'Arrival.mkv', 'mkv', 2048, t1, t1, 1, 'movie']
    );
    await clientDb.execute(
      `INSERT INTO local_file_subtitles (id, local_file_id, path, added_at)
       VALUES (?, ?, ?, ?)`,
      ['csub_1', 'lf_client_sub_1', 'C:\\Subtitles\\Arrival.en.srt', t1]
    );

    const received: Array<{ mediaId: string; subtitles?: Array<{ filename: string; streamUrl?: string }> }> = [];
    const unsub = hostEngine.onRemotePlayRequest(req => {
      received.push({ mediaId: req.mediaId, subtitles: req.subtitles });
    });

    const resp = await clientEngine.triggerRemotePlay(hostInfo.deviceId, {
      mediaId: 'm_sub_1',
      fileId: 'lf_client_sub_1',
      localFilePath: 'C:\\Movies\\Arrival.mkv',
      filename: 'Arrival.mkv',
      extension: 'mkv',
    });

    expect(resp.accepted).toBe(true);
    expect(received).toHaveLength(1);
    expect(received[0].subtitles).toHaveLength(1);
    expect(received[0].subtitles?.[0].filename).toBe('Arrival.en.srt');
    expect(received[0].subtitles?.[0].streamUrl).toContain('/subtitle/Arrival.en.srt?token=');
    unsub();
  });
});
