/**
 * Hook to manage unsaved work warning modal
 */

import { useState, useEffect, useCallback } from 'react';
import { unsavedWorkService, type UnsavedWorkInfo } from '../services/unsavedWorkService';

interface UseUnsavedWorkWarningReturn {
  isWarningOpen: boolean;
  workInfo: UnsavedWorkInfo | null;
  showWarning: (info: UnsavedWorkInfo) => Promise<boolean>;
  handleContinue: () => void;
  handleCancel: () => void;
}

export function useUnsavedWorkWarning(): UseUnsavedWorkWarningReturn {
  const [isWarningOpen, setIsWarningOpen] = useState(false);
  const [workInfo, setWorkInfo] = useState<UnsavedWorkInfo | null>(null);
  const [resolvePromise, setResolvePromise] = useState<((value: boolean) => void) | null>(null);

  const showWarning = useCallback((info: UnsavedWorkInfo): Promise<boolean> => {
    return new Promise<boolean>((resolve) => {
      setWorkInfo(info);
      setIsWarningOpen(true);
      setResolvePromise(() => resolve);
    });
  }, []);

  const handleContinue = useCallback(() => {
    setIsWarningOpen(false);
    setWorkInfo(null);
    if (resolvePromise) {
      resolvePromise(true);
      setResolvePromise(null);
    }
  }, [resolvePromise]);

  const handleCancel = useCallback(() => {
    setIsWarningOpen(false);
    setWorkInfo(null);
    if (resolvePromise) {
      resolvePromise(false);
      setResolvePromise(null);
    }
  }, [resolvePromise]);

  // Register this hook with the service
  useEffect(() => {
    unsavedWorkService.setWarningCallback(showWarning);
    
    return () => {
      unsavedWorkService.setWarningCallback(() => Promise.resolve(true));
    };
  }, [showWarning]);

  return {
    isWarningOpen,
    workInfo,
    showWarning,
    handleContinue,
    handleCancel
  };
}
