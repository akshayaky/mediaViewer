import {
  consumePendingSearchQuery,
  loadExtensionConfig,
  saveExtensionConfig,
} from '../services/storage';
import { VeyviewClient, VeyviewConnectionError } from '../services/veyviewClient';
import {
  DetectedCandidateHint,
  DetectedPageMedia,
  MediaType,
  SearchResultItem,
  SearchTypeFilter,
} from '../types/media';

interface PopupState {
  connectionState: 'checking' | 'connected' | 'unauthorized' | 'offline';
  typeFilter: SearchTypeFilter;
  detected: DetectedPageMedia | null;
  resolvedMatches: SearchResultItem[];
  searchResults: SearchResultItem[];
  isLoadingResults: boolean;
  busyKeys: Set<string>;
}

const state: PopupState = {
  connectionState: 'checking',
  typeFilter: 'all',
  detected: null,
  resolvedMatches: [],
  searchResults: [],
  isLoadingResults: false,
  busyKeys: new Set(),
};

const client = new VeyviewClient();

const el = {
  statusBadge: document.getElementById('statusBadge') as HTMLButtonElement,
  statusText: document.getElementById('statusText') as HTMLSpanElement,
  settingsToggleBtn: document.getElementById('settingsToggleBtn') as HTMLButtonElement,
  settingsPanel: document.getElementById('settingsPanel') as HTMLElement,
  closeSettingsBtn: document.getElementById('closeSettingsBtn') as HTMLButtonElement,
  tokenInput: document.getElementById('tokenInput') as HTMLInputElement,
  portInput: document.getElementById('portInput') as HTMLInputElement,
  saveConnectionBtn: document.getElementById('saveConnectionBtn') as HTMLButtonElement,
  connectionBanner: document.getElementById('connectionBanner') as HTMLElement,
  feedbackBanner: document.getElementById('feedbackBanner') as HTMLElement,
  searchForm: document.getElementById('searchForm') as HTMLFormElement,
  searchInput: document.getElementById('searchInput') as HTMLInputElement,
  typeFilterRow: document.getElementById('typeFilterRow') as HTMLElement,
  detectedSection: document.getElementById('detectedSection') as HTMLElement,
  detectedSourcePill: document.getElementById('detectedSourcePill') as HTMLElement,
  detectedContainer: document.getElementById('detectedContainer') as HTMLElement,
  hintsSection: document.getElementById('hintsSection') as HTMLElement,
  hintsList: document.getElementById('hintsList') as HTMLElement,
  resultsSection: document.getElementById('resultsSection') as HTMLElement,
  resultsHeading: document.getElementById('resultsHeading') as HTMLElement,
  resultsCount: document.getElementById('resultsCount') as HTMLElement,
  resultsList: document.getElementById('resultsList') as HTMLElement,
  emptyState: document.getElementById('emptyState') as HTMLElement,
};

function clearChildren(node: HTMLElement): void {
  while (node.firstChild) {
    node.removeChild(node.firstChild);
  }
}

function getTypeLabel(type?: MediaType): string {
  if (type === 'Film') return 'Movie';
  if (type === 'TV Series') return 'TV Show';
  if (type === 'VideoGame') return 'Game';
  return 'Media';
}

function getTypeBadgeClass(type?: MediaType): string {
  if (type === 'Film') return 'type-badge type-film';
  if (type === 'TV Series') return 'type-badge type-tv';
  return 'type-badge type-game';
}

function showFeedback(message: string, kind: 'success' | 'error' | 'info' = 'info'): void {
  clearChildren(el.feedbackBanner);
  el.feedbackBanner.className = `feedback feedback-${kind}`;
  const span = document.createElement('span');
  span.textContent = message;
  el.feedbackBanner.appendChild(span);

  const closeBtn = document.createElement('button');
  closeBtn.type = 'button';
  closeBtn.className = 'text-btn';
  closeBtn.textContent = 'Dismiss';
  closeBtn.onclick = () => el.feedbackBanner.classList.add('hidden');
  el.feedbackBanner.appendChild(closeBtn);
}

