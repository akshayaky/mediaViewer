import { changePage, applyInventory, offsets, acknowledge, type ChangePage } from './changeJournal';
import { readGroup, applyGroup, admitPairedMember, revokeMember, seal, openEnvelope, type GroupState } from './groupState';
/**
 * High-level serverless LAN sync & QR pairing orchestrator.
 *
 * Coordinates `qrPairing.ts`, `lanTransport.ts`, and `sqliteDelta.ts`, exposing
 * observable state transitions (`idle`, `pairing`, `syncing`, `error`, `offline`)
 * for thin UI components.
 */

import {
  DEFAULT_SYNC_PORT,
  LanHttpRequest,
  LanHttpResponse,
  LanTransportAdapter,
  LanUnreachableError,
  createDefaultLanTransport,
  isTauriRuntime,
  tryRequestAcrossCandidateIps,
} from './lanTransport';
import {
  DEFAULT_PAIRING_TTL_MS,
  completeHostPairingHandshake,
  createPairingHandshakeRequest,
  createPairingSession,
  finalizeClientPairingHandshake,
  getPairedDeviceCredential,
  isRoutableLanIpv4,
  listPairedDevices,
  normalizeCandidateIps,
  parseQrPairingPayload,
  signAuthenticatedRequest,
  verifyAuthenticatedRequest,
} from './qrPairing';
import {
  applyDelta,
  exportDeltaSince,
  getOrCreateLocalDeviceInfo,
  setLocalDeviceName,
  updateLastSyncedAt,
  upsertSyncDevice,
} from './sqliteDelta';
import {
  LocalDeviceInfo,
  MediaFilesQueryRequest,
  MediaFilesQueryResponse,
  PairingHandshakeRequest,
  PairingHandshakeResponse,
  PairingSession,
  RemoteMediaFileInfo,
  RemotePeerAvailability,
  RemotePlayRequest,
  RemotePlayResponse,
  RemoteSubtitleInfo,
  SqliteExecutor,
  SyncApplyStats,
  SyncDeviceRecord,
  SyncError,
  SyncExchangeRequest,
  SyncExchangeResponse,
  SyncStateSnapshot,
  SyncStatus,
} from './types';
import { dbService } from '../services/DatabaseService';

export interface SyncEngineOptions {
  transport?: LanTransportAdapter;
  executor?: SqliteExecutor;
  preferredPort?: number;
  requestTimeoutMs?: number;
}

export type SyncStateListener = (snapshot: SyncStateSnapshot) => void;

function toSyncError(code: string, err: unknown): SyncError {
  if (err instanceof Error) {
    return { code, message: err.message, cause: err };
  }
  return { code, message: String(err), cause: err };
}

// Playback commands bypass this queue so background discovery cannot occupy their slots.
class PeerQueue {
  private active = 0;
  private waiting: Array<() => void> = [];

  async run<T>(items: T[], work: (item: T) => Promise<void>) {
    await Promise.all(
      items.map(async item => {
        await new Promise<void>(resolve => {
          if (this.active < 4) {
            this.active++;
            resolve();
          } else this.waiting.push(resolve);
        });
        try {
          await work(item);
        } finally {
          const next = this.waiting.shift();
          if (next) next();
          else this.active--;
        }
      })
    );
  }
}

export class SyncEngine {
  private readonly peerQueue = new PeerQueue();
  private readonly syncing = new Map<string,Promise<SyncApplyStats>>();
  private readonly transport: LanTransportAdapter;
  private readonly executor?: SqliteExecutor;
  private readonly preferredPort: number;
  private readonly requestTimeoutMs?: number;
  private readonly listeners = new Set<SyncStateListener>();
  private readonly remotePlayListeners = new Set<(req: RemotePlayRequest) => void>();
  private readonly playbackCommands = new Map<string, {
    controller: string; expires: number; status:'requested'|'playing'|'failed'; response:Promise<LanHttpResponse>;
  }>();
  public reportPlayback(requestId: string | undefined, status: 'playing' | 'failed') {
    const command = requestId && this.playbackCommands.get(requestId);
    if (command) command.status = status;
  }

  public async waitForPlayback(target: string, requestId: string) {
    const peer = await getPairedDeviceCredential(target, this.executor);
    if (!peer?.shared_secret) throw new Error('Player is unavailable.');
    const endpoint = await this.resolvePeer(peer, peer.last_ip ? [peer.last_ip] : []);
    const senderDeviceId = (await this.getLocalDeviceInfo()).deviceId;
    const path = '/sync/play-status';
    const body = JSON.stringify({ requestId, senderDeviceId });
    for (let i = 0; i < 30; i++) {
      const auth = signAuthenticatedRequest(peer.shared_secret, 'POST', path, body);
      const { response } = await this.sendControl(peer, [endpoint.ip], endpoint.port, {
        method: 'POST',
        path,
        body,
        headers: {
          'x-veyview-device-id': senderDeviceId,
          'x-veyview-nonce': auth.nonce,
          'x-veyview-timestamp': auth.timestamp,
          'x-veyview-signature': auth.signature
        }
      });
      if (response.status !== 200) throw new Error('Playback confirmation unavailable.');
      const status = JSON.parse(response.body).status;
      if (status === 'playing') return;
      if (status === 'failed') throw new Error('The player could not start this file.');
      await new Promise(resolve => setTimeout(resolve, 500));
    }
    throw new Error('The device received the request but has not confirmed playback.');
  }

  private cachedPeerAvailableMediaIds = new Set<string>();
  private autoSyncTimer: ReturnType<typeof setInterval> | null = null;
  private autoSyncCleanup: (() => void) | null = null;
  private retryDelay = new Map<string,{ms:number;until:number}>();
  private lastAutoSyncAttemptMs = 0;

  private state: SyncStateSnapshot = {
    status: 'idle',
    localDevice: null,
    activePeerId: null,
    lastSyncedAt: null,
    lastStats: null,
    error: null,
    hostingPort: null,
    hostingIps: [],
    activePairingSession: null,
  };

  constructor(options: SyncEngineOptions = {}) {
    this.transport = options.transport ?? createDefaultLanTransport();
    this.executor = options.executor;
    this.preferredPort = options.preferredPort ?? DEFAULT_SYNC_PORT;
    this.requestTimeoutMs = options.requestTimeoutMs;
  }

  public getState(): SyncStateSnapshot {
    return { ...this.state };
  }

  public subscribe(listener: SyncStateListener): () => void {
    this.listeners.add(listener);
    listener(this.getState());
    return () => {
      this.listeners.delete(listener);
    };
  }

  public onRemotePlayRequest(listener: (req: RemotePlayRequest) => void): () => void {
    this.remotePlayListeners.add(listener);
    return () => {
      this.remotePlayListeners.delete(listener);
    };
  }

  private setState(patch: Partial<SyncStateSnapshot>): void {
    this.state = { ...this.state, ...patch };
    const snapshot = this.getState();
    for (const listener of this.listeners) {
      listener(snapshot);
    }
  }

  private setStatus(status: SyncStatus, extra: Partial<SyncStateSnapshot> = {}): void {
    this.setState({ status, ...extra });
  }

  public async getLocalDeviceInfo(): Promise<LocalDeviceInfo> {
    const info = await getOrCreateLocalDeviceInfo(this.executor);
    this.setState({ localDevice: info });
    return info;
  }

  public async renameLocalDevice(deviceName: string): Promise<LocalDeviceInfo> {
    await setLocalDeviceName(deviceName, this.executor);
    return this.getLocalDeviceInfo();
  }

  private knownPeers: SyncDeviceRecord[] = [];
  private inventoryChanged() {
    this.detailCache.clear();
    if (typeof window !== 'undefined') window.dispatchEvent(new Event('veyview:inventory'));
  }
  private detailCache = new Map<string,RemotePeerAvailability[]>();

  public async restoreAvailabilityCache() {
    const db = this.executor ?? await dbService.getSqliteExecutor();
    const devices = await this.getPairedDevices();
    const rows = await db.select<Array<{owner:string;media_id:string;files:string}>>(`
      SELECT owner,media_id,files FROM peer_file_cache WHERE media_id IN (
        SELECT media_id FROM peer_file_cache GROUP BY media_id ORDER BY max(rowid) DESC LIMIT 50
      )`);
    const peers = new Map(devices.map(device=>[device.device_id,device]));
    for (const row of rows) {
      const device = peers.get(row.owner);
      if (!device) continue;
      const cached = this.detailCache.get(row.media_id) ?? [];
      this.detailCache.set(row.media_id,[...cached.filter(item=>item.device.device_id!==row.owner),{
        device,online:false,checking:true,files:JSON.parse(row.files)
      }]);
    }
  }

