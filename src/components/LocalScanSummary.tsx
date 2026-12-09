import { useState } from 'react';
import { AmbiguousFileMatch, ScanResult } from '../services/LocalScannerService';

interface LocalScanSummaryProps {
  result: ScanResult;
  busy?: boolean;
  tone?: 'light' | 'dark';
  onReview: (match: AmbiguousFileMatch, candidateId?: string) => void;
}

export function LocalScanSummary({ result, busy, onReview, tone = 'dark' }: LocalScanSummaryProps) {
  const [selected, setSelected] = useState<Record<string, string>>({});
  const counts = [
    ['New media', result.newMediaCount],
    ['Relinked', result.relinkedCount],
    ['Already linked', result.alreadyLinkedCount],
    ['Unidentified', result.unmatchedCount],
    ['Needs review', result.ambiguousMatches.length],
  ] as const;

  return (
    <section aria-label="Scan results" className={`space-y-3 rounded-xl border p-3 text-sm ${
      tone === 'light' ? 'border-black/15 bg-black/5 text-gray-900' : 'border-white/10 bg-white/5 text-gray-200'
    }`}>
      <div role="status">
        <h3 className="font-semibold">Scan results</h3>
        <dl className="mt-2 flex flex-wrap gap-x-4 gap-y-1 text-xs">
          {counts.map(([label, count]) => (
            <div key={label} className="flex items-center gap-1.5">
              <dt>{label}</dt>
              <dd className="font-bold">{count}</dd>
            </div>
          ))}
        </dl>
        {(result.autoMatchedCount > 0 || result.missingMarkedCount > 0 || result.failedCount > 0) && (
          <p className="mt-2 text-xs">
            {[
              result.autoMatchedCount > 0 && `${result.autoMatchedCount} new file links`,
              result.missingMarkedCount > 0 && `${result.missingMarkedCount} marked missing`,
              result.failedCount > 0 && `${result.failedCount} could not be processed`,
            ].filter(Boolean).join(' · ')}
          </p>
        )}
      </div>
      {result.ambiguousMatches.map(match => {
        const choice = match.candidates.find(candidate => candidate.file.id === selected[match.file.path]);
        return (
          <div key={match.file.path} className="space-y-2 rounded-lg border border-amber-500/30 p-2.5">
            <p className={`break-all font-semibold ${tone === 'light' ? 'text-amber-950' : 'text-amber-200'}`}
              title={match.file.path}>{match.file.filename}</p>
            <p className="break-all text-xs">{match.file.path}</p>
            {match.candidates.length > 0 && (
              <select
                aria-label={`Missing association for ${match.file.filename}`}
                className={`w-full rounded-lg border p-2 text-xs ${
                  tone === 'light' ? 'border-black/15 bg-white text-gray-900' : 'border-white/15 bg-[#191a20] text-white'
                }`}
                value={choice?.file.id ?? ''}
                onChange={event => setSelected(current => ({ ...current, [match.file.path]: event.target.value }))}
              >
                <option value="">Choose a missing file to replace</option>
                {match.candidates.map(({ file, title }) => (
                  <option key={file.id} value={file.id}>{title} · {file.path}</option>
                ))}
              </select>
            )}
            <div className="flex flex-wrap gap-2 text-xs font-semibold">
              {match.candidates.length > 0 && (
                <button type="button" disabled={busy || !choice} onClick={() => onReview(match, choice?.file.id)}
                  className="rounded-lg bg-[#E27D12] px-3 py-2 text-black disabled:opacity-45">
                  Relink file
                </button>
              )}
              <button type="button" disabled={busy} onClick={() => onReview(match)}
                className={`rounded-lg border px-3 py-2 disabled:opacity-45 ${
                  tone === 'light' ? 'border-black/15 hover:bg-black/10' : 'border-white/15 hover:bg-white/10'
                }`}>
                Add separately
              </button>
            </div>
          </div>
        );
      })}
    </section>
  );
}
