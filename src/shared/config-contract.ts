export interface AzureProxyConfig {
  host: string
  port: number
  username?: string
  password?: string
}

export type AzureSpeechModel = 'standard' | 'mai-transcribe-2-streaming'
/** Lokales Modell im eigenen Worker-Prozess (T-541). */
export type RecognitionProvider = 'windows-sapi' | 'web-speech' | 'local-stt' | 'unsupported'
/** Modelle der Dateitranskription; das lokale Modell laeuft im eigenen Worker (T-541). */
export type SpeechModel = Exclude<RecognitionProvider, 'unsupported' | 'local-stt'> | AzureSpeechModel
/** Modelle der Dateitranskription. Das lokale Modell kommt dazu (T-541). */
export type FileSpeechModel = Exclude<SpeechModel, 'web-speech'> | 'local-stt'
export type TranscriptionMode = 'live' | 'batch'

/** Clock format of the transcript timestamps (T-532). */
export type TimeFormat = '12h' | '24h'

export interface AzureConfig {
  model?: AzureSpeechModel
  endpoint: string
  batchEndpoint?: string
  region: string
  speechKey: string
  interimResults: boolean
  proxy?: AzureProxyConfig
}

/**
 * Which audio sources are transcribed, independently of speaker recognition.
 */
export interface TranscriptionSettings {
  /** Omit for Azure; existing azure.model remains the Azure preference. */
  provider?: RecognitionProvider
  /** Omitted for live transcription. */
  mode?: TranscriptionMode | 'unsupported'
  webInterimResults?: boolean
  mic: boolean
  speaker: boolean
  /** Alpha opt-in; only effective when both sources are active. */
  audioMode: 'dual-mono' | 'stereo'
}

export interface MarkdownExportSettings {
  enabled: boolean
  path: string | null
}

export interface TranscriptSettings {
  markdownExport: MarkdownExportSettings
}

/**
 * Automatic recording start when a meeting is detected (T-513).
 *
 * Start and matching session-end stop are enabled by default from v0.1.2.
 * Explicitly saved false values remain false.
 */
export interface AutoStartSettings {
  enabled: boolean
  /** Process names that count as a meeting. Empty: the built-in default list. */
  processes: string[]
  /** End an automatically started recording when the meeting session ends. */
  autoStop: boolean
  stopOnSilence: boolean
  silenceMinutes: number
}

export interface WindowSettings {
  /** Hide the main window on close; explicit tray Quit always exits. Default true. */
  minimizeToTrayOnClose: boolean
  /** Omit the main window from the Windows taskbar. Default true. */
  hideFromTaskbar: boolean
}

export interface UserSettings {
  language: string
  fileTranscription?: FileTranscriptionSettings
  transcription: TranscriptionSettings
  autoLanguageDetection: boolean
  diarization: boolean
  /** Clock format of the transcript timestamps (T-532). */
  timeFormat: TimeFormat
  devices: {
    micId: string | null
    speakerLoopbackId: string | null
  }

  transcript: TranscriptSettings
  autoStart: AutoStartSettings
  window: WindowSettings
}

export interface FileTranscriptionSettings {
  model: FileSpeechModel
  language: string
  autoLanguageDetection: boolean
  diarization: boolean
}

export function fileTranscriptionDefaults(settings: UserSettings): FileTranscriptionSettings {
  return settings.fileTranscription ?? {
    model: 'standard', language: settings.language,
    autoLanguageDetection: settings.autoLanguageDetection, diarization: settings.diarization
  }
}

/** Shape of the single on-disk configuration file. */
export interface AppConfig {
  azure: AzureConfig | null
  user: UserSettings
}

export interface AppConfigState {
  exists: boolean
  path: string
  config: AzureConfig | null
}

export const DEFAULT_USER_SETTINGS: UserSettings = {
  language: 'de-DE',
  transcription: { mic: true, speaker: true, audioMode: 'dual-mono' },
  autoLanguageDetection: true,
  diarization: true,
  timeFormat: '24h',
  devices: {
    micId: null,
    speakerLoopbackId: null
  },
  transcript: {
    markdownExport: { enabled: true, path: null }
  },
  autoStart: { enabled: true, processes: [], autoStop: true, stopOnSilence: false, silenceMinutes: 5 },
  window: { minimizeToTrayOnClose: true, hideFromTaskbar: true }
}

const BCP47_PATTERN = /^[a-z]{2,3}-[A-Z]{2}$/

export function isValidBcp47Language(input: unknown): input is string {
  return typeof input === 'string' && BCP47_PATTERN.test(input.trim())
}

type UserSettingsInput = Partial<Omit<UserSettings, 'devices' | 'transcription' | 'diarization' | 'transcript' | 'autoStart' | 'window'>> & {
  devices?: Partial<UserSettings['devices']> | null
  transcription?: (Partial<Omit<TranscriptionSettings, 'provider' | 'mode'>> & { provider?: unknown; mode?: unknown }) | null
  diarization?: boolean | { mic?: boolean; speaker?: boolean } | null
  transcript?: Partial<TranscriptSettings> & {
    markdownExport?: Partial<MarkdownExportSettings> | null
  } | null
  autoStart?: Partial<AutoStartSettings> | null
  window?: Partial<WindowSettings> | null
}