  public cachedPeersFor(mediaId: string): RemotePeerAvailability[] {
    const cached = this.detailCache.get(mediaId);
    return this.knownPeers.map(device => ({
      device,
      online: false,
      checking: true,
      files: cached?.find(result => result.device.device_id === device.device_id)?.files ?? []
    }));
  }

  public async getPairedDevices(): Promise<SyncDeviceRecord[]> {
    this.knownPeers = await listPairedDevices(this.executor);
    return [...this.knownPeers];
  }

  public async unpairDevice(deviceId: string): Promise<void> {
    this.knownPeers = this.knownPeers.filter(peer => peer.device_id !== deviceId);
    this.detailCache.clear();
    await revokeMember(
      this.executor ?? (await dbService.getSqliteExecutor()),
      deviceId,
      (await this.getLocalDeviceInfo()).deviceId
    );
    if (typeof window !== 'undefined') window.dispatchEvent(new Event('veyview:group-updated'));
  }

  public async refreshCandidateIps(): Promise<string[]> {
    const ips = await this.transport.getCandidateIps();
    if (this.state.hostingPort && this.state.localDevice) await this.transport.advertise?.(this.state.localDevice.deviceId,this.state.hostingPort).catch(()=>{});
    this.setState({ hostingIps: ips });
    return ips;
  }

  public async startHosting(port: number = this.preferredPort): Promise<{ port: number; ips: string[] }> {
    await this.getLocalDeviceInfo();
    const { port: boundPort, ips } = await this.transport.startServer(
      req => this.handleIncomingRequest(req),
      port
    );
    await this.transport.advertise?.((await this.getLocalDeviceInfo()).deviceId,boundPort).catch(() => {});
    this.setState({
      hostingPort: boundPort,
      hostingIps: ips,
      error: null,
    });
    return { port: boundPort, ips };
  }

  public async stopHosting(): Promise<void> {
    await this.transport.stopServer();
    this.setState({
      hostingPort: null,
      activePairingSession: null,
      status: this.state.status === 'pairing' ? 'idle' : this.state.status,
    });
  }

  /**
   * Starts hosting if needed and generates a short-lived QR pairing session.
   */
  public async startPairingSession(
    options?: { ttlMs?: number; overrideIps?: string[]; port?: number }
  ): Promise<PairingSession> {
    try {
      this.setStatus('pairing', { error: null });
      const localDevice = await this.getLocalDeviceInfo();

      let port = this.state.hostingPort;
      let ips = this.state.hostingIps;
      if (!port) {
        const hosted = await this.startHosting(options?.port ?? this.preferredPort);
        port = hosted.port;
        ips = hosted.ips;
      } else if (ips.length === 0) {
        ips = await this.refreshCandidateIps();
      }

      const finalIps = normalizeCandidateIps([...(options?.overrideIps ?? []), ...ips]);
      if (finalIps.length === 0) {
        throw new Error('No local Wi-Fi IPv4 address detected. Ensure Wi-Fi is connected.');
      }

      const session = await createPairingSession(
        {
          ips: finalIps,
          port,
          ttlMs: options?.ttlMs ?? DEFAULT_PAIRING_TTL_MS,
          deviceInfo: localDevice,
        },
        this.executor
      );

      this.setState({
        status: 'pairing',
        hostingIps: finalIps,
        activePairingSession: session,
      });
      return session;
    } catch (err) {
      this.setStatus('error', {
        activePairingSession: null,
        error: toSyncError('PAIRING_SESSION_FAILED', err),
      });
      throw err;
    }
  }

  public cancelPairingSession(): void {
    this.setState({
      activePairingSession: null,
      status: this.state.status === 'pairing' ? 'idle' : this.state.status,
      error: null,
    });
  }

  /**
   * Client flow: scans/parses QR text, connects across candidate IPs,
   * completes single-use pairing handshake, and stores shared credentials.
   */
  public async pairWithQrText(qrText: string): Promise<SyncDeviceRecord> {
    const parsed = parseQrPairingPayload(qrText);
    if (!parsed.valid || !parsed.payload) {
      const err = new Error(parsed.reason || 'Invalid QR pairing code.');
      this.setStatus('error', { error: toSyncError('INVALID_QR', err) });
      throw err;
    }

    const payload = parsed.payload;
    this.setStatus('pairing', { activePeerId: payload.deviceId, error: null });

    try {
      const localDevice = await this.getLocalDeviceInfo();
      if (isTauriRuntime() && !this.state.hostingPort) {
        await this.startHosting(this.preferredPort).catch(() => {
          // Non-fatal if client cannot bind a host port on this network.
        });
      }
      const candidateClientIps = await this.transport.getCandidateIps();
      const { request, clientNonce } = await createPairingHandshakeRequest(
        payload,
        {
          deviceInfo: localDevice,
          clientIp: candidateClientIps[0],
          clientPort: this.state.hostingPort ?? this.preferredPort,
        },
        this.executor
      );

      const { ip, response } = await tryRequestAcrossCandidateIps(
        this.transport,
        payload.ips,
        payload.port,
        {
          method: 'POST',
          path: '/sync/pair',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify(request),
        },
        this.requestTimeoutMs
      );

      if (response.status < 200 || response.status >= 300) {
        throw new Error(`Peer rejected pairing (${response.status}): ${response.body}`);
      }

      const handshakeAck = JSON.parse(response.body) as PairingHandshakeResponse;
      const saved = await finalizeClientPairingHandshake(
        payload,
        clientNonce,
        handshakeAck,
        ip,
        this.executor
      );

      this.setStatus('idle', {
        activePeerId: null,
        error: null,
      });
      await admitPairedMember(this.executor ?? await dbService.getSqliteExecutor(),saved.device_id,localDevice.deviceId);
      await this.exchangeGroup(saved, [ip]);
      return saved;
    } catch (err) {
      if (err instanceof LanUnreachableError) {
        this.setStatus('offline', {
          activePeerId: null,
          error: toSyncError('PEER_OFFLINE', err),
        });
      } else {
        this.setStatus('error', {
          activePeerId: null,
          error: toSyncError('PAIRING_FAILED', err),
        });
      }
      throw err;
    }
  }

  /**
   * Bidirectional incremental delta sync with a paired peer.
   * Sends local deltas since `last_synced_at`, requests peer deltas since
   * `peer_cursor`, applies incoming rows, and updates both sync cursors.
   */
  public async syncWithDevice(deviceId: string, overrideIps?: string[]) {
    const existing = this.syncing.get(deviceId);
    if (existing) return existing;
    const exchange = this.syncDevice(deviceId, overrideIps);
    this.syncing.set(deviceId, exchange);
    try {
      return await exchange;
    } finally {
      this.syncing.delete(deviceId);
    }
  }

