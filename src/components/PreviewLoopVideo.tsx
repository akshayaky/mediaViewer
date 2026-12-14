import React, { useEffect, useRef, useState } from 'react';
import { invoke, isTauri } from '@tauri-apps/api/core';

export function getPreviewLoopBounds(duration: number, startTime: number): { loopStart: number; loopEnd: number } {
  const safeDuration = Number.isFinite(duration) && duration > 0 ? duration : Infinity;
  const loopStart = safeDuration < 3
    ? 0
    : Math.min(Math.max(0, startTime), Math.max(0, safeDuration - 0.5));
  const loopEnd = Math.min(safeDuration, loopStart + 3);
  return { loopStart, loopEnd };
}

interface PreviewLoopVideoProps {
  filePath: string;
  startTime: number;
  className?: string;
  style?: React.CSSProperties;
  activeClassName?: string;
  inactiveClassName?: string;
}

/**
 * Streams a muted 3-second looping video preview starting at `startTime`.
 */
export const PreviewLoopVideo: React.FC<PreviewLoopVideoProps> = ({
  filePath,
  startTime,
  className = '',
  style,
  activeClassName = 'opacity-100',
  inactiveClassName = 'opacity-0 pointer-events-none',
}) => {
  const [videoUrl, setVideoUrl] = useState<string | null>(null);
  const [isPlaying, setIsPlaying] = useState(false);
  const videoRef = useRef<HTMLVideoElement | null>(null);

  useEffect(() => {
    setIsPlaying(false);
    setVideoUrl(null);
    if (!filePath || !isTauri()) return;

    let isCancelled = false;
    void invoke<string>('get_video_stream_url', { filePath })
      .then(url => {
        if (!isCancelled) {
          setVideoUrl(url);
        }
      })
      .catch(() => {
        if (!isCancelled) {
          setVideoUrl(null);
        }
      });

    return () => {
      isCancelled = true;
      const video = videoRef.current;
      if (video) {
        video.pause();
        video.removeAttribute('src');
        video.load();
      }
    };
  }, [filePath, startTime]);

  if (!videoUrl) return null;

  return (
    <video
      ref={videoRef}
      key={`${videoUrl}:${startTime}`}
      src={videoUrl}
      muted
      playsInline
      preload="auto"
      onLoadedMetadata={e => {
        const video = e.currentTarget;
        const { loopStart } = getPreviewLoopBounds(video.duration, startTime);
        if (Math.abs(video.currentTime - loopStart) > 0.15) {
          video.currentTime = loopStart;
        } else {
          void video.play().catch(() => {});
        }
      }}
      onSeeked={e => {
        const video = e.currentTarget;
        if (video.paused) {
          void video.play().catch(() => {});
        }
      }}
      onPlaying={() => {
        setIsPlaying(true);
      }}
      onTimeUpdate={e => {
        const video = e.currentTarget;
        const { loopStart, loopEnd } = getPreviewLoopBounds(video.duration, startTime);
        if (video.currentTime >= loopEnd) {
          video.currentTime = loopStart;
          if (video.paused) {
            void video.play().catch(() => {});
          }
        }
      }}
      onEnded={e => {
        const video = e.currentTarget;
        const { loopStart } = getPreviewLoopBounds(video.duration, startTime);
        video.currentTime = loopStart;
        void video.play().catch(() => {});
      }}
      style={style}
      className={`${className} ${isPlaying ? activeClassName : inactiveClassName}`}
    />
  );
};
