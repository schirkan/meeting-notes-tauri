// Tauri 2 bridge for the Meeting Notes renderer.
//
// Each method maps 1:1 to a `#[tauri::command]` in src-tauri (see
// src/shared/tauri-contract.ts for the single-source-of-truth name list).
// Commands land in src-tauri/src/commands.rs over Blocks 2-4; until a
// command is implemented, Tauri rejects the invoke call and the bridge
// propagates the error message to the renderer so UI tests can be done
// in isolation.

import { invoke } from '@tauri-apps/api/core'
import { listen, type UnlistenFn } from '@tauri-apps/api/event'
import { open } from '@tauri-apps/plugin-dialog'
import {
  TAURI_COMMANDS,
  TAURI_EVENTS,
  type ConnectivityResultEvent,
  type LocalTranscript,
  type SidecarCrashedPayload,
  type SttModelProgress,
  type SttModelState
} from '@shared/tauri-contract'
import type {
  AudioDeviceSnapshot,
  BatchAudioInspection,
  DebugLogEntry,
  MeetingDetected,
  TranscriptApi,
  TranscriptError,
  TranscriptSegment,
  TranscriptStatus
} from '@shared/transcript-contract'
import type { AppConfigState, UserSettings } from '@shared/config-contract'
import { buildTranscriptMarkdown } from '@shared/transcript-markdown'

// ---- Clipboard copy (renderer-side) -------------------------------------
//
// WebView2 (Chromium) supports `navigator.clipboard.writeText` natively,
// so the transcript copy lives here instead of going through a Tauri
// command + Rust clipboard plugin. The document comes from the shared
// `transcript-markdown` module, so the clipboard copy and the automatic
// file export carry the identical frontmatter and body (T-506).

async function copyTranscriptToClipboard(
  segments: TranscriptSegment[],
  startedAt?: string,
  title?: string
): Promise<void> {
  const text = buildTranscriptMarkdown(segments, new Date(), startedAt, title)
  if (!navigator.clipboard?.writeText) {
    throw new Error('The clipboard is not supported by the WebView.')
  }
  await navigator.clipboard.writeText(text)
}

function subscribe<T>(event: string, cb: (payload: T) => void): () => void {
  let unlisten: UnlistenFn | undefined
  let disposed = false
  void listen<T>(event, (e) => {
    if (!disposed) cb(e.payload)
  }).then((u) => {
    if (disposed) u()
    else unlisten = u
  })
  return () => {
    disposed = true
    unlisten?.()
  }
}

