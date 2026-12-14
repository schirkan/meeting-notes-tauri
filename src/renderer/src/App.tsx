import { useState } from 'react'
import { hasAzureConnectionFields } from '@shared/config-contract'
import { AboutDialog } from './components/AboutDialog'
import { BatchAudioPanel } from './components/BatchAudioPanel'
import { ConfigPanel } from './components/ConfigPanel'
import { ConnectivityDialog } from './components/ConnectivityDialog'
import { CostDialog } from './components/CostDialog'
import { DebugLogPanel } from './components/DebugLogPanel'
import { HeroStatusCard } from './components/HeroStatusCard'
import { ProxyPanel } from './components/ProxyPanel'
import { SettingsDialog } from './components/SettingsDialog'
import { AudioPanel } from './components/AudioPanel'
import { LiveModelPanel } from './components/LiveModelPanel'
import { LocalModelPanel } from './components/LocalModelPanel'
import { SettingsPanel } from './components/SettingsPanel'
import { SpeakerMappingPanel } from './components/SpeakerMappingPanel'
import { speakerLabelsVisible } from './speaker-utils'
import { TranscriptPanel } from './components/TranscriptPanel'
import { useAppState } from './use-app-state'

export function App() {
  const [aboutOpen, setAboutOpen] = useState(false)
  const [costOpen, setCostOpen] = useState(false)
  const [speakersOpen, setSpeakersOpen] = useState(false)
  const [debugVisible, setDebugVisible] = useState(false)
  const [debugShownBefore, setDebugShownBefore] = useState(false)
  const {
    configDraft,
    configState,
    savedFeatures,
    draftFeatures,
    draftModel,
    debugLog,
    debugOpen,
    devices,
    durationLabel,
    finalCount,
    getSpeakerLabel,
    isConfigReady,
    isLoadingInitialData,
    isStarting,
    batchAction,
    showStartPage: home,
    setShowHome,
    batchAudioSlots,
    fileDefaults,
    setFileDefaults,
    setLiveModel,
    setLiveAzureInterim,
    sttModel,
    sttModelProgress,
    onDownloadSttModel,
    onCancelSttModelDownload,
    onRemoveSttModel,
    onPickBatchAudio,
    onClearBatchAudio,
    onChangeBatchStart,
    onCheckBatchModel,
    onTranscribeBatchAudio,
    onCancelBatchAudio,
    batchCancelling,
    knownSpeakers,
    meetingTitle,
    setMeetingTitle,
    onCopyTranscript,
    onExportTranscript,
    autoScrollEnabled,
    onFollowTranscript,
    onCopyDebugLog,
    onClearDebugLog,
    onOpenSettingsDialog,
    onPause,
    onResetTranscript,
    onResume,
    onSaveAll,
    isSavingSettings,
    settingsSaveFailed,
    setIdleSettings,
    onChooseTranscriptDirectory,
    isChoosingDirectory,
    onTestConnectivity,
    isTestingConnectivity,
    connectivityResult,
    connectivityKind,
    connectivityDialogOpen,
    connectivityFromSettings,
    onOpenConnectivityDialog,
    closeConnectivityDialog,
    onToggleRecording,
    silenceCountdown,
    restartSilenceTimer,
    openDebugPanel,
    runtimeIssue,
    segments,
    setConfigDraft,
    dialogSettings,
    setDialogSettings,
    onToggleDevtools,
    onOpenRepository,
    onOpenAzurePricing,
    setSpeakerAliases,
    settings,
    settingsDialogOpen,
    settingsHint,
    speakerAliases,
    speakerLabels,
    startedAtLabel,
    status,
    statusDescription,
    statusLabel,
    toast,
    transcriptListRef,
    closeDebugPanel,
    closeSettingsDialog,
    dismissToast
  } = useAppState(aboutOpen)
  const batch = savedFeatures.mode === 'batch'
  // T-531: Ohne Sprechererkennung und mit genau einer Audioquelle traegt das
  // Sprecherlabel keine Information: jede Zeile zeigt denselben Quellnamen.
  // Die Sprecherauswahl bleibt dann deaktiviert und das Label ausgeblendet.
  const activeSources = (settings.transcription.mic ? 1 : 0) + (settings.transcription.speaker ? 1 : 0)
  const diarizationEnabled = batch
    ? fileDefaults.diarization && fileDefaults.model !== 'windows-sapi'
    : savedFeatures.diarization && settings.diarization
  const showSpeakerLabels = speakerLabelsVisible({ diarizationEnabled, activeSources, identifiedSpeakers: knownSpeakers.length })
  const canShowSpeakers = !home && showSpeakerLabels && (segments.length > 0 || (status.running && !batch))
  const showSpeakers = canShowSpeakers && speakersOpen
  const busy = isLoadingInitialData || isStarting || status.running || batchAction !== null
  const idle = !isLoadingInitialData && !isStarting && !status.running
  const batchBusy = batchAction !== null
  // The start page applies every change optimistically and the save queue
  // writes them in order. Disabling the controls while a write is pending
  // made the whole page flicker, so only a running batch action blocks them.
  // The start page applies every change optimistically and the save queue
  // writes them in order. Disabling the controls while a write is pending
  // made the whole page flicker, so only a running batch action blocks them.
  const controlsDisabled = batchBusy
  const startDisabled = isLoadingInitialData || !isConfigReady || controlsDisabled || settingsSaveFailed
  // Der Verbindungstest ist auch im Dateimodus sichtbar: dort prueft er den
  // Fast-Transcription-Endpunkt (T-533).
  const showConnectionTest = draftModel !== 'unsupported' && draftModel !== 'local-stt'
  const connectionTestKind = draftFeatures.mode === 'batch'
    ? (draftModel === 'windows-sapi' ? 'native' : 'azure')
    : draftFeatures.test
  const connectionFieldsMissing = draftFeatures.mode === 'batch'
    ? configDraft.region.trim().length === 0
      || configDraft.speechKey.trim().length === 0
      || (configDraft.batchEndpoint.trim() || configDraft.endpoint.trim()).length === 0
    : !hasAzureConnectionFields(configDraft)
  const audioPanel = <AudioPanel statusRunning={batchBusy} batch={batch} settings={settings} devices={devices} setSettings={setIdleSettings}
    selectDevices={savedFeatures.selectDevices} speakerLoopback={savedFeatures.speakerLoopback}
    singleSource={savedFeatures.model === 'local-stt'} />

  return (
    <main className="container" onContextMenu={(event) => {
      const target = event.target
      if (target instanceof HTMLElement && target.isContentEditable) return
      const field = target instanceof Element ? target.closest('input, textarea') : null
      if (field instanceof HTMLTextAreaElement || (field instanceof HTMLInputElement
        && ['text', 'search', 'email', 'url', 'tel', 'password', 'number'].includes(field.type))) return
      event.preventDefault()
    }}>
      <div className="console-shell" inert={settingsDialogOpen || connectivityDialogOpen || aboutOpen || costOpen} aria-hidden={settingsDialogOpen || connectivityDialogOpen || aboutOpen || costOpen}>
        <HeroStatusCard
          status={status}
          statusLabel={statusLabel}
          statusDescription={statusDescription}
          runtimeIssue={runtimeIssue}
          isStarting={isStarting}
          batch={batch}
          settingsDisabled={controlsDisabled}
          pauseSupported={savedFeatures.pause}
          navigation={idle && segments.length > 0 ? <nav className="home-navigation" aria-label="View">
            <button type="button" aria-pressed={home} disabled={batchBusy} onClick={() => setShowHome(true)}>Home</button>
            <button type="button" aria-pressed={!home} disabled={batchBusy} onClick={() => setShowHome(false)}>Transcript</button>
          </nav> : null}
          canCopyTranscript={finalCount > 0}
          canResetTranscript={!busy && segments.length > 0}
          durationLabel={durationLabel}
          startedAtLabel={startedAtLabel}
          speakersOpen={showSpeakers}
          speakersDisabled={!canShowSpeakers}
    speakersDisabledReason={!showSpeakerLabels ? 'Speaker mapping needs speaker recognition or a second audio source' : undefined}
          debugVisible={debugVisible}
          transcriptToolbar={!home}
          meetingTitle={meetingTitle}
          onMeetingTitleChange={setMeetingTitle}
          onToggleSpeakers={() => setSpeakersOpen((open) => !open)}
          onOpenAbout={() => setAboutOpen(true)}
          onToggleDevtools={onToggleDevtools}
          onToggleDebug={() => {
            if (!debugShownBefore) { openDebugPanel(); setDebugShownBefore(true) }
            setDebugVisible((visible) => !visible)
          }}
          onCopyTranscript={onCopyTranscript}
          onExportTranscript={onExportTranscript}
          onOpenSettingsDialog={onOpenSettingsDialog}
          onToggleRecording={onToggleRecording}
          onPause={onPause}
          onResume={onResume}
          onResetTranscript={onResetTranscript}
        />
        {home ? <div className="home-scroll"><div className="home-layout">
          <section className="home-workflow" aria-labelledby="record-workflow-heading">
            <header>
              <h2 id="record-workflow-heading">Record a meeting</h2>
              <p className="meta">Capture your microphone, speaker audio, or both.</p>
              <button type="button" className="text-link" onClick={() => setCostOpen(true)}>Cost per model</button>
            </header>
            <fieldset className="home-mode" aria-label="Transcription mode" disabled={batchBusy}>
              <label title="See the transcript as the meeting happens.">
                <input type="radio" name="meeting-mode" checked={settings.transcription.mode !== 'unsupported' && !batch}
                  onChange={() => setIdleSettings((previous) => ({ ...previous, transcription: { ...previous.transcription, mode: undefined } }))} /><span>Transcribe live</span>
              </label>
              <label title="Save WAVs locally. Choose a model when you transcribe the files on the right.">
                <input type="radio" name="meeting-mode" checked={batch}
                  onChange={() => setIdleSettings((previous) => ({ ...previous, transcription: { ...previous.transcription, mode: 'batch' } }))} /><span>Record for later</span>
              </label>
            </fieldset>
            {audioPanel}
            <div className="home-record-options">
              <div className="home-live" inert={batch}>
                <LiveModelPanel features={savedFeatures} settings={settings} disabled={controlsDisabled} azureInterim={configState?.config?.interimResults ?? true}
                  setSettings={setIdleSettings} onModelChange={setLiveModel} onAzureInterimChange={setLiveAzureInterim} />
                {savedFeatures.model === 'local-stt' && <LocalModelPanel state={sttModel} progress={sttModelProgress}
                  disabled={controlsDisabled} onDownload={() => void onDownloadSttModel()}
                  onCancel={() => void onCancelSttModelDownload()} onRemove={() => void onRemoveSttModel()} />}
                {!isConfigReady && savedFeatures.azure && <>
                  {savedFeatures.endpoint && !configState?.config?.endpoint.trim() && <p className="meta">The Azure Speech endpoint is missing.</p>}
                  <button type="button" disabled={controlsDisabled} onClick={onOpenSettingsDialog}>Configure Azure</button>
                </>}
                <button className="primary-button" type="button" disabled={startDisabled || !!runtimeIssue} onClick={() => void onToggleRecording()}>Start live transcription</button>
              </div>
              {batch && <button className="primary-button home-batch-start" type="button" disabled={startDisabled || !!runtimeIssue} onClick={() => void onToggleRecording()}>Start recording</button>}
            </div>
          </section>
          <BatchAudioPanel slots={batchAudioSlots} defaults={fileDefaults} action={batchAction}
            disabled={controlsDisabled} onDefaultsChange={setFileDefaults} onPick={onPickBatchAudio} onClear={onClearBatchAudio}
            onChangeStart={onChangeBatchStart} onCheckModel={onCheckBatchModel} onTranscribe={onTranscribeBatchAudio}
            onCancel={onCancelBatchAudio} cancelling={batchCancelling}
            localModelInstalled={sttModel?.installed === true} />
        </div></div> : <div className={`layout-grid console-grid ${showSpeakers ? '' : 'inspector-hidden'}`}>
          <TranscriptPanel
            segments={segments}
            transcriptListRef={transcriptListRef}
            getSpeakerLabel={getSpeakerLabel}
            speakerAliases={speakerAliases}
            setSpeakerAliases={setSpeakerAliases}
            following={autoScrollEnabled}
            onFollow={onFollowTranscript}
            showSpeakerLabels={showSpeakerLabels}
            timeFormat={settings.timeFormat}
          />
          <aside className="console-inspector" id="console-speakers" hidden={!showSpeakers} aria-labelledby="console-speakers-title">
            <SpeakerMappingPanel
              knownSpeakers={knownSpeakers}
              speakerLabels={speakerLabels}
              speakerAliases={speakerAliases}
              setSpeakerAliases={setSpeakerAliases}
            />
          </aside>
        </div>}

        {debugVisible && <DebugLogPanel
          debugOpen={debugOpen}
          debugLog={debugLog}
          onOpenDebug={openDebugPanel}
          onCloseDebug={closeDebugPanel}
          onCopyDebug={onCopyDebugLog}
          onClearDebug={onClearDebugLog}
        />}
      </div>

      {silenceCountdown !== null && !settingsDialogOpen && !connectivityDialogOpen && !aboutOpen && !costOpen && <div className="silence-warning" role="status">
        <span>No audio detected. Recording will stop in {silenceCountdown}s.</span>
        <button type="button" onClick={restartSilenceTimer}>Keep recording</button>
        <button type="button" onClick={() => { restartSilenceTimer(); void onToggleRecording() }}>Stop now</button>
      </div>}

      <SettingsDialog
        isOpen={settingsDialogOpen && !isLoadingInitialData}
        busy={isSavingSettings || isChoosingDirectory}
        onClose={closeSettingsDialog}
        scrollable
        footer={
          <div className="settings-dialog-footer-content">
            <div className="settings-dialog-footer-copy">
              <p className="meta">After saving, window settings apply immediately. Transcription settings apply to the next session.</p>
              {configState && <p className="meta-path">Configuration: {configState.path}</p>}
            </div>
            <div className="settings-dialog-footer-actions">
              {showConnectionTest && <button
                className="secondary-button"
                type="button"
                onClick={() => void onTestConnectivity()}
                disabled={busy || isTestingConnectivity || isSavingSettings || isChoosingDirectory || (draftFeatures.azure && connectionFieldsMissing)}
              >
                {isTestingConnectivity ? 'Testing …' : connectionTestKind === 'azure' ? 'Test connection' : 'Check model availability'}
              </button>}
              {showConnectionTest && connectivityFromSettings && (connectivityResult || isTestingConnectivity) && (
                <button className="secondary-button" type="button" onClick={onOpenConnectivityDialog}>
                  {isTestingConnectivity ? 'Show running connection test' : 'Show last connection test'}
                </button>
              )}
              <button
                className="primary-button settings-save-button"
                type="button"
                onClick={() => void onSaveAll()}
                disabled={busy || isSavingSettings || isChoosingDirectory}
              >
                Save
              </button>
            </div>
            {settingsHint && <div className="hint">{settingsHint}</div>}
          </div>
        }
      >
        <SettingsPanel
          statusRunning={status.running || isStarting}
          features={draftFeatures}
          settings={dialogSettings}
          setSettings={setDialogSettings}
          onChooseDirectory={onChooseTranscriptDirectory}
          choosingDirectory={isChoosingDirectory}
        />

        <ConfigPanel
          configState={configState}
          configDraft={configDraft}
          statusRunning={status.running || isStarting}
          liveAzure={draftFeatures.mode === 'live' && draftFeatures.azure}
          liveEndpointRequired={draftFeatures.mode === 'live' && draftFeatures.azure && draftFeatures.endpoint}
          setConfigDraft={setConfigDraft}
        />

        <ProxyPanel
          configDraft={configDraft}
          setConfigDraft={setConfigDraft}
        />
      </SettingsDialog>

      <AboutDialog isOpen={aboutOpen} onClose={() => setAboutOpen(false)} onOpenRepository={onOpenRepository} />

      <CostDialog isOpen={costOpen} onClose={() => setCostOpen(false)} onOpenPricing={onOpenAzurePricing} />

      <ConnectivityDialog
        isOpen={connectivityDialogOpen}
        isTesting={isTestingConnectivity}
        kind={connectivityKind}
        result={connectivityResult}
        onClose={closeConnectivityDialog}
      />

      {toast && (
        toast.persistent ? (
          <div className={`toast toast-visible toast-${toast.variant} toast-persistent`.trim()} role="alert">
            <div className="toast-copyable-text">{toast.message}</div>
            <button className="toast-close-button" type="button" onClick={dismissToast} aria-label="Close error message">
              Close
            </button>
          </div>
        ) : (
          <div className={`toast toast-visible toast-${toast.variant}`.trim()} role="status">
            {toast.message}
          </div>
        )
      )}
    </main>
  )
}
