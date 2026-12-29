import React, { useState } from 'react';
import { observer } from 'mobx-react-lite';
import { securityStore } from '../stores/SecurityStore';
import '../AppShell.css'; // Ensure we have access to r-button classes

export const SetupScreen = observer(() => {
    const [username, setUsername] = useState('');
    const [isSettingUp, setIsSettingUp] = useState(false);
    const [error, setError] = useState<string | null>(null);
    const trimmedUsername = username.trim();
    const canFinishSetup = trimmedUsername.length > 0 && !isSettingUp;

    const handleSetup = async () => {
        if (!trimmedUsername) {
            setError("Enter a username to continue.");
            return;
        }

        setIsSettingUp(true);
        setError(null);

        try {
            await securityStore.completeSetup(trimmedUsername);
        } catch (e: any) {
            setError(e?.message || "Identity verification failed or was cancelled.");
        } finally {
            setIsSettingUp(false);
        }
    };

    return (
        <div className="setup-screen-scroll" style={{
            position: 'fixed',
            top: 0,
            left: 0,
            width: '100vw',
            height: '100vh',
            backgroundColor: 'var(--color-bg)',
            display: 'flex',
            flexDirection: 'column',
            alignItems: 'center',
            justifyContent: 'flex-start',
            zIndex: 10000, // Highest z-index
            padding: '2rem 1.25rem',
            overflowY: 'auto',
            overflowX: 'hidden',
            scrollbarWidth: 'none',
            msOverflowStyle: 'none'
        }}>
            <div style={{
                maxWidth: '420px',
                width: '100%',
                display: 'flex',
                flexDirection: 'column',
                gap: '1.25rem',
                textAlign: 'center',
                margin: 'auto 0',
                padding: '1rem 0 2rem'
            }}>
                <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', marginBottom: '0.5rem' }}>
                    <img
                        src="/assets/localscribe-logo.png"
                        alt="LocalScribe Logo"
                        style={{ width: '140px', height: '140px', objectFit: 'contain', marginBottom: '1.5rem' }}
                    />
                    <h1 style={{
                        fontFamily: 'var(--font-serif)',
                        fontSize: '3.5rem',
                        color: 'var(--color-text)',
                        margin: 0,
                        fontWeight: 400
                    }}>
                        LocalScribe
                    </h1>
                </div>

                <div style={{ display: 'flex', flexDirection: 'column', gap: '0.65rem' }}>
                    <p style={{
                        fontSize: '0.95rem',
                        fontWeight: 500,
                        color: 'var(--color-accent)',
                        letterSpacing: '0.09em',
                        textTransform: 'uppercase',
                        margin: 0,
                        fontFamily: 'var(--font-body)'
                    }}>
                        AI-assisted clinical documentation
                    </p>

                    <div style={{
                        fontSize: '1.75rem',
                        fontWeight: 600,
                        color: 'var(--color-text)',
                        lineHeight: 1.2,
                        letterSpacing: '-0.01em',
                        fontFamily: 'var(--font-body)',
                        marginTop: '0.85rem'
                    }}>
                        Secure Setup
                    </div>
                    <p style={{
                        fontSize: '0.88rem',
                        color: 'var(--color-text-muted)',
                        margin: '0 auto',
                        fontWeight: 400,
                        lineHeight: 1.45,
                        fontFamily: 'var(--font-body)',
                        maxWidth: '340px'
                    }}>
                        Enter a username to continue.
                    </p>
                </div>

                <div style={{
                    display: 'flex',
                    flexDirection: 'column',
                    gap: '1.25rem',
                    marginTop: '0.9rem',
                    textAlign: 'left',
                    border: '1px solid var(--color-border)',
                    background: 'var(--color-bg-secondary)',
                    borderRadius: 'var(--radius-lg)',
                    padding: '1rem'
                }}>
                    <div className="input-group">
                        <label style={{
                            fontSize: '0.8rem',
                            fontWeight: 600,
                            marginBottom: '0.5rem',
                            display: 'block',
                            color: 'var(--color-text-muted)',
                            textTransform: 'uppercase',
                            letterSpacing: '0.08em',
                            fontFamily: 'var(--font-body)'
                        }}>
                            Username (Required)
                        </label>
                        <input
                            type="text"
                            className="r-input"
                            style={{
                                width: '100%',
                                boxSizing: 'border-box',
                                padding: '0.875rem 1rem',
                                borderRadius: 'var(--radius-input)',
                                border: '1px solid var(--color-border)',
                                background: 'var(--color-card)',
                                color: 'var(--color-text)',
                                fontSize: '1rem',
                                fontFamily: 'var(--font-body)',
                                outline: 'none',
                                transition: 'border-color 0.2s',
                                boxShadow: 'var(--shadow-inner)'
                            }}
                            placeholder="e.g. Dr. Smith"
                            value={username}
                            onChange={(e) => {
                                setUsername(e.target.value);
                                if (error) setError(null);
                            }}
                            onKeyDown={(e) => e.key === 'Enter' && handleSetup()}
                            autoFocus
                        />
                    </div>
                </div>

                {error && (
                    <div style={{
                        color: 'var(--color-error)',
                        fontSize: '0.86rem',
                        marginTop: '0.35rem',
                        fontFamily: 'var(--font-body)',
                        fontWeight: 500
                    }}>
                        {error}
                    </div>
                )}

                <div style={{ marginTop: '0.9rem', display: 'flex', flexDirection: 'column', gap: '0.85rem', alignItems: 'center' }}>
                    <button
                        className="r-button primary"
                        style={{
                            width: '100%',
                            justifyContent: 'center',
                            padding: '0.875rem',
                            fontSize: '1rem',
                            fontWeight: 600,
                            borderRadius: 'var(--radius-button)',
                            fontFamily: 'var(--font-body)',
                            opacity: canFinishSetup ? 1 : 0.55,
                            cursor: canFinishSetup ? 'pointer' : 'not-allowed'
                        }}
                        onClick={handleSetup}
                        disabled={!canFinishSetup}
                    >
                        {isSettingUp ? 'Checking device sign-in...' : 'Continue'}
                    </button>

                    <p style={{
                        fontSize: '0.76rem',
                        color: 'var(--color-text-muted)',
                        lineHeight: 1.5,
                        margin: 0,
                        fontFamily: 'var(--font-body)',
                        maxWidth: '340px'
                    }}>
                        If this device does not support Secure Lock, setup still completes and LocalScribe will rely on your OS session lock.
                    </p>
                </div>
            </div>
            <style>{`
                .setup-screen-scroll::-webkit-scrollbar {
                    display: none;
                }
            `}</style>
        </div>
    );
});
