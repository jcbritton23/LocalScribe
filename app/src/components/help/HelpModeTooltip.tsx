import React, { useEffect, useMemo, useRef, useState } from 'react';
import { observer } from 'mobx-react-lite';
import { createPortal } from 'react-dom';
import { helpModeStore } from '../../stores/helpModeStore';
import { findHelpAnchor, resolveHelpText } from './helpTextResolver';
import './HelpModeTooltip.css';

type TooltipPosition = {
  top: number;
  left: number;
};

const OFFSET_Y = 10;

function computeBasePosition(target: HTMLElement): TooltipPosition {
  const rect = target.getBoundingClientRect();
  return {
    top: Math.max(8, rect.top - OFFSET_Y),
    left: Math.max(8, rect.left + rect.width / 2)
  };
}

export const HelpModeTooltip: React.FC = observer(() => {
  const [text, setText] = useState('');
  const [visible, setVisible] = useState(false);
  const [position, setPosition] = useState<TooltipPosition>({ top: 0, left: 0 });
  const [target, setTarget] = useState<HTMLElement | null>(null);
  const targetRef = useRef<HTMLElement | null>(null);
  const pendingAnchorRef = useRef<HTMLElement | null>(null);
  const tooltipRef = useRef<HTMLDivElement | null>(null);
  const hoverTimerRef = useRef<number | null>(null);

  const enabled = helpModeStore.enabled;
  const shouldRender = enabled && visible && Boolean(text);

  const clearHoverTimer = () => {
    if (hoverTimerRef.current != null) {
      window.clearTimeout(hoverTimerRef.current);
      hoverTimerRef.current = null;
    }
  };

  const hideTooltip = () => {
    clearHoverTimer();
    setVisible(false);
    setTarget((prev) => {
      if (prev) prev.classList.remove('help-mode-target');
      targetRef.current = null;
      pendingAnchorRef.current = null;
      return null;
    });
  };

  useEffect(() => {
    targetRef.current = target;
  }, [target]);

  useEffect(() => {
    if (!enabled) {
      hideTooltip();
      return;
    }

    const handlePointerOver = (event: PointerEvent) => {
      const anchor = findHelpAnchor(event.target);
      if (!anchor) {
        hideTooltip();
        return;
      }

      const helpText = resolveHelpText(anchor);
      if (!helpText) {
        hideTooltip();
        return;
      }

      if (anchor === targetRef.current || anchor === pendingAnchorRef.current) {
        return;
      }

      if (targetRef.current && targetRef.current !== anchor) {
        targetRef.current.classList.remove('help-mode-target');
        targetRef.current = null;
        setVisible(false);
      }

      clearHoverTimer();
      pendingAnchorRef.current = anchor;
      hoverTimerRef.current = window.setTimeout(() => {
        setTarget((prev) => {
          if (prev && prev !== anchor) prev.classList.remove('help-mode-target');
          anchor.classList.add('help-mode-target');
          return anchor;
        });
        setText(helpText);
        setPosition(computeBasePosition(anchor));
        setVisible(true);
        pendingAnchorRef.current = anchor;
      }, helpModeStore.hoverDelayMs);
    };

    const handlePointerOut = (event: PointerEvent) => {
      const fromAnchor = findHelpAnchor(event.target);
      const toAnchor = findHelpAnchor(event.relatedTarget);
      if (fromAnchor && toAnchor && fromAnchor === toAnchor) return;
      hideTooltip();
    };

    const handlePointerDown = () => hideTooltip();
    const handleScroll = () => hideTooltip();
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') helpModeStore.setEnabled(false);
    };

    document.addEventListener('pointerover', handlePointerOver, true);
    document.addEventListener('pointerout', handlePointerOut, true);
    document.addEventListener('pointerdown', handlePointerDown, true);
    document.addEventListener('scroll', handleScroll, true);
    window.addEventListener('resize', handleScroll);
    document.addEventListener('keydown', handleKeyDown);

    return () => {
      document.removeEventListener('pointerover', handlePointerOver, true);
      document.removeEventListener('pointerout', handlePointerOut, true);
      document.removeEventListener('pointerdown', handlePointerDown, true);
      document.removeEventListener('scroll', handleScroll, true);
      window.removeEventListener('resize', handleScroll);
      document.removeEventListener('keydown', handleKeyDown);
      clearHoverTimer();
      if (targetRef.current) targetRef.current.classList.remove('help-mode-target');
    };
  }, [enabled]);

  useEffect(() => {
    if (!shouldRender || !target || !tooltipRef.current) return;

    const tooltipRect = tooltipRef.current.getBoundingClientRect();
    const targetRect = target.getBoundingClientRect();

    let top = targetRect.top - tooltipRect.height - OFFSET_Y;
    if (top < 8) top = targetRect.bottom + OFFSET_Y;

    let left = targetRect.left + targetRect.width / 2 - tooltipRect.width / 2;
    if (left < 8) left = 8;
    if (left + tooltipRect.width > window.innerWidth - 8) {
      left = Math.max(8, window.innerWidth - tooltipRect.width - 8);
    }

    setPosition({ top, left });
  }, [shouldRender, target, text]);

  const tooltip = useMemo(() => {
    if (!shouldRender) return null;
    return (
      <div
        ref={tooltipRef}
        className="help-mode-tooltip"
        style={{ top: position.top, left: position.left }}
        role="tooltip"
      >
        {text}
      </div>
    );
  }, [shouldRender, position.top, position.left, text]);

  if (!tooltip) return null;
  return createPortal(tooltip, document.body);
});

export default HelpModeTooltip;