  private async syncDevice(
    deviceId: string,
    overrideIps?: string[]
  ): Promise<SyncApplyStats> {
    const peer = await getPairedDeviceCredential(deviceId, this.executor);
    if (!peer || !peer.shared_secret) {
      const err = new Error(`Device ${deviceId} is not paired or missing shared secret.`);
      this.setStatus('error', { error: toSyncError('NOT_PAIRED', err) });
      throw err;
    }

    const candidateIps = normalizeCandidateIps([
      ...(overrideIps ?? []),
      ...(peer.last_ip ? [peer.last_ip] : []),
    ]);
    let port = peer.last_port ?? this.preferredPort;

    if (candidateIps.length === 0 && !this.transport.resolve) {
      const err = new Error(`No known LAN IP address for ${peer.device_name}.`);
      this.setStatus('offline', {
        activePeerId: deviceId,
        error: toSyncError('NO_PEER_IP', err),
      });
      throw err;
    }

    this.setStatus('syncing', { activePeerId: deviceId, error: null });

    try {
      const localDevice = await this.getLocalDeviceInfo();
      const endpoint = await this.resolvePeer(peer,candidateIps);
      candidateIps.unshift(endpoint.ip);
      port = endpoint.port;
      if (await this.exchangeGroup(peer,[endpoint.ip],port)) {
        const stats = await this.exchangePages(peer,endpoint);
        const now = new Date().toISOString();
        await updateLastSyncedAt(deviceId,now,this.executor);
        this.setStatus('idle',{activePeerId:null,lastSyncedAt:now,lastStats:stats,error:null});
        return stats;
      }
      const outgoingDelta = await exportDeltaSince(peer.last_synced_at, this.executor);
      const localIps =
        this.state.hostingIps.length > 0
          ? this.state.hostingIps
          : await this.transport.getCandidateIps();

      const exchangeReq: SyncExchangeRequest = {
        version: 1,
        senderDeviceId: localDevice.deviceId,
        senderDeviceName: localDevice.deviceName,
        senderIp: localIps[0],
        senderPort: this.state.hostingPort ?? undefined,
        sinceForReceiver: peer.peer_cursor ?? null,
        delta: outgoingDelta,
      };

      const rawBody = JSON.stringify(exchangeReq);
      const auth = signAuthenticatedRequest(peer.shared_secret, 'POST', '/sync/exchange', rawBody);

      const { ip, response } = await this.sendControl(
        peer,
        candidateIps,
        port,
        {
          method: 'POST',
          path: '/sync/exchange',
          headers: {
            'content-type': 'application/json',
            'x-veyview-device-id': localDevice.deviceId,
            'x-veyview-timestamp': auth.timestamp,
            'x-veyview-nonce': auth.nonce,
            'x-veyview-signature': auth.signature,
          },
          body: rawBody,
        },
        this.requestTimeoutMs
      );

      if (response.status === 401) {
        throw new Error('Peer rejected sync authentication. Please re-pair devices.');
      }
      if (response.status < 200 || response.status >= 300) {
        throw new Error(`Peer sync failed (${response.status}): ${response.body}`);
      }

      const exchangeResp = JSON.parse(response.body) as SyncExchangeResponse;
      if (!exchangeResp.accepted || exchangeResp.version !== 1) {
        throw new Error('Peer declined delta exchange.');
      }

      const stats = await applyDelta(exchangeResp.delta, this.executor);

      await upsertSyncDevice(
        {
          device_id: peer.device_id,
          device_name: exchangeResp.responderDeviceName || peer.device_name,
          last_ip: ip,
          last_port: port,
          last_synced_at: outgoingDelta.generatedAt,
          peer_cursor: exchangeResp.delta.generatedAt,
        },
        this.executor
      );

      this.setStatus('idle', {
        activePeerId: null,
        lastSyncedAt: outgoingDelta.generatedAt,
        lastStats: stats,
        error: null,
      });
      return stats;
    } catch (err) {
      if (err instanceof LanUnreachableError) {
        this.setStatus('offline', {
          activePeerId: null,
          error: toSyncError('PEER_OFFLINE', err),
        });
      } else {
        this.setStatus('error', {
          activePeerId: null,
          error: toSyncError('SYNC_FAILED', err),
        });
      }
      throw err;
    }
  }

  public async syncAllPairedDevices(): Promise<Record<string, SyncApplyStats | SyncError>> {
    const devices = await this.getPairedDevices();
    const results: Record<string, SyncApplyStats | SyncError> = {};
    await this.peerQueue.run(devices,async device => {
      try {
        results[device.device_id] = await this.syncWithDevice(device.device_id);
      } catch (err) {
        results[device.device_id] = toSyncError(
          err instanceof LanUnreachableError ? 'PEER_OFFLINE' : 'SYNC_FAILED',
          err
        );
      }
    });
    return results;
  }

  public async queryPeerMediaFiles(
    deviceId: string,
    mediaId: string,
    overrideIps?: string[],
    options: Pick<MediaFilesQueryRequest, "metadataOnly" | "fileId"> = {}
  ): Promise<RemotePeerAvailability> {
    const peer = await getPairedDeviceCredential(deviceId, this.executor);
    if (!peer || !peer.shared_secret) {
      throw new Error(`Device ${deviceId} is not paired or missing shared secret.`);
    }

    const candidateIps = normalizeCandidateIps([
      ...(overrideIps ?? []),
      ...(peer.last_ip ? [peer.last_ip] : []),
    ]);
    let port = peer.last_port ?? this.preferredPort;

    if (candidateIps.length === 0 && !this.transport.resolve) {
      return {
        device: peer,
        online: false,
        files: [],
        error: 'No known LAN IP address',
      };
    }

    try {
      const localDevice = await this.getLocalDeviceInfo();
      const endpoint = await this.resolvePeer(peer,candidateIps);
      candidateIps.unshift(endpoint.ip);
      port = endpoint.port;
      const bodyPayload: MediaFilesQueryRequest = {
        version: 1,
        senderDeviceId: localDevice.deviceId,
        mediaId,
        ...options,
      };
      const rawBody = JSON.stringify(bodyPayload);
      const auth = signAuthenticatedRequest(peer.shared_secret, 'POST', '/sync/media-files', rawBody);

      const { ip, response } = await this.sendControl(
        peer,
        candidateIps,
        port,
        {
          method: 'POST',
          path: '/sync/media-files',
          headers: {
            'content-type': 'application/json',
            'x-veyview-device-id': localDevice.deviceId,
            'x-veyview-timestamp': auth.timestamp,
            'x-veyview-nonce': auth.nonce,
            'x-veyview-signature': auth.signature,
          },
          body: rawBody,
        },
        Math.min(this.requestTimeoutMs ?? 2000, 2000)
      );

      if (response.status < 200 || response.status >= 300) {
        return {
          device: peer,
          online: false,
          files: [],
          error: `Peer returned ${response.status}`,
        };
      }

      const parsed = JSON.parse(response.body) as MediaFilesQueryResponse;
      const filesWithUrls: RemoteMediaFileInfo[] = (parsed.files || []).map(f => ({
        ...f,
        streamUrl: parsed.streamPort
          ? `http://${ip}:${parsed.streamPort}/stream?token=${encodeURIComponent(f.streamToken)}`
          : undefined,
        subtitles: (f.subtitles || []).map(sub => ({
          ...sub,
          streamUrl: parsed.streamPort
            ? `http://${ip}:${parsed.streamPort}/subtitle/${encodeURIComponent(sub.filename)}?token=${encodeURIComponent(sub.streamToken)}`
            : sub.streamUrl,
        })),
      }));

      return {
        device: {
          ...peer,
          device_name: parsed.responderDeviceName || peer.device_name,
          last_ip: ip,
        },
        online: true,
        streamPort: parsed.streamPort,
        resolvedIp: ip,
        files: filesWithUrls,
      };
    } catch (err) {
      return {
        device: peer,
        online: false,
        files: [],
        error: err instanceof Error ? err.message : String(err),
      };
    }
  }

  public async queryAllPeersMediaFiles(
    mediaId: string,
    publish?: (peers: RemotePeerAvailability[]) => void
  ): Promise<RemotePeerAvailability[]> {
    const devices = await this.getPairedDevices();
    const db = this.executor ?? (await dbService.getSqliteExecutor());
    const cached = await db.select<Array<{ owner: string; files: string }>>(
      'SELECT owner, files FROM peer_file_cache WHERE media_id = ?',
      [mediaId]
    );
    const cache = new Map(cached.map(row => [row.owner, row.files]));
    const inventory = await db.select<Array<{ owner: string; files: string }>>(
      'SELECT owner,json_group_array(json(metadata)) files FROM peer_inventory WHERE media_id=? GROUP BY owner',
      [mediaId]
    );
    for (const row of inventory) if (!cache.has(row.owner)) cache.set(row.owner, row.files);
    const results: RemotePeerAvailability[] = devices.map(device => ({
      device,
      online: false,
      checking: true,
      files: JSON.parse(cache.get(device.device_id) ?? '[]')
    }));
    publish?.([...results]);
    devices.sort((a, b) => Number(cache.has(b.device_id)) - Number(cache.has(a.device_id)));
    await this.peerQueue.run(devices, async device => {
      const index = results.findIndex(result => result.device.device_id === device.device_id);
      const result = await this.queryPeerMediaFiles(device.device_id, mediaId, undefined, {
        metadataOnly: true
      });
      results[index] = result;
      publish?.([...results]);
      if (result.online) {
        const files = result.files.map(({ streamUrl, streamToken, subtitles, ...metadata }) => metadata);
        await db.execute('INSERT OR REPLACE INTO peer_file_cache(owner, media_id, files) VALUES (?, ?, ?)', [
          device.device_id,
          mediaId,
          JSON.stringify(files)
        ]);
      }
    });
    this.detailCache.delete(mediaId);
    if (this.detailCache.size >= 50) this.detailCache.delete(this.detailCache.keys().next().value!);
    this.detailCache.set(mediaId, results);
    return results;
  }

