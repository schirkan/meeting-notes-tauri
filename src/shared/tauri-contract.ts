// Single-source-of-truth for Tauri command + event names.
//
// Both the renderer (via the preload bridge) and the Rust main process
// import these constants. Adding a command here forces both sides to stay
// in sync — no string drift between `invoke('foo')` and `#[tauri::command] fn foo`.

export const TAURI_COMMANDS = {
  toggleDevtools: 'toggle_devtools',
  openRepository: 'open_repository',
  openAzurePricing: 'open_azure_pricing',
  startRecording: 'start_recording',
  showSilenceWarning: 'show_silence_warning',
  pickBatchAudio: 'pick_batch_audio',
  inspectBatchAudio: 'inspect_batch_audio',
  transcribeBatchAudio: 'transcribe_batch_audio',
  cancelBatchTranscription: 'cancel_batch_transcription',
  stopRecording: 'stop_recording',
  pauseRecording: 'pause_recording',
  resumeRecording: 'resume_recording',
  resetTranscript: 'reset_transcript',
  getStatus: 'get_status',
  getDebugLog: 'get_debug_log',
  clearDebugLog: 'clear_debug_log',
  getDevices: 'get_devices',
  getUserSettings: 'get_user_settings',
  saveUserSettings: 'save_user_settings',
  getAppConfig: 'get_app_config',
  saveFixedConfig: 'save_fixed_config',
  testAzureConnectivity: 'test_azure_connectivity',
  saveTranscriptMarkdown: 'save_transcript_markdown',
  saveTranscriptMarkdownAs: 'save_transcript_markdown_as',
  completeQuitExport: 'complete_quit_export',
  getSttModelState: 'get_stt_model_state',
  downloadSttModel: 'download_stt_model',
  cancelSttModelDownload: 'cancel_stt_model_download',
  removeSttModel: 'remove_stt_model',
  transcribeLocalFile: 'transcribe_local_file'
} as const

export type TauriCommand = (typeof TAURI_COMMANDS)[keyof typeof TAURI_COMMANDS]

export const TAURI_EVENTS = {
  segment: 'transcript:segment',
  audioActivity: 'transcript:audio-activity',
  status: 'transcript:status',
  quitExport: 'transcript:quit-export',
  error: 'transcript:error',
  debug: 'transcript:debug',
  sidecarCrashed: 'sidecar:crashed',
  fixedConfigStatus: 'transcript:fixed-config-status',
  connectivityResult: 'transcript:connectivity-result',
  meetingDetected: 'transcript:meeting-detected',
  meetingEnded: 'transcript:meeting-ended',
  sttModelProgress: 'stt:model-progress'
} as const

export type TauriEventName = (typeof TAURI_EVENTS)[keyof typeof TAURI_EVENTS]

export interface SidecarCrashedPayload {
  exitCode: number | null
  lastError?: string
}

/** Wird beim App-Start (und nach jedem save_fixed_config) emittiert. */
export interface FixedConfigStatus {
  exists: boolean
  path: string
}

/** Zustand des lokalen STT-Modells (T-539). */
export interface SttModelState {
  id: string
  fileName: string
  revision: string
  sizeBytes: number
  installed: boolean
  path: string | null
  partialBytes: number
  downloading: boolean
}

/** Fortschritt des Modell-Downloads (T-539). */
export interface SttModelProgress {
  downloaded: number
  total: number
  resumedFrom: number
  fraction: number
}

/** Ein Segment einer lokalen Transkription (T-541). */
export interface LocalTranscriptSegment {
  t0Ms: number
  t1Ms: number
  text: string
}

/** Ergebnis einer lokalen Dateitranskription (T-541). */
export interface LocalTranscript {
  text: string
  language: string | null
  segments: LocalTranscriptSegment[]
  tokenCount: number
}

/** Wird nach test_azure_connectivity als Bridge-Event emittiert. */
export interface ConnectivityResultEvent {
  probeUrl: string
  reachable: boolean
  httpsReachable?: boolean
  speechReachable: boolean
  httpStatus?: number
  httpStatusText?: string
  latencyMs: number
  error?: string
  steps: Array<{ step: string; status: 'ok' | 'warn' | 'error'; detail: string }>
}