export function normalizeUserSettings(input: UserSettingsInput | null | undefined): UserSettings {
  const language = input?.language?.trim()
  const safeLanguage = language && BCP47_PATTERN.test(language) ? language : DEFAULT_USER_SETTINGS.language

  return {
    language: safeLanguage,
    ...(input?.fileTranscription && { fileTranscription: input.fileTranscription }),
    transcription: {
      ...(input?.transcription?.provider !== undefined && input.transcription.provider !== 'azure'
        ? { provider: input.transcription.provider === 'windows-sapi'
            || input.transcription.provider === 'web-speech'
            || input.transcription.provider === 'local-stt'
            ? input.transcription.provider : 'unsupported' as const } : {}),
      ...(input?.transcription?.mode === undefined || input.transcription.mode === 'live' ? {}
        : { mode: input.transcription.mode === 'batch' ? 'batch' as const : 'unsupported' as const }),
      ...(input?.transcription?.webInterimResults === true ? { webInterimResults: true } : {}),
      mic:
        typeof input?.transcription?.mic === 'boolean'
          ? input.transcription.mic
          : DEFAULT_USER_SETTINGS.transcription.mic,
      speaker:
        typeof input?.transcription?.speaker === 'boolean'
          ? input.transcription.speaker
          : DEFAULT_USER_SETTINGS.transcription.speaker,
      audioMode: input?.transcription?.audioMode === 'stereo' ? 'stereo' : 'dual-mono'
    },
    autoLanguageDetection: input?.autoLanguageDetection !== false,
    diarization: typeof input?.diarization === 'boolean' ? input.diarization
      : input?.diarization?.mic !== false || input?.diarization?.speaker !== false,
    timeFormat: input?.timeFormat === '12h' ? '12h' : '24h',
    devices: {
      micId: input?.devices?.micId ?? DEFAULT_USER_SETTINGS.devices.micId,
      speakerLoopbackId: input?.devices?.speakerLoopbackId ?? DEFAULT_USER_SETTINGS.devices.speakerLoopbackId
    },
    transcript: {
      markdownExport: {
        enabled:
          typeof input?.transcript?.markdownExport?.enabled === 'boolean'
            ? input.transcript.markdownExport.enabled
            : DEFAULT_USER_SETTINGS.transcript.markdownExport.enabled,
        path:
          typeof input?.transcript?.markdownExport?.path === 'string' &&
          input.transcript.markdownExport.path.trim().length > 0
            ? input.transcript.markdownExport.path.trim()
            : null
      }
    },
    autoStart: {
      stopOnSilence: input?.autoStart?.stopOnSilence === true,
      silenceMinutes: typeof input?.autoStart?.silenceMinutes === 'number' && Number.isInteger(input.autoStart.silenceMinutes) &&
        input.autoStart.silenceMinutes >= 1 && input.autoStart.silenceMinutes <= 120 ? input.autoStart.silenceMinutes : 5,
      enabled:
        typeof input?.autoStart?.enabled === 'boolean'
          ? input.autoStart.enabled
          : DEFAULT_USER_SETTINGS.autoStart.enabled,
      processes: Array.isArray(input?.autoStart?.processes)
        ? input.autoStart.processes
            .filter((name): name is string => typeof name === 'string')
            .map((name) => name.trim())
            .filter((name) => name.length > 0)
        : DEFAULT_USER_SETTINGS.autoStart.processes,
      autoStop:
        typeof input?.autoStart?.autoStop === 'boolean'
          ? input.autoStart.autoStop
          : DEFAULT_USER_SETTINGS.autoStart.autoStop
    },
    window: {
      minimizeToTrayOnClose: typeof input?.window?.minimizeToTrayOnClose === 'boolean'
        ? input.window.minimizeToTrayOnClose
        : DEFAULT_USER_SETTINGS.window.minimizeToTrayOnClose,
      hideFromTaskbar: typeof input?.window?.hideFromTaskbar === 'boolean'
        ? input.window.hideFromTaskbar
        : DEFAULT_USER_SETTINGS.window.hideFromTaskbar
    }
  }
}

export function isAzureSpeechModel(value: unknown): value is AzureSpeechModel {
  return value === 'standard' || value === 'mai-transcribe-2-streaming'
}

export function hasAzureConnectionFields(config: Pick<AzureConfig, 'model' | 'endpoint' | 'region' | 'speechKey'>): boolean {
  return (config.model === undefined || isAzureSpeechModel(config.model)) &&
    (config.model === 'mai-transcribe-2-streaming' || config.endpoint.trim().length > 0) &&
    config.region.trim().length > 0 && config.speechKey.trim().length > 0
}

/** Prueft einen Proxy, wie er in der Konfigurationsdatei steht. */
export function isValidProxy(proxy: Partial<AzureProxyConfig> | null | undefined): boolean {
  if (proxy == null) return true
  if (typeof proxy !== 'object') return false
  return typeof proxy.host === 'string' && proxy.host.trim().length > 0 &&
    typeof proxy.port === 'number' && Number.isInteger(proxy.port) && proxy.port > 0 && proxy.port <= 65535 &&
    (proxy.username === undefined || typeof proxy.username === 'string') &&
    (proxy.password === undefined || typeof proxy.password === 'string')
}

/** Prueft eine untypisierte Azure-Konfiguration gegen den Vertrag. */
export function validateAzureConfig(input: unknown): input is AzureConfig {
  if (!input || typeof input !== 'object') return false
  const candidate = input as Partial<AzureConfig>
  return typeof candidate.endpoint === 'string' && typeof candidate.region === 'string' &&
    typeof candidate.speechKey === 'string' && typeof candidate.interimResults === 'boolean' &&
    hasAzureConnectionFields(candidate as AzureConfig) && isValidProxy(candidate.proxy)
}