function setConnectionState(next: PopupState['connectionState']): void {
  state.connectionState = next;
  el.statusBadge.className = `status-badge status-${next}`;

  if (next === 'connected') {
    el.statusText.textContent = 'Connected';
    el.connectionBanner.classList.add('hidden');
    return;
  }

  if (next === 'checking') {
    el.statusText.textContent = 'Checking...';
    el.connectionBanner.classList.add('hidden');
    return;
  }

  clearChildren(el.connectionBanner);
  el.connectionBanner.classList.remove('hidden');

  if (next === 'unauthorized') {
    el.statusText.textContent = 'Pair Token';
    el.connectionBanner.className = 'banner banner-auth';

    const title = document.createElement('div');
    title.className = 'banner-title';
    title.textContent = 'Authentication Token Required';

    const body = document.createElement('div');
    body.className = 'banner-body';
    body.textContent =
      'Veyview is running! Copy your Extension Auth Token from Veyview Settings → Integrations and enter it below.';

    const actions = document.createElement('div');
    actions.className = 'banner-actions';
    const openSettingsBtn = document.createElement('button');
    openSettingsBtn.type = 'button';
    openSettingsBtn.className = 'btn btn-primary btn-sm';
    openSettingsBtn.textContent = 'Enter Token';
    openSettingsBtn.onclick = () => {
      el.settingsPanel.classList.remove('hidden');
      el.tokenInput.focus();
    };
    actions.appendChild(openSettingsBtn);

    el.connectionBanner.append(title, body, actions);
    return;
  }

  el.statusText.textContent = 'Offline';
  el.connectionBanner.className = 'banner';

  const title = document.createElement('div');
  title.className = 'banner-title';
  title.textContent = 'Veyview Desktop App Not Running';

  const body = document.createElement('div');
  body.className = 'banner-body';
  body.textContent =
    'Start Veyview on your computer to search metadata and save titles directly to your library.';

  const actions = document.createElement('div');
  actions.className = 'banner-actions';
  const retryBtn = document.createElement('button');
  retryBtn.type = 'button';
  retryBtn.className = 'btn btn-primary btn-sm';
  retryBtn.textContent = 'Retry Connection';
  retryBtn.onclick = () => void initializeConnectionAndDetection();

  const cfgBtn = document.createElement('button');
  cfgBtn.type = 'button';
  cfgBtn.className = 'btn btn-secondary btn-sm';
  cfgBtn.textContent = 'Port Settings';
  cfgBtn.onclick = () => el.settingsPanel.classList.remove('hidden');

  actions.append(retryBtn, cfgBtn);
  el.connectionBanner.append(title, body, actions);
}

function handleApiError(err: unknown): void {
  if (err instanceof VeyviewConnectionError) {
    if (err.kind === 'offline') {
      setConnectionState('offline');
      showFeedback('Lost connection to Veyview desktop app.', 'error');
      return;
    }
    if (err.kind === 'unauthorized') {
      setConnectionState('unauthorized');
      showFeedback(err.message, 'info');
      return;
    }
  }
  const msg = err instanceof Error ? err.message : 'Request failed';
  showFeedback(msg, 'error');
}

function createPosterElement(posterUrl: string | undefined, title: string): HTMLElement {
  const box = document.createElement('div');
  box.className = 'poster-box';
  if (posterUrl) {
    const img = document.createElement('img');
    img.src = posterUrl;
    img.alt = title;
    img.onerror = () => {
      box.textContent = title.slice(0, 1).toUpperCase() || '?';
    };
    box.appendChild(img);
  } else {
    box.textContent = title.slice(0, 1).toUpperCase() || '?';
  }
  return box;
}