  public async preparePeerFile(owner: string, mediaId: string, fileId: string) {
    const result = await this.queryPeerMediaFiles(owner, mediaId, undefined, { fileId });
    const file = result.files.find(file => file.id === fileId);
    if (!file?.streamUrl) throw new Error('The selected source file is unavailable.');
    return file;
  }

  public getCachedPeerAvailableMediaIds(): Set<string> {
    return new Set(this.cachedPeerAvailableMediaIds);
  }

  public async queryAllPeersAvailableMediaIds(): Promise<Set<string>> {
    const devices = await this.getPairedDevices();
    const availableIds = new Set<string>();
    if (devices.length === 0) {
      this.cachedPeerAvailableMediaIds = availableIds;
      return availableIds;
    }

    const localDevice = await this.getLocalDeviceInfo();
    await this.peerQueue.run(devices, async peer => {
        if (!peer.shared_secret) return;
        const candidateIps = normalizeCandidateIps(peer.last_ip ? [peer.last_ip] : []);
        if (candidateIps.length === 0 && !this.transport.resolve) return;
        let port = peer.last_port ?? this.preferredPort;
        try {
          const endpoint = await this.resolvePeer(peer,candidateIps);
          candidateIps.unshift(endpoint.ip);
          port = endpoint.port;
          const rawBody = JSON.stringify({
            version: 1,
            senderDeviceId: localDevice.deviceId,
          });
          const auth = signAuthenticatedRequest(
            peer.shared_secret,
            'POST',
            '/sync/available-media-ids',
            rawBody
          );
          const { response } = await this.sendControl(
            peer,
            candidateIps,
            port,
            {
              method: 'POST',
              path: '/sync/available-media-ids',
              headers: {
                'content-type': 'application/json',
                'x-veyview-device-id': localDevice.deviceId,
                'x-veyview-timestamp': auth.timestamp,
                'x-veyview-nonce': auth.nonce,
                'x-veyview-signature': auth.signature,
              },
              body: rawBody,
            },
            Math.min(this.requestTimeoutMs ?? 3000, 3000)
          );
          if (response.status >= 200 && response.status < 300) {
            const parsed = JSON.parse(response.body) as { mediaIds?: string[] };
            for (const id of parsed.mediaIds || []) {
              availableIds.add(id);
            }
          }
        } catch {
          // Ignore offline peers
        }
    });
    this.cachedPeerAvailableMediaIds = availableIds;
    return availableIds;
  }

  public async triggerRemotePlay(
    deviceId: string,
    payload: Omit<RemotePlayRequest, 'version' | 'senderDeviceId' | 'senderDeviceName'>,
    overrideIps?: string[]
  ): Promise<RemotePlayResponse> {
    const peer = await getPairedDeviceCredential(deviceId, this.executor);
    if (!peer || !peer.shared_secret) {
      throw new Error(`Device ${deviceId} is not paired or missing shared secret.`);
    }

    const candidateIps = normalizeCandidateIps([
      ...(overrideIps ?? []),
      ...(peer.last_ip ? [peer.last_ip] : []),
    ]);
    let port = peer.last_port ?? this.preferredPort;

    if (candidateIps.length === 0 && !this.transport.resolve) {
      throw new Error(`No known LAN IP address for ${peer.device_name}.`);
    }

    const localDevice = await this.getLocalDeviceInfo();
    const endpoint = await this.resolvePeer(peer,candidateIps);
    candidateIps.unshift(endpoint.ip);
    port = endpoint.port;
    let resolvedStreamUrl = payload.streamUrl;
    let resolvedSubtitles = payload.subtitles;
    const db = this.executor ?? await dbService.getSqliteExecutor();
    const modern = await db.select<unknown[]>('SELECT 1 FROM group_member WHERE id=?',[deviceId]);
    if (payload.ownerDeviceId && payload.ownerDeviceId!==localDevice.deviceId && !modern.length)
      throw new Error('Update the playback device to stream from a third device.');
    if (!resolvedStreamUrl && payload.localFilePath && !(modern.length && payload.ownerDeviceId && payload.fileId)) {
      const localIps =
        this.state.hostingIps.length > 0
          ? this.state.hostingIps
          : await this.transport.getCandidateIps();
      const senderIp = localIps[0];
      if (!senderIp) {
        throw new Error('Cannot stream to remote device: no local Wi-Fi IPv4 address detected.');
      }
      const executor = this.executor ?? (await dbService.getSqliteExecutor());
      if (isTauriRuntime()) {
        const { invoke } = await import('@tauri-apps/api/core');
        const grant = await invoke<{ port: number; token: string }>('register_stream_token', {
          filePath: payload.localFilePath, ttlSecs:900, recipient:deviceId,
        });
        resolvedStreamUrl = `http://${senderIp}:${grant.port}/stream?token=${encodeURIComponent(grant.token)}`;
      } else {
        resolvedStreamUrl = `http://${senderIp}:18492/stream?token=push_${encodeURIComponent(payload.fileId || payload.mediaId)}`;
      }
      if (!resolvedSubtitles) {
        const collected = await this.collectExternalSubtitlesForFile(executor, payload.fileId, payload.localFilePath, deviceId);
        if (collected.subtitles.length > 0) {
          resolvedSubtitles = collected.subtitles.map(sub => {
            const port = collected.streamPort || 18492;
            return {
              ...sub,
              streamUrl: `http://${senderIp}:${port}/subtitle/${encodeURIComponent(sub.filename)}?token=${encodeURIComponent(sub.streamToken)}`,
            };
          });
        }
      }
    }

    const { localFilePath: _omitLocalPath, ...restPayload } = payload;
    const requestPayload: RemotePlayRequest = {
      version: 1,
      senderDeviceId: localDevice.deviceId,
      senderDeviceName: localDevice.deviceName,
      ...restPayload,
      targetDeviceId: deviceId,
      requestId: payload.requestId ?? crypto.randomUUID(),
      streamUrl: resolvedStreamUrl,
      subtitles: resolvedSubtitles,
    };
    const rawBody = JSON.stringify(requestPayload);
    const auth = signAuthenticatedRequest(peer.shared_secret, 'POST', '/sync/remote-play', rawBody);

    const { response } = await this.sendControl(
      peer,
      candidateIps,
      port,
      {
        method: 'POST',
        path: '/sync/remote-play',
        headers: {
          'content-type': 'application/json',
          'x-veyview-device-id': localDevice.deviceId,
          'x-veyview-timestamp': auth.timestamp,
          'x-veyview-nonce': auth.nonce,
          'x-veyview-signature': auth.signature,
        },
        body: rawBody,
      },
      this.requestTimeoutMs
    );

    if (response.status < 200 || response.status >= 300) {
      let reason = `Peer rejected remote play (${response.status})`;
      try {
        const errBody = JSON.parse(response.body) as Partial<RemotePlayResponse> & { error?: string };
        reason = errBody.reason || errBody.error || reason;
      } catch {
        // ignore parse error
      }
      throw new Error(reason);
    }

    return JSON.parse(response.body) as RemotePlayResponse;
  }

