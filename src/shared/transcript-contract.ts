import type { AzureSpeechModel, RecognitionProvider, TranscriptionMode } from './config-contract'
import type { ConnectivityResultEvent } from './tauri-contract'

export type TranscriptSource = 'mic' | 'speaker'
export type TranscriptState = 'interim' | 'final'

export interface TranscriptSegment {
  id: string
  /** Empty on stereo interim results without verifiable channel metadata. */
  source: TranscriptSource | ''
  speaker: string
  /** True only when the recognizer actually assigned a speaker identity. */
  speakerIdentified?: boolean
  /**
   * Azure-Sitzung, in der das Segment entstanden ist. Azure vergibt die
   * Sprecher-IDs ("Guest-N") pro Sitzung neu, deshalb gehoeren Session und
   * Sprecher-ID untrennbar zusammen (T-507).
   */
  sessionId?: string
  /** SDK stream offset used to correlate stereo hypotheses within a session. */
  utteranceOffsetTicks?: number | null
  language?: string | null
  timestampIso: string
  text: string
  state: TranscriptState
  confidence?: number
  /**
   * Latenzstufen der Kette Mikrofon -> Transkript (T-502).
   *
   * Alle Werte in Millisekunden. Die Stufen 1-3 misst der Sidecar, die
   * Pipe-Stufe (4) der Tauri-Main; `totalMs` ist die Summe bis zum
   * Tauri-Event. Die Renderer-Stufe (Paint) ist von aussen nicht messbar.
   */
  latency?: {
    /** Alter des WASAPI-Puffers beim Capture. */
    captureLatencyMs?: number
    /** Callback -> Azure-PushStream (Resampler). */
    sidecarToPushMs?: number
    /** Azure-Roundtrip -> Sidecar-Event. */
    azureToEventMs?: number
    /** Sidecar-Event -> Tauri-Main (JSON-Lines-Pipe). */
    pipeToEventMs?: number
    /** Summe bis zum Tauri-Event. */
    totalMs?: number
  }
}

export interface AudioDeviceInfo {
  id: string
  name: string
  flow: 'input' | 'output'
  isDefault: boolean
}

export interface AudioDeviceSnapshot {
  inputs: AudioDeviceInfo[]
  outputs: AudioDeviceInfo[]
  fetchedAtIso: string
}

export interface TranscriptStatus {
  running: boolean
  /** Aufnahme ist pausiert: die Azure-Sitzung lebt weiter, es wird kein Audio zugespeist. */
  paused?: boolean
  startedAt?: string
  /** WAV tracks returned only for a cleanly stopped local recording. */
  recording?: { startedAt: string; micPath?: string; speakerPath?: string }
}

export type BatchAudioSource = 'mic' | 'speaker'

export interface BatchAudioTrack {
  path: string
  source: BatchAudioSource
  startedAt: string
}

export interface BatchAudioInspection {
  startedAt?: string
  estimated: boolean
}

export interface DebugLogEntry {
  id: string
  timestampIso: string
  source: 'main' | 'sidecar' | 'ipc' | 'status'
  level: 'info' | 'warn' | 'error'
  message: string
}

export type TranscriptErrorCode =
  | 'TRANSCRIPTION_STOP_FAILED'
  | 'LOOPBACK_REQUIRED'
  | 'LOOPBACK_DEVICE_NOT_FOUND'
  | 'LOOPBACK_INIT_FAILED'
  | 'SIDECAR_START_FAILED'
  | 'SIDECAR_UNAVAILABLE'
  | 'AZURE_AUTH_FAILED'
  | 'AZURE_RECOGNIZER_FAILED'
  | 'WEB_SPEECH_ENDED'
  | 'UI_START_FAILED'
  | 'UI_STOP_FAILED'
  | 'UI_PAUSE_FAILED'
  | 'UI_RESUME_FAILED'
  | 'SETTINGS_PERSIST_FAILED'

export interface TranscriptError {
  code: TranscriptErrorCode
  message: string
}