function renderMediaCard(
  item: SearchResultItem,
  options: {
    featured?: boolean;
    extraHints?: { imdbId?: string; steamAppId?: string };
    onUpdated: () => void;
  }
): HTMLElement {
  const card = document.createElement('article');
  card.className = options.featured ? 'media-card featured' : 'media-card';

  card.appendChild(createPosterElement(item.poster, item.title));

  const body = document.createElement('div');
  body.className = 'card-body';

  const top = document.createElement('div');
  const titleEl = document.createElement('div');
  titleEl.className = 'card-title';
  titleEl.textContent = item.title;
  titleEl.title = item.title;

  const metaEl = document.createElement('div');
  metaEl.className = 'card-meta';

  const typeBadge = document.createElement('span');
  typeBadge.className = getTypeBadgeClass(item.type);
  typeBadge.textContent = getTypeLabel(item.type);
  metaEl.appendChild(typeBadge);

  if (item.release_year) {
    const yearEl = document.createElement('span');
    yearEl.textContent = String(item.release_year);
    metaEl.appendChild(yearEl);
  }

  const providerTag = document.createElement('span');
  providerTag.className = 'provider-tag';
  providerTag.textContent = item.provider;
  metaEl.appendChild(providerTag);

  if (item.alreadyInLibrary) {
    const statusPill = document.createElement('span');
    statusPill.className = 'already-pill';
    statusPill.textContent = item.inWishlist ? 'In Wishlist' : 'Already Added';
    metaEl.appendChild(statusPill);
  }

  top.append(titleEl, metaEl);
  body.appendChild(top);

  if (item.description) {
    const desc = document.createElement('p');
    desc.className = 'card-desc';
    desc.textContent = item.description;
    body.appendChild(desc);
  }

  const actions = document.createElement('div');
  actions.className = 'card-actions';
  const busyKey = `${item.provider}:${item.external_id}`;
  const isBusy = state.busyKeys.has(busyKey);

  if (item.alreadyInLibrary && item.existingMediaId) {
    const openBtn = document.createElement('button');
    openBtn.type = 'button';
    openBtn.className = 'btn btn-secondary btn-sm';
    openBtn.textContent = 'Open in Veyview';
    openBtn.disabled = isBusy;
    openBtn.onclick = async () => {
      state.busyKeys.add(busyKey);
      options.onUpdated();
      try {
        await client.openInVeyview(item.existingMediaId!);
        showFeedback(`Opened "${item.title}" in Veyview.`, 'success');
      } catch (err) {
        handleApiError(err);
      } finally {
        state.busyKeys.delete(busyKey);
        options.onUpdated();
      }
    };
    actions.appendChild(openBtn);
  } else {
    const addLibBtn = document.createElement('button');
    addLibBtn.type = 'button';
    addLibBtn.className = 'btn btn-primary btn-sm';
    addLibBtn.textContent = isBusy ? 'Adding...' : 'Add to Library';
    addLibBtn.disabled = isBusy || state.connectionState !== 'connected';
    addLibBtn.onclick = () => void submitAdd(item, 'library', options.extraHints, options.onUpdated);

    const addWishBtn = document.createElement('button');
    addWishBtn.type = 'button';
    addWishBtn.className = 'btn btn-secondary btn-sm';
    addWishBtn.textContent = 'Add to Wishlist';
    addWishBtn.disabled = isBusy || state.connectionState !== 'connected';
    addWishBtn.onclick = () => void submitAdd(item, 'wishlist', options.extraHints, options.onUpdated);

    actions.append(addLibBtn, addWishBtn);
  }

  body.appendChild(actions);
  card.appendChild(body);
  return card;
}

function updateItemStatusAcrossState(
  provider: string,
  externalId: string,
  mediaId: string,
  inWishlist: boolean,
  status: string
): void {
  const applyUpdate = (list: SearchResultItem[]) => {
    for (const entry of list) {
      if (entry.provider === provider && entry.external_id === externalId) {
        entry.alreadyInLibrary = true;
        entry.inWishlist = inWishlist;
        entry.existingMediaId = mediaId;
        entry.existingStatus = status;
      }
    }
  };
  applyUpdate(state.resolvedMatches);
  applyUpdate(state.searchResults);
}

