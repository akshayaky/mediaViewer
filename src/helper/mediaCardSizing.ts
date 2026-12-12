import type { MediaCardOrientation } from '../types/media';

export function getMediaCardWidth(orientation: MediaCardOrientation, isTvMode = false): string {
  if (isTvMode) {
    return orientation === 'landscape'
      ? 'clamp(280px, 24vw, 420px)'
      : 'clamp(180px, 14vw, 260px)';
  }
  const minimum = orientation === 'landscape' ? '220px' : '150px';
  const viewportRatio = orientation === 'landscape' ? '18vw' : '15vw';
  const maximum = getMediaCardMaxWidth(orientation);
  return `min(calc(50% - 0.625rem), clamp(${minimum}, ${viewportRatio}, ${maximum}))`;
}

export function getMediaCardMaxWidth(orientation: MediaCardOrientation, isTvMode = false): string {
  if (isTvMode) {
    return orientation === 'landscape' ? '420px' : '260px';
  }
  return orientation === 'landscape' ? '400px' : '280px';
}

export function getPortraitGridColumnCount(
  containerWidth: number,
  gap: number,
  viewportWidth: number,
  isTvMode = false
): number {
  const minimum = isTvMode ? 180 : 150;
  const maximum = isTvMode ? 260 : 280;
  const preferred = Math.min(maximum, Math.max(minimum, viewportWidth * (isTvMode ? 0.14 : 0.15)));
  if (containerWidth <= 0) return isTvMode ? 5 : 2;

  const columnsForMaximum = Math.max(2, Math.ceil((containerWidth + gap) / (maximum + gap)));
  const columnsForMinimum = Math.max(2, Math.floor((containerWidth + gap) / (minimum + gap)));
  return Math.min(
    columnsForMinimum,
    Math.max(columnsForMaximum, Math.round((containerWidth + gap) / (preferred + gap)))
  );
}

export function getLandscapeGridColumnCount(
  containerWidth: number,
  gap: number,
  viewportWidth: number,
  isTvMode = false
): number {
  if (containerWidth <= 0) return isTvMode ? 3 : 2;
  const minimum = isTvMode ? 280 : 220;
  const maximum = isTvMode ? 420 : 400;
  const preferred = Math.min(maximum, Math.max(minimum, viewportWidth * (isTvMode ? 0.24 : 0.18)));
  const cardBasis = isTvMode ? preferred : Math.min(containerWidth * 0.5 - 10, preferred);
  return Math.max(1, Math.floor((containerWidth + gap) / (cardBasis + gap)));
}