  /**
   * Starts the LAN host listener and enables automatic background sync on
   * startup, window focus/visibility, network reconnect, and periodic intervals.
   */
  public async startAutoSync(options?: {
    intervalMs?: number;
    minFocusGapMs?: number;
  }): Promise<void> {
    this.stopAutoSync();

    const intervalMs = options?.intervalMs ?? 60_000;
    const minFocusGapMs = options?.minFocusGapMs ?? 15_000;

    if (isTauriRuntime() && !this.state.hostingPort) {
      await this.startHosting(this.preferredPort).catch(() => {
        // Ignore startup bind failure if Wi-Fi is unavailable.
      });
    }

    const triggerBackgroundSync = async () => {
      if (this.state.status === 'pairing' || this.state.status === 'syncing') {
        return;
      }
      const now = Date.now();
      if (now - this.lastAutoSyncAttemptMs < minFocusGapMs) {
        return;
      }
      if (isTauriRuntime()) {
        if (!this.state.hostingPort) await this.startHosting().catch(() => {});
        else await this.refreshCandidateIps().catch(() => {});
      }
      const devices = await this.getPairedDevices().catch(() => []);
      if (devices.length === 0) return;

      this.lastAutoSyncAttemptMs = now;
      await this.peerQueue.run(devices, async device => {
        const delay = this.retryDelay.get(device.device_id);
        if (delay && now < delay.until) return;
        try {
          await this.syncWithDevice(device.device_id);
          this.retryDelay.delete(device.device_id);
        } catch {
          const ms = Math.min((delay?.ms ?? 5000)*2,300000);
          this.retryDelay.set(device.device_id,{ms,until:Date.now()+ms});
        }
      });
    };

    void triggerBackgroundSync();

    this.autoSyncTimer = setInterval(() => {
      void triggerBackgroundSync();
    }, intervalMs);

    if (typeof window !== 'undefined') {
      const onResume = () => {
        this.lastAutoSyncAttemptMs=0;
        this.retryDelay.clear();
        if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return;
        void triggerBackgroundSync();
      };
      const addressChanged = (event:Event) => {
        const id = (event as CustomEvent<string>).detail;
        if (this.knownPeers.some(peer=>peer.device_id.toLowerCase()===id)) onResume();
      };
      let groupTimer:ReturnType<typeof setTimeout> | undefined;
      const groupUpdated = () => {
        clearTimeout(groupTimer);
        groupTimer=setTimeout(()=>void this.syncAllPairedDevices().catch(()=>{}),300);
      };
      window.addEventListener('veyview:group-updated',groupUpdated);
      window.addEventListener('veyview:peer-address',addressChanged);
      window.addEventListener('focus', onResume);
      window.addEventListener('online', onResume);
      if (typeof document !== 'undefined') {
        document.addEventListener('visibilitychange', onResume);
      }
      this.autoSyncCleanup = () => {
        clearTimeout(groupTimer);
        window.removeEventListener('veyview:group-updated',groupUpdated);
        window.removeEventListener('veyview:peer-address',addressChanged);
        window.removeEventListener('focus', onResume);
        window.removeEventListener('online', onResume);
        if (typeof document !== 'undefined') {
          document.removeEventListener('visibilitychange', onResume);
        }
      };
    }
  }

  public stopAutoSync(): void {
    if (this.autoSyncTimer !== null) {
      clearInterval(this.autoSyncTimer);
      this.autoSyncTimer = null;
    }
    if (this.autoSyncCleanup) {
      this.autoSyncCleanup();
      this.autoSyncCleanup = null;
    }
  }

  // ==========================================
  // INCOMING LAN HOST REQUEST HANDLERS
  // ==========================================

  private async resolvePeer(peer: SyncDeviceRecord, ips: string[]) {
    const knownPort = peer.last_port ?? this.preferredPort;
    const discovered = (await this.transport.resolve?.(peer.device_id).catch(() => [])) ?? [];
    const db = this.executor ?? (await dbService.getSqliteExecutor());
    const hints = await db.select<Array<{ ip: string; port: number }>>(
      'SELECT ip,port FROM group_endpoint WHERE id=?',
      [peer.device_id]
    );
    if (!discovered.length && !hints.length && ips.length) return { ip: ips[0], port: knownPort };
    const candidates = [...ips.map(ip => ({ ip, port: knownPort })), ...discovered, ...hints];
    const local = await this.getLocalDeviceInfo();
    const path = '/sync/v2/identify';
    const checked = new Set<string>();
    for (const { ip, port } of candidates) {
      if (checked.has(ip + ':' + port)) continue;
      checked.add(ip + ':' + port);
      try {
        const challenge = crypto.randomUUID();
        const context = [local.deviceId, peer.device_id, challenge].join('/');
        const envelope = await seal(peer.shared_secret!, context, { challenge });
        const response = await this.transport.sendRequest(
          ip,
          port,
          {
            method: 'POST',
            path,
            headers: {},
            body: JSON.stringify({ senderDeviceId: local.deviceId, challenge, envelope })
          },
          1200
        );
        if (response.status === 404 && ips.includes(ip) && port === knownPort) continue;
        if (response.status !== 200) continue;
        const proof = await openEnvelope<string>(
          peer.shared_secret!,
          context + '/reply',
          JSON.parse(response.body)
        );
        if (proof !== challenge) continue;
        if (ip !== peer.last_ip || port !== peer.last_port) {
          const db = this.executor ?? (await dbService.getSqliteExecutor());
          await db.execute('UPDATE sync_devices SET last_ip=?,last_port=? WHERE device_id=?', [
            ip,
            port,
            peer.device_id
          ]);
        }
        return { ip, port };
      } catch {
        /* Try the next interface. */
      }
    }
    if (ips.length) return { ip: ips[0], port: knownPort };
    throw new Error('Device has no verified LAN address.');
  }

  private async sendControl(
    peer: SyncDeviceRecord,
    ips: string[],
    port: number,
    req: LanHttpRequest,
    timeout?: number
  ) {
    const db = this.executor ?? (await dbService.getSqliteExecutor());
    const members = await db.select<unknown[]>('SELECT 1 FROM group_member WHERE id=?', [peer.device_id]);
    if (!members.length) return tryRequestAcrossCandidateIps(this.transport, ips, port, req, timeout);
    const local = await this.getLocalDeviceInfo();
    const nonce = crypto.randomUUID();
    const path = '/sync/v2/control';
    const context = [path, local.deviceId, peer.device_id, nonce].join('/');
    const envelope = await seal(peer.shared_secret!, context, req);
    const { ip, response } = await tryRequestAcrossCandidateIps(
      this.transport,
      ips,
      port,
      {
        method: 'POST',
        path,
        headers: {},
        body: JSON.stringify({ senderDeviceId: local.deviceId, nonce, envelope })
      },
      timeout
    );
    if (response.status !== 200) throw new Error('Device control channel unavailable.');
    return {
      ip,
      response: await openEnvelope<LanHttpResponse>(
        peer.shared_secret!,
        context + '/reply',
        JSON.parse(response.body)
      )
    };
  }

  private async receiveControl(req: LanHttpRequest): Promise<LanHttpResponse> {
    const { senderDeviceId, nonce, envelope } = JSON.parse(req.body);
    const peer = await getPairedDeviceCredential(senderDeviceId, this.executor);
    if (!peer?.shared_secret) return { status: 401, body: '' };
    const local = await this.getLocalDeviceInfo();
    const context = [req.path, senderDeviceId, local.deviceId, nonce].join('/');
    const inner = await openEnvelope<LanHttpRequest>(peer.shared_secret, context, envelope);
    if (
      inner.method !== 'POST' ||
      !['/sync/media-files', '/sync/remote-play', '/sync/available-media-ids', '/sync/play-status'].includes(
        inner.path
      )
    )
      return { status: 400, body: '' };
    const response = await this.handleIncomingRequest({ ...inner, remoteIp: req.remoteIp });
    return {
      status: 200,
      body: JSON.stringify(await seal(peer.shared_secret, context + '/reply', response))
    };
  }

  private async exchangeGroup(
    peer: SyncDeviceRecord,
    ips: string[],
    port = peer.last_port ?? this.preferredPort
  ) {
    if (!peer.shared_secret || !crypto.subtle) return;
    const local = await this.getLocalDeviceInfo();
    const db = this.executor ?? (await dbService.getSqliteExecutor());
    const ping = await tryRequestAcrossCandidateIps(
      this.transport,
      ips,
      port,
      { method: 'GET', path: '/sync/ping', headers: {}, body: '' },
      this.requestTimeoutMs
    );
    const capability = ping.response.status === 200 && JSON.parse(ping.response.body).groupVersion === 2;
    if (!capability) {
      if ((await db.select<unknown[]>('SELECT 1 FROM group_member WHERE id=?', [peer.device_id])).length)
        throw new Error('Paired device no longer supports its encrypted connection.');
      return false;
    }
    const path = '/sync/v2/group';
    const nonce = crypto.randomUUID();
    const context = [path, local.deviceId, peer.device_id, nonce].join('/');
    const state = await readGroup(db, local, this.state.hostingIps[0], this.state.hostingPort);
    const envelope = await seal(peer.shared_secret, context, state);
    const body = JSON.stringify({ senderDeviceId: local.deviceId, nonce, envelope });
    const auth = signAuthenticatedRequest(peer.shared_secret, 'POST', path, body);
    const { response } = await tryRequestAcrossCandidateIps(
      this.transport,
      ips,
      port,
      {
        method: 'POST',
        path,
        body,
        headers: {
          'x-veyview-device-id': local.deviceId,
          'x-veyview-nonce': auth.nonce,
          'x-veyview-signature': auth.signature,
          'x-veyview-timestamp': auth.timestamp
        }
      },
      this.requestTimeoutMs
    );
    if (response.status === 404) {
      const trusted = await db.select<unknown[]>('SELECT 1 FROM group_member WHERE id=?', [peer.device_id]);
      if (trusted.length) throw new Error('Paired device no longer supports its encrypted connection.');
      return false;
    }
    if (response.status !== 200) throw new Error('Device group authentication failed.');
    const changed = await applyGroup(
      db,
      local,
      peer,
      await openEnvelope<GroupState>(peer.shared_secret, context + '/reply', JSON.parse(response.body))
    );
    if (changed && typeof window !== 'undefined') window.dispatchEvent(new Event('veyview:group-updated'));
    return true;
  }