async function submitAdd(
  item: SearchResultItem,
  mode: 'library' | 'wishlist',
  extraHints: { imdbId?: string; steamAppId?: string } | undefined,
  onUpdated: () => void
): Promise<void> {
  const busyKey = `${item.provider}:${item.external_id}`;
  state.busyKeys.add(busyKey);
  onUpdated();

  try {
    const payload = {
      provider: item.provider,
      externalId: item.external_id,
      title: item.title,
      type: item.type,
      releaseYear: item.release_year,
      poster: item.poster,
      backdrop: item.backdrop,
      description: item.description,
      imdbId: extraHints?.imdbId,
      steamAppId: item.type === 'VideoGame' ? extraHints?.steamAppId : undefined,
    };

    const res =
      mode === 'wishlist'
        ? await client.addToWishlist(payload)
        : await client.addToLibrary(payload);

    await saveExtensionConfig({ lastAction: mode });

    updateItemStatusAcrossState(
      item.provider,
      item.external_id,
      res.media.id,
      res.inWishlist,
      res.state.current_status
    );

    if (res.alreadyExists) {
      showFeedback(`"${res.media.title}" is already in your Veyview library.`, 'info');
    } else if (mode === 'wishlist') {
      showFeedback(`Added "${res.media.title}" to your Veyview wishlist.`, 'success');
    } else {
      showFeedback(`Added "${res.media.title}" to your Veyview library.`, 'success');
    }
  } catch (err) {
    handleApiError(err);
  } finally {
    state.busyKeys.delete(busyKey);
    onUpdated();
  }
}

function renderUnresolvedDetectedPreview(detected: DetectedPageMedia): HTMLElement {
  const card = document.createElement('article');
  card.className = 'media-card featured';
  const title = detected.title || detected.searchQuery || 'Detected Page';
  card.appendChild(createPosterElement(detected.poster, title));

  const body = document.createElement('div');
  body.className = 'card-body';

  const top = document.createElement('div');
  const titleEl = document.createElement('div');
  titleEl.className = 'card-title';
  titleEl.textContent = title;

  const metaEl = document.createElement('div');
  metaEl.className = 'card-meta';
  if (detected.type) {
    const typeBadge = document.createElement('span');
    typeBadge.className = getTypeBadgeClass(detected.type);
    typeBadge.textContent = getTypeLabel(detected.type);
    metaEl.appendChild(typeBadge);
  }
  if (detected.releaseYear) {
    const yearEl = document.createElement('span');
    yearEl.textContent = String(detected.releaseYear);
    metaEl.appendChild(yearEl);
  }
  if (detected.externalId) {
    const idTag = document.createElement('span');
    idTag.className = 'provider-tag';
    idTag.textContent = detected.externalId;
    metaEl.appendChild(idTag);
  }
  top.append(titleEl, metaEl);
  body.appendChild(top);

  const actions = document.createElement('div');
  actions.className = 'card-actions';
  const searchBtn = document.createElement('button');
  searchBtn.type = 'button';
  searchBtn.className = 'btn btn-primary btn-sm';
  searchBtn.textContent = 'Search in Veyview';
  searchBtn.disabled = state.connectionState !== 'connected';
  searchBtn.onclick = () => {
    if (title) {
      el.searchInput.value = title;
      void runManualSearch(title, detected.type || state.typeFilter);
    }
  };
  actions.appendChild(searchBtn);

  body.appendChild(actions);
  card.appendChild(body);
  return card;
}

