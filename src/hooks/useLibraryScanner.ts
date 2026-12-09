import { useRef, useState } from 'react';
import { MediaType } from '../types/media';
import { AmbiguousFileMatch, localScannerService, ScanResult, ScanTarget } from '../services/LocalScannerService';
import { localFileAccess } from '../services/LocalFileAccess';

export function useLibraryScanner() {
  const [scanningType, setScanningType] = useState<MediaType | null>(null);
  const [scanProgressCount, setScanProgressCount] = useState<number>(0);
  const [scanResult, setScanResult] = useState<{ type: MediaType; result: ScanResult } | null>(null);
  const [scanError, setScanError] = useState<string | null>(null);
  const [isReviewing, setIsReviewing] = useState(false);
  const running = useRef(false);

  const run = async (mediaType: MediaType, scan: () => Promise<ScanResult | null>) => {
    if (running.current) return;
    running.current = true;
    setScanningType(mediaType);
    setScanProgressCount(0);
    setScanError(null);

    try {
      const result = await scan();
      if (!result) return;
      setScanResult({ type: mediaType, result });
      window.dispatchEvent(new CustomEvent('library-scanned'));
    } catch (err: unknown) {
      console.error('Directory scan error:', err);
      setScanError(err instanceof Error ? err.message : String(err));
    } finally {
      running.current = false;
      setScanningType(null);
    }
  };

  const scanFolder = (folderPath: string, mediaType: MediaType) => run(mediaType, async () => {
    if (!folderPath.trim() && !localScannerService.getWebSelectedFiles(mediaType)?.length) {
      throw new Error('Choose a folder or files before scanning.');
    }
    return localScannerService.scanFolder(folderPath, mediaType, undefined, setScanProgressCount);
  });

  const pickAndScan = (mode: 'files' | 'folder', mediaType: MediaType, target?: ScanTarget) => run(mediaType, async () => {
    if (mode === 'folder') {
      const folder = await localFileAccess.pickFolder();
      return folder
        ? localScannerService.scanFolder(folder.uri, mediaType, undefined, setScanProgressCount, { ...folder, target })
        : null;
    }
    const paths = await localFileAccess.pickFiles(mediaType, true);
    return paths.length ? localScannerService.scanPaths(paths, mediaType, setScanProgressCount) : null;
  });

  const scanWebFiles = (files: File[], mediaType: MediaType, target?: ScanTarget) => run(mediaType, () =>
    localScannerService.scanWebFiles(files, mediaType, setScanProgressCount, undefined, target));

  const reviewMatch = async (match: AmbiguousFileMatch, candidateId?: string) => {
    if (running.current) return;
    running.current = true;
    setIsReviewing(true);
    setScanError(null);
    try {
      const resolved = await localScannerService.resolveAmbiguousMatch(match, candidateId);
      setScanResult(previous => {
        if (!previous) return previous;
        const old = previous.result;
        return { ...previous, result: {
          ...old,
          relinkedCount: old.relinkedCount + resolved.relinkedCount,
          alreadyLinkedCount: old.alreadyLinkedCount + resolved.alreadyLinkedCount,
          autoMatchedCount: old.autoMatchedCount + resolved.autoMatchedCount,
          newMediaCount: old.newMediaCount + resolved.newMediaCount,
          unmatchedCount: old.unmatchedCount + resolved.unmatchedCount,
          failedCount: old.failedCount + resolved.failedCount,
          discoveredFiles: [...old.discoveredFiles, ...resolved.discoveredFiles],
          ambiguousMatches: old.ambiguousMatches.filter(item => item.file.path !== match.file.path)
            .map(item => ({ ...item, candidates: item.candidates.filter(candidate => candidate.file.id !== candidateId) })),
        } };
      });
      window.dispatchEvent(new CustomEvent('library-scanned'));
    } catch (error) {
      setScanError(error instanceof Error ? error.message : String(error));
    } finally {
      setIsReviewing(false);
      running.current = false;
    }
  };

  return {
    scanningType,
    scanProgressCount,
    scanResult,
    scanError,
    scanFolder,
    pickAndScan,
    scanWebFiles,
    reviewMatch,
    isReviewing,
  };
}