  private async exchangePages(peer: SyncDeviceRecord, endpoint: { ip: string; port: number }) {
    const db = this.executor ?? (await dbService.getSqliteExecutor());
    const local = await this.getLocalDeviceInfo();
    const path = '/sync/v2/page';
    let total: SyncApplyStats | undefined;
    while (true) {
      const cursor = await offsets(db, peer.device_id);
      const page = await changePage(db, local, cursor.sent);
      const nonce = crypto.randomUUID();
      const context = [path, local.deviceId, peer.device_id, nonce].join('/');
      const envelope = await seal(peer.shared_secret!, context, { page, after: cursor.received });
      const response = await this.transport.sendRequest(
        endpoint.ip,
        endpoint.port,
        {
          method: 'POST',
          path,
          headers: {},
          body: JSON.stringify({ senderDeviceId: local.deviceId, nonce, envelope })
        },
        30000
      );
      if (response.status !== 200) throw new Error('Library sync page was rejected.');
      const incoming = await openEnvelope<ChangePage>(
        peer.shared_secret!,
        context + '/reply',
        JSON.parse(response.body)
      );
      const stats = await applyDelta(incoming.delta, db);
      await applyInventory(db, peer.device_id, incoming);
      if (incoming.files.length) this.inventoryChanged();
      await acknowledge(db, peer.device_id, page.end, incoming.end);
      if (!total) total = stats;
      else
        for (const metric of ['inserted', 'updated', 'skipped', 'deleted'] as const) {
          total[metric] += stats[metric];
          for (const table of Object.keys(stats.byTable) as Array<keyof typeof stats.byTable>)
            total.byTable[table][metric] += stats.byTable[table][metric];
        }
      if (!page.more && !incoming.more) return total;
    }
  }

  private async receivePage(req: LanHttpRequest): Promise<LanHttpResponse> {
    const { senderDeviceId, nonce, envelope } = JSON.parse(req.body);
    const db = this.executor ?? (await dbService.getSqliteExecutor());
    const peer = await getPairedDeviceCredential(senderDeviceId, db);
    if (!peer?.shared_secret) return { status: 401, body: '' };
    const local = await this.getLocalDeviceInfo();
    const context = [req.path, senderDeviceId, local.deviceId, nonce].join('/');
    const { page, after } = await openEnvelope<{ page: ChangePage; after: number }>(
      peer.shared_secret,
      context,
      envelope
    );
    await applyDelta(page.delta, db);
    await applyInventory(db, senderDeviceId, page);
    if (page.files.length) this.inventoryChanged();
    await acknowledge(db, senderDeviceId, after, page.end);
    const reply = await changePage(db, local, after);
    return { status: 200, body: JSON.stringify(await seal(peer.shared_secret, context + '/reply', reply)) };
  }

  private async receiveGroup(req: LanHttpRequest): Promise<LanHttpResponse> {
    const auth = await this.verifySignedPeerRequest<{
      senderDeviceId: string;
      nonce: string;
      envelope: Awaited<ReturnType<typeof seal>>;
    }>(req, req.path);
    if (!auth.ok) return auth.response;
    const { peer, payload } = auth;
    const local = await this.getLocalDeviceInfo();
    const context = [req.path, peer.device_id, local.deviceId, payload.nonce].join('/');
    const db = this.executor ?? (await dbService.getSqliteExecutor());
    const group = await openEnvelope<GroupState>(peer.shared_secret!, context, payload.envelope);
    // Seed local existing values before comparing incoming revisions.
    await readGroup(db, local, this.state.hostingIps[0], this.state.hostingPort);
    const changed = await applyGroup(db, local, peer, group);
    if (changed && typeof window !== 'undefined') window.dispatchEvent(new Event('veyview:group-updated'));
    const reply = await readGroup(db, local, this.state.hostingIps[0], this.state.hostingPort);
    return { status: 200, body: JSON.stringify(await seal(peer.shared_secret!, context + '/reply', reply)) };
  }

  private async handleIncomingRequest(req: LanHttpRequest): Promise<LanHttpResponse> {
    if (req.method === 'POST' && req.path === '/sync/play-status') {
      const auth = await this.verifySignedPeerRequest<{ senderDeviceId: string; requestId: string }>(
        req,
        req.path
      );
      if (!auth.ok) return auth.response;
      const command = this.playbackCommands.get(auth.payload.requestId);
      if (!command || command.controller !== auth.peer.device_id) return { status: 404, body: '' };
      return { status: 200, body: JSON.stringify({ status: command.status }) };
    }
    if (req.method === 'POST' && req.path === '/sync/v2/control') return this.receiveControl(req);
    if (req.method === 'POST' && req.path === '/sync/v2/page') return this.receivePage(req);
    if (req.method === 'POST' && req.path === '/sync/v2/identify') {
      const { senderDeviceId, challenge, envelope } = JSON.parse(req.body);
      const peer = await getPairedDeviceCredential(senderDeviceId, this.executor);
      if (!peer?.shared_secret) return { status: 401, body: '' };
      const context = [senderDeviceId, (await this.getLocalDeviceInfo()).deviceId, challenge].join('/');
      const proof = await openEnvelope<{ challenge: string }>(peer.shared_secret, context, envelope);
      if (proof.challenge !== challenge) return { status: 401, body: '' };
      return {
        status: 200,
        body: JSON.stringify(await seal(peer.shared_secret, context + '/reply', challenge))
      };
    }
    if (req.method === 'POST' && req.path === '/sync/v2/group') return this.receiveGroup(req);
    if (req.method === 'GET' && req.path === '/sync/ping') {
      const localDevice = await this.getLocalDeviceInfo();
      return {
        status: 200,
        body: JSON.stringify({
          ok: true,
          groupVersion: crypto.subtle ? 2 : 1,
          deviceId: localDevice.deviceId,
          deviceName: localDevice.deviceName
        })
      };
    }

    if (req.method === 'POST' && req.path === '/sync/pair') {
      return this.handleIncomingPair(req);
    }

    if (req.method === 'POST' && req.path === '/sync/exchange') {
      return this.handleIncomingExchange(req);
    }

    if (req.method === 'POST' && req.path === '/sync/media-files') {
      return this.handleIncomingMediaFiles(req);
    }

    if (req.method === 'POST' && req.path === '/sync/remote-play') {
      return this.handleIncomingRemotePlay(req);
    }

    if (req.method === 'POST' && req.path === '/sync/available-media-ids') {
      return this.handleIncomingAvailableMediaIds(req);
    }

    return {
      status: 404,
      body: JSON.stringify({ error: `Unknown sync route: ${req.method} ${req.path}` })
    };
  }

  private async handleIncomingAvailableMediaIds(req: LanHttpRequest): Promise<LanHttpResponse> {
    const authResult = await this.verifySignedPeerRequest<{ senderDeviceId?: string }>(
      req,
      '/sync/available-media-ids'
    );
    if (!authResult.ok) return authResult.response;

    const executor = this.executor ?? (await dbService.getSqliteExecutor());
    const rows = await executor.select<Array<{ media_id: string }>>(
      `SELECT DISTINCT media_id FROM local_file WHERE file_exists = 1 AND media_id IS NOT NULL AND media_id != ''`
    );
    return {
      status: 200,
      body: JSON.stringify({
        version: 1,
        mediaIds: rows.map(r => r.media_id),
      }),
    };
  }

