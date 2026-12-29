/**
 * Model configuration and path management for LocalScribe.
 * Handles live dictation (Whisper.cpp Distil-small) and session STT (Whisper.cpp Distil-medium) availability.
 */

/**
 * Check if session STT model is available
 */
export function isSessionSttAvailable(): boolean {
  // Session STT model is expected at app_data/models/whispercpp/
  // We'll check availability via the backend API
  return true; // Will be updated by backend status
}

/**
 * Live dictation model availability helper.
 */
export function isLiveSttAvailable(): boolean {
  // Live model availability is reported by the backend probe.
  return true; // Will be updated by backend status
}

/**
 * Check if any speech-to-text model is available
 */
export function isAnySttAvailable(): boolean {
  return isSessionSttAvailable() || isLiveSttAvailable();
}

/**
 * Get model status information for UI display
 */
export function getModelStatus(): {
  live_stt: boolean;
  live_engine: 'whispercpp';
  session_stt: boolean;
  faster_whisper: boolean;
  anyAvailable: boolean;
  message: string;
} {
  const live_stt = isLiveSttAvailable();
  const session_stt = isSessionSttAvailable();
  const faster_whisper = session_stt; // Compatibility alias
  const anyAvailable = live_stt || session_stt;

  console.log('getModelStatus: live_stt =', live_stt, 'session_stt =', session_stt);

  let message = "No speech models installed";
  if (live_stt && session_stt) {
    message = "Live Dictation and Session STT models available";
  } else if (live_stt) {
    message = "Live Dictation model available";
  } else if (session_stt) {
    message = "Session STT model available";
  }

  const result = {
    live_stt,
    live_engine: 'whispercpp' as const,
    session_stt,
    faster_whisper,
    anyAvailable,
    message
  };

  console.log('getModelStatus: returning', result);
  return result;
}