const api: TranscriptApi = {
  toggleDevtools: () => invoke<void>(TAURI_COMMANDS.toggleDevtools),
  openRepository: () => invoke<void>(TAURI_COMMANDS.openRepository),
  openAzurePricing: () => invoke<void>(TAURI_COMMANDS.openAzurePricing),
  start: (expectedProvider, expectedMode, requestedAtMs, meetingTitle) => invoke<TranscriptStatus>(TAURI_COMMANDS.startRecording, { expectedProvider, expectedMode, requestedAtMs, meetingTitle }),
  pickBatchAudio: () => invoke<string | null>(TAURI_COMMANDS.pickBatchAudio),
  inspectBatchAudio: (path) => invoke<BatchAudioInspection>(TAURI_COMMANDS.inspectBatchAudio, { path }),
  transcribeBatchAudio: (tracks, expectedProvider, expectedModel) =>
    invoke<TranscriptSegment[]>(TAURI_COMMANDS.transcribeBatchAudio, { tracks, expectedProvider, expectedModel }),
  cancelBatchTranscription: () => invoke<void>(TAURI_COMMANDS.cancelBatchTranscription),
  stop: () => invoke<TranscriptStatus>(TAURI_COMMANDS.stopRecording),
  pause: () => invoke<TranscriptStatus>(TAURI_COMMANDS.pauseRecording),
  resume: () => invoke<TranscriptStatus>(TAURI_COMMANDS.resumeRecording),
  getStatus: () => invoke<TranscriptStatus>(TAURI_COMMANDS.getStatus),
  getDebugLog: () => invoke<DebugLogEntry[]>(TAURI_COMMANDS.getDebugLog),
  clearDebugLog: () => invoke<{ cleared: number }>(TAURI_COMMANDS.clearDebugLog),
  getDevices: () => invoke<AudioDeviceSnapshot>(TAURI_COMMANDS.getDevices),
  getSettings: () => invoke<UserSettings>(TAURI_COMMANDS.getUserSettings),
  getConfig: () => invoke<AppConfigState>(TAURI_COMMANDS.getAppConfig),
  saveSettings: (settings) => invoke<UserSettings>(TAURI_COMMANDS.saveUserSettings, { settings }),
  saveConfig: (config) => invoke<AppConfigState>(TAURI_COMMANDS.saveFixedConfig, { config }),
  reset: () => invoke<void>(TAURI_COMMANDS.resetTranscript),
  saveTranscriptMarkdown: (markdown, title) => invoke<string>(TAURI_COMMANDS.saveTranscriptMarkdown, { markdown, title }),
  saveTranscriptMarkdownAs: (markdown, title) => invoke<string | null>(TAURI_COMMANDS.saveTranscriptMarkdownAs, { markdown, title }),
  onQuitExport: (cb) => subscribe<string>(TAURI_EVENTS.quitExport, cb),
  completeQuitExport: (requestId, error) => invoke<void>(TAURI_COMMANDS.completeQuitExport, { requestId, error }),
  selectTranscriptDirectory: () => open({ directory: true, multiple: false, title: 'Choose save folder' }),
  testAzureConnectivity: (payload) => invoke<ConnectivityResultEvent>(TAURI_COMMANDS.testAzureConnectivity, { payload }),
  copyTranscript: copyTranscriptToClipboard,
  onSegment: (cb) => subscribe<TranscriptSegment>(TAURI_EVENTS.segment, cb),
  onError: (cb) => subscribe<TranscriptError>(TAURI_EVENTS.error, cb),
  onStatus: (cb) => subscribe<TranscriptStatus>(TAURI_EVENTS.status, cb),
  onAudioActivity: (cb) => subscribe<string>(TAURI_EVENTS.audioActivity, cb),
  showSilenceWarning: () => invoke<void>(TAURI_COMMANDS.showSilenceWarning),
  onDebugLog: (cb) => subscribe<DebugLogEntry>(TAURI_EVENTS.debug, cb),
  onMeetingDetected: (cb) =>
    subscribe<MeetingDetected>(TAURI_EVENTS.meetingDetected, cb),
  getSttModelState: () => invoke<SttModelState>(TAURI_COMMANDS.getSttModelState),
  downloadSttModel: () => invoke<SttModelState>(TAURI_COMMANDS.downloadSttModel),
  cancelSttModelDownload: () => invoke<void>(TAURI_COMMANDS.cancelSttModelDownload),
  removeSttModel: () => invoke<SttModelState>(TAURI_COMMANDS.removeSttModel),
  onSttModelProgress: (cb) =>
    subscribe<SttModelProgress>(TAURI_EVENTS.sttModelProgress, cb),
  transcribeLocalFile: (path, language) =>
    invoke<LocalTranscript>(TAURI_COMMANDS.transcribeLocalFile, { path, language })
}

  // Sidecar crash event is not part of TranscriptApi (it's a Tauri-internal
  // event the renderer can also subscribe to). Expose it for completeness.
  ; (window as unknown as { transcriptApi: TranscriptApi; transcriptSidecar: { onCrashed: (cb: (p: SidecarCrashedPayload) => void) => () => void } }).transcriptSidecar = {
    onCrashed: (cb) => subscribe<SidecarCrashedPayload>(TAURI_EVENTS.sidecarCrashed, cb)
  }

  ; (window as unknown as { transcriptApi: TranscriptApi }).transcriptApi = api
