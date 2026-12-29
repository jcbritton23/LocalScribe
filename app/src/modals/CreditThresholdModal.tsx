import React from 'react';
import { Icon } from '../components/Icon';
import { FREE_PRODUCT_MODE } from '../licensing/productMode';
import { useBodyScrollLock } from '../utils/bodyScroll';
import { useOverlayClickGuard, animatedCloseFromElement } from '../utils/overlayGuards';
import './ConfirmModal.css'; // Reusing styles

interface CreditThresholdModalProps {
    isOpen: boolean;
    onClose: () => void;
    remaining: number;
}

export const CreditThresholdModal: React.FC<CreditThresholdModalProps> = ({
    isOpen,
    onClose,
    remaining
}) => {
    useBodyScrollLock(isOpen);
    const overlayHandlers = useOverlayClickGuard(onClose);

    if (!isOpen || FREE_PRODUCT_MODE) return null;

    const message = remaining === 25
        ? "You have 25 create-new-draft generations left in your free trial."
        : "You're getting close. Only 10 create-new-draft generations remain in your free trial.";

    return (
        <div className="r-modal-overlay" onMouseDown={overlayHandlers.onMouseDown} onClick={overlayHandlers.onClick}>
            <div className="r-modal confirm-modal" onClick={(e) => e.stopPropagation()}>
                <div className="modal-header">
                    <div className="header-content">
                        <div className={`modal-icon info`}>
                            <Icon name="zap" size={24} />
                        </div>
                        <h2>{remaining} Generations Remaining</h2>
                    </div>
                    <button className="modal-close-btn" onClick={(e) => animatedCloseFromElement(e.currentTarget as HTMLElement, onClose)} aria-label="Close">
                        <Icon name="x" size={16} aria-hidden />
                    </button>
                </div>

                <div className="modal-body">
                    <p className="modal-message">{message}</p>
                </div>

                <div className="modal-actions">
                    <button className="btn btn-secondary" onClick={onClose}>
                        Got it
                    </button>
                </div>
            </div>
        </div>
    );
};
