import { useEffect, useRef, type ReactNode } from 'react'
import type { TranscriptStatus } from '@shared/transcript-contract'
import { Icon } from './Icon'

type HeroStatusCardProps = {
  status: TranscriptStatus
  statusLabel: string
  statusDescription: string
  runtimeIssue: string | null
  isStarting: boolean
  batch: boolean
  settingsDisabled: boolean
  navigation: ReactNode
  pauseSupported: boolean
  canCopyTranscript: boolean
  canResetTranscript: boolean
  durationLabel: string
  startedAtLabel: string
  speakersOpen: boolean
  speakersDisabled: boolean
  /** Begruendung fuer den deaktivierten Sprecherknopf (T-531). */
  speakersDisabledReason?: string
  debugVisible: boolean
  /** Zweite Toolbar nur auf der Transkriptseite (T-530). */
  transcriptToolbar: boolean
  meetingTitle: string
  onMeetingTitleChange: (value: string) => void
  onToggleSpeakers: () => void
  onToggleDebug: () => void
  onOpenAbout: () => void
  onToggleDevtools: () => Promise<void>
  onCopyTranscript: () => Promise<void>
  onExportTranscript: () => Promise<void>
  onOpenSettingsDialog: () => void
  onToggleRecording: () => Promise<void>
  onPause: () => Promise<void>
  onResume: () => Promise<void>
  onResetTranscript: () => Promise<void>
}

export function HeroStatusCard(props: HeroStatusCardProps) {
  const menuRef = useRef<HTMLDetailsElement>(null)
  useEffect(() => {
    const closeOutside = (event: PointerEvent) => {
      if (event.target instanceof Node && !menuRef.current?.contains(event.target) && menuRef.current) {
        menuRef.current.open = false
      }
    }
    const closeOnEscape = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && menuRef.current?.open) {
        menuRef.current.open = false
        menuRef.current.querySelector('summary')?.focus()
      }
    }
    document.addEventListener('pointerdown', closeOutside)
    document.addEventListener('keydown', closeOnEscape)
    return () => {
      document.removeEventListener('pointerdown', closeOutside)
      document.removeEventListener('keydown', closeOnEscape)
    }
  }, [])
  const closeMenu = () => { if (menuRef.current) menuRef.current.open = false }
  const { status, isStarting } = props
  const recordLabel = props.batch ? 'Stop recording' : 'Stop'
  const pauseLabel = status.paused ? 'Resume' : 'Pause'
  const speakerLabel = `Speaker mapping ${props.speakersOpen ? 'hide' : 'show'}`

  // T-530: Copy, Clear, Speakers und der Timer stehen auf der
  // Transkriptseite in der zweiten Toolbar, im Kopf bleiben nur die
  // Aufnahmesteuerung und das Overflow-Menue.
  const copyButton = (
    <button type="button" onClick={() => void props.onCopyTranscript()} disabled={!props.canCopyTranscript}
      aria-label="Copy transcript" title="Copy transcript"><Icon name="copy" /><span>Copy</span></button>
  )
  const clearButton = (
    <button type="button" onClick={() => void props.onResetTranscript()} disabled={!props.canResetTranscript}
      aria-label="Clear transcript" title={status.running ? 'Stop the transcription to clear the transcript' : 'Clear transcript'}>
      <Icon name="trash" /><span>Clear</span></button>
  )
  const exportButton = (
    <button type="button" onClick={() => void props.onExportTranscript()} disabled={!props.canCopyTranscript}
      aria-label="Export Markdown" title="Export Markdown"><Icon name="download" /><span>Export</span></button>
  )
  const speakersButton = (
    <button type="button" onClick={props.onToggleSpeakers} disabled={props.speakersDisabled} aria-expanded={props.speakersOpen}
      aria-controls="console-speakers" aria-label={speakerLabel}
      title={props.speakersDisabled ? props.speakersDisabledReason ?? speakerLabel : speakerLabel}><Icon name="users" /><span>Speakers</span></button>
  )
  const timer = props.durationLabel !== '00:00' && (
    <span className={`live-badge ${status.paused ? 'paused' : status.running ? '' : 'stopped'}`}
      aria-label={`${props.statusLabel}: ${props.durationLabel}`}
      title={`${props.statusLabel} · ${props.runtimeIssue ?? props.statusDescription}`}>
      <span className="dot" /><time title={`Started at: ${props.startedAtLabel}`}>{props.durationLabel}</time>
    </span>
  )

  return (
    <>
      <header className="console-header">
        {status.running ? <div className={`toolbar-actions recording-actions hero-controls${props.batch ? ' batch-recording-actions' : ''}`}>
          {!props.batch && <button type="button" onClick={() => void (status.paused ? props.onResume() : props.onPause())}
            disabled={!status.running || !props.pauseSupported || isStarting} aria-label={pauseLabel}
            title={props.pauseSupported ? pauseLabel : 'Pause is not supported by this model'}>
            <Icon name={status.paused ? 'play' : 'pause'} /><span>{pauseLabel}</span>
          </button>}
          <button className="stop-button" type="button"
            onClick={() => void props.onToggleRecording()}
            aria-label={recordLabel} title={recordLabel}>
            <Icon name="stop" /><span>{recordLabel}</span>
          </button>
        </div> : <div className="header-navigation">{props.navigation}</div>}
        <div className="status-center">{!props.transcriptToolbar && timer}</div>
        <div className="toolbar-actions utility-actions">
          {!props.transcriptToolbar && copyButton}
          {!props.transcriptToolbar && clearButton}
          {!props.transcriptToolbar && speakersButton}
          <button className="icon-button" type="button" onClick={props.onOpenSettingsDialog} disabled={props.settingsDisabled}
            aria-label="Open settings dialog" title="Settings"><Icon name="settings" /></button>
          <details className="overflow-menu" ref={menuRef}>
            <summary aria-label="More actions" title="More actions"><Icon name="more" /></summary>
            <div className="menu">
              {!props.transcriptToolbar && <button type="button" disabled={!props.canCopyTranscript} onClick={() => { closeMenu(); void props.onExportTranscript() }}>
                <Icon name="download" />Export Markdown
              </button>}
              <button type="button" onClick={() => { closeMenu(); props.onToggleDebug() }} aria-controls="console-debug" aria-pressed={props.debugVisible}>
                <Icon name="terminal" />Debug log
              </button>
              <button type="button" onClick={() => { closeMenu(); void props.onToggleDevtools() }}>
                <Icon name="terminal" />Dev-Tools (F12)
              </button>
              <button type="button" onClick={() => { closeMenu(); props.onOpenAbout() }}>
                <Icon name="info" />About
              </button>
            </div>
          </details>
        </div>
      </header>
      {props.transcriptToolbar && <div className="console-toolbar">
        <label className="meeting-title-field">
          <span className="field-caption">Meeting title</span>
          <input type="text" value={props.meetingTitle} maxLength={120}
            placeholder="Add a meeting title" aria-label="Meeting title"
            onChange={(event) => props.onMeetingTitleChange(event.currentTarget.value)} />
        </label>
        <div className="toolbar-timer">{timer}</div>
        <div className="toolbar-actions utility-actions">
          {copyButton}
          {exportButton}
          {clearButton}
          {speakersButton}
        </div>
      </div>}
    </>
  )
}
