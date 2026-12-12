import { LocalFile } from '../types/media';
import { dbService } from './DatabaseService';

export interface ActiveGameSession {
  id: string;
  mediaId: string;
  mediaTitle: string;
  localFileId?: string | null;
  executablePath?: string | null;
  processName?: string | null;
  launchSource: string;
  startedAt: string;
  lastHeartbeat: string;
  totalDurationSeconds: number;
  foregroundDurationSeconds: number;
  isForeground: boolean;
  deviceId: string;
}

export type ActiveSessionsListener = (sessions: ActiveGameSession[]) => void;

const isTauriDesktop = (): boolean =>
  typeof window !== 'undefined' &&
  ('__TAURI_INTERNALS__' in window || '__TAURI__' in window) &&
  !(typeof navigator !== 'undefined' && /Android/i.test(navigator.userAgent));

export function formatPlaytimeSeconds(totalSeconds: number): string {
  if (!Number.isFinite(totalSeconds) || totalSeconds <= 0) return '0m';
  if (totalSeconds < 60) return `${Math.max(1, Math.round(totalSeconds))}s`;
  const totalMinutes = Math.floor(totalSeconds / 60);
  const hours = Math.floor(totalMinutes / 60);
  const mins = totalMinutes % 60;
  if (hours === 0) return `${mins}m`;
  if (hours >= 1000) return `${hours.toLocaleString()}h`;
  return mins > 0 ? `${hours}h ${mins}m` : `${hours}h`;
}

export function formatLiveSessionClock(totalSeconds: number): string {
  const safe = Math.max(0, Math.floor(totalSeconds));
  const hrs = Math.floor(safe / 3600);
  const mins = Math.floor((safe % 3600) / 60);
  const secs = safe % 60;
  const pad = (n: number) => String(n).padStart(2, '0');
  return hrs > 0 ? `${hrs}:${pad(mins)}:${pad(secs)}` : `${mins}:${pad(secs)}`;
}

class GameTrackingService {
  private initialized = false;
  private activeSessions: ActiveGameSession[] = [];
  private listeners = new Set<ActiveSessionsListener>();
  private unlistenFns: Array<() => void> = [];
  private registryTimer: ReturnType<typeof setTimeout> | null = null;

  public async init(): Promise<void> {
    if (this.initialized || !isTauriDesktop()) return;
    this.initialized = true;

    try {
      const [{ invoke }, { listen }, dbPath] = await Promise.all([
        import('@tauri-apps/api/core'),
        import('@tauri-apps/api/event'),
        dbService.getDatabaseFilePath(),
      ]);

      await invoke('game_tracker_init', { dbPath });
      const current = await invoke<ActiveGameSession[]>('game_tracker_get_active_sessions');
      this.setActiveSessions(current || []);

      const unStarted = await listen<ActiveGameSession>('game-session-started', event => {
        const next = this.activeSessions.filter(s => s.mediaId !== event.payload.mediaId);
        next.push(event.payload);
        this.setActiveSessions(next);
        this.emitSessionsChanged();
      });

      const unUpdated = await listen<ActiveGameSession[]>('game-session-updated', event => {
        this.setActiveSessions(event.payload || []);
      });

      const unEnded = await listen<{ id: string }>('game-session-ended', event => {
        // A retry may finish after this game has already been relaunched.
        const next = this.activeSessions.filter(s => s.id !== event.payload.id);
        this.setActiveSessions(next);
        this.emitSessionsChanged();
      });

      const onRegistryChanged = () => {
        if (this.registryTimer) clearTimeout(this.registryTimer);
        this.registryTimer = setTimeout(() => {
          void invoke('game_tracker_refresh_registry').catch(err =>
            console.warn('Failed to refresh game tracker registry:', err)
          );
        }, 150);
      };
      window.addEventListener('veyview:game-registry-changed', onRegistryChanged);
      window.addEventListener('library-scanned', onRegistryChanged);

      this.unlistenFns.push(
        unStarted,
        unUpdated,
        unEnded,
        () => window.removeEventListener('veyview:game-registry-changed', onRegistryChanged),
        () => window.removeEventListener('library-scanned', onRegistryChanged)
      );
    } catch (err) {
      this.initialized = false;
      console.warn('Failed to initialize game tracker:', err);
    }
  }

  public stop(): void {
    if (this.registryTimer) {
      clearTimeout(this.registryTimer);
      this.registryTimer = null;
    }
    for (const unlisten of this.unlistenFns) {
      try {
        unlisten();
      } catch {
        // ignore
      }
    }
    this.unlistenFns = [];
    this.initialized = false;
  }

  private setActiveSessions(next: ActiveGameSession[]): void {
    this.activeSessions = next;
    const snapshot = this.getActiveSessions();
    for (const listener of this.listeners) {
      listener(snapshot);
    }
  }

  private emitSessionsChanged(): void {
    if (typeof window !== 'undefined') {
      window.dispatchEvent(new CustomEvent('veyview:game-sessions-updated'));
    }
  }

  public getActiveSessions(): ActiveGameSession[] {
    return [...this.activeSessions];
  }

  public getActiveSessionForMedia(mediaId: string): ActiveGameSession | undefined {
    return this.activeSessions.find(s => s.mediaId === mediaId);
  }

  public subscribe(listener: ActiveSessionsListener): () => void {
    this.listeners.add(listener);
    listener(this.getActiveSessions());
    return () => {
      this.listeners.delete(listener);
    };
  }

  public async launchLibraryGame(file: LocalFile): Promise<{ success: boolean; message: string }> {
    const launchTarget = file.launch_info || file.path;
    if (!isTauriDesktop() || !file.media_id) {
      return { success: false, message: 'Fallback to OS opener' };
    }

    const { invoke } = await import('@tauri-apps/api/core');
    await invoke('game_tracker_launch_game', {
      mediaId: file.media_id,
      localFileId: file.id,
      launchTarget,
    });
    return {
      success: true,
      message: `Launched ${file.filename} and started playtime tracking.`,
    };
  }

  public async setExternalDetectionEnabled(enabled: boolean): Promise<void> {
    await dbService.saveSetting('external_game_detection_enabled', enabled);
    if (isTauriDesktop()) {
      const { invoke } = await import('@tauri-apps/api/core');
      await invoke('game_tracker_set_external_detection', { enabled });
    }
  }

  public async refreshRegistry(): Promise<void> {
    if (!isTauriDesktop()) return;
    const { invoke } = await import('@tauri-apps/api/core');
    await invoke('game_tracker_refresh_registry');
  }

  public async quitApplication(): Promise<void> {
    if (!isTauriDesktop()) return;
    const { invoke } = await import('@tauri-apps/api/core');
    await invoke('quit_app');
  }
}

export const gameTrackingService = new GameTrackingService();
