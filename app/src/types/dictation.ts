export type DictationModel = 'Whisper.cpp Distil-medium' | 'Whisper.cpp';
export type DictationMode = 'Hold to talk' | 'Tap to start/stop';

export interface DictationSettings {
  isEnabled: boolean;
  model: DictationModel;
  mode: DictationMode;
  pushToTalkKey: string;
  micLevel: number; // 0-100
  isRecording: boolean;
  isConnected: boolean;
}

export interface DictationMessage {
  id: string;
  type: 'partial' | 'final';
  text: string;
  timestamp: Date;
  confidence?: number;
}

export interface VoiceCommand {
  id: string;
  phrase: string;
  action: string;
  description: string;
}

export interface PreferredTerm {
  id: string;
  spoken: string;
  written: string;
  context?: string;
}

export interface DictationState {
  settings: DictationSettings;
  messages: DictationMessage[];
  voiceCommands: VoiceCommand[];
  preferredTerms: PreferredTerm[];
  currentPartial: string;
  isListening: boolean;
  error: string | null;
}