  private async verifySignedPeerRequest<T extends { senderDeviceId?: string }>(
    req: LanHttpRequest,
    path: string
  ): Promise<
    | { ok: true; peer: SyncDeviceRecord; payload: T }
    | { ok: false; response: LanHttpResponse }
  > {
    const deviceIdHeader = req.headers['x-veyview-device-id'] || '';
    const timestamp = req.headers['x-veyview-timestamp'] || '';
    const nonce = req.headers['x-veyview-nonce'] || '';
    const signature = req.headers['x-veyview-signature'] || '';

    let payload: T;
    try {
      payload = JSON.parse(req.body) as T;
    } catch {
      return {
        ok: false,
        response: { status: 400, body: JSON.stringify({ error: 'Invalid JSON payload' }) },
      };
    }

    const senderDeviceId = deviceIdHeader || payload.senderDeviceId;
    const peer = senderDeviceId
      ? await getPairedDeviceCredential(senderDeviceId, this.executor)
      : null;

    if (!peer || !peer.shared_secret) {
      return {
        ok: false,
        response: { status: 401, body: JSON.stringify({ error: 'Unknown or unpaired sync device' }) },
      };
    }

    const validAuth = verifyAuthenticatedRequest(
      peer.shared_secret,
      'POST',
      path,
      req.body,
      { timestamp, nonce, signature }
    );
    if (!validAuth) {
      return {
        ok: false,
        response: { status: 401, body: JSON.stringify({ error: 'Invalid sync request signature' }) },
      };
    }

    return { ok: true, peer, payload };
  }

  private async handleIncomingMediaFiles(req: LanHttpRequest): Promise<LanHttpResponse> {
    const authResult = await this.verifySignedPeerRequest<MediaFilesQueryRequest>(req, '/sync/media-files');
    if (!authResult.ok) return authResult.response;

    const { payload } = authResult;
    const executor = this.executor ?? (await dbService.getSqliteExecutor());
    const localDevice = await this.getLocalDeviceInfo();

    const rows = await executor.select<Array<{
      id: string;
      media_id: string;
      path: string;
      filename: string;
      extension: string;
      size: number;
      file_type: string;
      season: number | null;
      episode: number | null;
      end_episode: number | null;
      parsed_title: string | null;
      parsed_year: number | null;
    }>>(
      `SELECT id, media_id, path, filename, extension, size, file_type, season, episode, end_episode, parsed_title, parsed_year
       FROM local_file
       WHERE media_id = ? AND file_exists = 1 AND (? IS NULL OR id = ?)`,
      [payload.mediaId, payload.fileId ?? null, payload.fileId ?? null]
    );

    let streamPort = 0;
    const files: RemoteMediaFileInfo[] = [];

    for (const row of rows) {
      if (payload.metadataOnly) {
        const {path: _localPath, ...metadata} = row;
        files.push({...metadata, streamToken: ''});
        continue;
      }
      let token = `mock_token_${row.id}`;
      if (isTauriRuntime()) {
        const { invoke } = await import('@tauri-apps/api/core');
        const grant = await invoke<{ port: number; token: string }>('register_stream_token', {
          filePath: row.path, ttlSecs: 900, recipient:authResult.peer.device_id,
        });
        streamPort = grant.port;
        token = grant.token;
      } else {
        streamPort = 18492;
      }

      const collectedSubs = await this.collectExternalSubtitlesForFile(executor, row.id, row.path, authResult.peer.device_id);
      if (collectedSubs.streamPort && !streamPort) {
        streamPort = collectedSubs.streamPort;
      }

      files.push({
        id: row.id,
        media_id: row.media_id,
        filename: row.filename,
        extension: row.extension,
        size: row.size,
        file_type: row.file_type,
        season: row.season,
        episode: row.episode,
        end_episode: row.end_episode,
        parsed_title: row.parsed_title,
        parsed_year: row.parsed_year,
        streamToken: token,
        subtitles: collectedSubs.subtitles.length > 0 ? collectedSubs.subtitles : undefined,
      });
    }

    const resp: MediaFilesQueryResponse = {
      version: 1,
      accepted: true,
      responderDeviceId: localDevice.deviceId,
      responderDeviceName: localDevice.deviceName,
      streamPort,
      files,
    };

    return {
      status: 200,
      body: JSON.stringify(resp),
    };
  }

  private async handleIncomingRemotePlay(req: LanHttpRequest): Promise<LanHttpResponse> {
    const authResult = await this.verifySignedPeerRequest<RemotePlayRequest>(req, '/sync/remote-play');
    if (!authResult.ok) return authResult.response;

    const { payload, peer } = authResult;
    if (!payload.requestId) return this.dispatchRemotePlay(req, payload);
    const now = Date.now();
    for (const [id, command] of this.playbackCommands)
      if (command.expires < now) this.playbackCommands.delete(id);
    const existing = this.playbackCommands.get(payload.requestId);
    if (existing)
      return existing.controller === peer.device_id ? existing.response : { status: 409, body: '' };
    const response = this.dispatchRemotePlay(req, payload);
    this.playbackCommands.set(payload.requestId, {
      controller: peer.device_id,
      expires: now + 600000,
      status: 'requested',
      response
    });
    return response;
  }

  private async dispatchRemotePlay(
    req: LanHttpRequest,
    payload: RemotePlayRequest
  ): Promise<LanHttpResponse> {
    const executor = this.executor ?? (await dbService.getSqliteExecutor());
    const localDevice = await this.getLocalDeviceInfo();
    if (payload.targetDeviceId && payload.targetDeviceId !== localDevice.deviceId) {
      return { status: 409, body: JSON.stringify({ reason: 'Wrong playback target.' }) };
    }
    const externalOwner = payload.ownerDeviceId && payload.ownerDeviceId !== localDevice.deviceId;
    if (externalOwner) {
      try {
        const file = await this.preparePeerFile(
          payload.ownerDeviceId!,
          payload.mediaId,
          payload.fileId ?? ''
        );
        if (
          payload.episode &&
          (file.season !== payload.season ||
            !file.episode ||
            file.episode > payload.episode ||
            (file.end_episode ?? file.episode) < payload.episode)
        ) {
          throw new Error('Wrong episode');
        }
        Object.assign(payload, {
          streamUrl: file.streamUrl,
          subtitles: file.subtitles,
          filename: file.filename,
          extension: file.extension,
          size: file.size,
          fileType: file.file_type
        });
      } catch {
        return { status: 404, body: JSON.stringify({ reason: 'The requested owner file is unavailable.' }) };
      }
    }
    let matchingFiles: Array<{ id: string }> = [];
    if (!externalOwner && payload.fileId) {
      matchingFiles = await executor.select<Array<{ id: string }>>(
        'SELECT id FROM local_file WHERE id = ? AND media_id = ? AND file_exists = 1 AND (? IS NULL OR (season=? AND ? BETWEEN episode AND COALESCE(end_episode,episode))) LIMIT 1',
        [
          payload.fileId,
          payload.mediaId,
          payload.episode || null,
          payload.season ?? null,
          payload.episode ?? null
        ]
      );
    }
    if (
      !externalOwner &&
      !payload.fileId &&
      matchingFiles.length === 0 &&
      payload.season !== undefined &&
      payload.episode !== undefined
    ) {
      matchingFiles = await executor.select<Array<{ id: string }>>(
        'SELECT id FROM local_file WHERE media_id = ? AND season = ? AND ? BETWEEN episode AND COALESCE(end_episode, episode) AND file_exists = 1 LIMIT 1',
        [payload.mediaId, payload.season, payload.episode]
      );
    }
    if (!externalOwner && !payload.fileId && !payload.episode && matchingFiles.length === 0) {
      matchingFiles = await executor.select<Array<{ id: string }>>(
        'SELECT id FROM local_file WHERE media_id = ? AND file_exists = 1 LIMIT 1',
        [payload.mediaId]
      );
    }

    if (matchingFiles.length === 0 && !payload.streamUrl) {
      const resp: RemotePlayResponse = {
        version: 1,
        accepted: false,
        responderDeviceId: localDevice.deviceId,
        responderDeviceName: localDevice.deviceName,
        reason: 'Media file is not available on this device.'
      };
      return {
        status: 404,
        body: JSON.stringify(resp)
      };
    }

    let resolvedStreamUrl = payload.streamUrl;
    let resolvedSubtitles = payload.subtitles;
    if (!externalOwner && req.remoteIp) {
      const cleanRemoteIp = req.remoteIp.replace(/^::ffff:/i, '').trim();
      if (isRoutableLanIpv4(cleanRemoteIp)) {
        const rewriteHost = (rawUrl?: string) => {
          if (!rawUrl) return rawUrl;
          try {
            const parsedUrl = new URL(rawUrl);
            parsedUrl.hostname = cleanRemoteIp;
            return parsedUrl.toString();
          } catch {
            return rawUrl;
          }
        };
        resolvedStreamUrl = rewriteHost(resolvedStreamUrl);
        if (resolvedSubtitles && resolvedSubtitles.length > 0) {
          resolvedSubtitles = resolvedSubtitles.map(sub => ({
            ...sub,
            streamUrl: rewriteHost(sub.streamUrl)
          }));
        }
      }
    }

    const resolvedPayload: RemotePlayRequest =
      matchingFiles.length > 0
        ? {
            ...payload,
            fileId: matchingFiles[0].id,
            streamUrl: undefined
          }
        : {
            ...payload,
            fileId: undefined,
            ownerFileId: payload.fileId,
            streamUrl: resolvedStreamUrl,
            subtitles: resolvedSubtitles
          };

    for (const listener of this.remotePlayListeners) {
      try {
        listener(resolvedPayload);
      } catch (err) {
        console.error('[SyncEngine] Remote play listener error:', err);
      }
    }

    if (typeof window !== 'undefined') {
      window.dispatchEvent(new CustomEvent('veyview:remote-play', { detail: resolvedPayload }));
    }

    const resp: RemotePlayResponse = {
      requestId: payload.requestId,
      version: 1,
      accepted: true,
      responderDeviceId: localDevice.deviceId,
      responderDeviceName: localDevice.deviceName
    };

    return {
      status: 200,
      body: JSON.stringify(resp)
    };
  }

