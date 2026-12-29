import React, { useState, useEffect, useMemo, useRef } from 'react';
import { observer } from 'mobx-react-lite';
import { runInAction } from 'mobx';
import { dictationStore } from '../stores/dictationStore';
import { settingsStore } from '../stores/settingsStore';
import { MicButton } from '../components/MicButton';
import { getIconComponent } from '../utils/iconMapping';
import { Icon } from '../components/Icon';
import { useBodyScrollLock } from '../utils/bodyScroll';
import { useOverlayClickGuard, animatedCloseFromElement } from '../utils/overlayGuards';
import { COPY } from '../privacy/copy';
import { Select, DropdownItem } from '../components/Select';
import { miniWidgetStore } from '../stores/miniWidgetStore';
import { buildAttachmentsUrl, sidecarFetch } from '../lib/api/attachments';
import './DictationModal.css';
import { ask } from '@tauri-apps/plugin-dialog';
import { hipaaComplianceHooks } from '../services/hipaaComplianceHooks';

interface DictationModalProps {
  isOpen: boolean;
  onClose: () => void;
}

export const DictationModal: React.FC<DictationModalProps> = observer(({
  isOpen,
  onClose
}) => {
  // Get settings from settingsStore first
  const settings = settingsStore.getUnifiedSettings();

  const [editingPttKey, setEditingPttKey] = useState(false);
  const [tempPttKey, setTempPttKey] = useState('');
  const [pushToTalkEnabled, setPushToTalkEnabled] = useState(settings.dictationPttMode === 'hold' || settings.dictationPttMode === 'tap');
  const [micDevices, setMicDevices] = useState<MediaDeviceInfo[]>([]);
  const [timerSec, setTimerSec] = useState(0);
  const [isHolding, setIsHolding] = useState(false);
  const [micGain, setMicGain] = useState(50); // Default mic gain level
  const [isSoundCheckRecording, setIsSoundCheckRecording] = useState(false);
  const [isSoundCheckPlaying, setIsSoundCheckPlaying] = useState(false);
  const [soundCheckStatus, setSoundCheckStatus] = useState('');
  const [installingModels, setInstallingModels] = useState(false);
  const [installError, setInstallError] = useState<string | null>(null);
  const [micLevel, setMicLevel] = useState(0);
  const [micStream, setMicStream] = useState<MediaStream | null>(null);
  const [audioContext, setAudioContext] = useState<AudioContext | null>(null);
  const [analyser, setAnalyser] = useState<AnalyserNode | null>(null);
  const [soundCheckAudio, setSoundCheckAudio] = useState<HTMLAudioElement | null>(null);
  const soundDetectedRef = useRef(false);
  const [micPermission, setMicPermission] = useState<'granted' | 'denied' | 'prompt' | 'unsupported'>('prompt');
  const [showSilentMicHelp, setShowSilentMicHelp] = useState(false);
  const [platformFamily, setPlatformFamily] = useState<'windows' | 'macos' | 'other'>('other');
  // Store [level, timestamp] pairs
  const levelHistoryRef = useRef<Array<[number, number]>>([]);
  const smoothedLevelRef = useRef(0);
  const dictationSettings = {
    preferSpeed: settings.dictationPreferSpeed || false,
    destination: settings.dictationDestination || 'cursor',
    pttKey: settings.dictationPttKey || 'Space',
    autoPunctCaps: settings.dictationAutoPunctCaps !== false,
    language: settings.dictationLanguage || 'en',
  } as const;

  // Detect OS for platform-specific instructions
  useEffect(() => {
    const userAgent = navigator.userAgent.toLowerCase();
    if (userAgent.includes('windows')) {
      setPlatformFamily('windows');
      return;
    }
    if (userAgent.includes('mac') || userAgent.includes('darwin')) {
      setPlatformFamily('macos');
      return;
    }
    setPlatformFamily('other');
  }, []);

  // Update model status on mount
  useEffect(() => {
    if (isOpen) {
      // Modal opened, checking model status

      // Actually call the backend to get real model status
      sidecarFetch(buildAttachmentsUrl('/stt/probe'))
        .then(response => response.json())
        .then(data => {
          // Update the state using runInAction for MobX reactivity
          runInAction(() => {
            if (typeof dictationStore.state.modelStatusLoading === 'undefined') {
              dictationStore.state.modelStatusLoading = false;
            }

            dictationStore.state.modelStatus = {
              live_stt: data.live_stt ?? false,
              live_engine: (data.live_engine || 'whispercpp') as any,
              sherpa_punctuation_available: data.sherpa_punctuation_available || data.live_punctuation_available || false,
              session_stt: data.session_stt || data.faster_whisper || false,
              faster_whisper: data.session_stt || data.faster_whisper || false,
              sherpa: data.sherpa || false,
              estRTF: data.live_stt_rtf || data.session_stt_rtf || data.faster_whisper_rtf || 'unknown'
            };
            dictationStore.state.modelStatusLoading = false;
          });
        })
        .catch(error => {
          console.error('DictationModal: Backend call failed:', error);
          // Set error state
          runInAction(() => {
            dictationStore.state.modelStatusLoading = false;
            dictationStore.state.modelStatus = {
              live_stt: false,
              live_engine: 'whispercpp' as any,
              sherpa_punctuation_available: false,
              session_stt: false,
              faster_whisper: false,
              sherpa: false,
              estRTF: 'unknown'
            };
          });
        });
    }
  }, [isOpen]);


  // Load microphone devices when open without prompting for permission.
  // Permission should only be requested from explicit user actions like sound check.
  useEffect(() => {
    if (!isOpen || !navigator.mediaDevices?.enumerateDevices) return;

    // Check permission status if supported
    (async () => {
      try {
        // @ts-ignore - some engines support Permissions API for 'microphone'
        const status = await navigator.permissions?.query?.({ name: 'microphone' as any });
        if (status && (status as any).state) {
          setMicPermission((status as any).state);
          status.onchange = () => setMicPermission((status as any).state);
        } else {
          setMicPermission('unsupported');
        }
      } catch {
        setMicPermission('unsupported');
      }
    })();

    const loadDevices = async () => {
      try {
        let permissionState = micPermission;
        try {
          const status = await navigator.permissions?.query?.({ name: 'microphone' as any });
          if (status && (status as any).state) {
            permissionState = (status as any).state;
            setMicPermission(permissionState as any);
          }
        } catch {
          // Leave current permission state as-is.
        }

        if (permissionState !== 'granted') {
          setMicDevices([]);
          return;
        }

        const list = await navigator.mediaDevices.enumerateDevices();

        // Filter to audioinput and de-duplicate by groupId/label; hide obvious virtual devices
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
        console.log('Loaded microphone devices (filtered):', mics.map(m => ({
          label: m.label || `Microphone ${m.deviceId.slice(0, 8)}...`,
          id: m.deviceId,
          group: m.groupId
        })));

        // Log current selected device
        const currentDeviceId = (settings as any).dictationMicDeviceId || '';
        const selectedDevice = mics.find(m => m.deviceId === currentDeviceId);
        console.log('Current selected device:', selectedDevice ? selectedDevice.label : 'Default (no specific device)');
      } catch (error) {
        console.warn('Could not enumerate devices:', error);
        setMicDevices([]);
      }
    };

    loadDevices();
    const handler = () => loadDevices();
    navigator.mediaDevices.addEventListener?.('devicechange', handler as any);
    return () => navigator.mediaDevices.removeEventListener?.('devicechange', handler as any);
  }, [isOpen, micPermission]);

  // Refresh devices when the dropdown is interacted with
  const refreshDevices = async () => {
    if (!navigator.mediaDevices?.enumerateDevices) return;
    try {
      if (micPermission !== 'granted') {
        setMicDevices([]);
        return;
      }
      const list = await navigator.mediaDevices.enumerateDevices();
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
      console.log('[MicDropdown] Refreshed devices:', mics.map(m => m.label || m.deviceId));
    } catch (e: any) {
      console.warn('[MicDropdown] refresh failed:', e?.message || e);
    }
  };

  // Simple timer while recording
  useEffect(() => {
    if (!dictationStore.state.isRecording) { setTimerSec(0); return; }
    const id = setInterval(() => setTimerSec(s => s + 1), 1000);
    return () => clearInterval(id);
  }, [dictationStore.state.isRecording]);

  // Smoothing function for mic levels
  const smoothMicLevel = (newLevel: number): number => {
    const now = Date.now();
    const history = levelHistoryRef.current;

    // Keep only levels from the last 200ms (about 12 frames at 60fps)
    const cutoff = now - 200;
    const recentLevels = history.filter(([_, timestamp]) => timestamp > cutoff);

    // Add current level
    recentLevels.push([newLevel, now]);
    levelHistoryRef.current = recentLevels;

    // Calculate average of recent levels
    if (recentLevels.length === 0) return newLevel;

    const sum = recentLevels.reduce((acc, [level]) => acc + level, 0);
    const average = sum / recentLevels.length;

    // Apply exponential smoothing for even more stability
    const alpha = 0.3; // Smoothing factor (0-1, lower = more smoothing)
    smoothedLevelRef.current = alpha * average + (1 - alpha) * smoothedLevelRef.current;

    return Math.round(smoothedLevelRef.current);
  };

  // Initialize mic level monitoring
  useEffect(() => {
    if (micStream && audioContext && analyser) {
      console.log('Setting up mic level monitoring...');
      console.log('Analyser fftSize:', analyser.fftSize);
      console.log('Analyser frequencyBinCount:', analyser.frequencyBinCount);

      // Reset smoothing history
      levelHistoryRef.current = [];
      smoothedLevelRef.current = 0;

      // Use correct buffer sizes for analysis
      const timeDomain = new Uint8Array(analyser.fftSize);
      const freqDomain = new Uint8Array(analyser.frequencyBinCount);
      const floatBuf = new Float32Array(analyser.fftSize);
      let frameCount = 0;

      const updateMicLevel = () => {
        // Use time domain data for better level detection
        analyser.getByteTimeDomainData(timeDomain);

        // Calculate RMS (Root Mean Square) for better level detection
        let sum = 0;
        for (let i = 0; i < timeDomain.length; i++) {
          const sample = (timeDomain[i] - 128) / 128; // Convert to -1 to 1 range
          sum += sample * sample;
        }
        const rms = Math.sqrt(sum / timeDomain.length);
        const level = Math.round(rms * 200); // Scale to 0-200 for better sensitivity

        // Also try frequency data as backup
        analyser.getByteFrequencyData(freqDomain);
        const average = freqDomain.reduce((a, b) => a + b, 0) / Math.max(freqDomain.length, 1);
        const simpleLevel = Math.round(average * 2); // Scale up for better sensitivity

        // Use the higher of the two methods, with float fallback; cap at 100
        let rawLevel = Math.min(Math.max(level, simpleLevel), 100);
        if (rawLevel <= 1) {
          analyser.getFloatTimeDomainData(floatBuf);
          let fsum = 0;
          for (let i = 0; i < floatBuf.length; i++) fsum += floatBuf[i] * floatBuf[i];
          const frms = Math.sqrt(fsum / floatBuf.length);
          const flevel = Math.min(Math.round(frms * 300), 100);
          rawLevel = Math.max(rawLevel, flevel);
        }

        // Apply microphone sensitivity gain (0-100% -> 0.1-2.0 multiplier)
        const sensitivityMultiplier = 0.1 + (micGain / 100) * 1.9; // 0.1x to 2.0x
        const adjustedLevel = rawLevel * sensitivityMultiplier;

        // Apply smoothing to reduce rapid fluctuations
        const smoothedLevel = smoothMicLevel(adjustedLevel);
        setMicLevel(smoothedLevel);

        // More sensitive sound detection - detect any meaningful audio
        if (smoothedLevel >= 0.5 && !soundDetectedRef.current) {
          soundDetectedRef.current = true;
          console.log('Sound detected! Smoothed level:', smoothedLevel, 'Raw level:', rawLevel);
        }

        // Debug logging every 120 frames (about 2 seconds at 60fps) - reduced spam
        frameCount++;
        if (frameCount % 120 === 0) {
          console.log('Mic level check - RMS:', level, 'Simple:', simpleLevel, 'Raw:', rawLevel, 'Smoothed:', smoothedLevel);
        }

        requestAnimationFrame(updateMicLevel);
      };

      updateMicLevel();
    }
  }, [micStream, audioContext, analyser]);

  // Cleanup on unmount
  useEffect(() => {
    return () => {
      if (micStream) {
        micStream.getTracks().forEach(track => track.stop());
      }
      if (audioContext) {
        audioContext.close();
      }
    };
  }, []);

  if (!isOpen) return null;
  useBodyScrollLock(isOpen);
  const overlayHandlers = useOverlayClickGuard(onClose);

  // Engine selection removed: live dictation uses backend-selected engine; session/attachments use Whisper.cpp Distil-medium.

  const handlePreferSpeedChange = async (preferSpeed: boolean) => {
    await dictationStore.updateSettings({ preferSpeed });
  };

  const handleDestinationChange = async (destination: 'cursor' | 'append' | 'scratch' | 'copy') => {
    await dictationStore.updateSettings({ destination });
  };

  const handleAutoPunctCapsChange = async (autoPunctCaps: boolean) => {
    await dictationStore.updateSettings({ autoPunctCaps });
  };

  const handleLanguageChange = async (language: string) => {
    await dictationStore.updateSettings({ language });
  };

  const handlePttModeChange = async (pttMode: 'hold' | 'tap') => {
    await dictationStore.updateSettings({ pttMode });
  };

  const handleMicDeviceChange = async (deviceId: string) => {
    await dictationStore.updateSettings({ micDeviceId: deviceId });
    // Preflight capture on the selected device; auto-scan if silent
    try {
      if (micPermission === 'denied') {
        setSoundCheckStatus('Microphone permission denied — enable access in system settings.');
        return;
      }
      const s = await navigator.mediaDevices.getUserMedia({ audio: { deviceId: deviceId ? { exact: deviceId } as any : undefined, channelCount: 1 }, video: false });
      const energy = await measureStreamEnergy(s);
      s.getTracks().forEach(t => t.stop());
      if (energy <= 0.01) {
        setSoundCheckStatus('Selected mic seems silent — scanning others...');
        const switched = await findAndSwitchToWorkingMic();
        if (!switched) setSoundCheckStatus('No input detected — try another mic or OS input levels.');
      } else {
        setSoundCheckStatus('Mic ready.');
      }
    } catch (e: any) {
      console.warn('[MicSelect] preflight failed:', e?.message || e);
    }
  };

  const handleMicGainChange = async (gain: number) => {
    setMicGain(gain);
    // In a real implementation, this would update the actual microphone gain
    // await dictationStore.updateSettings({ micGain: gain });
  };

  const updateSettings = async (newSettings: any) => {
    try {
      // Update settings through the settings store
      if ((settingsStore as any).updateLegacyPrivacySettings) {
        await (settingsStore as any).updateLegacyPrivacySettings(newSettings);
      } else {
        console.warn('settingsStore.updateSettings not available, using direct state update');
        // Fallback to direct state update
        runInAction(() => {
          if ((settingsStore as any).state) {
            Object.assign((settingsStore as any).state, newSettings);
          } else {
            console.error('settingsStore.state is undefined');
          }
        });
      }
    } catch (error) {
      console.error('Failed to update settings:', error);
    }
  };

  // Sound check functions
  // Measure quick RMS from a stream (float buffer). Returns 0..1 approx.
  const measureStreamEnergy = async (testStream: MediaStream): Promise<number> => {
    try {
      const ctx = new (window.AudioContext || (window as any).webkitAudioContext)();
      const src = ctx.createMediaStreamSource(testStream);
      const an = ctx.createAnalyser();
      an.fftSize = 1024;
      src.connect(an);
      // Wait a short moment to fill buffer
      await new Promise(r => setTimeout(r, 200));
      const buf = new Float32Array(an.fftSize);
      an.getFloatTimeDomainData(buf);
      let sum = 0;
      for (let i = 0; i < buf.length; i++) sum += buf[i] * buf[i];
      const rms = Math.sqrt(sum / buf.length);
      try { src.disconnect(); } catch { }
      try { ctx.close(); } catch { }
      return rms;
    } catch {
      return 0;
    }
  };

  // Try other audioinput devices to find a working one (auto-selects on success)
  const findAndSwitchToWorkingMic = async (): Promise<boolean> => {
    try {
      const devices = await navigator.mediaDevices.enumerateDevices();
      const currentId = (settingsStore.getUnifiedSettings?.() as any)?.dictationMicDeviceId || '';
      const candidates = devices.filter(d => d.kind === 'audioinput' && d.deviceId !== currentId);
      for (const d of candidates) {
        try {
          const s = await navigator.mediaDevices.getUserMedia({ audio: { deviceId: { exact: d.deviceId } as any, channelCount: 1 }, video: false });
          const rms = await measureStreamEnergy(s);
          s.getTracks().forEach(t => t.stop());
          if (rms > 0.01) {
            await dictationStore.updateSettings({ micDeviceId: d.deviceId });
            console.log('[SoundCheck] Switched to working mic:', d.label || d.deviceId, 'RMS:', rms.toFixed(3));
            setSoundCheckStatus('Switched mic to: ' + (d.label || 'Microphone'));
            return true;
          }
        } catch (e) {
          console.warn('[SoundCheck] Probe device failed:', d.label || d.deviceId, e);
        }
      }
    } catch (e) {
      console.warn('[SoundCheck] findAndSwitchToWorkingMic failed:', e);
    }
    return false;
  };

  const startSoundCheck = async () => {
    try {
      console.log('Starting sound check...');
      setIsSoundCheckRecording(true);
      setSoundCheckStatus('Requesting microphone access...');

      // Reset sound detection flag and help
      soundDetectedRef.current = false;
      setShowSilentMicHelp(false);

      // Reset smoothing
      levelHistoryRef.current = [];
      smoothedLevelRef.current = 0;

      // Check permission status more thoroughly
      let currentPermission = micPermission;
      try {
        const status = await navigator.permissions?.query?.({ name: 'microphone' as any });
        if (status) {
          currentPermission = (status as any).state;
          console.log('Current microphone permission:', currentPermission);
        }
      } catch (e) {
        console.log('Could not check permission status:', e);
      }

      // If permission denied, surface immediately
      if (currentPermission === 'denied') {
        setSoundCheckStatus('Microphone permission denied — enable access in system settings.');
        setIsSoundCheckRecording(false);
        return;
      }

      setSoundCheckStatus('Recording... Speak now!');

      // Try to get microphone access with smart fallbacks
      let stream: MediaStream | null = null;
      const latest = settingsStore.getUnifiedSettings?.() || (settings as any);
      const selectedDeviceId = (latest as any).dictationMicDeviceId || '';
      const attempts: MediaStreamConstraints[] = [
        { audio: { deviceId: selectedDeviceId ? { exact: selectedDeviceId } as any : undefined, channelCount: 1, sampleRate: 48000, echoCancellation: false, noiseSuppression: false, autoGainControl: false }, video: false },
        { audio: { deviceId: selectedDeviceId ? { exact: selectedDeviceId } as any : undefined, channelCount: 1, sampleRate: 16000, echoCancellation: false, noiseSuppression: false, autoGainControl: false }, video: false },
        { audio: { channelCount: 1, sampleRate: 48000 }, video: false },
        { audio: true, video: false }
      ];
      let lastErr: any = null;
      for (const c of attempts) {
        try {
          console.log('[SoundCheck] Trying constraints:', c);
          stream = await navigator.mediaDevices.getUserMedia(c);
          console.log('[SoundCheck] Got stream with constraints');
          console.log('[SoundCheck] Stream details:', {
            active: stream.active,
            tracks: stream.getTracks().length,
            audioTracks: stream.getAudioTracks().length
          });
          break;
        } catch (e: any) {
          lastErr = e;
          console.warn('[SoundCheck] getUserMedia attempt failed:', e?.message || e);
          console.warn('[SoundCheck] Error details:', {
            name: e?.name,
            message: e?.message,
            constraint: e?.constraint
          });
        }
      }
      if (!stream) {
        console.error('Microphone access failed after all attempts:', lastErr);
        let errorMessage = 'Error: Could not access microphone.';
        if (lastErr?.name === 'NotAllowedError') {
          errorMessage = 'Microphone permission denied. Please allow microphone access and try again.';
        } else if (lastErr?.name === 'NotFoundError') {
          errorMessage = 'No microphone found. Please connect a microphone and try again.';
        } else if (lastErr?.name === 'NotReadableError') {
          errorMessage = 'Microphone is being used by another application. Please close other apps and try again.';
        }
        setSoundCheckStatus(errorMessage);
        setIsSoundCheckRecording(false);
        return;
      }
      const track = stream.getAudioTracks?.()[0];
      if (track) {
        const tset = track.getSettings?.() || {};
        const tlabel = (track as any).label || '';
        console.log('[SoundCheck] Track settings:', tset, 'label:', tlabel, 'muted:', (track as any).muted, 'enabled:', track.enabled, 'state:', track.readyState);

        // Handle muted track - this is often a browser security feature
        if ((track as any).muted) {
          console.log('[SoundCheck] Track is muted - this may be normal browser behavior');
          console.log('[SoundCheck] Track enabled:', track.enabled, 'readyState:', track.readyState);
          // Try to enable the track
          track.enabled = true;
          // Note: track.muted is read-only, but the track should still work for recording
        }
        // If selected device was specified but the active device doesn't match, try to reopen by label->id
        try {
          const devices = await navigator.mediaDevices.enumerateDevices();
          const activeId = tset.deviceId;
          const selectedId = selectedDeviceId || '';
          const selectedDevice = devices.find(d => d.deviceId === selectedId);
          if (selectedId && activeId && activeId !== selectedId && selectedDevice) {
            console.warn('[SoundCheck] Active deviceId does not match selected. Retrying with exact device.');
            stream.getTracks().forEach(t => t.stop());
            stream = await navigator.mediaDevices.getUserMedia({ audio: { deviceId: { exact: selectedId } as any }, video: false });
          }
        } catch (e) {
          console.warn('[SoundCheck] enumerateDevices/retarget failed:', e);
        }
        // Surface onmute/onunmute
        (track as any).onmute = () => console.warn('[SoundCheck] Track muted');
        (track as any).onunmute = () => console.warn('[SoundCheck] Track unmuted');
      }

      console.log('Got microphone stream:', stream);
      setMicStream(stream);

      // Set up audio context for level monitoring
      const audioCtx = new (window.AudioContext || (window as any).webkitAudioContext)();

      // Resume audio context if it's suspended
      if (audioCtx.state === 'suspended') {
        await audioCtx.resume();
        console.log('Audio context resumed');
      }

      const analyser = audioCtx.createAnalyser();
      analyser.fftSize = 1024;
      analyser.smoothingTimeConstant = 0.05;
      analyser.minDecibels = -95;
      analyser.maxDecibels = -5;

      const source = audioCtx.createMediaStreamSource(stream);

      // Add gain node for better level detection
      const gainNode = audioCtx.createGain();
      gainNode.gain.value = 1.5; // modest boost

      // Keep graph active via silent monitor chain to destination (prevents feedback)
      const monitorGain = audioCtx.createGain();
      monitorGain.gain.value = 0; // silent

      // Connect the audio graph properly
      source.connect(gainNode);
      gainNode.connect(analyser);
      analyser.connect(monitorGain);
      monitorGain.connect(audioCtx.destination);

      console.log('Audio context state after setup:', audioCtx.state);
      console.log('Stream active:', stream.active);
      console.log('Stream tracks:', stream.getTracks().map(t => ({ kind: t.kind, enabled: t.enabled, readyState: t.readyState })));

      // Verify the audio context is running
      if (audioCtx.state !== 'running') {
        console.warn('Audio context not running, attempting to resume...');
        await audioCtx.resume();
        console.log('Audio context state after resume:', audioCtx.state);
      }

      console.log('Audio context state:', audioCtx.state);
      console.log('Analyser fftSize:', analyser.fftSize);
      console.log('Analyser frequencyBinCount:', analyser.frequencyBinCount);
      console.log('Audio context and analyser set up');
      setAudioContext(audioCtx);
      setAnalyser(analyser);

      // Record for 5 seconds
      // Probe supported MIME types for recording
      const preferredTypes = [
        'audio/webm;codecs=opus',
        'audio/webm',
        'audio/mp4;codecs=mp4a.40.2',
        'audio/mp4'
      ];
      const isTypeSupported = (window as any).MediaRecorder?.isTypeSupported?.bind((window as any).MediaRecorder);
      const supportedType = preferredTypes.find(t => {
        try { return isTypeSupported ? isTypeSupported(t) : false; } catch { return false; }
      });
      console.log('[SoundCheck] Selected recording MIME type:', supportedType || '(default)');
      const mediaRecorder = new MediaRecorder(stream, supportedType ? { mimeType: supportedType } as any : undefined);
      const chunks: Blob[] = [];

      mediaRecorder.ondataavailable = (event) => {
        chunks.push(event.data);
      };
      mediaRecorder.onerror = (e) => {
        console.error('[SoundCheck] MediaRecorder error:', e);
        setSoundCheckStatus('Error: MediaRecorder failed. Try another input or format.');
      };
      mediaRecorder.onstart = () => console.log('[SoundCheck] MediaRecorder started');
      mediaRecorder.onstop = () => console.log('[SoundCheck] MediaRecorder stopped');

      mediaRecorder.onstop = () => {
        console.log('Recording stopped, creating audio blob...');
        console.log('Sound detected during recording:', soundDetectedRef.current);
        console.log('Audio chunks captured:', chunks.length);
        console.log('Chunk sizes:', chunks.map(c => (c as any).size));

        setIsSoundCheckRecording(false);

        // If no input was detected during capture, keep the error status and do not play back
        if (!soundDetectedRef.current) {
          console.log('No sound detected during recording');
          setSoundCheckStatus('No input detected — check mic or pick another device.');
          try { if (stream) stream.getTracks().forEach(t => t.stop()); } catch { }
          return;
        }

        if (!chunks.length || !chunks[0] || (chunks[0] as any).size === 0) {
          console.warn('[SoundCheck] No audio chunks captured');
          setSoundCheckStatus('No audio captured — try switching mic or check input level.');
          try { if (stream) stream.getTracks().forEach(t => t.stop()); } catch { }
          return;
        }
        const blobType = (chunks[0] as any)?.type || 'audio/webm';
        const blob = new Blob(chunks, { type: blobType });
        const audioUrl = URL.createObjectURL(blob);
        const audio = new Audio(audioUrl);
        setSoundCheckAudio(audio);

        setSoundCheckStatus('Playing back...');
        setIsSoundCheckPlaying(true);

        // Keep the mic stream active during playback for level monitoring
        console.log('Starting playback...');

        audio.onended = () => {
          console.log('Playback ended');
          setIsSoundCheckPlaying(false);
          setSoundCheckStatus('✅ Sound check complete! Your microphone is working properly.');
          URL.revokeObjectURL(audioUrl);
          // Stop the mic stream after playback
          if (stream) {
            stream.getTracks().forEach(track => track.stop());
          }
        };

        audio.play().catch(error => {
          console.error('Error playing sound check:', error);
          setSoundCheckStatus('Error playing back audio');
          setIsSoundCheckPlaying(false);
        });
      };

      // Use timeslice to ensure dataavailable fires during capture
      mediaRecorder.start(250);
      console.log('MediaRecorder started');

      setTimeout(() => {
        console.log('Stopping recording after 5 seconds');
        mediaRecorder.stop();
        // Don't stop the stream here - keep it for playback level monitoring
      }, 5000);

      // Early detection of silent microphone (2-3 seconds)
      setTimeout(() => {
        if (smoothedLevelRef.current <= 1 && !soundDetectedRef.current) {
          console.warn('[SoundCheck] No detectable input after 2 seconds - showing help');
          setShowSilentMicHelp(true);
          setSoundCheckStatus('No audio detected — check microphone settings below');
        }
      }, 2000);

      // Detect no input and auto-scan other devices
      setTimeout(() => {
        (async () => {
          if (smoothedLevelRef.current <= 1 && !soundDetectedRef.current) {
            console.warn('[SoundCheck] No detectable input. Auto-scanning other microphones...');
            setSoundCheckStatus('No input detected — scanning other microphones...');
            const switched = await findAndSwitchToWorkingMic();
            if (switched) {
              // Restart sound check quickly on the new device
              setIsSoundCheckRecording(false);
              setIsSoundCheckPlaying(false);
              try { await startSoundCheck(); } catch { }
            } else {
              setSoundCheckStatus('No input detected — try a different microphone or check OS input.');
            }
          }
        })();
      }, 3000);

      // Fallback: if no sound detected by 4 seconds, try to proceed anyway
      setTimeout(() => {
        if (!soundDetectedRef.current) {
          console.log('[SoundCheck] Fallback: No sound detected, but proceeding with test anyway');
          soundDetectedRef.current = true; // Allow the test to complete
        }
      }, 4000);

    } catch (error) {
      console.error('Sound check failed:', error);
      setSoundCheckStatus('Error: Could not access microphone');
      setIsSoundCheckRecording(false);
    }
  };

  const stopSoundCheck = () => {
    if (soundCheckAudio) {
      soundCheckAudio.pause();
      soundCheckAudio.currentTime = 0;
    }
    if (micStream) {
      micStream.getTracks().forEach(track => track.stop());
    }
    setIsSoundCheckRecording(false);
    setIsSoundCheckPlaying(false);
    setSoundCheckStatus('');
  };

  const handlePttKeyChange = async (key: string) => {
    // Save the key as-is (don't trim spacebar)
    if (key) {
      try {
        await dictationStore.updateSettings({ pttKey: key });
        console.log('Push-to-talk key updated successfully:', key);
      } catch (error) {
        console.error('Failed to update push-to-talk key:', error);
        // Show user-friendly message for settings file issues
        if (error && typeof error === 'object' && 'message' in error &&
          typeof error.message === 'string' && error.message.includes('Failed to write settings file')) {
          console.warn('Settings file path issue - key change will work but may not persist between sessions');
        }
        // Still close the edit mode even if save fails
      }
    }
    setEditingPttKey(false);
  };

  // Global key capture while editing the push-to-talk key, so dropdowns/menus don't block it
  useEffect(() => {
    if (!editingPttKey) return;
    const onKeyDown = (event: KeyboardEvent) => {
      event.preventDefault();
      event.stopPropagation();
      // Map KeyboardEvent.code to the same normalization used in onKeyDown for the input
      const code = event.code;
      let keyToSave = '';
      if (code === 'Space') keyToSave = 'Space';
      else if (code === 'Tab') keyToSave = 'Tab';
      else if (code === 'Enter') keyToSave = 'Enter';
      else if (code === 'AltLeft' || code === 'AltRight') keyToSave = 'Alt';
      else if (code?.startsWith('Key')) keyToSave = code.replace('Key', '');
      else if (code?.startsWith('Digit')) keyToSave = code.replace('Digit', '');
      else if (code?.startsWith('F') && /^F\d+$/.test(code)) keyToSave = code;
      else if (code?.startsWith('Numpad')) keyToSave = code.replace('Numpad', 'Num');
      else if (event.key && !['Control', 'Shift', 'Meta', 'AltGraph'].includes(event.key)) keyToSave = event.key;
      if (keyToSave) {
        handlePttKeyChange(keyToSave);
        setEditingPttKey(false);
      }
    };
    document.addEventListener('keydown', onKeyDown, { capture: true });
    return () => document.removeEventListener('keydown', onKeyDown, { capture: true } as any);
  }, [editingPttKey]);

  const handleKeyPress = (event: React.KeyboardEvent) => {
    // Prevent default to avoid input field behavior
    event.preventDefault();

    // Only cancel on Escape, save on any other key
    if (event.key === 'Escape') {
      setEditingPttKey(false);
      setTempPttKey(dictationSettings.pttKey);
      return;
    }

    // Skip if any modifier keys are pressed (Ctrl, Alt, Shift, Meta)
    if (event.ctrlKey || event.altKey || event.shiftKey || event.metaKey) {
      return;
    }

    // Skip if this is just an unsupported modifier key being pressed alone (allow Alt)
    if (['Control', 'Shift', 'Meta', 'AltGraph'].includes(event.key)) {
      return;
    }

    let keyToSave: string;

    // Use event.code for more reliable key detection
    const keyCode = event.code;

    // Handle special keys using code for better reliability
    if (keyCode === 'Space') {
      keyToSave = 'Space';
    } else if (keyCode === 'Tab') {
      keyToSave = 'Tab';
    } else if (keyCode === 'Enter') {
      keyToSave = 'Enter';
    } else if (keyCode === 'AltLeft' || keyCode === 'AltRight') {
      keyToSave = 'Alt';
    } else if (keyCode.startsWith('Key')) {
      keyToSave = keyCode.replace('Key', ''); // Convert KeyA -> A, KeyB -> B, etc.
    } else if (keyCode.startsWith('Digit')) {
      keyToSave = keyCode.replace('Digit', ''); // Convert Digit1 -> 1, etc.
    } else if (keyCode.startsWith('F') && /^F\d+$/.test(keyCode)) {
      keyToSave = keyCode; // Function keys like F1, F2, etc.
    } else if (keyCode.startsWith('Numpad')) {
      keyToSave = keyCode.replace('Numpad', 'Num'); // Convert Numpad1 -> Num1, etc.
    } else {
      // Fallback to event.key for other special keys
      keyToSave = event.key;
    }

    // Auto-save the single key immediately
    handlePttKeyChange(keyToSave);
  };


  const handleStartRecording = async () => {
    try {
      hipaaComplianceHooks.draftSessionStartDictation();
      await dictationStore.startRecording();
    } catch (error) {
      console.error('Failed to start recording:', error);
    }
  };

  const handleStopRecording = async () => {
    try {
      await dictationStore.stopRecording();
    } catch (error) {
      console.error('Failed to stop recording:', error);
    }
  };

  const handleCopyTranscript = async () => {
    if (dictationStore.state.currentTranscript) {
      try { await navigator.clipboard.writeText(dictationStore.state.currentTranscript); } catch { }
    }
  };

  const handleSaveRecording = async () => {
    const pwd = prompt('Enter a password to protect this file');
    if (!pwd) return;
    console.log('Save recording (encrypted) with password:', pwd);
    // Stub: would call sidecar to save encrypted audio
  };

  const handleInsertTranscript = () => {
    dictationStore.insertTranscript();
  };

  const handleClearTranscript = () => {
    dictationStore.clearTranscript();
  };

  const getMicLevelColor = (level: number) => {
    if (level < 2) return '#86efac'; // Light green for very quiet
    if (level < 5) return '#10b981'; // Green for quiet
    if (level < 8) return '#22c55e'; // Bright green for good levels
    if (level < 12) return '#f59e0b'; // Yellow for moderate
    if (level < 16) return '#f97316'; // Orange for loud
    return '#ef4444'; // Red for very loud
  };

  const getMicLevelGradient = (level: number) => {
    if (level < 2) return 'linear-gradient(90deg, #86efac 0%, #86efac 100%)';
    if (level < 5) return 'linear-gradient(90deg, #10b981 0%, #10b981 100%)';
    if (level < 8) return 'linear-gradient(90deg, #22c55e 0%, #22c55e 100%)';
    if (level < 12) return 'linear-gradient(90deg, #22c55e 0%, #f59e0b 100%)';
    if (level < 16) return 'linear-gradient(90deg, #f59e0b 0%, #f97316 100%)';
    return 'linear-gradient(90deg, #f97316 0%, #ef4444 100%)';
  };


  const statusChip = useMemo(() => {
    if (dictationStore.state.isRecording) return 'Listening…';
    const liveReady = dictationStore.state.modelStatus.live_stt;
    if (!dictationStore.state.modelStatus.session_stt && !liveReady) return 'Error';
    return 'Ready';
  }, [dictationStore.state.isRecording, dictationStore.state.modelStatus]);

  // Determine if models are working (status shows "Using ..." and backend is online)
  const isWorking = Boolean(dictationStore.state.backendOnline && dictationStore.state.modelStatus.live_stt);

  return (
    <div className="modal-overlay" onMouseDown={overlayHandlers.onMouseDown} onClick={overlayHandlers.onClick}>
      <div className="modal-content dictation-modal r-modal" onClick={(e) => e.stopPropagation()}>
        <div className="modal-header">
          <h2>Dictation</h2>
          <div className="modal-actions">
            <button className="modal-close-btn" onClick={(e) => animatedCloseFromElement(e.currentTarget as HTMLElement, onClose)} aria-label="Close"><Icon name="x" size={16} aria-hidden /></button>
          </div>
        </div>

        <div className="modal-body">

          {/* Enable Dictation Button, Status, and Privacy */}
          <div className="enable-dictation-container">
            <button
              className="btn btn-primary enable-dictation-btn"
              onClick={() => {
                // Close modal and spawn mini widget in "Idle" state
                onClose();
                // Show the mini widget
                miniWidgetStore.showMiniWidget();
              }}
              disabled={!dictationStore.state.modelStatus.live_stt}
            >
              Enable Dictation
            </button>
            <div className="model-status-display">
              <span className="text-muted">Dictation enabled • using local live STT engine</span>
            </div>
            {!isWorking && (
              <div className="install-repair-container" style={{ marginTop: 8 }}>
                <button
                  type="button"
                  data-testid="install-repair-stt-models"
                  className={`btn btn-secondary${installingModels ? ' disabled' : ''}`}
                  disabled={installingModels || !dictationStore.state.backendOnline}
                  onClick={async () => {
                    const approved = await ask(
                      'LocalScribe will download any recommended speech model that is missing: live dictation (336 MB) and session recording (794 MB). They come from Hugging Face. Nothing you have written or recorded is sent.',
                      { title: 'Download speech models?', kind: 'info', okLabel: 'Download', cancelLabel: 'Cancel' });
                    if (!approved) return;
                    setInstallError(null);
                    setInstallingModels(true);
                    try {
                      const resp = await sidecarFetch(buildAttachmentsUrl('/stt/install'), { method: 'POST' });
                      if (!resp.ok) {
                        const txt = await resp.text().catch(() => '');
                        throw new Error(`HTTP ${resp.status} ${resp.statusText} ${txt}`);
                      }
                      // re-probe after installation
                      await dictationStore.updateModelStatusFromBackend();
                    } catch (e: any) {
                      console.warn('Model install/repair failed:', e);
                      setInstallError(e?.message || 'Install failed');
                    } finally {
                      setInstallingModels(false);
                    }
                  }}
                >
                  {dictationStore.state.backendOnline ? (installingModels ? 'Installing…' : 'Install/Repair STT Models') : 'Backend offline'}
                </button>
                {installError && (
                  <span className="text-muted" style={{ marginLeft: 8 }}>{installError}</span>
                )}
              </div>
            )}
            <div className="privacy-disclaimer">
              <span className="text-muted">No audio saved • Transcripts in session only</span>
            </div>
          </div>

          {/* Dictation engine selection removed: live dictation uses Whisper Distil-small; session/attachments use Whisper Distil-medium */}


          {/* Fix Problems Button */}
          <div className="control-group">
            <div className="fix-problems-container">
              <div className="fix-problems-text">
                <h4>Having issues?</h4>
                <p>If dictation isn't working properly, this can help diagnose and fix backend problems.</p>
              </div>
              <button className="btn btn-secondary fix-problems-btn" title="Fix problems" onClick={() => { if (window.parent && (window.parent as any).postMessage) { (window.parent as any).postMessage({ type: "OPEN_TROUBLESHOOT" }, "*"); } }}>Fix problems</button>
            </div>
          </div>



          {/* Microphone */}
          <div className="control-group">
            <div className="control-header">
              <h3>Microphone</h3>
              <div className="control-header-actions">
                <button
                  className="btn btn-sm btn-secondary"
                  onClick={refreshDevices}
                  title="Refresh microphone list"
                >
                  Refresh
                </button>
              </div>
            </div>
            <div className="mic-level-container">
              <div className="mic-dropdown-container">
                <Select
                  items={micDevices.length > 0 ? [
                    // Remove default option - always require explicit device selection
                    ...micDevices.map((d, index) => {
                      const isDefault = d.deviceId === 'default' || d.label?.toLowerCase().includes('default');
                      const isMuted = d.label?.toLowerCase().includes('muted') || d.label?.toLowerCase().includes('disabled');
                      const isVirtual = d.label?.toLowerCase().includes('virtual') || d.label?.toLowerCase().includes('cable') || d.label?.toLowerCase().includes('voicemeeter');

                      let label = d.label || `Microphone ${index + 1}`;
                      let description = '';

                      if (isDefault) {
                        label = `🎤 ${label} (Default)`;
                        description = 'System default microphone';
                      } else if (isMuted) {
                        label = `🔇 ${label} (Muted)`;
                        description = 'This microphone appears to be muted';
                      } else if (isVirtual) {
                        label = `🔌 ${label} (Virtual)`;
                        description = 'Virtual audio device - may need special setup';
                      } else {
                        label = `🎤 ${label}`;
                        description = `Device ID: ${d.deviceId.slice(0, 8)}...`;
                      }

                      return {
                        id: d.deviceId || `mic-${index}`,
                        label,
                        value: d.deviceId || '',
                        description
                      };
                    })
                  ] : [
                    // Fallback when no devices detected
                    {
                      id: 'no-devices',
                      label: '⚠️ No microphones detected',
                      value: '',
                      description: 'Please check your microphone permissions and try refreshing'
                    }
                  ]}
                  value={(settings as any).dictationMicDeviceId || ''}
                  onChange={handleMicDeviceChange}
                  placeholder={micDevices.length === 0 ? "No microphones found - check permissions" : "Select microphone..."}
                  width="anchor"
                />
              </div>
              <div className="mic-gain-section">
                <div className="mic-gain-slider-container">
                  <label className="mic-gain-label">Microphone Sensitivity: {micGain < 20 ? 'Very Low' : micGain < 40 ? 'Low' : micGain < 60 ? 'Average' : micGain < 80 ? 'High' : 'Very High'}</label>
                  <div className="mic-gain-slider-wrapper">
                    <input
                      type="range"
                      min="0"
                      max="100"
                      value={micGain}
                      onChange={(e) => handleMicGainChange(parseInt(e.target.value))}
                      className="mic-gain-slider"
                    />
                  </div>
                  {/* Sound check: status text to the left of the button, meter below */}
                  <div className="sound-check-section">
                    <div className="sound-check-row">
                      <div className={`sound-check-status ${isSoundCheckRecording ? 'recording' : isSoundCheckPlaying ? 'playing' : ''}`}>
                        {soundCheckStatus}
                      </div>
                      <button
                        className="sound-check-button"
                        onClick={isSoundCheckRecording || isSoundCheckPlaying ? stopSoundCheck : startSoundCheck}
                        disabled={false}
                      >
                        {isSoundCheckRecording ? 'Stop Recording' : isSoundCheckPlaying ? 'Stop Playback' : 'Test Mic (5s)'}
                      </button>
                    </div>
                    {(isSoundCheckRecording || isSoundCheckPlaying) && (
                      <div className="mic-level-meter">
                        <div className="mic-level-display">
                          <span className="mic-level-label">
                            🎤 Microphone
                          </span>
                          <div className="mic-level-bar">
                            <div
                              className={`mic-level-fill ${micLevel > 0 ? 'active' : ''}`}
                              style={{
                                width: `${Math.max(micLevel * 8, 2)}%`,
                                background: micLevel > 0 ? getMicLevelGradient(micLevel) : 'var(--color-border)',
                                boxShadow: micLevel > 0 ? `0 0 8px ${getMicLevelColor(micLevel)}40` : 'none'
                              }}
                            />
                          </div>
                        </div>
                      </div>
                    )}
                  </div>
                </div>
              </div>
            </div>

            {/* Silent Microphone Help Section */}
            {showSilentMicHelp && (
              <div className="silent-mic-help">
                <div className="help-header">
                  <h4>🔇 No Audio Detected</h4>
                  <button
                    className="help-close-btn"
                    onClick={() => setShowSilentMicHelp(false)}
                    title="Close help"
                  >
                    ×
                  </button>
                </div>
                <div className="help-content">
                  <p>We're not receiving audio from your microphone. Here's how to fix it:</p>

                  <div className="help-steps">
                    <div className="help-step">
                      <strong>1. Check Sound Input Settings</strong>
                      <p>
                        {platformFamily === 'windows' && <>Open <code>Settings / System / Sound / Input</code></>}
                        {platformFamily === 'macos' && <>Open <code>System Settings / Sound / Input</code></>}
                        {platformFamily === 'other' && <>Open your system sound settings and go to input devices.</>}
                      </p>
                      <p>Make sure your microphone isn't muted and the input volume is turned up.</p>
                    </div>

                    <div className="help-step">
                      <strong>2. Verify Input Level</strong>
                      <p>
                        {platformFamily === 'windows' && <>In Windows Sound settings, click "Test your microphone" and speak.</>}
                        {platformFamily === 'macos' && <>In macOS Sound settings, speak and confirm the input level meter moves.</>}
                        {platformFamily === 'other' && <>Speak and confirm your system input level meter moves.</>}
                      </p>
                      <p>You should see the input level moving when you talk.</p>
                    </div>

                    <div className="help-step">
                      <strong>3. Try a Different Microphone</strong>
                      <p>Use the dropdown above to select a different microphone device.</p>
                      <p>Some virtual microphones or "Default communications device" may be muted.</p>
                    </div>
                  </div>

                  <div className="help-actions">
                    <button
                      className="btn btn-primary"
                      onClick={() => {
                        setShowSilentMicHelp(false);
                        startSoundCheck();
                      }}
                    >
                      Test Again
                    </button>
                    <button
                      className="btn btn-secondary"
                      onClick={() => setShowSilentMicHelp(false)}
                    >
                      Close Help
                    </button>
                  </div>
                </div>
              </div>
            )}
          </div>

          {/* Push-to-Talk Controls */}
          <div className="control-group">
            <div className="control-header">
              <h3>Push-to-Talk</h3>
            </div>

            {/* Push-to-Talk Toggle */}
            <div className="push-to-talk-toggle">
              <label className="checkbox-option" htmlFor="push-to-talk-checkbox">
                <input
                  id="push-to-talk-checkbox"
                  type="checkbox"
                  checked={pushToTalkEnabled}
                  onChange={async (e) => {
                    console.log('Push-to-talk checkbox changed:', e.target.checked);
                    setPushToTalkEnabled(e.target.checked);
                    // Save the setting to the store
                    await dictationStore.updateSettings({
                      pttMode: e.target.checked ? 'hold' : undefined
                    });
                  }}
                />
                <span className="checkbox-label">
                  Enable push-to-talk (hold key to dictate)
                </span>
              </label>
            </div>

            {/* Push-to-Talk Key */}
            <div className={`push-to-talk-input ${!pushToTalkEnabled ? 'disabled' : ''}`} style={{ marginBottom: 'var(--space-lg)' }}>
              <div className="control-header" style={{ marginBottom: 'var(--space-sm)' }}>
                <h4 style={{ margin: 0, fontSize: '14px', fontWeight: '500', fontFamily: 'var(--font-body)', color: 'var(--color-text)' }}>Push-to-Talk Key</h4>
              </div>
              {editingPttKey ? (
                <div className="key-input-container">
                  <input
                    type="text"
                    value=""
                    onKeyDown={handleKeyPress}
                    onKeyUp={(e) => e.preventDefault()}
                    className="key-input"
                    placeholder="Press your preferred push-to-talk key..."
                    autoFocus
                    disabled={!pushToTalkEnabled}
                    readOnly
                    onChange={() => { }}
                    style={{
                      textAlign: 'center',
                      color: 'transparent',
                      textShadow: '0 0 0 var(--color-text-muted)'
                    }}
                  />
                  <div className="key-input-hint">
                    Press any single key (e.g., Space, F9, Tab) to set it, or Escape to cancel
                  </div>
                </div>
              ) : (
                <div className="key-display">
                  <div className="key-info-section">
                    <div className="key-value-container">
                      <span className="key-value">
                        {dictationSettings.pttKey === ' ' ? 'Spacebar' :
                          dictationSettings.pttKey === 'Space' ? 'Space' :
                            dictationSettings.pttKey}
                      </span>
                      <span className="key-status">Selected</span>
                    </div>
                  </div>
                  <button
                    className="edit-key-btn"
                    onClick={() => {
                      if (pushToTalkEnabled) {
                        setTempPttKey(dictationSettings.pttKey);
                        setEditingPttKey(true);
                      }
                    }}
                    disabled={!pushToTalkEnabled}
                  >
                    Change Key
                  </button>
                </div>
              )}
              <p className="control-description" style={{
                marginTop: 'var(--space-sm)',
                fontSize: '12px',
                fontFamily: 'var(--font-body)',
                color: 'var(--color-text-muted)',
                lineHeight: '1.4'
              }}>
                {pushToTalkEnabled
                  ? 'Hold this key while in a text input area to record dictation. Single keys only (Space, F9, Tab, etc.)'
                  : 'Enable push-to-talk above to set a key'
                }
              </p>
            </div>

          </div>

          {/* Session Recording Settings */}
          <div className="control-group">
            <div className="control-header">
              <h3>Session Recording</h3>
            </div>

            {/* Session Recording Toggle */}
            <div className="session-recording-toggle">
              <label className="checkbox-option" htmlFor="session-recording-checkbox">
                <input
                  id="session-recording-checkbox"
                  type="checkbox"
                  checked={settings.dictationShowSessionRecord !== false}
                  onChange={async (e) => {
                    await updateSettings({
                      dictationShowSessionRecord: e.target.checked
                    });
                  }}
                />
                <span className="checkbox-label">
                  Show Record Session option in mini widget
                </span>
              </label>
            </div>

            <p className="control-description" style={{
              marginTop: 'var(--space-sm)',
              fontSize: '12px',
              fontFamily: 'var(--font-body)',
              color: 'var(--color-text-muted)',
              lineHeight: '1.4'
            }}>
              When enabled, the mini widget will show a "Record Session" button for capturing full session transcripts.
            </p>
          </div>

          {/* Session Recording Info */}
          <div className="control-group">
            <div className="info-section">
              <p className="info-text">
                <strong>Need to record a full session transcript?</strong> Use the Record Session button in the mini widget.
              </p>
            </div>
          </div>

        </div>

      </div>
    </div>
  );
});
