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
  unpairDevice as removePairedDevice,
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

export class SyncEngine {
  private readonly transport: LanTransportAdapter;
  private readonly executor?: SqliteExecutor;
  private readonly preferredPort: number;
  private readonly requestTimeoutMs?: number;
  private readonly listeners = new Set<SyncStateListener>();
  private readonly remotePlayListeners = new Set<(req: RemotePlayRequest) => void>();
  private cachedPeerAvailableMediaIds = new Set<string>();
  private autoSyncTimer: ReturnType<typeof setInterval> | null = null;
  private autoSyncCleanup: (() => void) | null = null;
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

  public async getPairedDevices(): Promise<SyncDeviceRecord[]> {
    return listPairedDevices(this.executor);
  }

  public async unpairDevice(deviceId: string): Promise<void> {
    await removePairedDevice(deviceId, this.executor);
  }

  public async refreshCandidateIps(): Promise<string[]> {
    const ips = await this.transport.getCandidateIps();
    this.setState({ hostingIps: ips });
    return ips;
  }

  public async startHosting(port: number = this.preferredPort): Promise<{ port: number; ips: string[] }> {
    await this.getLocalDeviceInfo();
    const { port: boundPort, ips } = await this.transport.startServer(
      req => this.handleIncomingRequest(req),
      port
    );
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
  public async syncWithDevice(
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
    const port = peer.last_port ?? this.preferredPort;

    if (candidateIps.length === 0) {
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

      const { ip, response } = await tryRequestAcrossCandidateIps(
        this.transport,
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
    for (const device of devices) {
      try {
        results[device.device_id] = await this.syncWithDevice(device.device_id);
      } catch (err) {
        results[device.device_id] = toSyncError(
          err instanceof LanUnreachableError ? 'PEER_OFFLINE' : 'SYNC_FAILED',
          err
        );
      }
    }
    return results;
  }

  public async queryPeerMediaFiles(
    deviceId: string,
    mediaId: string,
    overrideIps?: string[]
  ): Promise<RemotePeerAvailability> {
    const peer = await getPairedDeviceCredential(deviceId, this.executor);
    if (!peer || !peer.shared_secret) {
      throw new Error(`Device ${deviceId} is not paired or missing shared secret.`);
    }

    const candidateIps = normalizeCandidateIps([
      ...(overrideIps ?? []),
      ...(peer.last_ip ? [peer.last_ip] : []),
    ]);
    const port = peer.last_port ?? this.preferredPort;

    if (candidateIps.length === 0) {
      return {
        device: peer,
        online: false,
        files: [],
        error: 'No known LAN IP address',
      };
    }

    try {
      const localDevice = await this.getLocalDeviceInfo();
      const bodyPayload: MediaFilesQueryRequest = {
        version: 1,
        senderDeviceId: localDevice.deviceId,
        mediaId,
      };
      const rawBody = JSON.stringify(bodyPayload);
      const auth = signAuthenticatedRequest(peer.shared_secret, 'POST', '/sync/media-files', rawBody);

      const { ip, response } = await tryRequestAcrossCandidateIps(
        this.transport,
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

  public async queryAllPeersMediaFiles(mediaId: string): Promise<RemotePeerAvailability[]> {
    const devices = await this.getPairedDevices();
    if (devices.length === 0) return [];
    return Promise.all(devices.map(d => this.queryPeerMediaFiles(d.device_id, mediaId)));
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
    await Promise.all(
      devices.map(async peer => {
        if (!peer.shared_secret) return;
        const candidateIps = normalizeCandidateIps(peer.last_ip ? [peer.last_ip] : []);
        if (candidateIps.length === 0) return;
        const port = peer.last_port ?? this.preferredPort;
        try {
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
          const { response } = await tryRequestAcrossCandidateIps(
            this.transport,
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
      })
    );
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
    const port = peer.last_port ?? this.preferredPort;

    if (candidateIps.length === 0) {
      throw new Error(`No known LAN IP address for ${peer.device_name}.`);
    }

    const localDevice = await this.getLocalDeviceInfo();
    let resolvedStreamUrl = payload.streamUrl;
    let resolvedSubtitles = payload.subtitles;
    if (!resolvedStreamUrl && payload.localFilePath) {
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
          filePath: payload.localFilePath,
        });
        resolvedStreamUrl = `http://${senderIp}:${grant.port}/stream?token=${encodeURIComponent(grant.token)}`;
      } else {
        resolvedStreamUrl = `http://${senderIp}:18492/stream?token=push_${encodeURIComponent(payload.fileId || payload.mediaId)}`;
      }
      if (!resolvedSubtitles) {
        const collected = await this.collectExternalSubtitlesForFile(executor, payload.fileId, payload.localFilePath);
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
      streamUrl: resolvedStreamUrl,
      subtitles: resolvedSubtitles,
    };
    const rawBody = JSON.stringify(requestPayload);
    const auth = signAuthenticatedRequest(peer.shared_secret, 'POST', '/sync/remote-play', rawBody);

    const { response } = await tryRequestAcrossCandidateIps(
      this.transport,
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
      const devices = await this.getPairedDevices().catch(() => []);
      if (devices.length === 0) return;

      this.lastAutoSyncAttemptMs = now;
      for (const device of devices) {
        const candidateIps = normalizeCandidateIps(device.last_ip ? [device.last_ip] : []);
        if (candidateIps.length === 0) continue;

        const port = device.last_port ?? this.preferredPort;
        const isReachable = await tryRequestAcrossCandidateIps(
          this.transport,
          candidateIps,
          port,
          { method: 'GET', path: '/sync/ping', headers: {}, body: '' },
          Math.min(this.requestTimeoutMs ?? 1200, 1200)
        ).then(() => true, () => false);

        if (!isReachable) continue;

        await this.syncWithDevice(device.device_id).catch(() => {
          // Offline/unreachable peers are reflected in state without crashing.
        });
      }
    };

    void triggerBackgroundSync();

    this.autoSyncTimer = setInterval(() => {
      void triggerBackgroundSync();
    }, intervalMs);

    if (typeof window !== 'undefined') {
      const onResume = () => {
        if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return;
        void triggerBackgroundSync();
      };
      window.addEventListener('focus', onResume);
      window.addEventListener('online', onResume);
      if (typeof document !== 'undefined') {
        document.addEventListener('visibilitychange', onResume);
      }
      this.autoSyncCleanup = () => {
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

  private async handleIncomingRequest(req: LanHttpRequest): Promise<LanHttpResponse> {
    if (req.method === 'GET' && req.path === '/sync/ping') {
      const localDevice = await this.getLocalDeviceInfo();
      return {
        status: 200,
        body: JSON.stringify({
          ok: true,
          deviceId: localDevice.deviceId,
          deviceName: localDevice.deviceName,
        }),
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
      body: JSON.stringify({ error: `Unknown sync route: ${req.method} ${req.path}` }),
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
       WHERE media_id = ? AND file_exists = 1`,
      [payload.mediaId]
    );

    let streamPort = 0;
    const files: RemoteMediaFileInfo[] = [];

    for (const row of rows) {
      let token = `mock_token_${row.id}`;
      if (isTauriRuntime()) {
        const { invoke } = await import('@tauri-apps/api/core');
        const grant = await invoke<{ port: number; token: string }>('register_stream_token', {
          filePath: row.path,
        });
        streamPort = grant.port;
        token = grant.token;
      } else {
        streamPort = 18492;
      }

      const collectedSubs = await this.collectExternalSubtitlesForFile(executor, row.id, row.path);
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

    const { payload } = authResult;
    const executor = this.executor ?? (await dbService.getSqliteExecutor());
    const localDevice = await this.getLocalDeviceInfo();

    let matchingFiles: Array<{ id: string }> = [];
    if (payload.fileId) {
      matchingFiles = await executor.select<Array<{ id: string }>>(
        'SELECT id FROM local_file WHERE id = ? AND media_id = ? AND file_exists = 1 LIMIT 1',
        [payload.fileId, payload.mediaId]
      );
    }
    if (matchingFiles.length === 0 && payload.season !== undefined && payload.episode !== undefined) {
      matchingFiles = await executor.select<Array<{ id: string }>>(
        'SELECT id FROM local_file WHERE media_id = ? AND season = ? AND episode = ? AND file_exists = 1 LIMIT 1',
        [payload.mediaId, payload.season, payload.episode]
      );
    }
    if (matchingFiles.length === 0) {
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
        reason: 'Media file is not available on this device.',
      };
      return {
        status: 404,
        body: JSON.stringify(resp),
      };
    }

    let resolvedStreamUrl = payload.streamUrl;
    let resolvedSubtitles = payload.subtitles;
    if (req.remoteIp) {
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
            streamUrl: rewriteHost(sub.streamUrl),
          }));
        }
      }
    }

    const resolvedPayload: RemotePlayRequest = matchingFiles.length > 0
      ? {
          ...payload,
          fileId: matchingFiles[0].id,
          streamUrl: undefined,
        }
      : {
          ...payload,
          fileId: undefined,
          streamUrl: resolvedStreamUrl,
          subtitles: resolvedSubtitles,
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
      version: 1,
      accepted: true,
      responderDeviceId: localDevice.deviceId,
      responderDeviceName: localDevice.deviceName,
    };

    return {
      status: 200,
      body: JSON.stringify(resp),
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
    videoPath: string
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
            filePath: item.path,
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