function renderPopupContent(): void {
  const detected = state.detected;
  const extraHints = {
    imdbId: detected?.imdbId,
    steamAppId: detected?.steamAppId,
  };

  // 1. Detected section
  clearChildren(el.detectedContainer);
  if (detected && (detected.isSingleItem || state.resolvedMatches.length > 0)) {
    el.detectedSection.classList.remove('hidden');
    el.detectedSourcePill.textContent = detected.sourceSite.toUpperCase();

    if (state.resolvedMatches.length > 0) {
      el.detectedContainer.appendChild(
        renderMediaCard(state.resolvedMatches[0], {
          featured: true,
          extraHints,
          onUpdated: renderPopupContent,
        })
      );
    } else {
      el.detectedContainer.appendChild(renderUnresolvedDetectedPreview(detected));
    }
  } else {
    el.detectedSection.classList.add('hidden');
  }

  // 2. Google / Page candidate hints
  clearChildren(el.hintsList);
  const hints = detected?.candidates || [];
  if (hints.length > 0) {
    el.hintsSection.classList.remove('hidden');
    for (const hint of hints) {
      const chip = document.createElement('button');
      chip.type = 'button';
      chip.className = 'hint-chip';
      chip.textContent = hint.releaseYear ? `${hint.title} (${hint.releaseYear})` : hint.title;
      chip.onclick = () => {
        void resolveHintCandidate(hint);
      };
      el.hintsList.appendChild(chip);
    }
  } else {
    el.hintsSection.classList.add('hidden');
  }

  // 3. Search results or additional resolved matches
  clearChildren(el.resultsList);
  const additionalResolved = state.resolvedMatches.length > 1 ? state.resolvedMatches.slice(1) : [];
  const itemsToShow = state.searchResults.length > 0 ? state.searchResults : additionalResolved;

  if (state.isLoadingResults) {
    el.resultsSection.classList.remove('hidden');
    el.resultsHeading.textContent = 'Searching...';
    el.resultsCount.textContent = '';
    const loading = document.createElement('div');
    loading.className = 'empty-state';
    loading.textContent = 'Querying Veyview metadata providers...';
    el.resultsList.appendChild(loading);
    el.emptyState.classList.add('hidden');
    return;
  }

  if (itemsToShow.length > 0) {
    el.resultsSection.classList.remove('hidden');
    el.resultsHeading.textContent =
      state.searchResults.length > 0 ? 'Search Results' : 'Other Possible Matches';
    el.resultsCount.textContent = `${itemsToShow.length} match${itemsToShow.length === 1 ? '' : 'es'}`;

    for (const item of itemsToShow) {
      el.resultsList.appendChild(
        renderMediaCard(item, {
          extraHints,
          onUpdated: renderPopupContent,
        })
      );
    }
    el.emptyState.classList.add('hidden');
    return;
  }

  el.resultsSection.classList.add('hidden');

  if (!detected?.isSingleItem && hints.length === 0) {
    el.emptyState.classList.remove('hidden');
    el.emptyState.textContent =
      state.connectionState === 'connected'
        ? 'No media detected on this tab. Search above by title to add movies, TV shows, or games to Veyview.'
        : 'Connect to the Veyview desktop app to search and add media.';
  } else {
    el.emptyState.classList.add('hidden');
  }
}

async function resolveHintCandidate(hint: DetectedCandidateHint): Promise<void> {
  if (state.connectionState !== 'connected') return;
  el.searchInput.value = hint.title;
  state.isLoadingResults = true;
  renderPopupContent();

  try {
    const resolved = await client.resolvePageMedia(hint);
    state.searchResults = resolved.results;
    if (resolved.results.length === 0) {
      const searched = await client.searchMedia(hint.title, hint.type || state.typeFilter);
      state.searchResults = searched.results;
    }
  } catch (err) {
    handleApiError(err);
  } finally {
    state.isLoadingResults = false;
    renderPopupContent();
  }
}

async function runManualSearch(query: string, type: SearchTypeFilter = state.typeFilter): Promise<void> {
  const trimmed = query.trim();
  if (!trimmed || state.connectionState !== 'connected') return;

  state.isLoadingResults = true;
  renderPopupContent();

  try {
    const res = await client.searchMedia(trimmed, type);
    state.searchResults = res.results;

    if (res.results.length === 0) {
      const missing: string[] = [];
      if ((type === 'all' || type === 'Film' || type === 'TV Series') && !res.providers.tmdb) {
        missing.push('TMDB');
      }
      if ((type === 'all' || type === 'VideoGame') && !res.providers.igdb && !res.providers.rawg) {
        missing.push('IGDB/RAWG');
      }
      if (missing.length > 0) {
        showFeedback(`No results. Configure ${missing.join(' & ')} keys in Veyview Settings.`, 'info');
      } else {
        showFeedback(`No matches found for "${trimmed}".`, 'info');
      }
    }
  } catch (err) {
    handleApiError(err);
  } finally {
    state.isLoadingResults = false;
    renderPopupContent();
  }
}

