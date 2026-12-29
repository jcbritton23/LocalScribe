import { useEffect } from 'react';

export function lockBodyScroll() {
  try {
    document.body.classList.add('modal-open');
  } catch {}
}

export function unlockBodyScroll() {
  try {
    document.body.classList.remove('modal-open');
  } catch {}
}

export function useBodyScrollLock(isOpen: boolean) {
  useEffect(() => {
    if (isOpen) {
      lockBodyScroll();
      return () => unlockBodyScroll();
    }
    // ensure unlock on close
    unlockBodyScroll();
  }, [isOpen]);
}

