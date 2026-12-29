import React from 'react';
import { createPortal } from 'react-dom';
import { observer } from 'mobx-react-lite';
import { runInAction } from 'mobx'; // Needed to mutate state directly
import { securityStore } from '../stores/SecurityStore';
import { Lock, EyeOff, AlertCircle } from 'lucide-react';
import '../AppShell.css';

export const AppLockOverlay = observer(() => {
    const [showResetConfirm, setShowResetConfirm] = React.useState(false);
    // Hooks must be called unconditionally at the top level
    const isInitial = securityStore.isInitialLaunch;
    const isLocked = securityStore.isLocked;
    const isBlurred = securityStore.isBlurred && !isLocked; // Visual privacy only
    const isAuthenticating = securityStore.isAuthenticating;
    const authError = securityStore.authError;
    const username = securityStore.username;

    // If neither locked nor blurred, render nothing
    if (!isLocked && !isBlurred) return null;

    // If it's just a privacy blur, clicking anywhere resumes
    const handleResume = () => {
        if (isBlurred) {
            runInAction(() => {
                securityStore.isBlurred = false;
            });
        }
    };

    const overlay = (
        <React.Fragment>
            {/* Blocking Backdrop */}
            <div
                style={{
                    position: 'fixed',
                    top: 0,
                    left: 0,
                    width: '100vw',
                    height: '100vh',
                    backgroundColor: isLocked ? 'var(--color-bg)' : 'var(--overlay-bg)',
                    // Lifting blur during auth can help OS biometric overlays render more reliably
                    backdropFilter: (isInitial || securityStore.isAuthenticating) ? 'none' : 'blur(20px)',
                    WebkitBackdropFilter: (isInitial || securityStore.isAuthenticating) ? 'none' : 'blur(20px)',
                    zIndex: 2147483646,
                    cursor: isBlurred ? 'pointer' : 'default',
                    userSelect: 'none',
                    transition: 'all 0.2s ease'
                }}
                onMouseDown={(e) => {
                    if (isLocked) { e.preventDefault(); e.stopPropagation(); }
                }}
                onClick={(e) => {
                    if (isLocked) { e.preventDefault(); e.stopPropagation(); }
                    else { handleResume(); }
                }}
                onKeyDown={(e) => {
                    if (isLocked) { e.preventDefault(); e.stopPropagation(); }
                }}
                onContextMenu={(e) => e.preventDefault()}
            />

            {/* Content Layer */}
            <div style={{
                position: 'fixed',
                top: 0,
                left: 0,
                width: '100%',
                height: '100%',
                zIndex: 2147483647,
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'center',
                pointerEvents: 'auto',
                fontFamily: 'var(--font-body)'
            }}>
                {/* 
                   State 1: Secure Lock 
                   (Shows specific login UI)
                */}
                {isLocked && (
                    <div style={{
                        display: 'flex',
                        flexDirection: 'column',
                        alignItems: 'center',
                        gap: '2rem',
                        padding: '3.5rem',
                        maxWidth: '440px',
                        width: '100%',
                        textAlign: 'center',
                        animation: 'fadeIn 0.5s cubic-bezier(0.16, 1, 0.3, 1)',
                        pointerEvents: 'auto',
                        backgroundColor: 'var(--color-card)',
                        borderRadius: 'var(--radius-lg)',
                        border: '1px solid var(--color-border)',
                        boxShadow: 'var(--shadow-xl)',
                        zIndex: 2
                    }}>
                        {/* Brand Header */}
                        <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', marginBottom: '0.5rem' }}>
                            <img
                                src="/assets/localscribe-logo.png"
                                alt="LocalScribe Logo"
                                style={{ width: '120px', height: '120px', objectFit: 'contain', marginBottom: '1rem' }}
                            />
                            <h1 style={{
                                fontFamily: 'var(--font-serif)',
                                fontSize: '2.5rem',
                                color: 'var(--color-text)',
                                margin: 0,
                                fontWeight: 400
                            }}>
                                LocalScribe
                            </h1>
                        </div>

                        {/* Title & Welcome */}
                        <div style={{ display: 'flex', flexDirection: 'column', gap: '0.75rem', width: '100%' }}>
                            <div style={{ display: 'flex', flexDirection: 'column', gap: '0.25rem' }}>
                                <div style={{
                                    fontSize: '1.75rem',
                                    fontWeight: 500,
                                    color: 'var(--color-text)',
                                    lineHeight: 1.1,
                                    letterSpacing: '-0.02em'
                                }}>
                                    {isInitial ? `Welcome back, ${username || 'User'}` : 'Screen Locked'}
                                </div>
                                <p style={{
                                    fontSize: '0.95rem',
                                    color: 'var(--color-text-muted)',
                                    margin: '0.5rem 0 0 0',
                                    fontWeight: 400
                                }}>
                                    {isInitial
                                        ? 'Use your device sign-in to open LocalScribe.'
                                        : 'Use your device sign-in to continue.'}
                                </p>
                            </div>
                        </div>

                        {/* Error Message */}
                        {authError && (
                            <div style={{
                                display: 'flex',
                                alignItems: 'center',
                                gap: '10px',
                                color: 'var(--color-error)',
                                background: 'rgba(239, 68, 68, 0.05)',
                                padding: '10px 18px',
                                borderRadius: 'var(--radius-md)',
                                fontSize: '0.9rem',
                                border: '1px solid rgba(239, 68, 68, 0.15)',
                                animation: 'shake 0.4s cubic-bezier(.36,.07,.19,.97) both'
                            }}>
                                <AlertCircle size={16} />
                                {authError}
                            </div>
                        )}

                        {/* Action Row */}
                        <div style={{ width: '100%', display: 'flex', flexDirection: 'column', gap: '1.25rem', alignItems: 'center' }}>
                            <button
                                onClick={(e) => {
                                    e.stopPropagation();
                                    securityStore.unlock();
                                }}
                                className="r-button primary"
                                disabled={isAuthenticating}
                                style={{
                                    padding: '0.8rem 3rem',
                                    fontSize: '0.95rem',
                                    width: '100%',
                                    maxWidth: '220px',
                                    borderRadius: 'var(--radius-button)',
                                    fontWeight: 600,
                                    cursor: isAuthenticating ? 'not-allowed' : 'pointer',
                                    boxShadow: 'var(--shadow-md)',
                                    transition: 'all 0.2s ease',
                                    opacity: isAuthenticating ? 0.65 : 1,
                                    filter: 'none'
                                }}
                                onMouseEnter={(e) => {
                                    if (isAuthenticating) return;
                                    e.currentTarget.style.transform = 'translateY(-1px)';
                                }}
                                onMouseLeave={(e) => {
                                    e.currentTarget.style.transform = 'translateY(0)';
                                }}
                            >
                                {isAuthenticating ? 'Waiting for device sign-in...' : 'Unlock'}
                            </button>

                            <div style={{
                                fontSize: '0.8rem',
                                color: 'var(--color-text-muted)',
                                lineHeight: 1.4,
                                marginTop: '-0.5rem'
                            }}>
                                Use Windows Hello, Touch ID, or your device password when prompted.
                            </div>

                            <button
                                className="text-btn"
                                onClick={(e) => {
                                    e.stopPropagation();
                                    setShowResetConfirm(true);
                                }}
                                style={{
                                    background: 'none',
                                    border: 'none',
                                    color: 'var(--color-text-muted)',
                                    fontSize: '0.85rem',
                                    cursor: 'pointer',
                                    opacity: 0.7,
                                    padding: '0.5rem',
                                    transition: 'opacity 0.2s'
                                }}
                                onMouseEnter={(e) => e.currentTarget.style.opacity = '1'}
                                onMouseLeave={(e) => e.currentTarget.style.opacity = '0.7'}
                            >
                                Not {username || 'you'}? <span style={{ textDecoration: 'underline' }}>Reset device.</span>
                            </button>
                        </div>
                    </div>
                )}

                {/* 
                   State 2: Privacy Blur Only 
                   (Simple click to resume)
                */}
                {isBlurred && (
                    <div
                        onClick={handleResume}
                        style={{
                            display: 'flex',
                            flexDirection: 'column',
                            alignItems: 'center',
                            gap: '1rem',
                            padding: '2rem',
                            pointerEvents: 'auto',
                            cursor: 'pointer',
                            color: 'rgba(255,255,255,0.7)'
                        }}
                    >
                        <EyeOff size={48} />
                        <div style={{ fontSize: '1.25rem', fontWeight: 500 }}>Hidden for Privacy</div>
                        <div style={{ fontSize: '0.9rem', opacity: 0.8 }}>Click anywhere to resume</div>
                    </div>
                )}

                {showResetConfirm && isLocked && (
                    <div
                        onClick={() => setShowResetConfirm(false)}
                        style={{
                            position: 'fixed',
                            inset: 0,
                            zIndex: 2147483647,
                            background: 'rgba(0,0,0,0.35)',
                            display: 'flex',
                            alignItems: 'center',
                            justifyContent: 'center',
                            padding: '1rem'
                        }}
                    >
                        <div
                            onClick={(e) => e.stopPropagation()}
                            style={{
                                width: '100%',
                                maxWidth: '420px',
                                background: 'var(--color-card)',
                                border: '1px solid var(--color-border)',
                                borderRadius: 'var(--radius-lg)',
                                boxShadow: 'var(--shadow-xl)',
                                padding: '1.25rem',
                                display: 'flex',
                                flexDirection: 'column',
                                gap: '0.9rem',
                                textAlign: 'left'
                            }}
                        >
                            <div style={{ fontSize: '1rem', fontWeight: 600, color: 'var(--color-text)' }}>
                                Reset this device setup?
                            </div>
                            <div style={{ fontSize: '0.9rem', color: 'var(--color-text-muted)', lineHeight: 1.45 }}>
                                This clears local application settings and disconnects the current username.
                                Use this only if you own this device and need to run setup again.
                            </div>
                            <div style={{ display: 'flex', justifyContent: 'flex-end', gap: '0.6rem', marginTop: '0.25rem' }}>
                                <button
                                    className="r-button"
                                    onClick={() => setShowResetConfirm(false)}
                                >
                                    Cancel
                                </button>
                                <button
                                    className="r-button danger"
                                    onClick={() => {
                                        setShowResetConfirm(false);
                                        securityStore.resetApp();
                                    }}
                                >
                                    Reset Device
                                </button>
                            </div>
                        </div>
                    </div>
                )}
            </div>
            <style>{`
                @keyframes spin {
                    from { transform: rotate(0deg); }
                    to { transform: rotate(360deg); }
                }
            `}</style>
        </React.Fragment>
    );

    return createPortal(overlay, document.body);
});
