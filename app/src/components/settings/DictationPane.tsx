import React, { useState, useEffect, useRef } from 'react';
import { observer } from 'mobx-react-lite';
import { dictationStore } from '../../stores/dictationStore';
import { settingsStore } from '../../stores/settingsStore';
import { modelSettingsStore } from '../../stores/modelSettingsStore';
import { licenseStore } from '../../stores/licenseStore';
import { invoke } from '@tauri-apps/api/core';
import { Select } from '../Select';
import { Icon } from '../Icon';
import { ConfirmModal } from '../../modals/ConfirmModal';
import { ModelLibraryCards } from './ModelLibraryCards';
import { OtherDictationModelPane } from './OtherDictationModelPane';
import './DictationPane.css';

interface DictationPaneProps {
    onDownloadModel?: (id: string) => void | Promise<void>;
}

interface NativeAudioDeviceList {
    input_devices?: Array<{ name?: string }>;
}

export const DictationPane: React.FC<DictationPaneProps> = observer(({ onDownloadModel }) => {
    const settings = settingsStore.getUnifiedSettings();
    const canUseSessionRecording = licenseStore.canUseFeature('session_recording');
    const canDownloadSessionAudioModel = canUseSessionRecording;
    const [micDevices, setMicDevices] = useState<MediaDeviceInfo[]>([]);
    const [nativeInputNames, setNativeInputNames] = useState<string[]>([]);
    const [micPermission, setMicPermission] = useState<'granted' | 'denied' | 'prompt' | 'unsupported'>('prompt');

    // Sound Check State
    const [micGain, setMicGain] = useState(50);
    const [isSoundCheckRecording, setIsSoundCheckRecording] = useState(false);
    const [isSoundCheckPlaying, setIsSoundCheckPlaying] = useState(false);
    const [soundCheckStatus, setSoundCheckStatus] = useState<string>('');
    const [micLevel, setMicLevel] = useState(0);

    // PTT State
    const [editingPttKey, setEditingPttKey] = useState(false);
    const [showRemoveConfirm, setShowRemoveConfirm] = useState<{ id: string; name: string } | null>(null);

    // Audio Refs
    const micStreamRef = useRef<MediaStream | null>(null);
    const audioContextRef = useRef<AudioContext | null>(null);
    const analyserRef = useRef<AnalyserNode | null>(null);
    const mediaRecorderRef = useRef<MediaRecorder | null>(null);
    const recordedChunksRef = useRef<Blob[]>([]);
    const audioPlaybackRef = useRef<HTMLAudioElement | null>(null);
    const animationFrameRef = useRef<number | null>(null);
    const soundDetectedRef = useRef(false);

    // --- Device Enumeration ---
    useEffect(() => {
        loadDevices();
        navigator.mediaDevices?.addEventListener('devicechange', loadDevices);
        return () => navigator.mediaDevices?.removeEventListener('devicechange', loadDevices);
    }, []);

    const getPlatformFamily = (): 'windows' | 'macos' | 'other' => {
        try {
            const ua = (typeof navigator !== 'undefined' ? navigator.userAgent : '').toLowerCase();
            const platform = (typeof navigator !== 'undefined' ? navigator.platform : '').toLowerCase();
            if (ua.includes('windows') || platform.includes('win')) return 'windows';
            if (ua.includes('mac') || ua.includes('darwin') || platform.includes('mac')) return 'macos';
        } catch {
            // Fall through.
        }
        return 'other';
    };

    const getMicPermissionSettingsPath = (): string => {
        try {
            const ua = (typeof navigator !== 'undefined' ? navigator.userAgent : '').toLowerCase();
            const platform = (typeof navigator !== 'undefined' ? navigator.platform : '').toLowerCase();
            if (ua.includes('windows') || platform.includes('win')) {
                return 'Windows Settings > Privacy & security > Microphone';
            }
            if (ua.includes('mac') || ua.includes('darwin') || platform.includes('mac')) {
                return 'System Settings > Privacy & Security > Microphone';
            }
        } catch {
            // Fallback below.
        }
        return 'your system microphone privacy settings';
    };

    const openSystemMicSettings = async () => {
        try {
            await invoke('open_system_microphone_settings');
            return;
        } catch (error) {
            console.warn('Failed to open system microphone settings:', error);
        }

        setSoundCheckStatus(`Open ${getMicPermissionSettingsPath()}, enable access for LocalScribe, then click Refresh.`);
    };

    const loadDevices = async () => {
        let permissionState: 'granted' | 'denied' | 'prompt' | 'unsupported' = 'prompt';
        setNativeInputNames([]);

        // Always try native cpal enumeration first (works on all platforms without browser permission)
        try {
            const native = await invoke<NativeAudioDeviceList>('list_audio_devices');
            const names = (native.input_devices || [])
                .map((d) => (d.name || '').trim())
                .filter((name) => name.length > 0);
            setNativeInputNames(Array.from(new Set(names)));
        } catch (error) {
            console.warn('Failed to list native audio devices:', error);
            setNativeInputNames([]);
        }

        if (!navigator.mediaDevices?.enumerateDevices) return;
        try {
            // Check permission state first
            try {
                // @ts-ignore
                const status = await navigator.permissions?.query?.({ name: 'microphone' });
                if (status) {
                    permissionState = status.state as any;
                    setMicPermission(permissionState);
                }
            } catch { }

            if (permissionState !== 'granted') {
                setMicDevices([]);
                return;
            }

            let list = await navigator.mediaDevices.enumerateDevices();

            // Filter logic
            const HIDE_RE = /(vb-audio|voicemeeter|cable|virtual|loopback|stereo mix|ndi|obs)/i;
            const seen = new Set<string>();
            const mics = list
                .filter(d => d.kind === 'audioinput')
                .filter(d => !(d.label && HIDE_RE.test(d.label)))
                .filter(d => {
                    const key = (d.groupId || '') + '|' + (d.label || '');
                    if (seen.has(key)) return false;
                    seen.add(key);
                    return true;
                });

            setMicDevices(mics);
        } catch (e) {
            console.warn('Failed to enumerate devices:', e);
        }
    };

    const requestMicPermission = async () => {
        if (!navigator.mediaDevices?.getUserMedia) {
            setMicPermission('unsupported');
            setSoundCheckStatus(`Permission prompt unavailable here. Open ${getMicPermissionSettingsPath()}, then return and click Refresh.`);
            await openSystemMicSettings();
            return;
        }

        try {
            const stream = await navigator.mediaDevices.getUserMedia({ audio: true, video: false });
            stream.getTracks().forEach((track) => track.stop());
            setMicPermission('granted');
            setSoundCheckStatus('Microphone access granted.');
            await loadDevices();
        } catch (error) {
            console.warn('Failed to request microphone permission:', error);
            setMicPermission('denied');
            setSoundCheckStatus(`Microphone access denied. Open ${getMicPermissionSettingsPath()}, allow LocalScribe, then retry.`);
        }
    };

    const micSelectItems = micDevices.length > 0
        ? micDevices.map(d => ({
            id: d.deviceId,
            label: d.label || `Microphone ${d.deviceId.slice(0, 5)}...`,
            value: d.deviceId
        }))
        : nativeInputNames.length > 0
            ? nativeInputNames.map((name, i) => ({
                id: `native-${i}`,
                label: name,
                value: name
            }))
            : [{ id: 'default', label: 'System Default Microphone', value: 'default' }];

    const handleMicDeviceChange = async (deviceId: string) => {
        await dictationStore.updateSettings({ micDeviceId: deviceId });
    };

    // --- Push to Talk Key Capture ---
    useEffect(() => {
        if (!editingPttKey) return;

        const handleKeyDown = (e: KeyboardEvent) => {
            e.preventDefault();
            e.stopPropagation();

            // Ignore modifiers
            if (['Control', 'Shift', 'Meta', 'Alt', 'AltGraph'].includes(e.key)) return;

            let key = e.code;
            // Simplify code names
            if (key.startsWith('Key')) key = key.replace('Key', '');
            if (key.startsWith('Digit')) key = key.replace('Digit', '');
            if (key === 'Space') key = 'Space';

            dictationStore.updateSettings({ pttKey: key });
            setEditingPttKey(false);
        };

        window.addEventListener('keydown', handleKeyDown, { capture: true });
        return () => window.removeEventListener('keydown', handleKeyDown, { capture: true });
    }, [editingPttKey]);

    // --- Sound Check Logic ---
    const stopSoundCheck = () => {
        if (mediaRecorderRef.current && mediaRecorderRef.current.state !== 'inactive') {
            mediaRecorderRef.current.stop();
        }
        if (audioPlaybackRef.current) {
            audioPlaybackRef.current.pause();
            audioPlaybackRef.current = null;
        }
        if (micStreamRef.current) {
            micStreamRef.current.getTracks().forEach(t => t.stop());
            micStreamRef.current = null;
        }
        if (animationFrameRef.current) {
            cancelAnimationFrame(animationFrameRef.current);
            animationFrameRef.current = null;
        }

        setIsSoundCheckRecording(false);
        setIsSoundCheckPlaying(false);
        setMicLevel(0);
    };

    const startSoundCheck = async () => {
        try {
            stopSoundCheck(); // Ensure clean slate
            setSoundCheckStatus('Requesting microphone...');
            setIsSoundCheckRecording(true);
            soundDetectedRef.current = false;
            recordedChunksRef.current = [];

            const deviceId = settings.dictationMicDeviceId;
            const stream = await navigator.mediaDevices.getUserMedia({
                audio: {
                    deviceId: deviceId ? { exact: deviceId } : undefined,
                    channelCount: 1,
                    autoGainControl: false,
                    echoCancellation: false,
                    noiseSuppression: false
                },
                video: false
            });

            micStreamRef.current = stream;

            // Setup Analysis
            const ctx = new (window.AudioContext || (window as any).webkitAudioContext)();
            audioContextRef.current = ctx;
            const source = ctx.createMediaStreamSource(stream);
            const analyser = ctx.createAnalyser();
            analyser.fftSize = 256;
            source.connect(analyser);
            analyserRef.current = analyser;

            // Start Level Meter
            const updateLevel = () => {
                if (!analyserRef.current) return;
                const dataArray = new Uint8Array(analyserRef.current.frequencyBinCount);
                analyserRef.current.getByteFrequencyData(dataArray);

                // Simple average for visualization
                const avg = dataArray.reduce((p, c) => p + c, 0) / dataArray.length;
                // Scale 0-255 to 0-100, biased
                const normalized = Math.min(100, (avg / 128) * 100);

                setMicLevel(normalized);

                if (normalized > 5) soundDetectedRef.current = true;
                animationFrameRef.current = requestAnimationFrame(updateLevel);
            };
            updateLevel();

            // Start Recording
            const mediaRecorder = new MediaRecorder(stream);
            mediaRecorderRef.current = mediaRecorder;

            mediaRecorder.ondataavailable = (e) => {
                if (e.data.size > 0) recordedChunksRef.current.push(e.data);
            };

            mediaRecorder.onstop = () => {
                setIsSoundCheckRecording(false);
                setMicLevel(0);

                if (!soundDetectedRef.current) {
                    setSoundCheckStatus('No audio detected. Check microphone.');
                    return;
                }

                if (recordedChunksRef.current.length > 0) {
                    setSoundCheckStatus('Playing back...');
                    setIsSoundCheckPlaying(true);
                    const blob = new Blob(recordedChunksRef.current, { type: 'audio/webm' });
                    const url = URL.createObjectURL(blob);
                    const audio = new Audio(url);
                    audioPlaybackRef.current = audio;
                    audio.onended = () => {
                        setIsSoundCheckPlaying(false);
                        setSoundCheckStatus('Check complete - Working!');
                        URL.revokeObjectURL(url);
                    };
                    audio.play();
                }
            };

            mediaRecorder.start();
            setSoundCheckStatus('Recording... speak now.');

            // Auto-stop after 4 seconds
            setTimeout(() => {
                if (mediaRecorder.state === 'recording') {
                    mediaRecorder.stop();
                }
            }, 4000);

        } catch (e) {
            console.error(e);
            const detail = e instanceof DOMException
                ? `${e.name}: ${e.message}`
                : (e instanceof Error ? e.message : String(e));
            setSoundCheckStatus(`Error accessing microphone: ${detail}`);
            setIsSoundCheckRecording(false);
        }
    };

    // Cleanup on unmount
    useEffect(() => {
        return () => stopSoundCheck();
    }, []);

    // The cards describe the recommended models, so a model the user chose must not make them look installed.
    const { customSttModels } = dictationStore.state;
    const usingOwn = (role: 'live' | 'session') => Boolean(customSttModels[role] && !customSttModels[role]?.missing);
    const dictationModels = [
        {
            id: 'whisper-distil-small',
            name: 'Live Dictation Model',
            description: 'Fast, local model for live dictation.',
            size_mb: 336,
            installed: !usingOwn('live') && Boolean(dictationStore.state.modelStatus.live_stt)
        },
        {
            id: 'whisper-distil-medium',
            name: 'Session Recording + Attachments',
            description: 'Higher-accuracy model for session recordings and attachment transcription.',
            size_mb: 794,
            installed: !usingOwn('session') && Boolean(dictationStore.state.modelStatus.session_stt || dictationStore.state.modelStatus.faster_whisper)
        }
    ];
    const liveEngine = dictationStore.state.modelStatus.live_engine || 'whispercpp';

    return (
        <div className="dictation-pane">
            <div className="setting-group" style={{ marginBottom: '2rem' }}>
                <div className="dictation-pane-header">
                    <h3 className="dictation-pane-title">Dictation Models</h3>
                    <button
                        className="r-button btn-sm"
                        onClick={() => {
                            dictationStore.checkModelStatus();
                            modelSettingsStore.fetchRepoModels();
                        }}
                    >
                        <span style={{ marginRight: '6px', display: 'flex' }}><Icon name="refresh-cw" size={14} /></span>
                        Refresh Status
                    </button>
                </div>

                <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(280px, 1fr))', gap: '1rem' }}>
                    <ModelLibraryCards
                        items={dictationModels.map((model) => {
                            const repo = modelSettingsStore.repoModels.find((m) => m.id === model.id);
                            const downloadState = modelSettingsStore.getDownloadState(model.id);
                            const hasActiveOrResumableDownloadState = Boolean(
                                downloadState && ['queued', 'downloading', 'verifying', 'paused', 'cancelled', 'error'].includes(downloadState.status)
                            );
                            const isInstalled = hasActiveOrResumableDownloadState
                                ? false
                                : (modelSettingsStore.isRepoModelInstalledLocally(model.id) || model.installed);
                            return {
                                model: {
                                    id: model.id,
                                    name: model.name,
                                    description: model.description,
                                    size_mb: repo?.size_mb ?? model.size_mb,
                                    type: 'stt',
                                    is_downloaded: isInstalled,
                                    is_verified: isInstalled,
                                    path: repo?.path
                                },
                                disabled: (model.id === 'whisper-distil-medium' && !canDownloadSessionAudioModel),
                                disabledReason: model.id === 'whisper-distil-medium' && !canDownloadSessionAudioModel
                                    ? 'Unavailable on Pro'
                                    : undefined,
                                downloaded: isInstalled,
                                onDownload: (id: string) => {
                                    if (onDownloadModel) {
                                        void onDownloadModel(id);
                                        return;
                                    }
                                    void modelSettingsStore.downloadRepoModel(id);
                                },
                                onPause: ((id: string) => {
                                    void modelSettingsStore.cancelRepoModelDownload(id);
                                }),
                                onRemove: ((_id: string) => setShowRemoveConfirm({ id: model.id, name: model.name }))
                            };
                        })}
                        getDownloadState={(id) => modelSettingsStore.getDownloadState(id)}
                    />
                </div>
                <OtherDictationModelPane />
            </div>

            <ConfirmModal
                isOpen={Boolean(showRemoveConfirm)}
                onClose={() => setShowRemoveConfirm(null)}
                onConfirm={() => {
                    if (!showRemoveConfirm) return;
                    modelSettingsStore.deleteRepoModel(showRemoveConfirm.id);
                    setShowRemoveConfirm(null);
                }}
                title={showRemoveConfirm ? `Remove ${showRemoveConfirm.name}?` : 'Remove model?'}
                message="This will remove the model files from your device. Dictation that uses this model will not work until you download it again."
                confirmText="Remove Model"
                cancelText="Keep Model"
                variant="warning"
                icon="trash-2"
            />

            <div className="setting-group">
                <div className="control-header">
                    <h3>Microphone</h3>
                </div>

                <div className="microphone-section">
                    <div className="mic-permission-row">
                        <div className="mic-permission-text">
                            {micPermission === 'granted'
                                ? 'Microphone access is enabled.'
                                : micPermission === 'denied'
                                    ? 'Microphone access is blocked.'
                                    : micPermission === 'unsupported'
                                        ? 'Permission prompt unavailable here.'
                                        : 'Enable microphone access to list and use your input devices.'}
                        </div>
                        <div className="mic-permission-actions">
                            {micPermission !== 'granted' && micPermission !== 'unsupported' && (
                                <button className="r-button btn-sm" onClick={requestMicPermission}>
                                    Enable Microphone Access
                                </button>
                            )}
                            {(micPermission === 'denied' || micPermission === 'unsupported') && (
                                <button className="r-button btn-sm" onClick={openSystemMicSettings}>
                                    Open System Mic Settings
                                </button>
                            )}
                        </div>
                    </div>

                    <div className="mic-selection-row">
                        <div style={{ flex: 1, marginRight: '1rem' }}>
                            <Select
                                items={micSelectItems}
                                value={settings.dictationMicDeviceId || ''}
                                onChange={handleMicDeviceChange}
                                placeholder="Select Microphone"
                            />
                        </div>
                        <button className="r-button btn-sm mic-refresh-btn" onClick={loadDevices}>
                            <Icon name="refresh-cw" size={14} />
                        </button>
                    </div>
                    {micDevices.length === 0 && (
                        <p className="control-description mic-detected-hint">
                            {nativeInputNames.length > 0
                                ? `System input devices detected: ${nativeInputNames.join(', ')}. Allow microphone access to make them selectable in this list.`
                                : 'No system input devices detected. Connect a microphone, then click Refresh.'}
                        </p>
                    )}

                    <div className="mic-gain-container">
                        <div className="mic-gain-slider-row">
                            <label className="mic-gain-label">Sensitivity ({micGain}%)</label>
                            <input
                                type="range"
                                min="0"
                                max="100"
                                value={micGain}
                                onChange={e => setMicGain(parseInt(e.target.value))}
                                className="mic-gain-slider"
                            />
                        </div>

                        <div className="sound-check-area">
                            <div className="sound-check-controls">
                                <div className={`sound-check-status ${isSoundCheckRecording ? 'recording' : isSoundCheckPlaying ? 'playing' : ''}`}>
                                    {soundCheckStatus}
                                </div>
                                <button
                                    className="r-button btn-sm sound-check-btn"
                                    onClick={isSoundCheckRecording || isSoundCheckPlaying ? stopSoundCheck : startSoundCheck}
                                >
                                    {isSoundCheckRecording ? 'Stop Recording' : isSoundCheckPlaying ? 'Stop Playback' : 'Test Mic'}
                                </button>
                            </div>

                            {(isSoundCheckRecording || isSoundCheckPlaying) && (
                                <div style={{ display: 'flex', justifyContent: 'flex-end' }}>
                                    <div className="mic-level-track">
                                        <div
                                            className="mic-level-bar"
                                            style={{ width: `${micLevel}%` }}
                                        />
                                    </div>
                                </div>
                            )}
                        </div>
                    </div>
                </div>
            </div>

            <div className="setting-group">
                <div className="control-header">
                    <h3>Push-to-Talk</h3>
                </div>

                <div className="ptt-section">
                    <label className="checkbox-option">
                        <input
                            type="checkbox"
                            className="project-checkbox"
                            checked={settings.dictationPttMode === 'hold' || settings.dictationPttMode === 'tap'}
                            onChange={(e) => dictationStore.updateSettings({ pttMode: e.target.checked ? 'hold' : undefined })}
                        />
                        <span className="checkbox-label">Enable push-to-talk (hold key to dictate)</span>
                    </label>

                    {(settings.dictationPttMode === 'hold' || settings.dictationPttMode === 'tap') && (
                        <div className="ptt-key-config">
                            <span className="ptt-key-label">Active Key:</span>
                            <div className={`key-badge ${editingPttKey ? 'key-input-active' : ''}`}>
                                {editingPttKey ? 'Press Key...' : (settings.dictationPttKey || 'Space')}
                            </div>
                            <button
                                className="change-key-btn"
                                onClick={() => setEditingPttKey(true)}
                                disabled={editingPttKey}
                            >
                                {editingPttKey ? 'Cancel' : 'Change Key'}
                            </button>
                        </div>
                    )}
                </div>
            </div>

            <div className="setting-group">
                <div className="control-header">
                    <h3>Recording Options</h3>
                </div>
                {canUseSessionRecording && (
                    <>
                        <label className="checkbox-option">
                            <input
                                type="checkbox"
                                className="project-checkbox"
                                checked={settings.dictationShowSessionRecord !== false}
                                onChange={(e) => dictationStore.updateSettings({ showSessionRecord: e.target.checked })}
                            />
                            <span className="checkbox-label">Show "Record Session" in mini widget</span>
                        </label>
                        <p className="control-description setting-detail">
                            Allows recording full sessions for later transcription via the mini widget.
                        </p>
                    </>
                )}

                <label className="checkbox-option">
                    <input
                        type="checkbox"
                        className="project-checkbox"
                        checked={settings.dictationLoadModelsOnAppStart === true}
                        onChange={(e) => dictationStore.updateSettings({ loadModelsOnAppStart: e.target.checked })}
                    />
                    <span className="checkbox-label">Load speech models when app opens</span>
                </label>
                <p className="control-description setting-detail">
                    Faster first-use dictation, but uses memory right away. If off, models load on first dictation use and unload after 15 minutes of inactivity.
                </p>

                <label className="checkbox-option">
                    <input
                        type="checkbox"
                        className="project-checkbox"
                        checked={(settings as any).dictationSilenceTimeout !== false}
                        onChange={(e) => dictationStore.updateSettings({ silenceTimeout: e.target.checked })}
                    />
                    <span className="checkbox-label">Stop after 60 seconds of silence</span>
                </label>
                <p className="control-description setting-detail">
                    Automatically stop live dictation when no speech is detected for one minute.
                </p>
            </div>

            <div className="setting-group">
                <div className="control-header">
                    <h3>Text Formatting</h3>
                </div>
                <p className="control-description setting-detail">
                    Live punctuation is handled by Whisper chunk decoding and boundary merge rules.
                    No separate punctuation model is required.
                </p>
                <p className="control-description setting-detail">
                    Active live engine: {String(liveEngine).toUpperCase()}
                </p>
            </div>
        </div>
    );
});