  private async handleIncomingPair(req: LanHttpRequest): Promise<LanHttpResponse> {
    const session = this.state.activePairingSession;
    if (!session) {
      return {
        status: 400,
        body: JSON.stringify({
          version: 1,
          accepted: false,
          hostDeviceId: this.state.localDevice?.deviceId ?? '',
          hostDeviceName: this.state.localDevice?.deviceName ?? '',
          reason: 'No active pairing session on host.',
        } satisfies PairingHandshakeResponse),
      };
    }

    let parsedReq: PairingHandshakeRequest;
    try {
      parsedReq = JSON.parse(req.body) as PairingHandshakeRequest;
    } catch {
      return { status: 400, body: JSON.stringify({ error: 'Invalid JSON pairing request' }) };
    }

    const clientIp =
      req.remoteIp && isRoutableLanIpv4(req.remoteIp)
        ? req.remoteIp
        : parsedReq.clientIp;

    const result = await completeHostPairingHandshake(
      session,
      parsedReq,
      { clientIp },
      this.executor
    );

    if (result.response.accepted) {
      await admitPairedMember(this.executor ?? await dbService.getSqliteExecutor(),parsedReq.clientDeviceId,(await this.getLocalDeviceInfo()).deviceId);
      this.setState({
        activePairingSession: null,
        status: 'idle',
        error: null,
      });
    }

    return {
      status: result.response.accepted ? 200 : 400,
      body: JSON.stringify(result.response),
    };
  }

  private async handleIncomingExchange(req: LanHttpRequest): Promise<LanHttpResponse> {
    const deviceIdHeader = req.headers['x-veyview-device-id'] || '';
    const timestamp = req.headers['x-veyview-timestamp'] || '';
    const nonce = req.headers['x-veyview-nonce'] || '';
    const signature = req.headers['x-veyview-signature'] || '';

    let exchangeReq: SyncExchangeRequest;
    try {
      exchangeReq = JSON.parse(req.body) as SyncExchangeRequest;
    } catch {
      return { status: 400, body: JSON.stringify({ error: 'Invalid JSON sync payload' }) };
    }

    const senderDeviceId = deviceIdHeader || exchangeReq.senderDeviceId;
    const peer = senderDeviceId
      ? await getPairedDeviceCredential(senderDeviceId, this.executor)
      : null;

    if (!peer || !peer.shared_secret) {
      return {
        status: 401,
        body: JSON.stringify({ error: 'Unknown or unpaired sync device' }),
      };
    }

    const validAuth = verifyAuthenticatedRequest(
      peer.shared_secret,
      'POST',
      '/sync/exchange',
      req.body,
      { timestamp, nonce, signature }
    );
    if (!validAuth) {
      return {
        status: 401,
        body: JSON.stringify({ error: 'Invalid sync request signature' }),
      };
    }

    this.setStatus('syncing', { activePeerId: peer.device_id, error: null });

    try {
      const localDevice = await this.getLocalDeviceInfo();
      const appliedStats = await applyDelta(exchangeReq.delta, this.executor);
      const outgoingDelta = await exportDeltaSince(
        exchangeReq.sinceForReceiver,
        this.executor
      );

      const peerIp =
        req.remoteIp && isRoutableLanIpv4(req.remoteIp)
          ? req.remoteIp
          : exchangeReq.senderIp ?? peer.last_ip;

      await upsertSyncDevice(
        {
          device_id: peer.device_id,
          device_name: exchangeReq.senderDeviceName || peer.device_name,
          last_ip: peerIp ?? null,
          last_port: exchangeReq.senderPort ?? peer.last_port ?? null,
          last_synced_at: outgoingDelta.generatedAt,
          peer_cursor: exchangeReq.delta.generatedAt,
        },
        this.executor
      );
      await updateLastSyncedAt(
        peer.device_id,
        outgoingDelta.generatedAt,
        this.executor,
        exchangeReq.delta.generatedAt
      );

      const responseBody: SyncExchangeResponse = {
        version: 1,
        accepted: true,
        responderDeviceId: localDevice.deviceId,
        responderDeviceName: localDevice.deviceName,
        appliedStats,
        delta: outgoingDelta,
      };

      this.setStatus('idle', {
        activePeerId: null,
        lastSyncedAt: outgoingDelta.generatedAt,
        lastStats: appliedStats,
        error: null,
      });

      return {
        status: 200,
        body: JSON.stringify(responseBody),
      };
    } catch (err) {
      this.setStatus('error', {
        activePeerId: null,
        error: toSyncError('INCOMING_SYNC_FAILED', err),
      });
      return {
        status: 500,
        body: JSON.stringify({
          error: err instanceof Error ? err.message : 'Failed to process sync exchange',
        }),
      };
    }
  }

  private async collectExternalSubtitlesForFile(
    executor: SqliteExecutor,
    localFileId: string | undefined,
    videoPath: string, recipient: string
  ): Promise<{ streamPort: number; subtitles: RemoteSubtitleInfo[] }> {
    const candidatePaths: Array<{ path: string; custom: boolean }> = [];
    const seen = new Set<string>();

    if (localFileId) {
      try {
        const rows = await executor.select<Array<{ path: string }>>(
          'SELECT path FROM local_file_subtitles WHERE local_file_id = ? ORDER BY added_at ASC',
          [localFileId]
        );
        for (const r of rows) {
          if (r.path && !seen.has(r.path)) {
            seen.add(r.path);
            candidatePaths.push({ path: r.path, custom: true });
          }
        }
      } catch {
        // Ignore if table unavailable or query fails
      }
    }

    if (isTauriRuntime() && videoPath && !videoPath.startsWith('content://') && !/^https?:\/\//i.test(videoPath)) {
      try {
        const { invoke } = await import('@tauri-apps/api/core');
        const sidecars = await invoke<string[]>('list_subtitle_files', { videoPath });
        for (const p of sidecars) {
          if (p && !seen.has(p)) {
            seen.add(p);
            candidatePaths.push({ path: p, custom: false });
          }
        }
      } catch {
        // Ignore unreadable parent directories
      }
    }

    let streamPort = 0;
    const subtitles: RemoteSubtitleInfo[] = [];

    for (let i = 0; i < candidatePaths.length; i++) {
      const item = candidatePaths[i];
      let streamToken = `mock_sub_token_${localFileId || 'push'}_${i}`;
      if (isTauriRuntime()) {
        try {
          const { invoke } = await import('@tauri-apps/api/core');
          const grant = await invoke<{ port: number; token: string }>('register_stream_token', {
            filePath: item.path, ttlSecs:900, recipient,
          });
          streamPort = grant.port;
          streamToken = grant.token;
        } catch {
          continue;
        }
      } else {
        streamPort = 18492;
      }

      const filename = item.path.split(/[\\/]/).pop() || `subtitle_${i + 1}.srt`;
      const extension = filename.split('.').pop()?.toLowerCase() || 'srt';
      subtitles.push({
        filename,
        extension,
        label: item.custom ? `${filename} (Connected)` : `${filename} (Sidecar)`,
        streamToken,
        custom: item.custom,
      });
    }

    return { streamPort, subtitles };
  }
}

export const syncEngine = new SyncEngine();
