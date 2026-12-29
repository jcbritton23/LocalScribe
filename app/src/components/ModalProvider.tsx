import React, { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';

type ModalRender = (props: { close: () => void }) => React.ReactNode;

interface QueueItem {
  id: string;
  render: ModalRender;
}

interface ModalContextValue {
  open: (render: ModalRender) => { close: () => void; id: string };
  closeAll: () => void;
  hasOpenModal: boolean;
  // Docked (non-blocking) single persistent window (used for Dictation)
  openDocked: (render: ModalRender) => { close: () => void };
  closeDocked: () => void;
}

const ModalContext = createContext<ModalContextValue | null>(null);

export const useModal = (): ModalContextValue => {
  const ctx = useContext(ModalContext);
  if (!ctx) throw new Error('useModal must be used within ModalProvider');
  return ctx;
};

export const ModalProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const [queue, setQueue] = useState<QueueItem[]>([]);
  const idCounter = useRef(0);
  const [docked, setDocked] = useState<QueueItem | null>(null);

  const hasOpenModal = queue.length > 0;

  // Body scroll lock when any modal is open
  useEffect(() => {
    if (hasOpenModal) {
      document.body.classList.add('has-modal-open');
    } else {
      document.body.classList.remove('has-modal-open');
    }
    return () => {
      document.body.classList.remove('has-modal-open');
    };
  }, [hasOpenModal]);

  const open = useCallback((render: ModalRender) => {
    const id = `modal-${++idCounter.current}`;
    setQueue(prev => [...prev, { id, render }]);
    const close = () => {
      setQueue(prev => {
        // Remove the head if it matches, otherwise remove by id anywhere
        if (prev.length && prev[0].id === id) {
          return prev.slice(1);
        }
        return prev.filter(item => item.id !== id);
      });
    };
    return { close, id };
  }, []);

  const closeAll = useCallback(() => setQueue([]), []);

  const openDocked = React.useCallback((render: ModalRender) => {
    const id = `docked-${++idCounter.current}`;
    setDocked({ id, render });
    const close = () => setDocked(null);
    return { close };
  }, []);

  const closeDocked = React.useCallback(() => setDocked(null), []);

  const value = useMemo(() => ({ open, closeAll, hasOpenModal, openDocked, closeDocked }), [open, closeAll, hasOpenModal, openDocked, closeDocked]);

  return (
    <ModalContext.Provider value={value}>
      {children}
      {/* Host renders only the first modal in the queue to avoid stacking */}
      {queue.length > 0 ? queue[0].render({ close: () => {
        setQueue(prev => prev.slice(1));
      } }) : null}
      {/* Docked host for persistent, non-blocking window (e.g., Dictation) */}
      <div className="dock-host" aria-live="polite">
        {docked ? docked.render({ close: () => setDocked(null) }) : null}
      </div>
    </ModalContext.Provider>
  );
};