/** A detected meeting that can trigger an automatic recording start (T-513). */
export interface MeetingDetected {
  processName: string
  processId: number
  /** "mic" or "speaker". */
  signal: string
  /** Window title of the detected meeting (T-530). */
  title?: string
}

export type TranscriptProvider = 'azure' | Exclude<RecognitionProvider, 'unsupported'>

export interface TranscriptApi {
  toggleDevtools: () => Promise<void>
  openRepository: () => Promise<void>
  openAzurePricing: () => Promise<void>
  /** The meeting title names the recorded WAV files (T-534). */
  start: (expectedProvider: TranscriptProvider | 'unsupported', expectedMode: TranscriptionMode, requestedAtMs: number, meetingTitle?: string) => Promise<TranscriptStatus>
  pickBatchAudio: () => Promise<string | null>
  inspectBatchAudio: (path: string) => Promise<BatchAudioInspection>
  transcribeBatchAudio: (tracks: BatchAudioTrack[], expectedProvider: Exclude<TranscriptProvider, 'web-speech' | 'local-stt'>, expectedModel?: AzureSpeechModel) => Promise<TranscriptSegment[]>
  /** Bricht die laufende Dateitranskription ab (T-537). */
  cancelBatchTranscription: () => Promise<void>
  stop: () => Promise<TranscriptStatus>
  pause: () => Promise<TranscriptStatus>
  resume: () => Promise<TranscriptStatus>
  getStatus: () => Promise<TranscriptStatus>
  getDebugLog: () => Promise<DebugLogEntry[]>
  clearDebugLog: () => Promise<{ cleared: number }>
  getDevices: () => Promise<AudioDeviceSnapshot>
  getSettings: () => Promise<import('./config-contract').UserSettings>
  getConfig: () => Promise<import('./config-contract').AppConfigState>
  saveSettings: (settings: import('./config-contract').UserSettings) => Promise<import('./config-contract').UserSettings>
  saveConfig: (config: import('./config-contract').AzureConfig) => Promise<import('./config-contract').AppConfigState>
  reset: () => Promise<void>
  saveTranscriptMarkdown: (markdown: string, title?: string) => Promise<string>
  /** Opens a native save dialog and writes the export; null when cancelled. */
  saveTranscriptMarkdownAs: (markdown: string, title?: string) => Promise<string | null>
  onQuitExport: (cb: (requestId: string) => void) => () => void
  completeQuitExport: (requestId: string, error: string | null) => Promise<void>
  selectTranscriptDirectory: () => Promise<string | null>
  testAzureConnectivity: (payload?: unknown) => Promise<ConnectivityResultEvent>
  copyTranscript: (segments: TranscriptSegment[], startedAt?: string, title?: string) => Promise<void>
  onSegment: (cb: (segment: TranscriptSegment) => void) => () => void
  onError: (cb: (error: TranscriptError) => void) => () => void
  onStatus: (cb: (status: TranscriptStatus) => void) => () => void
  onAudioActivity: (cb: (startedAt: string) => void) => () => void
  showSilenceWarning: () => Promise<void>
  onDebugLog: (cb: (entry: DebugLogEntry) => void) => () => void
  onMeetingDetected: (cb: (detected: MeetingDetected) => void) => () => void
  /** Zustand des lokalen STT-Modells (T-539). */
  getSttModelState: () => Promise<import('./tauri-contract').SttModelState>
  /** Laedt das lokale STT-Modell herunter (T-539). */
  downloadSttModel: () => Promise<import('./tauri-contract').SttModelState>
  /** Bricht einen laufenden Modell-Download ab (T-539). */
  cancelSttModelDownload: () => Promise<void>
  /** Entfernt das lokale STT-Modell (T-539). */
  removeSttModel: () => Promise<import('./tauri-contract').SttModelState>
  onSttModelProgress: (cb: (progress: import('./tauri-contract').SttModelProgress) => void) => () => void
  /** Transkribiert eine WAV-Datei mit dem lokalen Modell (T-541). */
  transcribeLocalFile: (path: string, language?: string) => Promise<import('./tauri-contract').LocalTranscript>
}
