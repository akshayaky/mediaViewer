import React, { useCallback, useEffect, useRef, useState } from 'react';

interface UseBottomSheetDragOptions {
  isOpen: boolean;
  onDismiss: () => void;
  scrollBodyRef?: React.RefObject<HTMLElement | null>;
  distanceThreshold?: number;
  velocityThreshold?: number;
}

/**
 * Provides touch drag-down and fast swipe-down-to-dismiss behavior for mobile bottom sheets.
 */
export function useBottomSheetDrag({
  isOpen,
  onDismiss,
  scrollBodyRef,
  distanceThreshold = 90,
  velocityThreshold = 0.35,
}: UseBottomSheetDragOptions) {
  const [dragOffsetY, setDragOffsetY] = useState(0);
  const [isDraggingSheet, setIsDraggingSheet] = useState(false);

  const touchStartYRef = useRef<number | null>(null);
  const lastTouchYRef = useRef<number>(0);
  const lastTouchTimeRef = useRef<number>(0);
  const velocityYRef = useRef<number>(0);

  useEffect(() => {
    if (!isOpen) return;
    setDragOffsetY(0);
    setIsDraggingSheet(false);
    touchStartYRef.current = null;
    velocityYRef.current = 0;
  }, [isOpen]);

  const handleTouchStart = useCallback(
    (e: React.TouchEvent<HTMLElement>) => {
      if (e.touches.length !== 1) return;
      const scrollEl = scrollBodyRef?.current;
      if (scrollEl && scrollEl.contains(e.target as Node) && scrollEl.scrollTop > 2) {
        touchStartYRef.current = null;
        return;
      }
      const y = e.touches[0].clientY;
      touchStartYRef.current = y;
      lastTouchYRef.current = y;
      lastTouchTimeRef.current = performance.now();
      velocityYRef.current = 0;
      setIsDraggingSheet(true);
    },
    [scrollBodyRef]
  );

  const handleTouchMove = useCallback((e: React.TouchEvent<HTMLElement>) => {
    if (touchStartYRef.current === null || e.touches.length !== 1) return;
    const y = e.touches[0].clientY;
    const now = performance.now();
    const dt = Math.max(1, now - lastTouchTimeRef.current);
    const instantVelocity = (y - lastTouchYRef.current) / dt;
    velocityYRef.current = velocityYRef.current * 0.3 + instantVelocity * 0.7;
    lastTouchYRef.current = y;
    lastTouchTimeRef.current = now;

    const deltaY = y - touchStartYRef.current;
    if (deltaY > 0) {
      setDragOffsetY(deltaY);
    } else {
      setDragOffsetY(0);
    }
  }, []);

  const handleTouchEnd = useCallback(() => {
    if (touchStartYRef.current === null) return;
    const finalOffset = dragOffsetY;
    const timeSinceMove = performance.now() - lastTouchTimeRef.current;
    const finalVelocity = timeSinceMove < 80 ? velocityYRef.current : 0;

    touchStartYRef.current = null;
    setIsDraggingSheet(false);
    setDragOffsetY(0);

    const shouldDismiss =
      finalOffset > distanceThreshold ||
      (finalOffset > 28 && finalVelocity > velocityThreshold);

    if (shouldDismiss) {
      onDismiss();
    }
  }, [distanceThreshold, dragOffsetY, onDismiss, velocityThreshold]);

  return {
    dragOffsetY,
    isDraggingSheet,
    sheetTouchProps: {
      onTouchStart: handleTouchStart,
      onTouchMove: handleTouchMove,
      onTouchEnd: handleTouchEnd,
      onTouchCancel: handleTouchEnd,
    },
  };
}
