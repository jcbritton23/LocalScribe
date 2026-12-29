import { useCallback, useRef } from 'react';

type OverlayHandler = (e: React.MouseEvent<HTMLDivElement>) => void;

export function animatedClose(overlay: HTMLElement, onClose: () => void) {
  overlay.classList.add('closing');
  setTimeout(onClose, 200);
}

export function animatedCloseFromElement(el: HTMLElement | null, onClose: () => void) {
  const overlay = el?.closest('.modal-overlay, .r-modal-overlay') as HTMLElement | null;
  if (overlay) {
    animatedClose(overlay, onClose);
    return;
  }
  onClose();
}

export function useOverlayClickGuard(onClose: () => void): {
  onMouseDown: OverlayHandler;
  onClick: OverlayHandler;
} {
  const mouseDownOnOverlay = useRef(false);

  const onMouseDown = useCallback<OverlayHandler>((e) => {
    mouseDownOnOverlay.current = e.target === e.currentTarget;
  }, []);

  const onClick = useCallback<OverlayHandler>((e) => {
    if (e.target !== e.currentTarget) return;
    if (!mouseDownOnOverlay.current) return;
    animatedClose(e.currentTarget as HTMLElement, onClose);
  }, [onClose]);

  return { onMouseDown, onClick };
}