async function detectActiveTabMedia(): Promise<DetectedPageMedia | null> {
  try {
    const [activeTab] = await chrome.tabs.query({ active: true, currentWindow: true });
    if (!activeTab?.id || !activeTab.url || !/^https?:/i.test(activeTab.url)) {
      return null;
    }
    try {
      const response = await chrome.tabs.sendMessage<{ ok?: boolean; detected?: DetectedPageMedia }>(
        activeTab.id,
        { type: 'DETECT_MEDIA' }
      );
      return response?.ok && response.detected ? response.detected : null;
    } catch {
      // Content script may not be pre-injected on uncommon Google TLDs; inject on demand via activeTab.
      await chrome.scripting.executeScript({
        target: { tabId: activeTab.id },
        files: ['content/detector.js'],
      });
      const retry = await chrome.tabs.sendMessage<{ ok?: boolean; detected?: DetectedPageMedia }>(
        activeTab.id,
        { type: 'DETECT_MEDIA' }
      );
      return retry?.ok && retry.detected ? retry.detected : null;
    }
  } catch {
    return null;
  }
}

async function initializeConnectionAndDetection(): Promise<void> {
  setConnectionState('checking');
  const config = await loadExtensionConfig();
  el.portInput.value = String(config.port);
  el.tokenInput.value = config.token;
  client.configure(config.port, config.token);

  try {
    await client.getStatus();
    setConnectionState('connected');
  } catch (err) {
    if (err instanceof VeyviewConnectionError && err.kind === 'unauthorized') {
      setConnectionState('unauthorized');
    } else {
      setConnectionState('offline');
    }
  }

  const pendingSearch = await consumePendingSearchQuery();
  const detected = await detectActiveTabMedia();
  state.detected = detected;
  state.resolvedMatches = [];

  if (pendingSearch) {
    el.searchInput.value = pendingSearch;
    renderPopupContent();
    if (state.connectionState === 'connected') {
      await runManualSearch(pendingSearch, state.typeFilter);
    }
    return;
  }

  if (state.connectionState === 'connected' && detected) {
    if (detected.isSingleItem || detected.imdbId || detected.tmdbId || detected.igdbSlug || detected.steamAppId) {
      state.isLoadingResults = true;
      renderPopupContent();
      try {
        const resolved = await client.resolvePageMedia(detected);
        state.resolvedMatches = resolved.results;
      } catch (err) {
        handleApiError(err);
      } finally {
        state.isLoadingResults = false;
      }
    } else if (detected.isSearchPage && detected.searchQuery) {
      el.searchInput.value = detected.searchQuery;
      await runManualSearch(detected.searchQuery, state.typeFilter);
      return;
    } else if (detected.searchQuery) {
      el.searchInput.value = detected.searchQuery;
    }
  } else if (detected?.searchQuery) {
    el.searchInput.value = detected.searchQuery;
  }

  renderPopupContent();
}

el.settingsToggleBtn.addEventListener('click', () => {
  el.settingsPanel.classList.toggle('hidden');
});

el.closeSettingsBtn.addEventListener('click', () => {
  el.settingsPanel.classList.add('hidden');
});

el.statusBadge.addEventListener('click', () => {
  if (state.connectionState === 'unauthorized') {
    el.settingsPanel.classList.remove('hidden');
    el.tokenInput.focus();
  } else {
    void initializeConnectionAndDetection();
  }
});

el.saveConnectionBtn.addEventListener('click', async () => {
  const portNum = Number.parseInt(el.portInput.value, 10);
  const token = el.tokenInput.value.trim();
  await saveExtensionConfig({
    port: Number.isFinite(portNum) && portNum >= 1024 && portNum <= 65535 ? portNum : 47891,
    token,
  });
  el.settingsPanel.classList.add('hidden');
  await initializeConnectionAndDetection();
});

el.searchForm.addEventListener('submit', event => {
  event.preventDefault();
  void runManualSearch(el.searchInput.value, state.typeFilter);
});

el.typeFilterRow.addEventListener('click', event => {
  const target = (event.target as HTMLElement).closest<HTMLButtonElement>('.pill');
  if (!target) return;
  const nextType = (target.dataset.type || 'all') as SearchTypeFilter;
  state.typeFilter = nextType;
  Array.from(el.typeFilterRow.querySelectorAll('.pill')).forEach(btn => {
    btn.classList.toggle('active', btn === target);
  });
  if (el.searchInput.value.trim() && state.connectionState === 'connected') {
    void runManualSearch(el.searchInput.value, nextType);
  }
});

void initializeConnectionAndDetection();
