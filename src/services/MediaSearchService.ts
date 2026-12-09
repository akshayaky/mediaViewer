import { Media, MediaType } from '../types/media';
import { MetadataSearchOptions, MetadataSearchResult } from '../providers/interfaces';
import { igdbProvider } from '../providers/IGDBProvider';
import { tmdbProvider } from '../providers/TMDBProvider';
import { dbService } from './DatabaseService';
import { parseMediaTextFilter, toLanguageCode } from './MediaTextFilter';

export async function searchMediaMetadata(
  query: string,
  type: MediaType,
  options: MetadataSearchOptions = {}
): Promise<MetadataSearchResult[]> {
  if (type === 'VideoGame') {
    return igdbProvider.searchMedia(query, type, options);
  }

  return tmdbProvider.searchMedia(query, type, options);
}

export function getMetadataSearchOptions(
  searchText: string,
  options: MetadataSearchOptions = {}
): MetadataSearchOptions {
  const filters = parseMediaTextFilter(searchText).filters;
  const castFilter = filters.find(filter => filter.kind === 'cast');
  const languageFilter = filters.find(filter => filter.kind === 'language');
  const yearFilter = filters.find(filter => filter.kind === 'year');

  return {
    ...options,
    releaseYear: options.releaseYear ?? (yearFilter && yearFilter.kind === 'year' && yearFilter.operator === 'equal' ? yearFilter.minimum : undefined),
    cast: castFilter?.kind === 'cast' ? castFilter.cast : undefined,
    originalLanguage: languageFilter?.kind === 'language'
      ? (toLanguageCode(languageFilter.language) || languageFilter.language)
      : options.originalLanguage
  };
}

export function getMetadataSearchKey(query: string, options: MetadataSearchOptions): string {
  return JSON.stringify([
    query.trim(),
    options.releaseYear ?? null,
    options.language?.toLowerCase() ?? null,
    options.originalLanguage?.toLowerCase() ?? null,
    options.cast?.toLocaleLowerCase() ?? null
  ]);
}

const pendingMetadataImports = new Map<string, Promise<Media>>();

export function addMetadataResultToLibrary(candidate: MetadataSearchResult): Promise<Media> {
  const key = `${candidate.provider}:${candidate.external_id}`;
  const pending = pendingMetadataImports.get(key);
  if (pending) return pending;
  const operation = importMetadataResult(candidate).finally(() => pendingMetadataImports.delete(key));
  pendingMetadataImports.set(key, operation);
  return operation;
}

async function importMetadataResult(candidate: MetadataSearchResult): Promise<Media> {
  const existing = await dbService.getMediaByExternalId(candidate.provider, candidate.external_id);
  if (existing) return existing;

  const provider = candidate.type === 'VideoGame' ? igdbProvider : tmdbProvider;
  const details = await provider.getMediaDetails(candidate.external_id);
  const now = new Date().toISOString();
  const mediaId = `media_${Date.now()}_${Math.random().toString(36).substring(2, 6)}`;
  const media: Media = {
    id: mediaId,
    type: candidate.type,
    title: details.title || candidate.title,
    original_title: details.original_title || candidate.original_title,
    release_year: details.release_year || candidate.release_year,
    description: details.description || candidate.description,
    genres: details.genres || [],
    keywords: details.keywords,
    runtime: details.runtime,
    poster: details.poster || candidate.poster,
    backdrop: details.backdrop || candidate.backdrop,
    logo: details.logo,
    publisher: details.publisher,
    publisher_logo: details.publisher_logo,
    developer: details.developer,
    developer_logo: details.developer_logo,
    cast: details.cast,
    seasons: details.seasons,
    language: details.language || candidate.language || undefined,
    metadata_source: details.metadata_source || candidate.provider,
    metadata_refreshed_at: now,
    created_at: now,
    updated_at: now,
    external_ids: [{
      id: `ext_${Date.now()}`,
      media_id: mediaId,
      provider: candidate.provider,
      external_id: candidate.external_id
    }]
  };

  await dbService.saveMedia(media);
  await dbService.saveHistory({
    id: `hist_${Date.now()}`,
    media_id: mediaId,
    status: 'Planned',
    source: 'Manual',
    created_at: now,
    updated_at: now
  });
  if (typeof window !== 'undefined') window.dispatchEvent(new CustomEvent('library-scanned'));
  return media;
}
