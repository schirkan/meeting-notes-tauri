import { after, before, test } from 'node:test'
import assert from 'node:assert/strict'
import { fileURLToPath } from 'node:url'
import { createServer } from 'vite'
import { chromium } from 'playwright'
import packageJson from '../package.json' with { type: 'json' }

let server
let browser
let baseUrl

before(async () => {
  server = await createServer({
    configFile: fileURLToPath(new URL('../vite.config.ts', import.meta.url)),
    server: { host: '127.0.0.1', port: 0, hmr: false, open: false }
  })
  await server.listen()
  baseUrl = `http://127.0.0.1:${server.httpServer.address().port}`
  browser = await chromium.launch({ channel: 'msedge', headless: true })
})

after(async () => {
  await browser?.close()
  await server?.close()
})

const validConfig = {
  endpoint: 'https://example.test',
  region: 'westeurope',
  speechKey: 'test-key',
  interimResults: true
}

async function openApp(options) {
  const page = await browser.newPage({ viewport: { width: 1280, height: 860 }, timezoneId: options.timezoneId })
  await page.route(/\/preload\/index\.ts(?:\?.*)?$/, (route) => route.fulfill({
    contentType: 'application/javascript',
    body: ''
  }))
  await page.addInitScript((input) => {
    if (input.freezeSilenceClock) {
      // The silence countdown must not depend on how quickly the runner reads
      // the text, so the clock is frozen before the app mounts. The test moves
      // the clock with window.silenceClockOffset.
      const realNow = performance.now.bind(performance)
      const frozen = realNow()
      window.silenceClockOffset = 0
      Object.defineProperty(performance, 'now', { value: () => frozen + window.silenceClockOffset })
    }
    if (input.webSpeech) {
      window.SpeechRecognition = class {
        start() {
          window.webRecognition = this
          if (!input.deferWebStart) queueMicrotask(() => this.onstart?.())
        }
        stop() {
          this.onresult?.({ resultIndex: 1, results: [null, { isFinal: true, 0: { transcript: 'Last browser words', confidence: 0.9 } }] })
          queueMicrotask(() => this.onend?.())
        }
        abort() { window.webAborted = true }
      }
    }
    const noSubscription = () => () => {}
    const stoppedStatus = { running: false, paused: false }
    let currentStatus = input.running
      ? { running: true, paused: false, startedAt: input.startedAt ?? new Date().toISOString() }
      : stoppedStatus
    let onStatus
    window.emitStatus = (status) => {
      currentStatus = status
      onStatus?.(status)
      return status
    }
    window.settingsSaveError = input.saveSettingsError
    window.directoryPickerResult = input.directoryPickerResult ?? null
    window.batchPickerResult = input.batchPickerResult ?? null
    window.batchInspections = input.batchInspections ?? {}
    window.batchResult = input.batchResult ?? []
    window.transcriptApi = {
      // T-541: Das lokale Modell laeuft im Worker; der Renderer fragt nur
      // seinen Zustand ab und lauscht auf den Download-Fortschritt.
      getSttModelState: async () => ({
        id: 'nemotron-labs-unified-asr-0.6b-Q8_0',
        fileName: 'nemotron-labs-unified-asr-0.6b-Q8_0.gguf',
        revision: 'b4e9896606dea32ab54d35ad8751e54864fb1af2',
        sizeBytes: 740361088,
        installed: false,
        path: null,
        partialBytes: 0,
        downloading: false
      }),
      downloadSttModel: async () => ({
        id: 'nemotron-labs-unified-asr-0.6b-Q8_0',
        fileName: 'nemotron-labs-unified-asr-0.6b-Q8_0.gguf',
        revision: 'b4e9896606dea32ab54d35ad8751e54864fb1af2',
        sizeBytes: 740361088,
        installed: true,
        path: 'C:\\\\models\\\\nemotron-labs-unified-asr-0.6b-Q8_0.gguf',
        partialBytes: 740361088,
        downloading: false
      }),
      cancelSttModelDownload: async () => {},
      removeSttModel: async () => ({
        id: 'nemotron-labs-unified-asr-0.6b-Q8_0',
        fileName: 'nemotron-labs-unified-asr-0.6b-Q8_0.gguf',
        revision: 'b4e9896606dea32ab54d35ad8751e54864fb1af2',
        sizeBytes: 740361088,
        installed: false,
        path: null,
        partialBytes: 0,
        downloading: false
      }),
      onSttModelProgress: () => () => {},
      toggleDevtools: async () => {
        if (input.devtoolsError) throw new Error(input.devtoolsError)
        window.devtoolsToggleCalls = (window.devtoolsToggleCalls ?? 0) + 1
      },
      openRepository: async () => { window.repositoryOpened = true },
      openAzurePricing: async () => { window.azurePricingOpened = true },
      getStatus: async () => {
        const snapshot = currentStatus
        if (input.deferInitialStatus) {
          return new Promise(resolve => { window.completeInitialStatus = () => resolve(snapshot) })
        }
        return snapshot
      },
      start: async (provider, mode, requestedAtMs, meetingTitle) => {
        window.lastStartCalled = true
        window.lastStartProvider = provider
        window.lastStartMode = mode
        window.lastStartRequestedAt = requestedAtMs
        window.lastStartMeetingTitle = meetingTitle
        if (input.deferStart) return new Promise((resolve, reject) => { window.completeStart = resolve; window.rejectStart = reject })
        return window.emitStatus({ running: true, paused: false, startedAt: new Date().toISOString() })
      },
      stop: async () => {
        window.lastStopCalled = true
        // Rust emits stopped even if shutting down the sidecar fails.
        const nextStatus = input.stopRecording ? { ...stoppedStatus, recording: { ...input.stopRecording,
          startedAt: new Date(window.lastStartRequestedAt).toISOString() } } : stoppedStatus
        window.emitStatus(nextStatus)
        if (input.stopError) throw input.stopError
        return nextStatus
      },
      pickBatchAudio: async () => {
        window.batchPickerCalls = (window.batchPickerCalls ?? 0) + 1
        if (window.batchPickerError) throw window.batchPickerError
        if (input.deferBatchPick && window.batchPickerCalls === 1) await new Promise(resolve => { window.completeBatchPick = resolve })
        return window.batchPickerResult
      },
      inspectBatchAudio: async (path) => {
        window.batchInspectedPaths ??= []
        window.batchInspectedPaths.push(path)
        return window.batchInspections[path] ?? { estimated: false }
      },
      transcribeBatchAudio: async (tracks, provider, model) => {
        window.batchCalls ??= []
        window.batchCalls.push({ tracks, provider, model })
        if (input.deferBatch && window.batchCalls.length === 1) {
          await new Promise((resolve, reject) => {
            window.completeBatch = resolve
            window.failBatch = () => reject(new Error('The file transcription was cancelled.'))
          })
        }
        if (window.batchError) throw window.batchError
        return window.batchResult
      },
      cancelBatchTranscription: async () => {
        window.batchCancelCalls = (window.batchCancelCalls ?? 0) + 1
        if (input.batchCancelError) throw input.batchCancelError
        // Der Sidecar bricht den Lauf ab und meldet den Abbruch als Fehler.
        window.failBatch?.()
      },
      pause: async () => { window.lastPauseCalled = true; return window.emitStatus({ ...currentStatus, paused: true }) },
      resume: async () => { window.lastResumeCalled = true; return window.emitStatus({ ...currentStatus, paused: false }) },
      getSettings: async () => {
        const settings = {
          language: input.language ?? 'de-DE',
          fileTranscription: input.fileTranscription,
          devices: {},
          transcription: input.transcription,
          diarization: input.diarization,
          timeFormat: input.timeFormat,
          transcript: input.transcript,
          autoStart: input.autoStart,
          window: input.windowSettings
        }
        if (input.deferInitialSettings) {
          return new Promise(resolve => { window.completeInitialSettings = () => resolve(settings) })
        }
        return settings
      },
      saveSettings: async (settings) => {
        window.settingsSaveCalls ??= []
        window.settingsSaveCalls.push(settings)
        if (window.settingsSaveError) throw new Error(window.settingsSaveError)
        if (input.deferSettings) {
          window.pendingSettingsSaves ??= []
          return new Promise((resolve) => window.pendingSettingsSaves.push(() => {
            window.lastSavedSettings = settings
            resolve(settings)
          }))
        }
        window.lastSavedSettings = settings
        return settings
      },
      getDevices: async () => {
        if (input.devicesError) throw new Error('Device test failed')
        return { inputs: input.inputs ?? [], outputs: input.outputs ?? [], fetchedAtIso: new Date(0).toISOString() }
      },
      getDebugLog: async () => input.debugLog ?? [],
      clearDebugLog: async () => { window.lastClearLogCalled = true; return { cleared: input.debugLog?.length ?? 0 } },
      getConfig: async () => {
        if (input.configError) throw new Error('Configuration not readable')
        return input.configState
      },
      saveConfig: async (config) => {
        if (input.saveConfigError) throw new Error(input.saveConfigError)
        window.lastSavedConfig = config
        return { exists: true, path: 'test-config', config }
      },
      reset: async () => {
        if (input.deferReset) {
          return new Promise(resolve => { window.completeReset = resolve })
        }
      },
      saveTranscriptMarkdown: async (markdown) => {
        window.lastSavedMarkdown = markdown
        window.transcriptWrites = (window.transcriptWrites ?? 0) + 1
        if (input.deferTranscriptWrite) {
          await new Promise((resolve, reject) => {
            window.completeTranscriptWrite = (error) => error ? reject(error) : resolve()
          })
        }
        return 'D:/Notes/transcript-2026-11-11-22-05-00.md'
      },
      saveTranscriptMarkdownAs: async (markdown, title) => {
        window.lastSavedMarkdown = markdown
        window.lastSavedMarkdownTitle = title
        window.transcriptWrites = (window.transcriptWrites ?? 0) + 1
        if (input.deferTranscriptWrite) {
          await new Promise((resolve, reject) => {
            window.completeTranscriptWrite = (error) => error ? reject(error) : resolve()
          })
        }
        if (input.cancelSaveDialog) return null
        return 'D:/Notes/transcript-2026-11-11-22-05-00.md'
      },
      onQuitExport: (callback) => { window.emitQuitExport = callback; return () => { delete window.emitQuitExport } },
      completeQuitExport: async (requestId, error) => {
        window.quitExportReplies ??= []
        window.quitExportReplies.push({ requestId, error })
      },
      selectTranscriptDirectory: async () => {
        window.directoryPickerCalls = (window.directoryPickerCalls ?? 0) + 1
        if (input.directoryPickerError) throw new Error(input.directoryPickerError)
        return window.directoryPickerResult
      },
      testAzureConnectivity: async (payload) => {
        window.lastConnectivityPayload = payload
        if (input.connectivityError) throw input.connectivityError
        if (input.deferConnectivity) {
          return new Promise((resolve) => { window.completeConnectivity = resolve })
        }
        return input.connectivityResult
      },
      copyTranscript: async (segments, startedAt, title) => {
        window.lastCopiedSegments = segments
        window.lastCopiedStart = startedAt
        window.lastCopiedTitle = title
      },
      onSegment: (callback) => {
        window.emitSegment = callback
        return () => { delete window.emitSegment }
      },
      onError: noSubscription,
      onStatus: (callback) => { onStatus = callback; return () => { onStatus = undefined } },
      onAudioActivity: (callback) => { window.emitAudioActivity = callback; return noSubscription() },
      showSilenceWarning: async () => {
        window.silenceWarningCalls = (window.silenceWarningCalls ?? 0) + 1
        if (input.deferSilenceWarning) await new Promise(resolve => { window.completeSilenceWarning = resolve })
      },
      onDebugLog: (callback) => { window.emitDebugLog = callback; return () => { delete window.emitDebugLog } },
      onMeetingDetected: (callback) => { window.emitMeetingDetected = callback; return () => { delete window.emitMeetingDetected } }
    }
    window.transcriptSidecar = {
      onCrashed: (callback) => { window.emitCrashed = callback; return () => { delete window.emitCrashed } }
    }
  }, options)
  await page.goto(baseUrl)
  await page.locator('.console-shell').waitFor()
  return page
}

async function reopenSettings(page) {
  await page.getByRole('dialog', { name: 'Settings', exact: true }).waitFor({ state: 'hidden' })
  await page.getByRole('button', { name: 'Open settings dialog' }).click()
}

test('settings waits for initial data before presenting an editable draft and focuses save', async () => {
  const page = await openApp({ configState: { exists: false, path: 'test-config', config: null }, language: 'nl-NL', deferInitialSettings: true })
  try {
    await page.waitForFunction(() => typeof window.completeInitialSettings === 'function')
    const dialog = page.getByRole('dialog', { name: 'Settings', exact: true })
    assert.equal(await dialog.count(), 0)
    await page.evaluate(() => window.completeInitialSettings())
    await reopenSettings(page)
    await dialog.waitFor()
    await page.waitForFunction(() => document.activeElement?.classList.contains('settings-save-button'))
    assert.equal(await dialog.getByLabel('Primary language').count(), 0)
    await dialog.getByRole('button', { name: 'Close dialog', exact: true }).click()
    await dialog.waitFor({ state: 'hidden' })
  } finally { await page.close() }
})

test('settings drafts are isolated, warn on close, discard and only persist on save', async () => {
  const page = await openApp({ configState: { exists: true, path: 'test-config', config: validConfig } })
  try {
    await page.getByRole('button', { name: 'Open settings dialog' }).click()
    const dialog = page.getByRole('dialog', { name: 'Settings', exact: true })
    const close = dialog.getByRole('button', { name: 'Close dialog', exact: true })
    const hideFromTaskbar = dialog.getByRole('checkbox', { name: 'Hide from taskbar', exact: true })
    await page.waitForFunction(() => document.activeElement?.classList.contains('settings-save-button'))
    await hideFromTaskbar.uncheck()
    await dialog.getByLabel('Speech recognition endpoint (stt)', { exact: true }).fill('https://draft.test')
    await dialog.getByRole('checkbox', { name: 'Save transcript automatically', exact: true }).uncheck()
    assert.equal(await page.evaluate(() => window.lastSavedSettings), undefined)
    assert.equal(await page.evaluate(() => window.lastSavedConfig), undefined)
    page.once('dialog', confirmation => {
      assert.match(confirmation.message(), /Discard unsaved changes/)
      return confirmation.dismiss()
    })
    await close.click()
    assert.equal(await dialog.isVisible(), true)
    page.once('dialog', confirmation => confirmation.accept())
    await close.click()
    await dialog.waitFor({ state: 'hidden' })
    // An idle autosave must not include any abandoned dialog values.
    await page.getByRole('checkbox', { name: 'Transcribe speaker loopback', exact: true }).uncheck()
    await page.waitForFunction(() => window.lastSavedSettings?.transcription.speaker === false)
    assert.equal(await page.evaluate(() => window.lastSavedSettings.language), 'de-DE')
    assert.equal(await page.evaluate(() => window.lastSavedSettings.window.hideFromTaskbar), true)
    assert.equal(await page.evaluate(() => window.lastSavedSettings.transcript.markdownExport.enabled), true)
    assert.equal(await page.evaluate(() => window.lastSavedConfig), undefined)
    await reopenSettings(page)
    assert.equal(await dialog.getByLabel('Speech recognition endpoint (stt)', { exact: true }).inputValue(), validConfig.endpoint)
    await hideFromTaskbar.uncheck()
    await dialog.getByRole('button', { name: 'Save', exact: true }).click()
    await dialog.waitFor({ state: 'hidden' })
    await reopenSettings(page)
    assert.equal(await hideFromTaskbar.isChecked(), false)
    let prompted = false
    page.once('dialog', confirmation => { prompted = true; return confirmation.dismiss() })
    await close.click()
    assert.equal(prompted, false)
    await dialog.waitFor({ state: 'hidden' })
  } finally { await page.close() }
})

test('testing unsaved settings preserves drafts without persisting and footer buttons have equal height', async () => {
  const page = await openApp({ configState: { exists: true, path: 'test-config', config: validConfig }, connectivityError: 'test' })
  try {
    await page.getByRole('button', { name: 'Open settings dialog' }).click()
    const dialog = page.getByRole('dialog', { name: 'Settings', exact: true })
    await dialog.getByLabel('Host', { exact: true }).fill('draft.proxy')
    await dialog.getByLabel('Port', { exact: true }).fill('8080')
    await dialog.getByRole('button', { name: 'Test connection', exact: true }).click()
    const diagnostic = page.getByRole('dialog', { name: 'Connection test', exact: true })
    await diagnostic.waitFor()
    assert.equal(await page.evaluate(() => window.lastConnectivityPayload.language), 'de-DE')
    assert.equal(await page.evaluate(() => window.lastConnectivityPayload.proxy.host), 'draft.proxy')
    assert.equal(await page.evaluate(() => window.lastSavedSettings), undefined)
    assert.equal(await page.evaluate(() => window.lastSavedConfig), undefined)
    await diagnostic.getByRole('button', { name: 'Close dialog', exact: true }).click()
    assert.equal(await dialog.getByLabel('Host', { exact: true }).inputValue(), 'draft.proxy')
    for (const width of [1280, 950, 390]) {
      await page.setViewportSize({ width, height: 860 })
      const heights = await dialog.locator('.settings-dialog-footer-actions button').evaluateAll(buttons => buttons.map(button => button.getBoundingClientRect().height))
      assert.deepEqual(heights, [32, 32, 32])
      assert.equal(await dialog.locator('.settings-dialog-footer').evaluate(element => element.scrollWidth <= element.clientWidth), true)
    }
  } finally { await page.close() }
})

test('About has only a close button, repository link and focus trap; menu and F12 toggle DevTools', async () => {
  const page = await openApp({ configState: { exists: true, path: 'test-config', config: validConfig } })
  try {
    await page.getByLabel('More actions', { exact: true }).click()
    await page.getByRole('button', { name: 'Dev-Tools (F12)', exact: true }).click()
    await page.keyboard.press('F12')
    await page.waitForFunction(() => window.devtoolsToggleCalls === 2)
    await page.getByLabel('More actions', { exact: true }).click()
    await page.getByRole('button', { name: 'About', exact: true }).click()
    const dialog = page.getByRole('dialog', { name: 'About', exact: true })
    assert.equal((await dialog.boundingBox()).width, 450)
    assert.equal(await dialog.getByRole('button').count(), 1)
    await page.waitForFunction(() => document.activeElement?.classList.contains('settings-dialog-close'))
    assert.equal(await dialog.getByRole('heading', { name: 'Meeting Notes', exact: true }).count(), 1)
    assert.equal(await dialog.getByText(`Version: ${packageJson.version}`, { exact: true }).isVisible(), true)
    assert.match(await dialog.innerText(), /Martin Pietschmann/)
    assert.match(await dialog.innerText(), /License: MIT/)
    const [icon, details] = await Promise.all([dialog.getByRole('img').boundingBox(), dialog.locator('.about-details').boundingBox()])
    assert.ok(icon.width >= 96 && icon.x + icon.width < details.x)
    const gaps = await dialog.locator('.about-details > *').evaluateAll(elements => {
      const boxes = elements.map(element => element.getBoundingClientRect())
      return boxes.slice(1).map((box, index) => box.top - boxes[index].bottom)
    })
    assert.ok(gaps[0] > 0 && gaps.every(gap => gap === gaps[0]), `Uneven About spacing: ${gaps.join(', ')}`)
    await dialog.getByRole('link').click()
    assert.equal(await page.evaluate(() => window.repositoryOpened), true)
    await page.keyboard.press('Tab')
    assert.equal(await dialog.getByRole('button').evaluate(element => element === document.activeElement), true)
    await page.setViewportSize({ width: 390, height: 650 })
    assert.equal(await dialog.locator('.settings-dialog-grid').evaluate(element => element.scrollWidth <= element.clientWidth), true)
    await page.locator('.settings-dialog-overlay').click({ position: { x: 2, y: 2 } })
    assert.equal(await dialog.count(), 0)
    await page.getByLabel('More actions', { exact: true }).click()
    await page.getByRole('button', { name: 'About', exact: true }).click()
    await dialog.getByRole('button').click()
    assert.equal(await dialog.count(), 0)
  } finally { await page.close() }
})

test('Cost per model shows every model with its extras and opens the Azure pricing page', async () => {
  const page = await openApp({ configState: { exists: true, path: 'test-config', config: validConfig } })
  try {
    await page.getByRole('button', { name: 'Cost per model', exact: true }).click()
    const dialog = page.getByRole('dialog', { name: 'Cost per model', exact: true })
    await dialog.waitFor()
    const models = dialog.locator('.cost-model')
    assert.equal(await models.count(), 4)
    assert.deepEqual(await models.locator('h3').allInnerTexts(), [
      'Azure Speech (standard)',
      'Azure MAI Transcribe (Preview)',
      'Windows SAPI (Experimental)',
      'Web Speech API (Experimental)'
    ])
    // Every model carries its own extras, and the models are stacked.
    assert.ok(await models.locator('li').count() >= 12)
    // The dialog names the region and shows the list prices in Euro.
    const dialogText = await dialog.innerText()
    assert.match(dialogText, /Sweden Central/)
    assert.match(dialogText, /Live €0\.898\/h/)
    assert.match(dialogText, /Live and files €0\.090\/h/)
    assert.match(dialogText, /€0\.00\/h/)
    // The Azure Speech entry names the paid add-ons: speaker recognition and language ID.
    assert.match(dialogText, /Speaker recognition \+€0\.270\/h \(live only\)/)
    assert.match(dialogText, /Auto language detection \+€0\.270\/h \(live only\)/)
    assert.match(dialogText, /Live with both add-ons: €1\.438\/h · files include both/)
    // MAI Transcribe separates speakers for files, but not for the live model.
    assert.match(dialogText, /Speaker recognition works for files only/)
    assert.ok(!dialogText.includes('Free: app'), 'The Azure Speech entry still advertises free usage')
    const boxes = await models.evaluateAll(elements => elements.map(element => element.getBoundingClientRect()))
    assert.ok(boxes.slice(1).every((box, index) => box.top >= boxes[index].bottom), 'Models are not stacked')
    await dialog.getByRole('button', { name: 'Open Azure pricing' }).click()
    assert.equal(await page.evaluate(() => window.azurePricingOpened), true)
    await page.keyboard.press('Escape')
    assert.equal(await dialog.count(), 0)
  } finally { await page.close() }
})

test('web context menus are suppressed except in text fields and editable content', async () => {
  const page = await openApp({ configState: { exists: true, path: 'test-config', config: validConfig } })
  try {
    const prevented = locator => locator.evaluate(element => !element.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true })))
    assert.equal(await prevented(page.locator('.console-header')), true)
    assert.equal(await prevented(page.getByRole('checkbox', { name: 'Transcribe microphone', exact: true })), true)
    assert.equal(await prevented(page.getByRole('combobox', { name: 'Microphone', exact: true })), true)
    await page.getByRole('button', { name: 'Open settings dialog' }).click()
    assert.equal(await prevented(page.getByLabel('Speech recognition endpoint (stt)', { exact: true })), false)
    assert.equal(await prevented(page.getByLabel('Speech Key', { exact: true })), false)
    assert.equal(await page.locator('main').evaluate(element => {
      const editable = document.createElement('div')
      editable.contentEditable = 'true'
      const child = document.createElement('span')
      editable.append(child)
      element.append(editable)
      const prevented = !child.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true }))
      editable.remove()
      return prevented
    }), false)
  } finally { await page.close() }
})

for (const [name, configState] of [
  ['missing configuration', { exists: false, path: 'test-config', config: null }],
  ['unreadable configuration', { exists: true, path: 'test-config', config: null }],
  ['blank live endpoint', { exists: true, path: 'test-config', config: { ...validConfig, endpoint: ' ' } }],
  ['incomplete configuration', { exists: true, path: 'test-config', config: { ...validConfig, speechKey: ' ' } }],
  ['invalid proxy configuration', { exists: true, path: 'test-config', config: { ...validConfig, proxy: { host: 'proxy.test', port: 0 } } }]
]) {
  test(`${name} leaves settings closed and shows a bottom toast without layout shift`, async () => {
    const page = await openApp({ configState })
    try {
      await page.locator('.home-layout').waitFor()
      assert.equal(await page.getByRole('dialog', { name: 'Settings' }).count(), 0)
      const toast = page.locator('.toast')
      await toast.waitFor()
      assert.match(await toast.innerText(), configState.config?.endpoint.trim() ? /Azure configuration is missing or incomplete/ : /Azure Speech endpoint is missing/)
      assert.equal(await page.locator('main > .hint').count(), 0)
      const style = await toast.evaluate((element) => {
        const css = getComputedStyle(element)
        return { position: css.position, bottom: css.bottom }
      })
      assert.deepEqual(style, { position: 'fixed', bottom: '24px' })
      const before = await page.locator('.home-layout').boundingBox()
      await page.getByRole('button', { name: 'Close error message', exact: true }).click()
      const after = await page.locator('.home-layout').boundingBox()
      assert.deepEqual(after, before)
      assert.equal(await page.getByRole('dialog').count(), 0)
    } finally {
      await page.close()
    }
  })
}

test('valid startup configuration leaves settings closed', async () => {
  const page = await openApp({ configState: { exists: true, path: 'test-config', config: validConfig } })
  try {
    await recordStart(page).locator('xpath=self::button[not(@disabled)]').waitFor()
    assert.equal(await page.getByRole('dialog').count(), 0)
    assert.equal(await page.locator('.toast').count(), 0)
    // Auf der Startseite gibt es keine Sprecherzuordnung in der oberen Leiste.
    assert.equal(await page.getByRole('button', { name: /Speaker mapping/ }).count(), 0)
  } finally {
    await page.close()
  }
})

test('a first live paused status preserves segments and wins over a delayed initial status', async () => {
  const startedAt = new Date().toISOString()
  const page = await openApp({
    configState: { exists: true, path: 'test-config', config: validConfig },
    running: true,
    startedAt,
    deferInitialStatus: true
  })
  try {
    await page.waitForFunction(() => typeof window.completeInitialStatus === 'function')
    await emitSegments(page)
    await page.getByRole('button', { name: 'Speaker mapping show', exact: true }).click()
    await page.getByRole('textbox', { name: 'Display name for Mic · Guest-1', exact: true }).fill('Anna')
    await page.evaluate(value => window.emitStatus({ running: true, paused: true, startedAt: value }), startedAt)
    const resume = page.getByRole('button', { name: 'Resume', exact: true })
    await resume.waitFor()
    const badges = page.locator('.speaker-badge')
    assert.deepEqual(await badges.allTextContents(), ['Anna', 'Speaker · Guest-1'])

    // The Settings dialog waits for startup data, so its visibility confirms
    // the older status snapshot was processed, not just delivered to IPC.
    await page.getByRole('button', { name: 'Open settings dialog' }).click()
    await page.evaluate(() => window.completeInitialStatus())
    const dialog = page.getByRole('dialog', { name: 'Settings', exact: true })
    await dialog.waitFor()
    await dialog.getByRole('button', { name: 'Close dialog', exact: true }).click()
    assert.equal(await resume.isVisible(), true)
    assert.equal(await page.getByRole('button', { name: 'Clear transcript', exact: true }).isDisabled(), true)
    assert.deepEqual(await badges.allTextContents(), ['Anna', 'Speaker · Guest-1'])
  } finally { await page.close() }
})

test('settings shows all sections without navigation and preserves two-column layout, save and test payloads', async () => {
  const page = await openApp({
    configState: { exists: true, path: 'test-config', config: validConfig },
    connectivityError: 'Local diagnostic test'
  })
  try {
    await page.getByRole('button', { name: 'Open settings dialog' }).click()
    const dialog = page.getByRole('dialog', { name: 'Settings', exact: true })
    const panels = dialog.locator('.panel')
    assert.deepEqual(await panels.locator('h2').allTextContents(), ['General', 'Transcription', 'Azure', 'Proxy'])
    const azure = panels.nth(2)
    const proxy = panels.nth(3)
    // Alle Abschnitte stehen gleichzeitig auf einer Seite.
    assert.equal(await dialog.getByRole('navigation').count(), 0)
    assert.equal(await dialog.getByRole('tab').count(), 0)
    assert.equal(await dialog.getByRole('combobox', { name: 'Microphone', exact: true }).count(), 0)
    await azure.getByRole('heading', { name: 'Azure', exact: true }).scrollIntoViewIfNeeded()
    assert.equal(await azure.getByLabel('Host', { exact: true }).count(), 0)
    assert.equal(await proxy.getByRole('button', { name: 'Test connection', exact: true }).count(), 0)
    assert.equal(await azure.getByRole('button', { name: 'Test connection', exact: true }).count(), 0)
    assert.equal(await panels.locator('.meta-path').count(), 0)
    const footer = dialog.locator('.settings-dialog-footer')
    assert.equal(await footer.getByRole('button', { name: 'Test connection', exact: true }).count(), 1)
    assert.equal(await footer.getByRole('button', { name: 'Test connection', exact: true }).getAttribute('title'), null)
    assert.deepEqual(await footer.locator('.meta-path').allTextContents(), [
      'Configuration: test-config'
    ])
    assert.equal(await dialog.locator('.settings-dialog-grid .settings-dialog-footer').count(), 0)
    const dialogBox = await dialog.boundingBox()
    assert.equal(dialogBox.width, 770)
    const [endpointBox, regionBox] = await Promise.all([
      azure.getByLabel('Speech recognition endpoint (stt)', { exact: true }).boundingBox(),
      azure.getByLabel('Region', { exact: true }).boundingBox()
    ])
    assert.ok(endpointBox.y + endpointBox.height <= regionBox.y)
    const general = panels.nth(0)
    const transcription = panels.nth(1)
    assert.equal(await general.getByRole('checkbox').count(), 2)
    assert.equal(await transcription.getByRole('checkbox').count(), 4)
    const autoStart = transcription.getByRole('checkbox', { name: 'Start transcription automatically', exact: true })
    const autoStop = transcription.getByRole('checkbox', { name: 'Stop transcription automatically', exact: true })
    await autoStart.uncheck()
    assert.equal(await autoStop.isDisabled(), true)
    await autoStart.check()
    assert.equal(await autoStop.isDisabled(), false)
    assert.equal(await dialog.getByLabel('Transcription model').count(), 0)
    for (const [left, right] of [
      [autoStart.locator('..'), autoStop.locator('..')],
      [transcription.getByRole('checkbox', { name: 'Save transcript automatically', exact: true }).locator('..'), transcription.locator('.directory-control')]
    ]) {
      const [leftBox, rightBox] = await Promise.all([left.boundingBox(), right.boundingBox()])
      assert.equal(leftBox.y, rightBox.y)
      assert.ok(Math.abs(leftBox.width - rightBox.width) < 1)
      assert.ok(Math.abs(rightBox.x - leftBox.x - leftBox.width - 17) < 1)
    }
    for (const header of await panels.locator('.panel-header').all()) {
      assert.equal(await header.evaluate(element => getComputedStyle(element, '::after').borderTopWidth), '1px')
    }
    const gaps = await panels.locator('.settings-block').evaluateAll(elements => elements.map(element => {
      const style = getComputedStyle(element)
      return [style.columnGap, style.rowGap]
    }))
    assert.deepEqual(gaps, Array(4).fill(['17px', '17px']))
    for (const checkbox of await dialog.getByRole('checkbox').all()) {
      const box = await checkbox.boundingBox()
      assert.equal(box.width, 14)
      assert.equal(box.height, 14)
    }
    const exportControl = transcription.locator('.directory-control')
    assert.equal(await exportControl.locator('label').count(), 0)
    const toggleBox = await transcription.getByRole('checkbox', { name: 'Save transcript automatically', exact: true }).boundingBox()
    const pathBox = await exportControl.getByRole('textbox').boundingBox()
    assert.ok(toggleBox.x + toggleBox.width < pathBox.x)
    assert.ok(Math.abs(toggleBox.y + toggleBox.height / 2 - pathBox.y - pathBox.height / 2) < 1)
    const folderButton = exportControl.getByRole('button', { name: 'Choose save folder' })
    assert.equal(await folderButton.innerText(), '')
    assert.equal(await folderButton.getAttribute('title'), 'Choose folder')
    await proxy.getByRole('heading', { name: 'Proxy', exact: true }).scrollIntoViewIfNeeded()
    const gridBox = await dialog.locator('.settings-dialog-grid').boundingBox()
    const proxyBox = await proxy.boundingBox()
    assert.ok(proxyBox.y < gridBox.y + gridBox.height, 'Proxy-Abschnitt bleibt im sichtbaren Bereich')
    assert.equal(await panels.count(), 4)
    assert.equal(await proxy.locator('.settings-inline-hint').count(), 0)
    assert.equal(await proxy.getByRole('checkbox').count(), 0)
    assert.equal(await proxy.locator('input:disabled').count(), 0)
    await proxy.getByLabel('Host', { exact: true }).fill('proxy.test')
    await proxy.getByLabel('Port', { exact: true }).fill('8080')
    await proxy.getByLabel('Username (optional)', { exact: true }).fill('test-user')
    await proxy.getByLabel('Password (optional)', { exact: true }).fill('test-password')
    const proxyConfig = { host: 'proxy.test', port: 8080, username: 'test-user', password: 'test-password' }
    await dialog.getByRole('button', { name: 'Save', exact: true }).click()
    await page.waitForFunction(() => !!window.lastSavedConfig)
    assert.deepEqual(await page.evaluate(() => window.lastSavedConfig), { ...validConfig, proxy: proxyConfig })
    await reopenSettings(page)
    await proxy.getByRole('heading', { name: 'Proxy', exact: true }).scrollIntoViewIfNeeded()
    assert.deepEqual(await dialog.boundingBox(), dialogBox)
    for (const width of [1280, 800, 560, 390]) {
      await page.setViewportSize({ width, height: 860 })
      const before = await dialog.boundingBox()
      for (const section of ['General', 'Transcription', 'Azure', 'Proxy']) {
        await dialog.getByRole('heading', { name: section, exact: true }).scrollIntoViewIfNeeded()
        assert.deepEqual(await dialog.boundingBox(), before)
        assert.equal(await panels.count(), 4)
      }
      const [host, port, username, password] = await Promise.all([
        'Host', 'Port', 'Username (optional)', 'Password (optional)'
      ].map(name => proxy.getByLabel(name, { exact: true }).boundingBox()))
      if (width > 500) {
        assert.equal(host.y, port.y)
        assert.equal(host.y, username.y)
        assert.equal(username.y, password.y)
        assert.ok(Math.abs(host.width / port.width - 35 / 15) < 0.05)
        assert.ok(Math.abs(username.width - password.width) < 1)
        assert.ok(host.x + host.width <= port.x)
      } else {
        assert.ok(port.y > host.y + host.height)
        assert.ok(password.y > username.y + username.height)
      }
      assert.equal(await dialog.evaluate((element) => element.scrollWidth <= element.clientWidth), true)
      assert.equal(await footer.evaluate((element) => element.scrollWidth <= element.clientWidth), true)
    }
    await footer.getByRole('button', { name: 'Test connection', exact: true }).click()
    await page.getByRole('dialog', { name: 'Connection test', exact: true }).locator('tbody tr').waitFor()
    assert.deepEqual(await page.evaluate(() => window.lastConnectivityPayload), {
      ...validConfig, proxy: proxyConfig, language: 'de-DE', mode: 'live',
      transcription: { mic: true, speaker: true, audioMode: 'dual-mono' },
      autoLanguageDetection: true,
      diarization: true
    })
    await page.getByRole('dialog', { name: 'Connection test', exact: true }).getByRole('button', { name: 'Close dialog', exact: true }).click()
    await proxy.getByLabel('Host', { exact: true }).fill('')
    await dialog.getByRole('button', { name: 'Save', exact: true }).click()
    await dialog.waitFor({ state: 'hidden' })
    assert.deepEqual(await page.evaluate(() => window.lastSavedConfig), validConfig)
  } finally {
    await page.close()
  }
})

test('settings offers a single save button in the footer that persists config and settings together', async () => {
  const page = await openApp({ configState: { exists: true, path: 'test-config', config: validConfig } })
  try {
    await page.getByRole('button', { name: 'Open settings dialog' }).click()
    const dialog = page.getByRole('dialog', { name: 'Settings', exact: true })
    const footer = dialog.locator('.settings-dialog-footer')

    assert.equal(await dialog.boundingBox().then((box) => box.height), 620)
    const hintText = 'After saving, window settings apply immediately. Transcription settings apply to the next session.'
    assert.equal(await dialog.locator('.settings-dialog-grid').getByText(hintText, { exact: true }).count(), 0)
    const hint = footer.getByText(hintText, { exact: true })
    assert.equal(await hint.count(), 1)
    for (const width of [1280, 390]) {
      await page.setViewportSize({ width, height: 860 })
      const copy = await footer.locator('.settings-dialog-footer-copy').boundingBox()
      const save = await footer.getByRole('button', { name: 'Save', exact: true }).boundingBox()
      const hintBox = await hint.boundingBox()
      const path = await footer.locator('.meta-path').boundingBox()
      const content = await footer.locator('.settings-dialog-footer-content').boundingBox()
      assert.equal(hintBox.x, path.x)
      assert.ok(path.y >= hintBox.y + hintBox.height)
      if (width > 500) {
        assert.ok(save.x >= copy.x + copy.width)
        assert.ok(Math.abs(save.y + save.height / 2 - copy.y - copy.height / 2) < 1)
      } else {
        assert.ok(save.y >= copy.y + copy.height)
      }
      const connection = await footer.getByRole('button', { name: 'Test connection', exact: true }).boundingBox()
      assert.equal(save.height, connection.height)
      assert.equal(save.height, 32)
      assert.equal(save.x + save.width, content.x + content.width)
    }
    await page.setViewportSize({ width: 1280, height: 860 })

    // Genau ein Speichern-Button im Dialog, und er liegt im Footer.
    assert.equal(await dialog.getByRole('button', { name: 'Save', exact: true }).count(), 1)
    assert.equal(await footer.getByRole('button', { name: 'Save', exact: true }).count(), 1)
    assert.equal(await dialog.locator('.panel').getByRole('button', { name: 'Save', exact: true }).count(), 0)
    // Die alten, panelspezifischen Buttons existieren nicht mehr.
    assert.equal(await dialog.getByRole('button', { name: 'Save settings', exact: true }).count(), 0)
    assert.equal(await dialog.getByRole('button', { name: 'Save Azure configuration', exact: true }).count(), 0)

    // Der Button steht unterhalb aller drei Bereiche.
    const footerBox = await footer.boundingBox()
    const bodyBox = await dialog.locator('.settings-dialog-grid').boundingBox()
    assert.ok(footerBox.y >= bodyBox.y + bodyBox.height)

    // Ein Klick speichert beide Abschnitte: Benutzereinstellungen und Azure-Konfiguration.
    await dialog.getByRole('checkbox', { name: 'Hide from taskbar', exact: true }).uncheck()
    await dialog.getByRole('button', { name: 'Save', exact: true }).click()
    await page.waitForFunction(() => !!window.lastSavedSettings && !!window.lastSavedConfig)
    assert.equal(await page.evaluate(() => window.lastSavedSettings.window.hideFromTaskbar), false)
    assert.deepEqual(await page.evaluate(() => window.lastSavedConfig), validConfig)
    await dialog.waitFor({ state: 'hidden' })
  } finally {
    await page.close()
  }
})

test('native model selection applies the matrix and saves without Azure credentials', async () => {
  const page = await openApp({ configState: { exists: false, path: 'test-config', config: null }, webSpeech: true })
  try {
    const dialog = page.getByRole('dialog', { name: 'Settings', exact: true })
    const live = page.getByRole('region', { name: 'Record a meeting' })
    const model = live.getByLabel('Transcription model')
    // T-541: Das lokale Modell laeuft im Worker und ist eine Live-Option.
    assert.deepEqual(await model.locator('option').allTextContents(), [
      'Azure Speech (standard)', 'Azure MAI Transcribe (Preview)', 'Windows SAPI (Experimental)', 'Web Speech API (Experimental)', 'Local model (Experimental)'
    ])
    await model.selectOption('windows-sapi')
    await live.locator('#live-model-heading + select:not(:disabled)').waitFor()
    assert.equal(await live.getByLabel('Primary language').isEnabled(), true)
    assert.equal(await live.getByLabel('Audio stream mode').isDisabled(), true)
    assert.equal(await live.getByLabel('Speaker recognition', { exact: true }).isDisabled(), true)
    assert.equal(await live.getByLabel('Enable interim results').isDisabled(), true)
    await model.selectOption('web-speech')
    await live.locator('#live-model-heading + select:not(:disabled)').waitFor()
    assert.equal(await live.getByLabel('Enable interim results').isEnabled(), true)
    await reopenSettings(page)
    assert.equal(await dialog.getByLabel('Start transcription automatically').isDisabled(), true)
    await dialog.getByRole('button', { name: 'Check model availability' }).click()
    const availability = page.getByRole('dialog', { name: 'Model availability' })
    await availability.getByText('Model check passed').waitFor()
    assert.equal(await page.evaluate(() => window.lastConnectivityPayload), undefined)
    await availability.getByRole('button', { name: 'Close dialog', exact: true }).click()
    await dialog.getByRole('button', { name: 'Close dialog', exact: true }).click()
    await dialog.waitFor({ state: 'hidden' })
    assert.equal(await page.evaluate(() => window.lastSavedSettings.transcription.provider), 'web-speech')
    assert.equal(await page.evaluate(() => window.lastSavedConfig), undefined)
    assert.equal(await page.getByLabel('Transcribe speaker loopback').isDisabled(), true)
    assert.equal(await page.getByLabel('Microphone', { exact: true }).isDisabled(), true)
  } finally { await page.close() }
})

test('a removed saved model requires explicit reselection instead of falling back to Azure', async () => {
  const page = await openApp({ configState: { exists: true, path: 'test-config', config: validConfig },
    transcription: { provider: 'windows-ai-speech' } })
  try {
    const live = page.getByRole('region', { name: 'Record a meeting' })
    const model = live.getByLabel('Transcription model')
    await model.waitFor()
    assert.equal(await model.inputValue(), 'unsupported')
    assert.equal(await model.locator('option[value="windows-ai-speech"]').count(), 0)
    assert.ok(await recordStart(page).isDisabled())
    assert.equal(await page.evaluate(() => window.lastStartCalled), undefined)
    await model.selectOption('windows-sapi')
    await page.waitForFunction(() => window.lastSavedSettings?.transcription.provider === 'windows-sapi')
    assert.equal(await page.evaluate(() => window.lastSavedSettings.transcription.provider), 'windows-sapi')
  } finally { await page.close() }
})

function recordStart(page) {
  return page.getByRole('button', { name: /^(Start|Start live transcription)$/ })
}

function fileWorkflow(page) {
  return page.getByRole('region', { name: 'Transcribe audio files', exact: true })
}

async function localStartValue(field, instant) {
  return field.evaluate((input, value) => {
    const date = new Date(value)
    const picker = input.cloneNode()
    picker.value = new Date(date.getTime() - date.getTimezoneOffset() * 60_000).toISOString().slice(0, -1)
    return picker.value
  }, instant)
}

test('Web Speech starts without Azure, drains finals on quit and does not call the sidecar stop', async () => {
  const page = await openApp({ configState: { exists: true, path: 'test-config', config: null },
    transcription: { provider: 'web-speech', webInterimResults: true }, webSpeech: true })
  try {
    await recordStart(page).click()
    await page.getByRole('button', { name: 'Stop', exact: true }).waitFor()
    assert.equal(await page.getByRole('button', { name: 'Pause', exact: true }).isDisabled(), true)
    assert.deepEqual(await page.evaluate(() => [window.lastStartProvider, window.webRecognition.lang, window.webRecognition.interimResults]), ['web-speech', 'de-DE', true])
    assert.equal(await page.evaluate(() => window.lastStartMode), 'live')
    assert.equal(await fileWorkflow(page).count(), 0)
    await page.evaluate(() => {
      window.firstWebRecognition = window.webRecognition
      window.webRecognition.onend()
    })
    await page.waitForFunction(() => window.webRecognition !== window.firstWebRecognition)
    assert.ok(await page.getByRole('button', { name: 'Stop', exact: true }).isVisible())
    await page.evaluate(() => {
      window.emitStatus({ running: false })
      window.emitQuitExport('web-quit')
    })
    await page.waitForFunction(() => window.quitExportReplies?.length === 1)
    assert.match(await page.evaluate(() => window.lastSavedMarkdown), /Last browser words/)
    assert.deepEqual(await page.evaluate(() => window.quitExportReplies), [{ requestId: 'web-quit', error: null }])
    assert.equal(await page.evaluate(() => window.lastStopCalled), undefined)
  } finally { await page.close() }
})

for (const web of [false, true]) {
  test(`${web ? 'Web Speech readiness' : 'delayed native start'} preserves the prior transcript, alias and timing until confirmed`, async () => {
    const page = await openApp({ configState: { exists: true, path: 'test-config', config: validConfig },
      running: true, startedAt: new Date(Date.now() - 60_000).toISOString(),
      transcription: web ? { provider: 'web-speech' } : undefined, webSpeech: web, deferWebStart: web, deferStart: !web,
      transcript: { markdownExport: { enabled: false } } })
    const timer = page.locator('.live-badge time')
    const stop = page.getByRole('button', { name: 'Stop', exact: true })
    const nextStart = '2026-11-24T17:43:21.000Z'
    const nextSegment = { id: 'new-final', sessionId: 'new-session', source: 'mic', speaker: 'Guest-1', speakerIdentified: true,
      timestampIso: nextStart, language: 'en-US', text: 'First newly confirmed segment', state: 'final' }
    try {
      await stop.waitFor()
      await emitSegments(page, 1)
      await page.getByRole('button', { name: 'Speaker mapping show', exact: true }).click()
      await page.getByRole('textbox', { name: /Display name for Mic.*Guest-1/ }).fill('Previous speaker alias')
      await stop.click()
      await stop.waitFor({ state: 'hidden' })
      const oldTiming = [await timer.innerText(), await timer.getAttribute('title')]
      const assertPrevious = async () => {
        assert.deepEqual([await timer.innerText(), await timer.getAttribute('title')], oldTiming)
        assert.deepEqual(await page.locator('.speaker-badge').allTextContents(), ['Previous speaker alias'])
        assert.equal(await page.locator('.segment.final').count(), 1)
      }
      const startFromHome = async () => {
        await page.getByRole('button', { name: 'Home', exact: true }).click()
        await recordStart(page).click()
      }
      await startFromHome()
      if (web) {
        await page.waitForFunction(() => !!window.webRecognition)
      } else {
        await page.waitForFunction(() => !!window.rejectStart)
        await page.evaluate(({ startedAt, segment }) => {
          window.emitStatus({ running: true, startedAt })
          window.emitSegment(segment)
        }, { startedAt: nextStart, segment: nextSegment })
      }
      await assertPrevious()
      await page.evaluate(web => web ? window.webRecognition.onerror({ error: 'not-allowed' }) : window.rejectStart('Native start rejected'), web)
      await page.getByRole('alert').getByText(web ? /Microphone access was denied/ : /Native start rejected/).waitFor()
      await page.getByRole('button', { name: 'Transcript', exact: true }).click()
      await assertPrevious()

      if (web) await page.evaluate(() => { window.webRecognition = undefined })
      else await page.evaluate(() => { window.completeStart = undefined })
      await startFromHome()
      await page.waitForFunction(web => web ? !!window.webRecognition : !!window.completeStart, web)
      await page.evaluate(({ web, segment }) => {
        if (web) {
          window.webRecognition.onstart()
          window.webRecognition.onresult({ resultIndex: 0, results: [{ isFinal: true, 0: { transcript: segment.text, confidence: 0.9 } }] })
        } else {
          const next = window.emitStatus({ running: true, startedAt: segment.timestampIso })
          window.emitSegment(segment)
          window.completeStart(next)
        }
      }, { web, segment: nextSegment })
      await stop.waitFor()
      await page.getByText(nextSegment.text, { exact: true }).waitFor()
      assert.equal(await page.locator('.segment.final').count(), 1)
      assert.equal(await page.getByText('Previous speaker alias', { exact: true }).count(), 0)
    } finally { await page.close() }
  })
}

test('Meeting mode controls automatic recording, and clean stop prefills both WAVs with the click time', async () => {
  const micPath = 'D:/recordings/2026-11-27T16-25-22.123Z-mic.wav'
  const speakerPath = 'D:/recordings/2026-11-27T16-25-22.123Z-speaker.wav'
  const startedAt = '2026-11-27T16:25:22.123Z'
  const page = await openApp({ configState: { exists: true, path: 'test-config', config: null }, transcription: { provider: 'windows-sapi' }, stopRecording: { micPath, speakerPath },
    inputs: [{ id: 'batch-mic', name: 'Batch mic', isDefault: false }], outputs: [{ id: 'batch-speaker', name: 'Batch speaker', isDefault: false }] })
  try {
    const left = page.getByRole('region', { name: 'Record a meeting' })
    assert.ok(await left.getByRole('radio', { name: 'Transcribe live' }).isChecked())
    assert.equal(await left.getByLabel('Transcription model').inputValue(), 'windows-sapi')
    await left.getByRole('radio', { name: 'Record for later' }).check()
    await page.waitForFunction(() => window.lastSavedSettings?.transcription.mode === 'batch')
    await reopenSettings(page)
    const dialog = page.getByRole('dialog', { name: 'Settings' })
    assert.ok(await dialog.getByLabel('Start recording automatically').isEnabled())
    assert.ok(await dialog.getByLabel('Stop recording automatically').isEnabled())
    assert.equal(await dialog.getByLabel('Transcription model').count(), 0)
    assert.equal(await dialog.getByLabel('Audio stream mode').count(), 0)
    assert.equal(await dialog.getByLabel('Enable interim results').count(), 0)
    // Der Verbindungstest ist auch im Dateimodus sichtbar (T-533).
    assert.equal(await dialog.getByRole('button', { name: /test.*connection|check model availability/i }).count(), 1)
    await dialog.getByRole('button', { name: 'Close dialog', exact: true }).click()
    await dialog.waitFor({ state: 'hidden' })
    assert.equal(await left.getByLabel('Transcription model').isVisible(), false)
    await page.getByLabel('Microphone', { exact: true }).selectOption('batch-mic')
    await page.getByLabel('Speaker Loopback', { exact: true }).selectOption('batch-speaker')
    assert.ok(await page.getByLabel('Record microphone', { exact: true }).isChecked())
    assert.ok(await page.getByLabel('Record speaker loopback', { exact: true }).isChecked())
    await page.evaluate((instant) => { Date.now = () => instant }, Date.parse(startedAt))
    await page.getByRole('button', { name: 'Start recording', exact: true }).click()
    const stop = page.getByRole('button', { name: 'Stop recording', exact: true })
    await stop.waitFor()
    assert.equal(await page.getByRole('button', { name: 'Pause', exact: true }).count(), 0)
    assert.equal(await fileWorkflow(page).count(), 0)
    assert.deepEqual(await page.evaluate(() => [window.lastStartProvider, window.lastStartMode, window.lastSavedSettings.devices, window.lastStartRequestedAt]), [
      'windows-sapi', 'batch', { micId: 'batch-mic', speakerLoopbackId: 'batch-speaker' }, Date.parse(startedAt)
    ])
    await stop.click()
    const form = fileWorkflow(page)
    await form.getByLabel('Microphone WAV file path').waitFor()
    assert.equal(await form.getByLabel('Microphone WAV file path').inputValue(), micPath)
    assert.equal(await form.getByLabel('Speaker WAV file path').inputValue(), speakerPath)
    for (const source of ['Microphone', 'Speaker']) {
      const time = form.getByLabel(`${source} start time`)
      assert.equal(await time.inputValue(), await localStartValue(time, startedAt))
    }
    assert.equal(await form.getByText(/estimated/i).count(), 0)
    assert.equal(await page.evaluate(() => window.batchCalls ?? window.transcriptWrites), undefined)
    await page.getByRole('button', { name: 'Transcribe', exact: true }).click()
    await page.getByRole('alert').getByText(/Configure the Azure region and speech key/).waitFor()
    assert.equal(await page.evaluate(() => window.batchCalls), undefined)
  } finally { await page.close() }
})

const batchFinal = { id: 'batch-test', sessionId: 'batch-session', source: 'mic', speaker: '', timestampIso: '2026-11-26T11:11:00Z', text: 'Batch final text', state: 'final' }

test('manual WAV times require a DST offset; an inspected timestamp keeps its original ISO', async () => {
  const mic = 'D:/manual.wav'
  const speaker = 'D:/inspected.wav'
  const inspected = '2026-10-25T02:15:00+01:00'
  const page = await openApp({ timezoneId: 'Europe/Berlin', configState: { exists: true, path: 'test-config', config: validConfig },
    fileTranscription: { model: 'windows-sapi' }, batchPickerResult: mic, batchInspections: { [speaker]: { startedAt: inspected, estimated: false } },
    batchResult: [batchFinal], transcript: { markdownExport: { enabled: false } } })
  try {
    const form = fileWorkflow(page)
    await form.getByRole('button', { name: 'Select file for microphone WAV' }).click()
    const start = form.getByLabel('Microphone start time')
    await start.fill('2026-03-29T02:30')
    const transcribe = form.getByRole('button', { name: 'Transcribe', exact: true })
    await transcribe.click()
    await page.getByRole('alert').getByText('Enter a valid local microphone start time.').waitFor()
    await start.fill('2026-10-25T02:30')
    const offset = form.getByLabel('Microphone UTC offset')
    assert.equal(await offset.inputValue(), '')
    assert.deepEqual(await offset.locator('option').allTextContents(), ['Choose an offset', 'UTC+02:00', 'UTC+01:00'])
    await transcribe.click()
    await page.getByRole('alert').getByText('Choose the UTC offset for the ambiguous microphone start time.').waitFor()
    assert.equal(await page.evaluate(() => window.batchCalls), undefined)
    await offset.selectOption({ label: 'UTC+02:00' })
    await offset.selectOption({ label: 'UTC+01:00' })
    await page.evaluate(path => { window.batchPickerResult = path }, speaker)
    await form.getByRole('button', { name: 'Select file for speaker WAV' }).click()
    assert.equal(await form.getByLabel('Speaker UTC offset').locator('option:checked').innerText(), 'UTC+01:00')
    await transcribe.click()
    await page.waitForFunction(() => window.batchCalls?.length === 1)
    assert.deepEqual(await page.evaluate(() => window.batchCalls[0].tracks.map(track => track.startedAt)), ['2026-10-25T01:30:00.000Z', inspected])
    await page.getByRole('button', { name: 'Copy transcript', exact: true }).click()
    assert.equal(await page.evaluate(() => window.lastCopiedStart), inspected)
  } finally { await page.close() }
})

test('the file panel keeps speaker recognition and automatic language detection for the MAI model', async () => {
  const page = await openApp({ configState: { exists: true, path: 'test-config', config: validConfig },
    fileTranscription: { model: 'mai-transcribe-2-streaming', language: 'de-DE', autoLanguageDetection: true, diarization: true } })
  try {
    const files = fileWorkflow(page)
    const speakers = files.getByLabel('Speaker recognition')
    const language = files.getByRole('combobox', { name: 'Language', exact: true })
    // MAI-Transcribe-2 supports diarization and automatic language detection for files.
    assert.equal(await speakers.isDisabled(), false)
    assert.equal(await speakers.isChecked(), true)
    assert.equal(await language.isDisabled(), false)
    assert.equal(await language.inputValue(), 'auto')
  } finally { await page.close() }
})

test('start page loads and saves live and file defaults independently', async () => {
  const page = await openApp({ configState: { exists: true, path: 'test-config', config: validConfig }, language: 'de-DE',
    fileTranscription: { model: 'windows-sapi', language: 'en-GB', autoLanguageDetection: true, diarization: true } })
  try {
    const live = page.getByRole('region', { name: 'Record a meeting' })
    const files = fileWorkflow(page)
    const model = files.getByLabel('Transcription model')
    const language = files.getByRole('combobox', { name: 'Language', exact: true })
    const speakers = files.getByLabel('Speaker recognition')
    assert.equal(await model.inputValue(), 'windows-sapi')
    assert.equal(await language.inputValue(), 'en-GB')
    assert.equal(await speakers.isDisabled(), true)
    await live.getByLabel('Primary language').selectOption('fr-FR')
    await model.selectOption('mai-transcribe-2-streaming')
    await language.selectOption('en-US')
    await speakers.uncheck()
    await page.waitForFunction(() => window.lastSavedSettings?.fileTranscription?.diarization === false)
    assert.deepEqual(await page.evaluate(() => [window.lastSavedSettings.language, window.lastSavedSettings.diarization, window.lastSavedSettings.fileTranscription]),
      ['fr-FR', true, { model: 'mai-transcribe-2-streaming', language: 'en-US', autoLanguageDetection: false, diarization: false }])
  } finally { await page.close() }
})

test('Two explicitly assigned WAVs require Azure consent and export from the earliest sample zero', async () => {
  const mic = 'D:/audio/interview-mic.wav'
  const speaker = 'D:/audio/interview-speaker.wav'
  const speakerEstimate = '2026-11-26T11:10:39.120Z'
  const micStart = '2026-11-26T11:10:40.000Z'
  const firstStart = '2026-11-26T11:10:39.123Z'
  const model = 'mai-transcribe-2-streaming'
  const page = await openApp({ configState: { exists: true, path: 'test-config', config: { ...validConfig, batchEndpoint: 'https://test.cognitiveservices.azure.com' } },
    transcription: { provider: 'web-speech' }, batchPickerResult: mic, deferBatch: true,
    batchInspections: { [mic]: { startedAt: micStart, estimated: false }, [speaker]: { startedAt: speakerEstimate, estimated: true } },
    batchResult: [batchFinal, { ...batchFinal, id: 'partial', text: 'Do not show', state: 'interim' }] })
  try {
    const form = fileWorkflow(page)
    const modelSelect = form.getByLabel('Transcription model')
    await modelSelect.waitFor()
    // T-541: Das lokale Modell ist auch in der Dateitranskription waehlbar.
    assert.deepEqual(await modelSelect.locator('option').allTextContents(), ['Azure Speech (standard)', 'Azure MAI Transcribe (Preview)', 'Windows SAPI (Experimental)', 'Local model (Experimental)'])
    await modelSelect.selectOption(model)
    assert.equal(await form.getByRole('button', { name: /test.*connection|check model availability/i }).count(), 0)
    const pickMic = form.getByRole('button', { name: 'Select file for microphone WAV' })
    const pickSpeaker = form.getByRole('button', { name: 'Select file for speaker WAV' })
    const transcribe = form.getByRole('button', { name: 'Transcribe', exact: true })
    assert.equal(await transcribe.isDisabled(), true)
    await pickMic.click()
    const selected = form.getByLabel('Microphone WAV file path')
    await page.waitForFunction(path => document.querySelector('[aria-label="Microphone WAV file path"]')?.value === path, mic)
    assert.equal(await page.evaluate(() => window.batchCalls), undefined)
    await page.evaluate(() => { window.batchPickerResult = null })
    await pickMic.click()
    assert.equal(await selected.isVisible(), true)
    await page.evaluate(path => { window.batchPickerResult = path }, speaker)
    await pickSpeaker.click()
    const speakerStart = form.getByLabel('Speaker start time')
    await speakerStart.locator('xpath=self::input[not(@disabled)]').waitFor()
    assert.equal(await speakerStart.inputValue(), await localStartValue(speakerStart, speakerEstimate))
    await speakerStart.fill('')
    await transcribe.click()
    await page.getByRole('alert').getByText('Enter the speaker start time before transcribing.').waitFor()
    await speakerStart.fill(await localStartValue(speakerStart, firstStart))
    assert.equal(await form.getByText(/estimated/i).count(), 0)
    page.once('dialog', prompt => {
      assert.match(prompt.message(), /Send the selected audio to Azure/)
      assert.ok(prompt.message().includes(`Microphone: ${mic}`))
      assert.ok(prompt.message().includes(`Speaker: ${speaker}`))
      return prompt.dismiss()
    })
    await transcribe.click()
    assert.equal(await page.evaluate(() => window.batchCalls), undefined)
    page.once('dialog', prompt => prompt.accept())
    await transcribe.click()
    await page.waitForFunction(() => typeof window.completeBatch === 'function')
    assert.deepEqual(await page.locator('.home-mode input:disabled').evaluateAll(inputs => inputs.map(input => getComputedStyle(input).opacity)), ['0', '0'])
    await page.evaluate(() => window.completeBatch())
    await page.getByText('Batch final text', { exact: true }).waitFor()
    await page.getByText('Transcript saved: D:/Notes/transcript-2026-11-11-22-05-00.md', { exact: true }).waitFor()
    assert.deepEqual(await page.evaluate(() => window.batchCalls), [{ tracks: [
      { path: mic, source: 'mic', startedAt: micStart }, { path: speaker, source: 'speaker', startedAt: firstStart }
    ], provider: 'azure', model }])
    const markdown = await page.evaluate(() => window.lastSavedMarkdown)
    const exportedStart = markdown.match(/^start: "([^"]+)"$/m)?.[1]
    assert.equal(Date.parse(exportedStart), Date.parse(firstStart))
    assert.match(markdown, /Mic: Batch final text/)
    assert.deepEqual(await page.evaluate(() => [window.lastSavedSettings.transcription.provider, window.lastSavedSettings.fileTranscription.model, window.lastSavedConfig]), ['web-speech', model, undefined])
    assert.equal(await page.getByText('Do not show', { exact: true }).count(), 0)
    await page.getByRole('button', { name: 'Copy transcript' }).click()
    assert.equal(await page.evaluate(() => window.lastCopiedSegments[0].text), batchFinal.text)
    assert.equal(await page.evaluate(() => window.lastCopiedStart), firstStart)
    await page.evaluate(() => { window.batchError = 'Speech resource denied the request' })
    await page.getByRole('button', { name: 'Home', exact: true }).click()
    page.once('dialog', prompt => prompt.accept())
    await transcribe.click()
    await page.getByRole('alert').getByText('Speech resource denied the request', { exact: true }).waitFor()
    assert.equal(await selected.isVisible(), true)
    await page.getByRole('button', { name: 'Transcript', exact: true }).click()
    assert.equal(await page.getByText('Batch final text', { exact: true }).isVisible(), true)
    assert.equal(await page.evaluate(() => window.transcriptWrites), 1)
  } finally { await page.close() }
})

test('Automatic local capture prefills both files for local SAPI transcription without uploading', async () => {
  const startedAt = '2026-11-26T11:10:30.123Z'
  const micPath = 'D:/recordings/auto-mic.wav'
  const speakerPath = 'D:/recordings/auto-speaker.wav'
  const page = await openApp({ configState: { exists: false, path: 'test-config', config: null },
    transcription: { provider: 'windows-sapi', mode: 'batch' }, transcript: { markdownExport: { enabled: false } }, batchResult: [{ ...batchFinal, source: 'speaker' }],
    connectivityResult: { reachable: true, speechReachable: true, latencyMs: 2, steps: [] } })
  try {
    await page.getByRole('button', { name: 'Start recording', exact: true }).waitFor()
    await page.evaluate(() => {
      window.emitMeetingDetected({ processName: 'teams', processId: 1, signal: 'mic' })
      window.emitStatus({ running: true, startedAt: new Date().toISOString() })
    })
    await page.getByRole('button', { name: 'Stop recording', exact: true }).waitFor()
    await page.getByText('Meeting detected (teams). Local recording starts automatically.', { exact: true }).waitFor()
    await page.evaluate(recording => window.emitStatus({ running: false, recording }), { startedAt, micPath, speakerPath })
    const form = fileWorkflow(page)
    await form.getByLabel('Speaker WAV file path').waitFor()
    assert.equal(await form.getByLabel('Speaker WAV file path').inputValue(), speakerPath)
    assert.equal(await page.evaluate(() => window.lastStartCalled ?? window.batchCalls ?? window.transcriptWrites), undefined)
    await form.getByLabel('Transcription model').selectOption('windows-sapi')
    const transcribe = form.getByRole('button', { name: 'Transcribe', exact: true })
    await form.getByRole('button', { name: 'Check model availability' }).click()
    const availability = page.getByRole('dialog', { name: 'Model availability' })
    await availability.getByText('Model check passed').waitFor()
    assert.deepEqual(await page.evaluate(() => window.lastConnectivityPayload), { provider: 'windows-sapi', language: 'de-DE' })
    await availability.getByRole('button', { name: 'Close dialog', exact: true }).click()
    await transcribe.click()
    await page.getByText('Batch final text', { exact: true }).waitFor()
    assert.deepEqual(await page.evaluate(() => window.batchCalls), [{ tracks: [{ path: micPath, source: 'mic', startedAt }, { path: speakerPath, source: 'speaker', startedAt }], provider: 'windows-sapi', model: undefined }])
    assert.equal(await page.evaluate(() => window.transcriptWrites), undefined)
    await page.getByRole('button', { name: 'Home', exact: true }).click()
    await page.getByRole('radio', { name: 'Transcribe live' }).check()
    await page.waitForFunction(() => !!window.lastSavedSettings && window.lastSavedSettings.transcription.mode === undefined)
    assert.equal(await page.getByRole('region', { name: 'Record a meeting' }).getByLabel('Transcription model').inputValue(), 'windows-sapi')
  } finally { await page.close() }
})

test('MAI selection persists and preserves Standard controls when switching back', async () => {
  const model = 'mai-transcribe-2-streaming'
  const page = await openApp({
    configState: { exists: true, path: 'test-config', config: validConfig },
    connectivityResult: {
      reachable: true, speechReachable: true, latencyMs: 10,
      steps: [{ step: 'mai_transcribe_wss', status: 'ok', detail: 'Speech connection ready' }]
    }
  })
  try {
    const settings = page.getByRole('dialog', { name: 'Settings', exact: true })
    const live = page.getByRole('region', { name: 'Record a meeting' })
    const modelSelect = live.getByLabel('Transcription model')
    const audioMode = live.getByLabel('Audio stream mode')
    const endpoint = settings.getByRole('textbox', { name: 'Speech recognition endpoint (stt)', exact: true })
    const language = live.getByLabel('Primary language')
    const speakerRecognition = live.getByRole('checkbox', { name: 'Speaker recognition', exact: true })
    await modelSelect.waitFor()
    assert.equal(await modelSelect.inputValue(), 'standard')
    assert.equal(await audioMode.inputValue(), 'dual-mono')
    assert.deepEqual(await audioMode.locator('option').allTextContents(), [
      'Mono (separate sessions per audio device)', 'Stereo (one session)'
    ])
    await audioMode.selectOption('stereo')
    await modelSelect.selectOption(model)
    assert.equal(await audioMode.inputValue(), 'dual-mono')
    assert.equal(await audioMode.isDisabled(), true)
    assert.equal(await speakerRecognition.isDisabled(), true)
    assert.equal(await speakerRecognition.isChecked(), false)
    await page.waitForFunction(value => document.querySelector('#live-model-heading + select')?.value === value, model)
    assert.equal(await language.isDisabled(), true)
    await reopenSettings(page)
    assert.equal(await endpoint.isEnabled(), true)
    await settings.getByRole('button', { name: 'Test connection', exact: true }).click()

    const connection = page.getByRole('dialog', { name: 'Connection test', exact: true })
    await connection.getByText('Speech connection ready', { exact: true }).waitFor()
    assert.match(await connection.innerText(), /HTTPS: not checked · Speech\/WSS: reachable/)
    assert.equal(await page.evaluate(() => window.lastConnectivityPayload.model), model)
    assert.equal(await page.evaluate(() => window.lastConnectivityPayload.transcription.audioMode), 'dual-mono')
    assert.equal(await page.evaluate(() => window.lastConnectivityPayload.diarization), false)
    assert.deepEqual(await page.evaluate(() => window.lastSavedConfig), { ...validConfig, model })
    await connection.getByRole('button', { name: 'Close dialog', exact: true }).click()
    await settings.getByRole('button', { name: 'Close dialog', exact: true }).click()
    await settings.waitFor({ state: 'hidden' })
    assert.deepEqual(await page.evaluate(() => window.lastSavedConfig), { ...validConfig, model })
    assert.equal(await speakerRecognition.isDisabled(), true)
    assert.equal(await speakerRecognition.isChecked(), false)
    assert.equal(await modelSelect.inputValue(), model)
    assert.equal(await audioMode.inputValue(), 'dual-mono')
    await modelSelect.selectOption('standard')
    await page.waitForFunction(() => document.querySelector('#live-model-heading + select')?.value === 'standard' && !document.querySelector('#live-model-heading + select')?.disabled)
    assert.equal(await audioMode.inputValue(), 'stereo')
    assert.equal(await language.isEnabled(), true)
    assert.equal(await speakerRecognition.isEnabled(), true)
    assert.equal(await speakerRecognition.isChecked(), true)
    assert.deepEqual(await page.evaluate(() => window.lastSavedConfig), { ...validConfig, model: 'standard' })
  } finally {
    await page.close()
  }
})

test('language dropdown saves the selection and forwards it to connectivity testing', async () => {
  const page = await openApp({ configState: { exists: true, path: 'test-config', config: validConfig }, deferConnectivity: true })
  try {
    const language = page.getByRole('combobox', { name: 'Primary language', exact: true })
    await language.waitFor()
    assert.equal(await language.inputValue(), 'de-DE')
    assert.equal(await language.locator('option[value="en-US"]').count(), 1)
    assert.equal(await page.getByRole('radiogroup').count(), 0)
    await language.selectOption('en-US')
    await page.waitForFunction(() => window.lastSavedSettings?.language === 'en-US')
    await reopenSettings(page)
    await page.getByRole('button', { name: 'Test connection', exact: true }).click()
    await page.getByRole('dialog', { name: 'Connection test', exact: true }).waitFor()
    assert.equal((await page.evaluate(() => window.lastConnectivityPayload)).language, 'en-US')
  } finally {
    await page.close()
  }
})

test('idle settings save rapid changes in order before enabling recording', async () => {
  const page = await openApp({
    configState: { exists: true, path: 'test-config', config: validConfig },
    deferSettings: true,
    inputs: [{ id: 'mic-one', name: 'Test microphone', isDefault: false }]
  })
  try {
    const idle = page.locator('.home-workflow .audio-settings-grid')
    await idle.getByRole('checkbox', { name: 'Transcribe microphone', exact: true }).uncheck()
    await idle.getByRole('checkbox', { name: 'Transcribe microphone', exact: true }).check()
    await idle.getByRole('combobox', { name: 'Microphone', exact: true }).selectOption('mic-one')
    await idle.getByRole('checkbox', { name: 'Transcribe speaker loopback', exact: true }).uncheck()
    // The start button stays usable while the writes are pending; the start
    // itself waits for the queued writes.
    assert.equal(await recordStart(page).isEnabled(), true)
    assert.equal(await page.evaluate(() => window.settingsSaveCalls.length), 1)
    for (let count = 1; count <= 4; count++) {
      await page.evaluate(() => window.pendingSettingsSaves.shift()())
      if (count < 4) {
        await page.waitForFunction(value => window.settingsSaveCalls.length === value, count + 1)
        assert.equal(await idle.getByRole('combobox', { name: 'Microphone', exact: true }).inputValue(), 'mic-one')
        assert.equal(await idle.getByRole('checkbox', { name: 'Transcribe speaker loopback', exact: true }).isChecked(), false)
      }
    }
    await page.waitForFunction(() => window.lastSavedSettings?.devices.micId === 'mic-one' && window.lastSavedSettings.transcription.speaker === false)
    assert.equal(await page.evaluate(() => window.lastSavedSettings.language), 'de-DE')
    await recordStart(page).locator('xpath=self::button[not(@disabled)]').waitFor()
    assert.equal(await page.evaluate(() => window.lastSavedConfig), undefined)
  } finally { await page.close() }
})

test('starting waits for a pending settings write', async () => {
  const page = await openApp({ configState: { exists: true, path: 'test-config', config: validConfig }, deferSettings: true })
  try {
    const idle = page.locator('.home-workflow .audio-settings-grid')
    await idle.getByRole('checkbox', { name: 'Transcribe speaker loopback', exact: true }).uncheck()
    await page.waitForFunction(() => (window.pendingSettingsSaves ?? []).length > 0)
    assert.equal(await recordStart(page).isEnabled(), true)
    await recordStart(page).click()
    await page.waitForTimeout(100)
    // The recording waits for the queued write instead of starting with stale settings.
    assert.equal(await page.evaluate(() => window.lastStartCalled), undefined)
    await page.evaluate(() => window.pendingSettingsSaves.shift()())
    await page.waitForFunction(() => window.lastStartCalled === true)
  } finally { await page.close() }
})

test('failed idle autosave is visible and a successful retry restores recording', async () => {
  const page = await openApp({
    configState: { exists: true, path: 'test-config', config: validConfig },
    saveSettingsError: 'The configuration is read-only'
  })
  try {
    const idle = page.locator('.home-workflow .audio-settings-grid')
    await idle.getByRole('checkbox', { name: 'Transcribe speaker loopback', exact: true }).uncheck()
    await page.getByRole('alert').waitFor()
    assert.match(await page.getByRole('alert').innerText(), /read-only/)
    assert.equal(await recordStart(page).isDisabled(), true)
    await page.evaluate(() => { window.settingsSaveError = null })
    await idle.getByRole('checkbox', { name: 'Transcribe speaker loopback', exact: true }).check()
    await page.waitForFunction(() => window.lastSavedSettings?.language === 'de-DE' && window.lastSavedSettings.transcription.speaker === true)
    await recordStart(page).locator('xpath=self::button[not(@disabled)]').waitFor()
    assert.equal(await page.getByRole('alert').count(), 0)
  } finally { await page.close() }
})

for (const failure of ['saveSettingsError', 'saveConfigError']) {
  test(`settings dialog stays open on ${failure}`, async () => {
    const page = await openApp({ configState: { exists: true, path: 'test-config', config: validConfig }, [failure]: 'The file cannot be saved' })
    try {
      await page.getByRole('button', { name: 'Open settings dialog' }).click()
      const dialog = page.getByRole('dialog', { name: 'Settings', exact: true })
      await dialog.getByRole('checkbox', { name: 'Hide from taskbar', exact: true }).uncheck()
      assert.equal(await page.evaluate(() => window.lastSavedSettings), undefined)
      await dialog.getByRole('button', { name: 'Save', exact: true }).click()
      await page.getByRole('alert').waitFor()
      assert.equal(await dialog.isVisible(), true)
      assert.match(await dialog.locator('.hint').innerText(), /The file cannot be saved/)
      assert.equal(await dialog.getByRole('button', { name: 'Save', exact: true }).isDisabled(), false)
    } finally { await page.close() }
  })
}

test('language dropdown preserves a configured language outside the default options', async () => {
  const page = await openApp({ configState: { exists: true, path: 'test-config', config: validConfig }, language: 'fr-CA' })
  try {
    const language = page.getByRole('combobox', { name: 'Primary language', exact: true })
    assert.equal(await language.inputValue(), 'fr-CA')
    await page.getByRole('checkbox', { name: 'Transcribe speaker loopback' }).uncheck()
    await page.waitForFunction(() => window.lastSavedSettings?.language === 'fr-CA')
  } finally {
    await page.close()
  }
})

test('export folder picker preserves cancellation and saves the selected folder', async () => {
  const page = await openApp({
    configState: { exists: true, path: 'test-config', config: validConfig },
    directoryPickerResult: 'D:\\Meeting Notes'
  })
  try {
    await page.getByRole('button', { name: 'Open settings dialog' }).click()
    const path = page.getByRole('textbox', { name: 'Save path (optional)', exact: true })
    const picker = page.getByRole('button', { name: 'Choose save folder', exact: true })
    await picker.click()
    await page.waitForFunction(() => document.querySelector('#transcript-export-path')?.value === 'D:\\Meeting Notes')
    await page.evaluate(() => { window.directoryPickerResult = null })
    await picker.click()
    await page.waitForFunction(() => window.directoryPickerCalls === 2)
    assert.equal(await path.inputValue(), 'D:\\Meeting Notes')
    await page.getByRole('button', { name: 'Save', exact: true }).click()
    await page.waitForFunction(() => window.lastSavedSettings?.transcript.markdownExport.path === 'D:\\Meeting Notes')
    await reopenSettings(page)
    await page.getByRole('checkbox', { name: 'Save transcript automatically', exact: true }).uncheck()
    assert.equal(await picker.isDisabled(), true)
    assert.equal(await path.isDisabled(), true)
  } finally { await page.close() }
})

test('export folder picker errors leave the previous path intact and visible', async () => {
  const page = await openApp({
    configState: { exists: true, path: 'test-config', config: validConfig },
    transcript: { markdownExport: { enabled: true, path: 'D:\\Existing' } },
    directoryPickerError: 'Folder selection failed'
  })
  try {
    await page.getByRole('button', { name: 'Open settings dialog' }).click()
    await page.getByRole('button', { name: 'Choose save folder', exact: true }).click()
    await page.getByRole('alert').waitFor()
    assert.match(await page.getByRole('alert').innerText(), /Folder selection failed/)
    assert.equal(await page.getByRole('textbox', { name: 'Save path (optional)', exact: true }).inputValue(), 'D:\\Existing')
    assert.equal(await page.getByRole('dialog', { name: 'Settings', exact: true }).isVisible(), true)
  } finally { await page.close() }
})

test('proxy fields stay editable while start-page controls are hidden and Save is disabled during recording', async () => {
  const page = await openApp({ configState: { exists: true, path: 'test-config', config: validConfig }, running: true })
  try {
    await page.getByRole('button', { name: 'Open settings dialog' }).click()
    assert.equal(await page.getByRole('combobox', { name: 'Primary language', exact: true }).count(), 0)
    await page.getByLabel('Host', { exact: true }).fill('proxy.test')
    assert.equal(await page.locator('.proxy-settings-grid input:disabled').count(), 0)
    assert.equal(await page.getByRole('button', { name: 'Save', exact: true }).isDisabled(), true)
    assert.equal(await page.getByRole('checkbox', { name: 'Speaker recognition for microphone', exact: true }).count(), 0)
    assert.equal(await page.getByRole('checkbox', { name: 'Speaker recognition for speaker loopback', exact: true }).count(), 0)
  } finally {
    await page.close()
  }
})

test('live recognition switches respect effective mode and autosave preferences', async () => {
  const page = await openApp({ configState: { exists: true, path: 'test-config', config: validConfig } })
  try {
    const dialog = page.getByRole('region', { name: 'Record a meeting' })
    const model = dialog.getByLabel('Transcription model')
    const mode = dialog.getByLabel('Audio stream mode')
    const lid = dialog.getByLabel('Automatic language detection')
    const interim = dialog.getByLabel('Enable interim results')
    const speakers = dialog.getByLabel('Speaker recognition', { exact: true })
    await lid.uncheck()
    await interim.uncheck()
    await speakers.uncheck()
    await mode.selectOption('stereo')
    assert.equal(await lid.isDisabled(), true)
    assert.equal(await interim.isEnabled(), true)
    await interim.check()
    await interim.uncheck()
    await model.selectOption('mai-transcribe-2-streaming')
    await page.waitForFunction(() => document.querySelector('#live-model-heading + select')?.value === 'mai-transcribe-2-streaming')
    assert.equal(await lid.isChecked(), true)
    assert.equal(await speakers.isDisabled(), true)
    assert.equal(await speakers.isChecked(), false)
    await model.selectOption('standard')
    await page.waitForFunction(() => document.querySelector('#live-model-heading + select')?.value === 'standard' && !document.querySelector('#live-model-heading + select')?.disabled)
    assert.equal(await speakers.isEnabled(), true)
    assert.equal(await speakers.isChecked(), false)
    assert.equal(await page.evaluate(() => window.lastSavedSettings.autoLanguageDetection), false)
    assert.equal(await page.evaluate(() => window.lastSavedSettings.diarization), false)
    assert.equal(await page.evaluate(() => window.lastSavedConfig.interimResults), false)
    await dialog.getByRole('checkbox', { name: 'Transcribe speaker loopback', exact: true }).uncheck()
    await page.waitForFunction(() => window.lastSavedSettings?.transcription.speaker === false)
    assert.equal(await mode.inputValue(), 'stereo')
    assert.equal(await lid.isEnabled(), true)
    assert.equal(await interim.isEnabled(), true)
    assert.equal(await lid.isChecked(), false)
    assert.equal(await interim.isChecked(), false)
  } finally { await page.close() }
})

  test('start page settings update optimistically and stay usable while the write runs', async () => {
    const page = await openApp({ configState: { exists: true, path: 'test-config', config: validConfig }, deferSettings: true })
    try {
      const panel = page.locator('.home-workflow .audio-settings-grid')
      const mic = panel.getByRole('checkbox', { name: 'Transcribe microphone', exact: true })
      const speaker = panel.getByRole('checkbox', { name: 'Transcribe speaker loopback', exact: true })
      const gear = page.getByRole('button', { name: 'Open settings dialog' })
      const start = page.getByRole('button', { name: 'Start live transcription' })
      await speaker.uncheck()
      await page.waitForFunction(() => (window.pendingSettingsSaves ?? []).length > 0)
      // The new value is visible right away and nothing is disabled while the
      // write is still pending - that was the flicker on the start page.
      assert.equal(await speaker.isChecked(), false)
      assert.equal(await speaker.isEnabled(), true)
      assert.equal(await mic.isEnabled(), true)
      assert.equal(await gear.isEnabled(), true)
      assert.equal(await start.isEnabled(), true)
      // The write completes: the value stays and no control gets disabled.
      await page.evaluate(() => { for (const resolve of window.pendingSettingsSaves) resolve() })
      await page.waitForFunction(() => window.lastSavedSettings?.transcription.speaker === false)
      assert.equal(await speaker.isChecked(), false)
      assert.equal(await speaker.isEnabled(), true)
      assert.equal(await gear.isEnabled(), true)
    } finally { await page.close() }
  })

  test('microphone transcription toggles independently in the idle panel', async () => {
    const page = await openApp({ configState: { exists: true, path: 'test-config', config: validConfig } })
    try {
      const panel = page.locator('.home-workflow .audio-settings-grid')
      const mic = panel.getByRole('checkbox', { name: 'Transcribe microphone', exact: true })
      const speaker = panel.getByRole('checkbox', { name: 'Transcribe speaker loopback', exact: true })
      await page.getByRole('heading', { name: 'Audio devices', exact: true }).waitFor()
      for (const width of [1280, 950, 390]) {
        await page.setViewportSize({ width, height: 650 })
        assert.ok((await panel.boundingBox()).width <= 500)
        for (const [checkbox, device] of [[mic, 'Microphone'], [speaker, 'Speaker Loopback']]) {
          const toggleBox = await checkbox.boundingBox()
          const deviceBox = await panel.getByRole('combobox', { name: device, exact: true }).boundingBox()
          assert.ok(toggleBox.x + toggleBox.width <= deviceBox.x)
          assert.ok(Math.abs(toggleBox.y + toggleBox.height / 2 - deviceBox.y - deviceBox.height / 2) < 1)
          assert.equal(await panel.getByText(await checkbox.getAttribute('aria-label'), { exact: true }).count(), 0)
          const arrowStyle = await panel.getByRole('combobox', { name: device, exact: true }).evaluate(element => {
            const style = getComputedStyle(element)
            return [style.appearance, style.paddingRight, style.backgroundPositionX]
          })
          assert.deepEqual(arrowStyle, ['none', '32px', 'calc(100% - 10px)'])
        }
        const micBox = await panel.getByRole('combobox', { name: 'Microphone', exact: true }).boundingBox()
        const speakerBox = await panel.getByRole('combobox', { name: 'Speaker Loopback', exact: true }).boundingBox()
        assert.ok(speakerBox.y >= micBox.y + micBox.height)
        assert.equal(await panel.evaluate(element => element.scrollWidth <= element.clientWidth), true)
      }
      await mic.click()
      assert.equal(await mic.isChecked(), false)
      assert.equal(await speaker.isChecked(), true)
      assert.equal(await panel.getByRole('combobox', { name: 'Microphone', exact: true }).isDisabled(), true)
      assert.equal(await panel.getByRole('combobox', { name: 'Speaker Loopback', exact: true }).isDisabled(), false)
      await mic.click()
      assert.equal(await mic.isChecked(), true)
      assert.equal(await speaker.isChecked(), true)
      await speaker.click()
      assert.equal(await mic.isChecked(), true)
      assert.equal(await speaker.isChecked(), false)
      assert.equal(await mic.isDisabled(), false)
      await mic.click()
      assert.equal(await mic.isChecked(), false)
      assert.equal(await speaker.isChecked(), true)
      await speaker.click()
      assert.equal(await mic.isChecked(), true)
      assert.equal(await speaker.isChecked(), false)
    } finally { await page.close() }
  })

test('transcription sources default on, persist independently and keep the last source enabled', async () => {
  const page = await openApp({ configState: { exists: true, path: 'test-config', config: validConfig } })
  try {
    const mic = page.getByRole('checkbox', { name: 'Transcribe microphone', exact: true })
    const speaker = page.getByRole('checkbox', { name: 'Transcribe speaker loopback', exact: true })
    assert.equal(await mic.isChecked(), true)
    assert.equal(await speaker.isChecked(), true)
    // Speaker abschalten: Mic bleibt aktiv, beide Checkboxen bleiben bedienbar.
    await speaker.uncheck()
    await page.waitForFunction(() => window.lastSavedSettings?.transcription?.speaker === false)
    assert.equal(await mic.isChecked(), true)
    assert.equal(await speaker.isChecked(), false)
    assert.equal(await mic.isDisabled(), false)
    assert.equal(await speaker.isDisabled(), false)
    // Letzte aktive Quelle abwaehlen: die andere wird automatisch aktiviert.
    await mic.uncheck()
    assert.equal(await mic.isChecked(), false)
    assert.equal(await speaker.isChecked(), true)
    await page.waitForFunction(() => window.lastSavedSettings?.transcription?.mic === false && window.lastSavedSettings?.transcription?.speaker === true)
    await speaker.uncheck()
    assert.equal(await mic.isChecked(), true)
    assert.equal(await speaker.isChecked(), false)
    await page.waitForFunction(() => window.lastSavedSettings?.transcription?.mic === true && window.lastSavedSettings?.transcription?.speaker === false)
    await speaker.check()
    assert.equal(await mic.isDisabled(), false)
    await page.waitForFunction(() => window.lastSavedSettings?.transcription?.speaker === true)
    // Ein deaktiviertes Quellgeraet wird nicht mehr gebraucht.
    await speaker.uncheck()
    assert.equal(await page.getByRole('combobox', { name: 'Speaker Loopback', exact: true }).isDisabled(), true)
    // Die Diarization-Checkboxen folgen der Quelle: ohne Transkription ist
    // die Sprechererkennung fuer diese Quelle wirkungslos.
    assert.equal(await page.getByRole('combobox', { name: 'Microphone', exact: true }).isDisabled(), false)
    await speaker.check()
    assert.equal(await page.getByRole('combobox', { name: 'Speaker Loopback', exact: true }).isDisabled(), false)
  } finally {
    await page.close()
  }
})


test('close-to-tray checkbox defaults on and saves both states via the existing footer', async () => {
  const page = await openApp({ configState: { exists: true, path: 'test-config', config: validConfig } })
  try {
    await page.getByRole('button', { name: 'Open settings dialog' }).click()
    const checkbox = page.getByRole('checkbox', { name: 'Minimize to system tray on close', exact: true })
    assert.equal(await checkbox.isChecked(), true)
    for (const enabled of [false, true]) {
      await checkbox.setChecked(enabled)
      await page.getByRole('button', { name: 'Save', exact: true }).click()
      await page.waitForFunction(value => window.lastSavedSettings?.window.minimizeToTrayOnClose === value, enabled)
      assert.deepEqual(await page.evaluate(() => window.lastSavedConfig), validConfig)
      await reopenSettings(page)
      assert.equal(await checkbox.isChecked(), enabled)
      assert.equal(await page.getByRole('button', { name: 'Save', exact: true }).count(), 1)
    }
  } finally { await page.close() }
})

test('settings inputs and the folder picker have tooltips, including disabled fields', async () => {
  const page = await openApp({ configState: { exists: true, path: 'test-config', config: validConfig } })
  try {
    const audio = page.locator('.home-workflow .audio-settings-grid')
    await audio.waitFor()
    await page.getByRole('button', { name: 'Open settings dialog' }).click()
    const dialog = page.getByRole('dialog', { name: 'Settings', exact: true })
    for (const inputs of [audio.locator('input, select'), dialog.locator('.settings-block :is(input, select, button)')]) {
      const missing = await inputs.evaluateAll(elements => elements
        .filter(element => !element.closest('[title]')?.title.trim())
        .map(element => element.getAttribute('aria-label') ?? element.outerHTML))
      assert.deepEqual(missing, [])
    }
  } finally { await page.close() }
})

test('Hide from taskbar defaults on and only applies the changed preference on Save', async () => {
  const page = await openApp({ configState: { exists: true, path: 'test-config', config: validConfig } })
  try {
    await page.getByRole('button', { name: 'Open settings dialog' }).click()
    const checkbox = page.getByRole('checkbox', { name: 'Hide from taskbar', exact: true })
    assert.equal(await checkbox.isChecked(), true)
    for (const enabled of [false, true]) {
      await checkbox.setChecked(enabled)
      await page.getByRole('button', { name: 'Save', exact: true }).click()
      await page.waitForFunction(value => window.lastSavedSettings?.window.hideFromTaskbar === value, enabled)
      assert.equal(await page.evaluate(() => window.lastSavedSettings.window.minimizeToTrayOnClose), true)
      await reopenSettings(page)
      assert.equal(await checkbox.isChecked(), enabled)
    }
  } finally { await page.close() }
})

test('automatic transcription defaults on and explicitly disabled preferences load correctly', async () => {
  for (const explicitFalse of [false, true]) {
    const page = await openApp({
      configState: { exists: true, path: 'test-config', config: validConfig },
      autoStart: explicitFalse ? { enabled: false, processes: [] } : undefined,
      windowSettings: explicitFalse ? { minimizeToTrayOnClose: false, hideFromTaskbar: false } : undefined
    })
    try {
      await page.getByRole('button', { name: 'Open settings dialog' }).click()
      assert.equal(await page.getByRole('checkbox', { name: 'Start transcription automatically', exact: true }).isChecked(), !explicitFalse)
      assert.equal(await page.getByRole('checkbox', { name: 'Hide from taskbar', exact: true }).isChecked(), !explicitFalse)
      assert.equal(await page.getByRole('checkbox', { name: 'Minimize to system tray on close', exact: true }).isChecked(), !explicitFalse)
    } finally { await page.close() }
  }
})

test('saved close-to-tray preference loads and is disabled during recording', async () => {
  const page = await openApp({
    configState: { exists: true, path: 'test-config', config: validConfig },
    windowSettings: { minimizeToTrayOnClose: true }, running: true
  })
  try {
    await page.getByRole('button', { name: 'Open settings dialog' }).click()
    const checkbox = page.getByRole('checkbox', { name: 'Minimize to system tray on close', exact: true })
    assert.equal(await checkbox.isChecked(), true)
    assert.equal(await checkbox.isDisabled(), true)
  } finally { await page.close() }
})

test('saved disabled diarization options remain disabled on startup', async () => {
  const page = await openApp({ configState: { exists: true, path: 'test-config', config: validConfig }, diarization: { mic: false, speaker: false } })
  try {
    const live = page.getByRole('region', { name: 'Record a meeting' })
    assert.equal(await live.getByRole('checkbox', { name: 'Speaker recognition', exact: true }).isChecked(), false)
  } finally {
    await page.close()
  }
})

test('unattributed stereo interim text has no source badge and clears on final', async () => {
  const page = await openApp({ configState: { exists: true, path: 'test-config', config: validConfig } })
  try {
    await page.waitForFunction(() => typeof window.emitSegment === 'function')
    const emit = (event) => page.evaluate((segment) => window.emitSegment(segment), {
      sessionId: 'stereo-session', timestampIso: '2026-11-25T13:41:54Z', ...event
    })
    await emit({ id: 'interim', source: '', speaker: '', text: 'Unattributed words.', state: 'interim', utteranceOffsetTicks: 0 })
    const interim = page.locator('.segment.interim')
    await interim.getByText('Unattributed words.').waitFor()
    assert.equal(await interim.locator('.speaker-badge').count(), 0)
    await emit({ id: 'final', source: 'speaker', speaker: 'guest', text: 'Confirmed words.', state: 'final', utteranceOffsetTicks: 0 })
    await page.locator('.segment.final').getByText('Confirmed words.').waitFor()
    assert.equal(await interim.count(), 0)
  } finally { await page.close() }
})

test('stereo hypotheses survive channel metadata changes without duplicating or clearing another utterance', async () => {
  const page = await openApp({ configState: { exists: true, path: 'test-config', config: validConfig } })
  try {
    await page.waitForFunction(() => typeof window.emitSegment === 'function')
    const emit = (id, source, utteranceOffsetTicks, state = 'interim', sessionId = 'stereo-session') => page.evaluate((segment) => window.emitSegment(segment), {
      id, source, utteranceOffsetTicks, state, speaker: '', text: id,
      sessionId, timestampIso: '2026-11-25T13:41:54Z'
    })
    const interims = page.locator('.segment.interim')
    await emit('Mic labelled', 'mic', 10)
    await emit('Speaker in progress', 'speaker', 20)
    await emit('Mic unlabelled', '', 10)
    await interims.getByText('Mic unlabelled', { exact: true }).waitFor()
    assert.equal(await interims.getByText('Mic labelled', { exact: true }).count(), 0)
    await emit('Mic labelled again', 'mic', 10)
    await interims.getByText('Mic labelled again', { exact: true }).waitFor()
    assert.equal(await interims.getByText('Mic unlabelled', { exact: true }).count(), 0)
    await emit('Mic finalized', 'mic', 10, 'final')
    await page.locator('.segment.final').getByText('Mic finalized').waitFor()
    assert.deepEqual(await interims.locator('.segment-text').allTextContents(), ['Speaker in progress'])
    await emit('Mic same offset', 'mic', 20)
    await interims.getByText('Mic same offset', { exact: true }).waitFor()
    await emit('Ambiguous update', '', 20)
    await emit('Marker', 'speaker', 30, 'interim', 'another-session')
    await interims.getByText('Marker', { exact: true }).waitFor()
    assert.deepEqual(await interims.locator('.segment-text').allTextContents(), ['Speaker in progress', 'Mic same offset', 'Marker'])
    await emit('Mic offset adjusted', 'mic', 23)
    await interims.getByText('Mic offset adjusted', { exact: true }).waitFor()
    assert.equal(await interims.getByText('Mic same offset', { exact: true }).count(), 0)
  } finally { await page.close() }
})

test('only adjacent finals with an identified speaker from the same source and session merge', async () => {
  const page = await openApp({ configState: { exists: true, path: 'test-config', config: validConfig } })
  try {
    await page.waitForFunction(() => typeof window.emitSegment === 'function')
    await page.evaluate(() => {
      const base = { sessionId: 'meeting', source: 'mic', speaker: 'Guest-1', speakerIdentified: true,
        state: 'final', timestampIso: new Date().toISOString() }
      const events = [
        { text: 'First.' },
        { text: 'Other source in progress.', source: 'speaker', state: 'interim' },
        { text: 'Continued.' },
        { text: 'Unknown one.', speaker: 'Unknown', speakerIdentified: false },
        { text: 'Unknown two.', speaker: 'unknown', speakerIdentified: false },
        { text: 'Same ID after unknown.' },
        { text: 'Same ID different source.', source: 'speaker' },
        { text: 'Same ID different session.', source: 'speaker', sessionId: 'next-sdk-session' }
      ]
      events.forEach((event, index) => {
        window.emitSegment({ ...base, ...event, id: `group-${index}` })
      })
    })
    await page.getByText('Same ID different session.', { exact: true }).waitFor()
    assert.deepEqual(await page.locator('.segment.final .segment-text').allTextContents(), [
      'First. Continued.', 'Unknown one.', 'Unknown two.', 'Same ID after unknown.',
      'Same ID different source.', 'Same ID different session.'
    ])
    assert.equal(await page.locator('.segment.final').nth(1).locator('.speaker-badge').innerText(), 'Mic')
  } finally { await page.close() }
})

test('more than 500 unattributed finals stay distinct in the UI, clipboard and Markdown', async () => {
  const page = await openApp({ configState: { exists: true, path: 'test-config', config: validConfig } })
  try {
    await page.waitForFunction(() => typeof window.emitSegment === 'function')
    await page.evaluate(() => {
      for (let index = 0; index < 525; index++) {
        const mic = index === 0
        window.emitSegment({ id: `long-${index}`, sessionId: 'long-meeting', source: mic ? 'mic' : 'speaker',
          speaker: mic ? 'self' : 'guest', speakerIdentified: mic ? undefined : false, state: 'final',
          text: `Long meeting row ${index}.`, timestampIso: new Date(1795000000000 + index * 1000).toISOString() })
      }
    })
    const rows = page.locator('.segment.final')
    await page.getByText('Long meeting row 524.', { exact: true }).waitFor()
    assert.equal(await rows.count(), 525)
    assert.equal(await rows.first().locator('.speaker-badge').innerText(), 'Mic')
    assert.equal(await rows.last().locator('.speaker-badge').innerText(), 'Speaker')
    assert.equal(await rows.locator('.speaker-editor button').count(), 0)
    await page.getByRole('button', { name: 'Copy transcript', exact: true }).click()
    await page.waitForFunction(() => !!window.lastCopiedSegments)
    assert.deepEqual(await page.evaluate(() => window.lastCopiedSegments.map(({ id }) => id)),
      Array.from({ length: 525 }, (_, index) => `long-${index}`))
    await page.getByRole('button', { name: 'Export Markdown', exact: true }).click()
    await page.waitForFunction(() => !!window.lastSavedMarkdown)
    const markdown = await page.evaluate(() => window.lastSavedMarkdown)
    assert.match(markdown, /segments: 525\nspeakers:\n {2}\[\]/)
    const lines = markdown.split('\n').filter((line) => line.startsWith('- ['))
    assert.equal(lines.length, 525)
    assert.match(lines[0], /Mic: Long meeting row 0\.$/)
    assert.match(lines.at(-1), /Speaker: Long meeting row 524\.$/)
  } finally { await page.close() }
})

test('Mic speakers get independent badges, aliases, interim handling and export labels', async () => {
  const page = await openApp({ configState: { exists: true, path: 'test-config', config: validConfig } })
  try {
    await page.waitForFunction(() => typeof window.emitSegment === 'function')
    const events = [
      { source: 'mic', speaker: 'Guest-1', speakerIdentified: true, text: 'Mic first voice.', state: 'final' },
      { source: 'mic', speaker: 'Guest-2', speakerIdentified: true, text: 'Mic second voice.', state: 'final' },
      { source: 'speaker', speaker: 'Guest-1', speakerIdentified: true, text: 'Speaker first voice.', state: 'final' },
      { source: 'mic', speaker: 'unknown', text: 'Provisionally unknown.', state: 'interim' },
      { source: 'mic', speaker: 'Guest-1', speakerIdentified: true, text: 'Provisionally the first voice.', state: 'interim' },
      { source: 'mic', speaker: 'Guest-2', speakerIdentified: true, text: 'Mic corrected second voice.', state: 'final' }
    ]
    for (const [index, event] of events.entries()) {
      await page.evaluate((segment) => window.emitSegment(segment), { ...event, id: `segment-${index}`, language: 'de-DE', timestampIso: new Date(2026, 10, 9, 13, 0, index).toISOString() })
    }
    await page.locator('.segment.final').nth(3).waitFor()
    await page.getByRole('button', { name: 'Speaker mapping show', exact: true }).click()
    assert.equal(await page.locator('.segment.interim').count(), 0)
    assert.equal(await page.locator('.speaker-mapping-list .speaker-row').count(), 3)
    assert.deepEqual(await page.locator('.speaker-badge').allTextContents(), ['Mic · Guest-1', 'Mic · Guest-2', 'Speaker · Guest-1', 'Mic · Guest-2'])
    const badges = await page.locator('.speaker-editor').evaluateAll((elements) => elements.map((element) => element.className))
    assert.notEqual(badges[0], badges[1])
    assert.notEqual(badges[0], badges[2])
    await page.getByRole('textbox', { name: 'Display name for Mic · Guest-1', exact: true }).fill('Anna')
    await page.getByRole('textbox', { name: 'Display name for Mic · Guest-2', exact: true }).fill('Clara')
    await page.getByRole('textbox', { name: 'Display name for Speaker · Guest-1', exact: true }).fill('Bert')
    assert.deepEqual(await page.locator('.speaker-badge').allTextContents(), ['Anna', 'Clara', 'Bert', 'Clara'])
    assert.equal(await page.locator('.speaker-badge').last().innerText(), 'Clara')
    await page.getByRole('button', { name: 'Copy transcript', exact: true }).click()
    await page.waitForFunction(() => !!window.lastCopiedSegments)
    const copied = await page.evaluate(() => window.lastCopiedSegments)
    assert.deepEqual(copied.map((segment) => segment.speaker), ['Anna', 'Clara', 'Bert', 'Clara'])
    assert.deepEqual(copied.map((segment) => segment.source), ['mic', 'mic', 'speaker', 'mic'])
    assert.ok(copied.every((segment) => segment.state === 'final'))
  } finally {
    await page.close()
  }
})

test('pause and resume preserve segments and aliases when the renderer adopts a running session', async () => {
  const page = await openApp({ configState: { exists: true, path: 'test-config', config: validConfig }, running: true, startedAt: new Date(Date.now() - 5000).toISOString() })
  try {
    await page.getByRole('button', { name: 'Stop', exact: true }).waitFor()
    await emitSegments(page)
    await page.getByRole('button', { name: 'Speaker mapping show', exact: true }).click()
    await page.getByRole('textbox', { name: 'Display name for Mic · Guest-1', exact: true }).fill('Anna')
    const badges = page.locator('.speaker-badge')
    assert.deepEqual(await badges.allTextContents(), ['Anna', 'Speaker · Guest-1'])
    assert.match(await page.locator('.live-badge').getAttribute('aria-label'), /Running/)
    await page.getByRole('button', { name: /Pause/ }).click()
    await page.waitForFunction(() => !!window.lastPauseCalled)
    await page.waitForFunction(() => document.querySelector('.live-badge')?.classList.contains('paused'))
    assert.match(await page.locator('.live-badge').getAttribute('aria-label'), /Paused/)
    assert.match(await page.locator('.live-badge').getAttribute('title'), /session stays active/)
    assert.deepEqual(await badges.allTextContents(), ['Anna', 'Speaker · Guest-1'])
    await page.getByRole('button', { name: /Resume/ }).click()
    await page.waitForFunction(() => !!window.lastResumeCalled)
    await page.waitForFunction(() => !document.querySelector('.live-badge')?.classList.contains('paused'))
    assert.match(await page.locator('.live-badge').getAttribute('aria-label'), /Running/)
    assert.deepEqual(await badges.allTextContents(), ['Anna', 'Speaker · Guest-1'])
  } finally {
    await page.close()
  }
})

test('the same SDK id in two sessions stays two separate speakers with separate aliases', async () => {
  const page = await openApp({ configState: { exists: true, path: 'test-config', config: validConfig } })
  try {
    await page.waitForFunction(() => typeof window.emitSegment === 'function')
    const events = [
      { source: 'mic', speaker: 'Guest-1', speakerIdentified: true, sessionId: 's1', text: 'First session.', state: 'final' },
      { source: 'mic', speaker: 'Guest-1', speakerIdentified: true, sessionId: 's2', text: 'Second session.', state: 'final' }
    ]
    for (const [index, event] of events.entries()) {
      await page.evaluate((segment) => window.emitSegment(segment), { ...event, id: `segment-${index}`, language: 'de-DE', timestampIso: new Date(2026, 10, 13, 10, 0, index).toISOString() })
    }
    await page.locator('.segment.final').nth(1).waitFor()
    // Zwei Sitzungen, zwei Identitaeten: kein Zusammenfuehren ueber die Grenze.
    assert.equal(await page.locator('.segment.final').count(), 2)
    await page.getByRole('button', { name: 'Speaker mapping show', exact: true }).click()
    assert.equal(await page.locator('.speaker-mapping-list .speaker-row').count(), 2)
    await page.getByRole('textbox', { name: 'Display name for Mic · Guest-1 #1', exact: true }).fill('Anna')
    await page.getByRole('textbox', { name: 'Display name for Mic · Guest-1 #2', exact: true }).fill('Bert')
    assert.deepEqual(await page.locator('.speaker-badge').allTextContents(), ['Anna', 'Bert'])
    // Der Alias der ersten Sitzung faellt nicht auf die zweite.
    await page.getByRole('button', { name: 'Copy transcript', exact: true }).click()
    await page.waitForFunction(() => !!window.lastCopiedSegments)
    const copied = await page.evaluate(() => window.lastCopiedSegments)
    assert.deepEqual(copied.map((segment) => segment.speaker), ['Anna', 'Bert'])
  } finally {
    await page.close()
  }
})

test('Azure file-only credentials save with live Standard selected but do not enable live start or diagnostics', async () => {
  const wav = 'D:/file-only.wav'
  const batchEndpoint = 'https://files.cognitiveservices.azure.com'
  const page = await openApp({ configState: { exists: false, path: 'test-config', config: null },
    batchPickerResult: wav, batchInspections: { [wav]: { startedAt: '2026-11-26T11:11:00Z', estimated: false } }, batchResult: [batchFinal] })
  try {
    await page.getByRole('button', { name: 'Configure Azure', exact: true }).click()
    const dialog = page.getByRole('dialog', { name: 'Settings', exact: true })
    await dialog.getByLabel('Resource endpoint', { exact: true }).fill(batchEndpoint)
    await dialog.getByLabel('Region', { exact: true }).fill(validConfig.region)
    await dialog.getByLabel('Speech Key', { exact: true }).fill(validConfig.speechKey)
    await dialog.getByRole('button', { name: 'Save', exact: true }).click()
    await dialog.waitFor({ state: 'hidden' })
    assert.deepEqual(await page.evaluate(() => window.lastSavedConfig), { ...validConfig, endpoint: '', batchEndpoint })
    assert.equal(await recordStart(page).isDisabled(), true)
    await page.getByRole('button', { name: 'Configure Azure', exact: true }).click()
    assert.equal(await dialog.getByRole('button', { name: 'Test connection', exact: true }).isDisabled(), true)
    await page.keyboard.press('Escape')
    const form = fileWorkflow(page)
    await form.getByRole('button', { name: 'Select file for microphone WAV' }).click()
    page.once('dialog', (confirmation) => confirmation.accept())
    await form.getByRole('button', { name: 'Transcribe', exact: true }).click()
    await page.getByText(batchFinal.text, { exact: true }).waitFor()
    assert.equal(await page.evaluate(() => window.batchCalls[0].provider), 'azure')
  } finally { await page.close() }
})

test('saving a complete configuration replaces the warning and enables recording', async () => {
  const page = await openApp({ configState: { exists: false, path: 'test-config', config: null } })
  try {
    await page.getByRole('button', { name: 'Configure Azure', exact: true }).click()
    await page.getByRole('textbox', { name: 'Speech recognition endpoint (stt)', exact: true }).fill(validConfig.endpoint)
    await page.getByRole('textbox', { name: 'Region', exact: true }).fill(validConfig.region)
    await page.getByLabel('Speech Key', { exact: true }).fill(validConfig.speechKey)
    await page.getByRole('button', { name: 'Save', exact: true }).click()
    await page.waitForFunction(() => document.querySelector('.toast-info')?.textContent.includes('Settings saved.'))
    await page.getByRole('dialog', { name: 'Settings', exact: true }).waitFor({ state: 'hidden' })
    await recordStart(page).locator('xpath=self::button[not(@disabled)]').waitFor()
    assert.equal(await page.getByRole('dialog').count(), 0)
  } finally {
    await page.close()
  }
})

for (const error of ['Proxy CONNECT: 407 Proxy Authentication Required', { message: 'The sidecar could not be started', code: 'SPAWN_FAILED' }]) {
  test(`connectivity dialog preserves IPC error details: ${JSON.stringify(error)}`, async () => {
    const page = await openApp({ configState: { exists: true, path: 'test-config', config: validConfig }, connectivityError: error })
    try {
      await page.getByRole('button', { name: 'Open settings dialog' }).click()
      await page.getByRole('button', { name: 'Test connection', exact: true }).click()
      const dialog = page.getByRole('dialog', { name: 'Connection test', exact: true })
      await dialog.locator('tbody tr').waitFor()
      assert.match(await dialog.innerText(), /IPC \/ Start diagnostics/)
      assert.ok((await dialog.innerText()).includes(typeof error === 'string' ? error : error.message))
      assert.match(await dialog.innerText(), /HTTPS: not checked/)
      assert.equal(await page.getByRole('dialog').count(), 1)
    } finally {
      await page.close()
    }
  })
}

test('connectivity dialog displays pending test and all results, and can reopen without rerunning', async () => {
  const page = await openApp({ configState: { exists: true, path: 'test-config', config: validConfig }, deferConnectivity: true })
  try {
    await page.getByRole('button', { name: 'Open settings dialog' }).click()
    await page.getByRole('button', { name: 'Test connection', exact: true }).click()
    const dialog = page.getByRole('dialog', { name: 'Connection test', exact: true })
    await dialog.waitFor()
    assert.match(await dialog.innerText(), /Connection test running/)
    const gridWidth = await dialog.locator('.settings-dialog-grid').evaluate((element) => {
      const css = getComputedStyle(element)
      return element.clientWidth - parseFloat(css.paddingLeft) - parseFloat(css.paddingRight)
    })
    const contentBox = await dialog.locator('.connectivity-dialog-content').boundingBox()
    assert.ok(Math.abs(contentBox.width - gridWidth) < 1)
    await dialog.getByRole('button', { name: 'Close dialog', exact: true }).click()
    assert.equal(await page.getByRole('button', { name: 'Testing …', exact: true }).isDisabled(), true)
    await page.getByRole('button', { name: 'Show running connection test' }).click()
    await dialog.waitFor()
    assert.match(await dialog.innerText(), /Connection test running/)
    const result = {
      reachable: false, httpsReachable: true, speechReachable: false, httpStatus: 403,
      httpStatusText: 'Forbidden', latencyMs: 123, probeUrl: 'https://example.test/probe',
      error: 'Speech/WSS failed',
      steps: [
        { step: 'dns', status: 'ok', detail: 'Proxy DNS successful' },
        { step: 'tcp', status: 'ok', detail: 'TCP connected' },
        { step: 'https', status: 'warn', detail: 'HTTP 403 confirms reachability' },
        { step: 'speech_recognizer_wss', status: 'error', detail: 'TLS handshake rejected' },
        { step: 'conversation_transcriber_wss', status: 'error', detail: 'Connection timeout' }
      ]
    }
    await page.evaluate((value) => window.completeConnectivity(value), result)
    await dialog.locator('tbody tr').first().waitFor()
    assert.equal(await dialog.locator('tbody tr').count(), result.steps.length)
    for (const step of result.steps) assert.ok((await dialog.innerText()).includes(step.detail))
    assert.match(await dialog.innerText(), /HTTP 403 Forbidden/)
    assert.match(await dialog.innerText(), /HTTPS: reachable · Speech\/WSS: failed/)
    assert.equal((await page.evaluate(() => window.lastConnectivityPayload)).language, 'de-DE')
    for (const width of [1280, 800, 560]) {
      await page.setViewportSize({ width, height: 860 })
      const innerWidth = await dialog.locator('.settings-dialog-grid').evaluate((element) => {
        const css = getComputedStyle(element)
        return element.clientWidth - parseFloat(css.paddingLeft) - parseFloat(css.paddingRight)
      })
      const content = await dialog.locator('.connectivity-dialog-content').boundingBox()
      const table = await dialog.locator('.connectivity-step-table').boundingBox()
      assert.ok(Math.abs(content.width - innerWidth) < 1, `Content should fill the dialog at ${width}px`)
      assert.ok(Math.abs(table.width - content.width) < 1, `Table should fill the content at ${width}px`)
      assert.equal(await dialog.evaluate((element) => element.scrollWidth <= element.clientWidth), true)
    }
    await dialog.getByRole('button', { name: 'Close dialog', exact: true }).click()
    for (const width of [1280, 560]) {
      await page.setViewportSize({ width, height: 860 })
      const testButton = await page.getByRole('button', { name: 'Test connection', exact: true }).boundingBox()
      const lastButton = await page.getByRole('button', { name: 'Show last connection test' }).boundingBox()
      const gap = Math.max(lastButton.x - testButton.x - testButton.width, lastButton.y - testButton.y - testButton.height)
      assert.ok(gap >= 11.9, `Test actions should have at least 12px spacing at ${width}px`)
    }
    await page.getByRole('button', { name: 'Show last connection test' }).click()
    await dialog.waitFor()
    assert.equal(await dialog.locator('tbody tr').count(), result.steps.length)
  } finally {
    await page.close()
  }
})

test('configuration load rejection warns without opening settings', async () => {
  const page = await openApp({ configError: true })
  try {
    await page.locator('.home-layout').waitFor()
    assert.equal(await page.getByRole('dialog', { name: 'Settings' }).count(), 0)
    assert.match(await page.locator('.toast').innerText(), /The Azure configuration could not be loaded/)
  } finally {
    await page.close()
  }
})

test('other startup failures do not prevent configuring Azure from home', async () => {
  const page = await openApp({ devicesError: true, configState: { exists: false, path: 'test-config', config: null } })
  try {
    await page.getByRole('button', { name: 'Configure Azure', exact: true }).click()
    await page.getByRole('dialog', { name: 'Settings' }).waitFor()
  } finally {
    await page.close()
  }
})

async function emitSegments(page, count = 2) {
  await page.waitForFunction(() => typeof window.emitSegment === 'function')
  await page.evaluate((length) => {
    for (let index = 0; index < length; index++) {
      window.emitSegment({ id: `console-${index}`, sessionId: 'console-session', source: index % 2 ? 'speaker' : 'mic',
        speaker: 'Guest-1', speakerIdentified: true, language: 'de-DE', timestampIso: new Date(2026, 10, 16, 14, 34, 42).toISOString(),
        text: `Transcript ${index}: discussion and next steps.`, state: 'final' })
    }
  }, count)
  await page.locator('.segment').nth(count - 1).waitFor()
}

// Segmente ohne Sprecherkennung: das Label zeigt nur den Quellnamen.
async function emitSourceOnlySegments(page, source = 'mic', id = 'source-1') {
  await page.waitForFunction(() => typeof window.emitSegment === 'function')
  await page.evaluate((input) => {
    window.emitSegment({ id: input.id, sessionId: 'source-session', source: input.source, speaker: '',
      speakerIdentified: false, language: 'en-US', timestampIso: new Date(2026, 10, 18, 9, 13, 1).toISOString(),
      text: 'A single source without speaker recognition.', state: 'final' })
  }, { source, id })
  await page.locator('.segment').first().waitFor()
}

test('Quit export includes late finals and aliases and reports write failure before allowing a retry', async () => {
  const page = await openApp({
    configState: { exists: true, path: 'test-config', config: validConfig },
    running: true,
    transcript: { markdownExport: { enabled: false } },
    deferTranscriptWrite: true
  })
  try {
    await emitSegments(page, 1)
    const tag = page.locator('.speaker-editor').first()
    await tag.locator('button').click()
    const input = tag.getByRole('textbox', { name: 'Speaker name', exact: true })
    await input.fill('Anita')
    await input.press('Enter')
    await page.evaluate(() => {
      window.emitSegment({ id: 'shutdown-final', sessionId: 'console-session', source: 'mic', speaker: 'Guest-1', speakerIdentified: true,
        timestampIso: '2026-11-16T14:34:45Z', text: 'Final words during shutdown.', state: 'final' })
      window.emitStatus({ running: false, paused: false })
      window.emitQuitExport('first')
    })
    await page.waitForFunction(() => window.transcriptWrites === 1)
    assert.match(await page.evaluate(() => window.lastSavedMarkdown), /Anita.*Final words during shutdown\./)
    assert.equal(await page.evaluate(() => window.quitExportReplies), undefined)
    await page.evaluate(() => window.completeTranscriptWrite('Folder is not writable'))
    await page.waitForFunction(() => window.quitExportReplies?.length === 1)
    assert.match(await page.evaluate(() => window.quitExportReplies[0].error), /Folder is not writable/)
    await page.getByText(/Final words during shutdown/).waitFor()
    await page.evaluate(() => window.emitQuitExport('retry'))
    await page.waitForFunction(() => window.transcriptWrites === 2)
    assert.equal(await page.evaluate(() => window.quitExportReplies.length), 1)
    await page.evaluate(() => window.completeTranscriptWrite())
    await page.waitForFunction(() => window.quitExportReplies?.length === 2)
    assert.deepEqual(await page.evaluate(() => window.quitExportReplies[1]), { requestId: 'retry', error: null })
  } finally { await page.close() }
})

test('Quit export reuses an in-flight automatic write and waits for it to finish', async () => {
  const page = await openApp({
    configState: { exists: true, path: 'test-config', config: validConfig },
    running: true,
    deferTranscriptWrite: true
  })
  try {
    await emitSegments(page, 1)
    await page.evaluate(() => window.emitStatus({ running: false, paused: false }))
    await page.waitForFunction(() => window.transcriptWrites === 1)
    await page.evaluate(() => {
      window.emitQuitExport('quit')
      window.emitQuitExport('quit')
    })
    await page.evaluate(() => window.completeTranscriptWrite())
    await page.waitForFunction(() => window.quitExportReplies?.length === 1)
    assert.deepEqual(await page.evaluate(() => ({ writes: window.transcriptWrites, replies: window.quitExportReplies })), {
      writes: 1, replies: [{ requestId: 'quit', error: null }]
    })
  } finally { await page.close() }
})

test('Quit export does not write a file for an interim-only session', async () => {
  const page = await openApp({ configState: { exists: true, path: 'test-config', config: validConfig }, running: true })
  try {
    await page.waitForFunction(() => typeof window.emitQuitExport === 'function')
    await page.evaluate(() => {
      window.emitSegment({ id: 'interim', sessionId: 'console-session', source: 'mic', speaker: 'Guest-1', speakerIdentified: true,
        timestampIso: '2026-11-16T14:34:45Z', text: 'Unconfirmed words.', state: 'interim' })
      window.emitStatus({ running: false, paused: false })
      window.emitQuitExport('empty')
    })
    await page.waitForFunction(() => window.quitExportReplies?.length === 1)
    assert.deepEqual(await page.evaluate(() => window.quitExportReplies[0]), { requestId: 'empty', error: null })
    assert.equal(await page.evaluate(() => window.transcriptWrites), undefined)
  } finally { await page.close() }
})

async function toggleDebug(page) {
  await page.locator('.overflow-menu > summary').click()
  await page.getByRole('button', { name: 'Debug log', exact: true }).click()
}

test('Console header stays compact, centered and stable across states and breakpoint boundaries', async () => {
  const page = await openApp({ configState: { exists: true, path: 'test-config', config: validConfig } })
  try {
    await emitSegments(page)
    assert.equal(await page.locator('.console-header .wordmark').count(), 0)
    for (const width of [1280, 900, 801, 800, 501, 500, 390, 320]) {
      await page.setViewportSize({ width, height: 700 })
      assert.equal((await page.locator('.console-header').boundingBox()).height, 52)
      assert.equal((await page.locator('.container').boundingBox()).height, 700)
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth && document.documentElement.scrollHeight <= innerHeight), true)
      const [buttons, center, utilities] = await Promise.all(['.header-navigation', '.status-center', '.console-header .utility-actions'].map((selector) => page.locator(selector).boundingBox()))
      assert.ok(buttons.x + buttons.width <= center.x && center.x + center.width <= utilities.x, `No header overlap at ${width}px`)
      assert.equal(await page.locator('.live-badge').count(), 0)
      assert.equal(await page.getByRole('button', { name: 'Open settings dialog' }).innerText(), '')
      const firstColumn = await page.locator('.segment').first().evaluate((element) => getComputedStyle(element).gridTemplateColumns.split(' ')[0])
      if (width > 500) assert.equal(firstColumn, '120px')
    }
    await page.setViewportSize({ width: 1280, height: 860 })
    await page.locator('.console-header').getByRole('button', { name: 'Home', exact: true }).click()
    // Auf der Startseite gibt es keine Transkriptaktionen in der oberen Leiste.
    assert.equal(await page.getByRole('button', { name: /Speaker mapping/ }).count(), 0)
    await page.getByRole('button', { name: 'Transcript', exact: true }).click()
    assert.ok(await page.getByRole('button', { name: 'Speaker mapping show' }).isEnabled())
    await page.getByRole('button', { name: 'Home', exact: true }).click()
    await recordStart(page).click()
    const before = await page.locator('.recording-actions').boundingBox()
    await page.getByRole('button', { name: 'Pause', exact: true }).click()
    assert.deepEqual(await page.locator('.recording-actions').boundingBox(), before)
    await page.getByRole('button', { name: 'Resume', exact: true }).click()
    await page.getByRole('button', { name: 'Stop', exact: true }).click()
    assert.equal(await page.locator('.recording-actions').count(), 0)
    assert.equal((await page.locator('.console-header').boundingBox()).height, 52)
    await page.getByRole('button', { name: 'Start live transcription' }).waitFor()
    assert.equal(await page.locator('.live-badge').count(), 0)
  } finally { await page.close() }
})

test('inline speaker editing has no reflow, cancels with Escape, and updates mapping and Markdown', async () => {
  const page = await openApp({ configState: { exists: true, path: 'test-config', config: validConfig } })
  try {
    await emitSegments(page)
    const tag = page.locator('.speaker-editor').first()
    const textBox = await page.locator('.segment-text').first().boundingBox()
    const tagBox = await tag.boundingBox()
    const palette = await tag.evaluate((element) => ({ background: getComputedStyle(element).backgroundColor, color: getComputedStyle(element).color }))
    await tag.locator('button').click()
    const input = tag.getByRole('textbox', { name: 'Speaker name', exact: true })
    assert.deepEqual(await input.boundingBox(), tagBox)
    assert.equal(await input.evaluate((element) => getComputedStyle(element).outlineStyle), 'none')
    await input.fill('Anna')
    assert.deepEqual(await page.locator('.segment-text').first().boundingBox(), textBox)
    await input.press('Escape')
    assert.equal(await tag.innerText(), 'Mic · Guest-1')
    await tag.locator('button').click()
    await input.fill('Anna')
    await input.press('Enter')
    await page.getByRole('button', { name: 'Speaker mapping show', exact: true }).click()
    const mapping = page.getByRole('textbox', { name: 'Display name for Mic · Guest-1', exact: true })
    assert.equal(await mapping.inputValue(), 'Anna')
    assert.deepEqual(await mapping.evaluate((element) => ({ background: getComputedStyle(element).backgroundColor, color: getComputedStyle(element).color })), palette)
    await tag.locator('button').click()
    await input.fill('Anita')
    await mapping.click()
    assert.equal(await mapping.inputValue(), 'Anita')
    await page.getByRole('button', { name: 'Export Markdown', exact: true }).click()
    await page.waitForFunction(() => window.lastSavedMarkdown?.includes('Anita'))
    assert.ok((await page.evaluate(() => window.lastSavedMarkdown)).includes('Speaker · Guest-1'))
    await page.getByRole('button', { name: 'Copy transcript', exact: true }).click()
    await page.waitForFunction(() => window.lastCopiedSegments?.[0].speaker === 'Anita')
  } finally { await page.close() }
})

test('a manual Markdown export shows its write error and can be retried', async () => {
  const page = await openApp({
    configState: { exists: true, path: 'test-config', config: validConfig },
    deferTranscriptWrite: true
  })
  try {
    await emitSegments(page)
    const exportMarkdown = async () => {
      await page.getByRole('button', { name: 'Export Markdown', exact: true }).click()
    }
    await exportMarkdown()
    await page.waitForFunction(() => window.transcriptWrites === 1)
    const writeError = 'The export folder is not writable.'
    await page.evaluate(error => window.completeTranscriptWrite(error), writeError)
    await page.getByText(writeError, { exact: true }).waitFor({ timeout: 3000 })
    assert.equal(await page.getByRole('alert').isVisible(), true)

    await exportMarkdown()
    await page.waitForFunction(() => window.transcriptWrites === 2)
    await page.evaluate(() => window.completeTranscriptWrite())
    await page.getByText(/^Transcript saved: /).waitFor()
  } finally { await page.close() }
})

test('start page fits, centers and stacks at narrow widths without shifting audio devices on mode change', async () => {
  const page = await openApp({ configState: { exists: true, path: 'test-config', config: validConfig } })
  try {
    const layout = page.locator('.home-layout')
    await layout.waitFor()
    for (const [width, height] of [[1280, 860], [950, 650], [390, 650], [950, 260]]) {
      await page.setViewportSize({ width, height })
      const [left, right] = await Promise.all((await layout.locator('.home-workflow').all()).map(item => item.boundingBox()))
      if (width > 650) assert.ok(left.x + left.width <= right.x + 1)
      else assert.ok(left.y + left.height <= right.y)
      assert.equal(await page.locator('.home-scroll').evaluate(el => el.scrollWidth <= el.clientWidth), true)
    }
    await page.setViewportSize({ width: 1280, height: 860 })
    const devices = page.getByRole('heading', { name: 'Audio devices' })
    const before = await devices.boundingBox()
    await page.getByRole('radio', { name: 'Record for later' }).check()
    assert.deepEqual(await devices.boundingBox(), before)
  } finally { await page.close() }
})

test('start-page audio settings persist and transcript reset remains stopped-only', async () => {
  const page = await openApp({ configState: { exists: true, path: 'test-config', config: validConfig } })
  try {
    await page.getByRole('heading', { name: 'Audio devices', exact: true }).waitFor()
    const idle = page.locator('.home-workflow .audio-settings-grid')
    assert.equal(await idle.getByRole('combobox').count(), 2)
    assert.equal(await idle.getByRole('combobox', { name: 'Primary language', exact: true }).count(), 0)
    assert.equal(await idle.getByRole('checkbox').count(), 2)
    assert.equal(await idle.getByLabel('Speicherpfad (optional)', { exact: true }).count(), 0)
    assert.equal(await idle.getByRole('button', { name: 'Save', exact: true }).count(), 0)
    assert.equal(await idle.getByText(/Änderungen gelten/).count(), 0)
    await idle.getByRole('checkbox', { name: 'Transcribe speaker loopback', exact: true }).uncheck()
    await page.waitForFunction(() => window.lastSavedSettings?.language === 'de-DE' && window.lastSavedSettings?.transcription.speaker === false)
    assert.equal(await page.evaluate(() => window.lastSavedConfig), undefined)
    await page.getByRole('button', { name: 'Open settings dialog' }).click()
    const dialog = page.getByRole('dialog', { name: 'Settings', exact: true })
    assert.equal(await dialog.getByLabel('Primary language').count(), 0)
    assert.equal(await dialog.getByLabel('Speaker recognition').count(), 0)
    await dialog.getByRole('button', { name: 'Close dialog', exact: true }).click()
    // Auf der Startseite gibt es kein Clear - es steht in der zweiten Toolbar.
    assert.equal(await page.getByRole('button', { name: 'Clear transcript', exact: true }).count(), 0)
    await recordStart(page).click()
    await emitSegments(page)
    assert.equal(await idle.count(), 0)
    await page.getByRole('button', { name: 'Pause', exact: true }).click()
    assert.equal(await page.getByRole('button', { name: 'Clear transcript', exact: true }).isDisabled(), true)
    assert.equal(await idle.count(), 0)
    await page.getByRole('button', { name: 'Stop', exact: true }).click()
    assert.equal(await idle.count(), 0)
    page.once('dialog', (confirmation) => confirmation.accept())
    await page.getByRole('button', { name: 'Clear transcript', exact: true }).click()
    await idle.waitFor()
    assert.equal(await page.locator('.segment').count(), 0)
    assert.equal(await page.locator('.live-badge').count(), 0)
  } finally { await page.close() }
})

test('a delayed Clear response cannot erase a newer session even after it stops', async () => {
  const page = await openApp({
    configState: { exists: true, path: 'test-config', config: validConfig },
    deferReset: true,
    transcript: { markdownExport: { enabled: false } }
  })
  try {
    const start = recordStart(page)
    const stop = page.getByRole('button', { name: 'Stop', exact: true })
    const clear = page.getByRole('button', { name: 'Clear transcript', exact: true })
    await start.click()
    await emitSegments(page)
    await stop.click()
    page.once('dialog', confirmation => confirmation.accept())
    await clear.click()
    await page.waitForFunction(() => typeof window.completeReset === 'function')

    await page.getByRole('button', { name: 'Home', exact: true }).click()
    await start.click()
    const text = 'Final segment of the newer session.'
    await page.evaluate(value => window.emitSegment({ id: 'new-final', sessionId: 'new-session', source: 'mic',
      speaker: 'Guest-1', speakerIdentified: true, language: 'de-DE', timestampIso: new Date().toISOString(), text: value, state: 'final' }), text)
    await page.getByText(text, { exact: true }).waitFor()
    assert.deepEqual(await page.locator('.segment-text').allTextContents(), [text])
    await page.getByRole('button', { name: 'Speaker mapping show', exact: true }).click()
    await page.getByRole('textbox', { name: 'Display name for Mic · Guest-1', exact: true }).fill('Anna')
    await stop.click()
    await page.getByRole('button', { name: 'Home', exact: true }).waitFor()

    await page.evaluate(async () => {
      window.completeReset()
      await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))
    })
    assert.deepEqual(await page.locator('.segment-text').allTextContents(), [text])
    assert.deepEqual(await page.locator('.speaker-badge').allTextContents(), ['Anna'])
    assert.equal(await clear.isEnabled(), true)
  } finally { await page.close() }
})

test('Debug dock starts hidden, opens upward within half the workspace, and clears without collapsing', async () => {
  const logs = Array.from({ length: 70 }, (_, index) => ({ id: `log-${index}`, timestampIso: new Date().toISOString(), source: 'ipc',
    level: index < 2 ? 'error' : 'info', message: `Log ${index}: Status and details` }))
  const page = await openApp({ configState: { exists: true, path: 'test-config', config: validConfig }, debugLog: logs })
  try {
    await emitSegments(page)
    assert.equal(await page.locator('.console-debug').count(), 0)
    await toggleDebug(page)
    await page.locator('.debug-log-entry').nth(69).waitFor()
    assert.equal(await page.locator('.debug-summary .count-pill').innerText(), '2 errors')
    assert.equal(await page.locator('.console-debug.has-errors').count(), 1)
    const colors = await page.locator('.debug-log-message').evaluateAll(elements => elements.map(element => getComputedStyle(element).color))
    assert.notEqual(colors[0], colors[2])
    await page.evaluate(() => window.emitDebugLog({ id: 'new-info', timestampIso: new Date().toISOString(), source: 'ipc', level: 'info', message: 'Normal entry' }))
    await page.getByText('Normal entry', { exact: true }).waitFor()
    assert.equal(await page.getByText('Normal entry', { exact: true }).evaluate(element => getComputedStyle(element).color), colors[2])
    for (const height of [860, 420]) {
      await page.setViewportSize({ width: 800, height })
      const workspace = await page.locator('.console-grid').boundingBox()
      const content = await page.locator('.debug-content').boundingBox()
      const footer = await page.locator('.debug-summary').boundingBox()
      assert.ok(content.height <= workspace.height / 2 + .5)
      assert.ok(content.y >= workspace.y)
      assert.ok(Math.abs(content.y + content.height - footer.y) <= 1)
      assert.equal(footer.y + footer.height, height)
    }
    const copy = page.getByRole('button', { name: 'Copy log', exact: true })
    const clear = page.getByRole('button', { name: 'Clear log', exact: true })
    assert.ok((await copy.boundingBox()).x < (await clear.boundingBox()).x)
    await page.evaluate(() => {
      Object.defineProperty(navigator, 'clipboard', { configurable: true, value: {
        writeText: async (text) => { window.copiedLog = text }
      } })
    })
    const rows = await page.locator('.debug-log-table tr').evaluateAll(elements =>
      elements.map(row => Array.from(row.cells, cell => cell.textContent).join('\t')))
    await copy.click()
    assert.equal(await page.evaluate(() => window.copiedLog), rows.join('\n'))
    await clear.click()
    await page.waitForFunction(() => !!window.lastClearLogCalled)
    await page.locator('.debug-content .empty').waitFor()
    assert.equal(await copy.isDisabled(), true)
    assert.equal(await page.locator('.debug-summary .count-pill').innerText(), '0 errors')
    await page.getByRole('button', { name: 'Close debug log', exact: true }).click()
    await toggleDebug(page)
    assert.equal(await page.locator('.console-debug').count(), 0)
    await toggleDebug(page)
    assert.equal(await page.locator('.debug-content').count(), 0)
    await page.getByRole('button', { name: 'Open debug log', exact: true }).click()
    await page.evaluate(() => window.emitDebugLog({ id: 'new-error', timestampIso: new Date().toISOString(), source: 'sidecar', level: 'error', message: 'Error message' }))
    await page.waitForFunction(() => document.querySelector('.debug-summary .count-pill')?.textContent === '1 error')
    assert.equal(await page.locator('.debug-log-entry.error').innerText().then((value) => value.includes('Error message')), true)
  } finally { await page.close() }
})

test('Follow appears only after manual scrolling and resumes automatic following', async () => {
  const page = await openApp({ configState: { exists: true, path: 'test-config', config: validConfig } })
  try {
    await page.setViewportSize({ width: 800, height: 420 })
    await emitSegments(page, 80)
    const list = page.locator('.transcript-list')
    await page.waitForFunction(() => { const list = document.querySelector('.transcript-list'); return list.scrollHeight - list.scrollTop - list.clientHeight <= 1 })
    assert.equal(await page.getByRole('button', { name: 'Follow', exact: true }).count(), 0)
    await list.evaluate((element) => { element.scrollTop = 100 })
    await page.getByRole('button', { name: 'Follow', exact: true }).waitFor()
    const scrollTop = await list.evaluate((element) => element.scrollTop)
    await page.evaluate(() => window.emitSegment({ id: 'after-scroll', sessionId: 'console-session', source: 'mic', speaker: 'Guest-2', speakerIdentified: true, text: 'New entry', state: 'final', timestampIso: new Date().toISOString() }))
    await page.locator('.segment').nth(80).waitFor()
    assert.equal(await list.evaluate((element) => element.scrollTop), scrollTop)
    await page.getByRole('button', { name: 'Follow', exact: true }).click()
    await page.waitForFunction(() => { const list = document.querySelector('.transcript-list'); return list.scrollHeight - list.scrollTop - list.clientHeight <= 1 })
    assert.equal(await page.getByRole('button', { name: 'Follow', exact: true }).count(), 0)
  } finally { await page.close() }
})

test('silence warning cancels on audio and stops after an unanswered countdown', async () => {
  const startedAt = new Date().toISOString()
  const page = await openApp({ configState: { exists: true, path: 'test-config', config: validConfig },
    running: true, startedAt, freezeSilenceClock: true, autoStart: { stopOnSilence: true, silenceMinutes: 1 } })
  try {
    await page.getByRole('button', { name: 'Stop', exact: true }).waitFor()
    // The clock is frozen before the app mounts; move it past the silence
    // threshold so the warning starts.
    await page.evaluate(() => { window.silenceClockOffset = 60_000 })
    const warning = page.locator('.silence-warning')
    await warning.waitFor()
    assert.match(await warning.innerText(), /stop in 60s/)
    await page.evaluate(value => window.emitAudioActivity(value), startedAt)
    await warning.waitFor({ state: 'hidden' })
    assert.equal(await page.evaluate(() => window.lastStopCalled), undefined)
    await page.evaluate(() => { window.silenceClockOffset += 60_000 })
    await warning.waitFor()
    await page.getByRole('button', { name: 'Keep recording' }).click()
    await warning.waitFor({ state: 'hidden' })
    assert.equal(await page.evaluate(() => window.lastStopCalled), undefined)
    await page.evaluate(() => { window.silenceClockOffset += 60_000 })
    await warning.waitFor()
    await page.evaluate(() => { window.silenceClockOffset += 60_000 })
    await page.waitForFunction(() => window.lastStopCalled === true)
    await warning.waitFor({ state: 'hidden' })
  } finally { await page.close() }
})

test('silence countdown waits for foreground IPC and a modal-free warning the user can act on', async () => {
  const page = await openApp({ configState: { exists: true, path: 'test-config', config: validConfig },
    running: true, deferSilenceWarning: true, freezeSilenceClock: true, autoStart: { stopOnSilence: true, silenceMinutes: 1 } })
  try {
    const openSettings = page.getByRole('button', { name: 'Open settings dialog' })
    await openSettings.click()
    const settings = page.getByRole('dialog', { name: 'Settings', exact: true })
    const warning = page.locator('.silence-warning')
    await settings.waitFor()
    // Frozen clock, see above: move it past the silence threshold.
    await page.evaluate(() => { window.silenceClockOffset = 150_000 })
    await page.waitForTimeout(1100)
    assert.deepEqual(await page.evaluate(() => [window.silenceWarningCalls, window.lastStopCalled]), [undefined, undefined])
    assert.equal(await warning.isVisible(), false)
    await page.keyboard.press('Escape')
    await page.waitForFunction(() => typeof window.completeSilenceWarning === 'function')
    await page.evaluate(() => { window.silenceClockOffset += 60_001 })
    await page.waitForTimeout(1100)
    assert.equal(await page.evaluate(() => window.lastStopCalled), undefined)
    assert.equal(await warning.isVisible(), false)
    await page.evaluate(() => window.completeSilenceWarning())
    await warning.waitFor()
    assert.match(await warning.innerText(), /stop in 60s/)
    await openSettings.click()
    await warning.waitFor({ state: 'hidden' })
    await page.evaluate(() => { window.silenceClockOffset += 60_001 })
    await page.waitForTimeout(1100)
    assert.equal(await page.evaluate(() => window.lastStopCalled), undefined)
    await page.keyboard.press('Escape')
    await warning.waitFor()
    assert.match(await warning.innerText(), /stop in 60s/)
    await page.getByRole('button', { name: 'Keep recording' }).click()
    await warning.waitFor({ state: 'hidden' })
    assert.equal(await page.evaluate(() => window.lastStopCalled), undefined)
  } finally { await page.close() }
})

test('recording timer excludes pauses, freezes after stop and resets on a new start', async () => {
  const page = await openApp({
    configState: { exists: true, path: 'test-config', config: validConfig },
    running: true,
    startedAt: new Date(Date.now() - 60000).toISOString(),
    transcript: { markdownExport: { enabled: false } }
  })
  try {
    await page.getByRole('button', { name: 'Stop', exact: true }).waitFor()
    assert.match(await page.locator('.live-badge time').innerText(), /^01:\d{2}$/)
    await page.getByRole('button', { name: 'Pause', exact: true }).click()
    const paused = await page.locator('.live-badge time').innerText()
    await page.waitForTimeout(2100)
    assert.equal(await page.locator('.live-badge time').innerText(), paused)
    await page.getByRole('button', { name: 'Resume', exact: true }).click()
    await page.waitForTimeout(1100)
    // Segmente halten die Transkriptseite offen, sonst zeigt die Startseite.
    await emitSegments(page)
    await page.getByRole('button', { name: 'Stop', exact: true }).click()
    const stopped = await page.locator('.live-badge time').innerText()
    await page.waitForTimeout(1100)
    await emitSegments(page)
    assert.equal(await page.locator('.live-badge time').innerText(), stopped)
    await page.getByRole('button', { name: 'Home', exact: true }).click()
    await recordStart(page).click()
    assert.equal(await page.locator('.live-badge').count(), 0)
  } finally { await page.close() }
})

test('settings without navigation preserve input focus, scroll and trap focus', async () => {
  const page = await openApp({ configState: { exists: true, path: 'test-config', config: validConfig } })
  try {
    await page.getByRole('button', { name: 'Open settings dialog' }).click()
    const dialog = page.getByRole('dialog', { name: 'Settings', exact: true })
    assert.equal(await dialog.getByRole('navigation').count(), 0)
    await page.waitForFunction(() => document.activeElement?.classList.contains('settings-save-button'))
    const endpoint = dialog.getByRole('textbox', { name: 'Speech recognition endpoint (stt)', exact: true })
    await endpoint.fill('https://changed.test')
    assert.equal(await endpoint.evaluate((element) => element === document.activeElement), true)
    const before = await dialog.boundingBox()
    await dialog.getByRole('heading', { name: 'Proxy', exact: true }).scrollIntoViewIfNeeded()
    assert.deepEqual(await dialog.boundingBox(), before)
    await dialog.getByRole('button', { name: 'Save', exact: true }).focus()
    await page.keyboard.press('Tab')
    assert.equal(await dialog.getByRole('button', { name: 'Close dialog', exact: true }).evaluate((element) => element === document.activeElement), true)
    await page.keyboard.press('Shift+Tab')
    assert.equal(await dialog.getByRole('button', { name: 'Save', exact: true }).evaluate((element) => element === document.activeElement), true)
    page.once('dialog', confirmation => confirmation.accept())
    await page.keyboard.press('Escape')
    assert.equal(await page.getByRole('dialog').count(), 0)
    await page.getByRole('button', { name: 'Open settings dialog' }).click()
    assert.equal(await page.getByRole('textbox', { name: 'Speech recognition endpoint (stt)', exact: true }).inputValue(), validConfig.endpoint)
  } finally { await page.close() }
})

test('failed Stop shows the Rust string error after the stopped status and preserves the transcript', async () => {
  const stopError = 'The transcription service did not finish stopping within 15 seconds.'
  const page = await openApp({
    configState: { exists: true, path: 'test-config', config: validConfig },
    running: true,
    stopError,
    deferTranscriptWrite: true
  })
  try {
    await emitSegments(page)
    await page.getByRole('button', { name: 'Stop', exact: true }).click()
    const errorToast = page.getByText(`UI_STOP_FAILED: ${stopError}`, { exact: true })
    await errorToast.waitFor({ timeout: 3000 })
    await page.waitForFunction(() => window.transcriptWrites === 1)
    await page.evaluate(async () => {
      window.completeTranscriptWrite()
      await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))
    })
    assert.equal(await errorToast.isVisible(), true)
    assert.equal(await page.getByRole('button', { name: 'Home', exact: true }).isEnabled(), true)
    assert.equal(await page.getByRole('button', { name: 'Clear transcript', exact: true }).isEnabled(), true)
    assert.equal(await page.locator('.segment').count(), 2)
  } finally { await page.close() }
})

test('a crashed sidecar surfaces a persistent error toast and allows a new recording', async () => {
  const page = await openApp({ configState: { exists: true, path: 'test-config', config: validConfig }, running: true })
  try {
    await page.getByRole('button', { name: 'Stop', exact: true }).waitFor()
    await emitSegments(page)
    assert.equal(await page.locator('.toast').count(), 0)

    await page.evaluate(() => window.emitCrashed({ exitCode: 1, lastError: 'Azure start failed' }))
    const toast = page.locator('.toast')
    await toast.waitFor()
    assert.match(await toast.innerText(), /Sidecar crashed/)
    assert.match(await toast.innerText(), /exit code 1/)
    assert.equal(await toast.getAttribute('role'), 'alert')
    await page.evaluate(() => window.emitStatus({ running: false, paused: false }))
    await page.waitForTimeout(150)
    assert.equal(await page.locator('.toast').count(), 1)
    assert.match(await toast.innerText(), /Sidecar crashed/)
    assert.equal(await page.locator('.segment').count(), 2)
    await page.getByRole('button', { name: 'Home', exact: true }).click()
    await recordStart(page).click()
    await page.getByRole('button', { name: 'Stop', exact: true }).waitFor()
    assert.equal(await page.evaluate(() => window.lastStartCalled), true)
    assert.equal(await page.locator('.segment').count(), 0)
    assert.equal(await page.locator('.toast-error').count(), 0)
  } finally {
    await page.close()
  }
})

test('the transcript page adds a second toolbar with copy, clear, speakers, the timer and the meeting title', async () => {
  const page = await openApp({ configState: { exists: true, path: 'test-config', config: validConfig }, running: true, startedAt: new Date(Date.now() - 90000).toISOString() })
  try {
    const toolbar = page.locator('.console-toolbar')
    await toolbar.waitFor()
    assert.equal(await page.locator('.console-toolbar').count(), 1)
    // Der Timer steht in der zweiten Zeile, nicht mehr im Kopf.
    assert.equal(await toolbar.locator('.live-badge').count(), 1)
    assert.equal(await page.locator('.console-header .live-badge').count(), 0)
    // Copy, Clear und Speakers liegen in der zweiten Zeile.
    assert.equal(await toolbar.getByRole('button', { name: 'Copy transcript' }).count(), 1)
    assert.equal(await toolbar.getByRole('button', { name: 'Clear transcript' }).count(), 1)
    assert.equal(await toolbar.getByRole('button', { name: /Speaker mapping/ }).count(), 1)
    assert.equal(await toolbar.getByRole('button', { name: 'Export Markdown' }).count(), 1)
    assert.equal(await page.locator('.console-header').getByRole('button', { name: 'Copy transcript' }).count(), 0)
    // Der Export steht direkt rechts von Copy.
    const actionLabels = await toolbar.locator('.utility-actions > button').evaluateAll(
      (elements) => elements.map((element) => element.getAttribute('aria-label'))
    )
    assert.deepEqual(actionLabels.slice(0, 2), ['Copy transcript', 'Export Markdown'])
    // Reihenfolge: Titel links, Zeit in der Mitte, Buttons rechts.
    const [titleBox, timerBox, actionsBox] = await Promise.all([
      toolbar.locator('.meeting-title-field').boundingBox(),
      toolbar.locator('.toolbar-timer').boundingBox(),
      toolbar.locator('.utility-actions').boundingBox()
    ])
    assert.ok(titleBox.x + titleBox.width <= timerBox.x, 'the title comes first')
    assert.ok(timerBox.x + timerBox.width <= actionsBox.x, 'the buttons come last')
    // Der Titel ist editierbar.
    const title = toolbar.getByLabel('Meeting title')
    await title.waitFor()
    assert.equal(await title.inputValue(), '')
    await title.fill('Sprint Review')
    assert.equal(await title.inputValue(), 'Sprint Review')
    // Das Titelfeld ist niedrig und zeigt keinen lila Fokusrahmen.
    assert.equal(await title.evaluate((element) => element.getBoundingClientRect().height), 24)
    await title.focus()
    const focusStyle = await title.evaluate((element) => {
      const style = getComputedStyle(element)
      return { outline: style.outlineStyle, color: style.outlineColor }
    })
    // outline-style none heisst: es wird kein Rahmen gezeichnet.
    assert.equal(focusStyle.outline, 'none')
    const rules = await page.evaluate(() => {
      try {
        return [...document.styleSheets].flatMap((sheet) => [...sheet.cssRules]).map((rule) => ({
          selector: rule.selectorText ?? '', outline: rule.style?.outline ?? ''
        }))
      } catch { return [] }
    })
    // Der globale Fokusrahmen bleibt, nur dieses Feld nimmt ihn nicht.
    assert.equal(rules.some((rule) => rule.selector.includes('input:focus-visible') && rule.outline.includes('solid')), true)
    assert.equal(rules.some((rule) => rule.selector === '.meeting-title-field input:focus-visible' && rule.outline === 'none'), true)
  } finally { await page.close() }
})

test('without speaker recognition and a single source the speaker label is hidden and the speaker selection is disabled', async () => {
  const page = await openApp({
    configState: { exists: true, path: 'test-config', config: validConfig },
    running: true,
    diarization: false,
    transcription: { mic: true, speaker: false }
  })
  try {
    await emitSourceOnlySegments(page)
    // Jede Zeile wuerde denselben Quellnamen zeigen, also kein Label.
    assert.equal(await page.locator('.speaker-badge').count(), 0)
    assert.equal(await page.locator('.console-column-labels').innerText(), 'TIME\nTRANSCRIPT')
    // Die Sprecherauswahl ist deaktiviert und nennt den Grund.
    const speakers = page.getByRole('button', { name: 'Speaker mapping show' })
    assert.ok(await speakers.isDisabled())
    assert.match(await speakers.getAttribute('title'), /speaker recognition or a second audio source/)
  } finally { await page.close() }
})

test('the speaker label stays with two sources even without speaker recognition', async () => {
  const page = await openApp({
    configState: { exists: true, path: 'test-config', config: validConfig },
    running: true,
    diarization: false,
    transcription: { mic: true, speaker: true }
  })
  try {
    await emitSourceOnlySegments(page, 'mic', 'source-1')
    await emitSourceOnlySegments(page, 'speaker', 'source-2')
    assert.deepEqual(await page.locator('.speaker-badge').allTextContents(), ['Mic', 'Speaker'])
    assert.ok(await page.getByRole('button', { name: 'Speaker mapping show' }).isEnabled())
  } finally { await page.close() }
})

test('the speaker label stays with speaker recognition even with a single source', async () => {
  const page = await openApp({
    configState: { exists: true, path: 'test-config', config: validConfig },
    running: true,
    diarization: true,
    transcription: { mic: true, speaker: false }
  })
  try {
    await emitSourceOnlySegments(page)
    assert.equal(await page.locator('.speaker-badge').count(), 1)
    assert.equal(await page.locator('.console-column-labels').innerText(), 'TIME / SPEAKER\nTRANSCRIPT')
    assert.ok(await page.getByRole('button', { name: 'Speaker mapping show' }).isEnabled())
  } finally { await page.close() }
})

test('the manual export opens a save dialog and a cancel writes nothing', async () => {
  const page = await openApp({ configState: { exists: true, path: 'test-config', config: validConfig }, cancelSaveDialog: true })
  try {
    await emitSegments(page)
    await page.locator('.console-toolbar').getByRole('button', { name: 'Export Markdown' }).click()
    await page.waitForFunction(() => window.transcriptWrites === 1)
    assert.equal(await page.locator('.toast-error').count(), 0)
    assert.equal(await page.getByText(/Transcript saved:/).count(), 0)
  } finally { await page.close() }
})

test('the transcript toolbar stays visible while the transcript list scrolls', async () => {
  const page = await openApp({ configState: { exists: true, path: 'test-config', config: validConfig } })
  try {
    await emitSegments(page, 60)
    const list = page.locator('.transcript-list')
    await list.waitFor()
    assert.equal(await list.evaluate((element) => element.scrollHeight > element.clientHeight), true, 'the transcript list scrolls')
    const before = await page.locator('.console-toolbar').boundingBox()
    await list.evaluate((element) => { element.scrollTop = element.scrollHeight })
    await page.waitForTimeout(150)
    const after = await page.locator('.console-toolbar').boundingBox()
    assert.deepEqual(after, before, 'the toolbar stays in place')
    assert.equal(await page.evaluate(() => document.documentElement.scrollHeight <= innerHeight), true, 'the page itself does not scroll')
  } finally { await page.close() }
})

test('the start page keeps the transcript actions in the header and has no second toolbar', async () => {
  const page = await openApp({ configState: { exists: true, path: 'test-config', config: validConfig } })
  try {
    await page.locator('.home-workflow').first().waitFor()
    assert.equal(await page.locator('.console-toolbar').count(), 0)
    // Copy, Export, Clear und Speakers stehen nur in der zweiten Toolbar.
    assert.equal(await page.locator('.console-header').getByRole('button', { name: 'Copy transcript' }).count(), 0)
    assert.equal(await page.locator('.console-header').getByRole('button', { name: 'Clear transcript' }).count(), 0)
    assert.equal(await page.locator('.console-header').getByRole('button', { name: /Speaker mapping/ }).count(), 0)
    assert.equal(await page.locator('.console-header').getByRole('button', { name: 'Export Markdown' }).count(), 0)
    // Der Timer steht nicht mehr im Kopf.
    assert.equal(await page.locator('.console-header .live-badge').count(), 0)
    // Das Overflow-Menue enthaelt keinen Export mehr.
    await page.locator('.overflow-menu > summary').click()
    assert.equal(await page.locator('.overflow-menu .menu').getByRole('button', { name: 'Export Markdown' }).count(), 0)
  } finally { await page.close() }
})

test('a detected meeting fills the meeting title and the copy uses it', async () => {
  const page = await openApp({ configState: { exists: true, path: 'test-config', config: validConfig }, running: true })
  try {
    await emitSegments(page)
    await page.evaluate(() => window.emitMeetingDetected({ processName: 'teams', processId: 1, signal: 'mic', title: 'Sprint Review' }))
    const title = page.locator('.console-toolbar').getByLabel('Meeting title')
    await title.waitFor()
    assert.equal(await title.inputValue(), 'Sprint Review')
    await page.locator('.console-toolbar').getByRole('button', { name: 'Copy transcript' }).click()
    await page.waitForFunction(() => window.lastCopiedTitle !== undefined)
    assert.equal(await page.evaluate(() => window.lastCopiedTitle), 'Sprint Review')
  } finally { await page.close() }
})

test('the connection test is also available in the file mode and checks the resource endpoint', async () => {
  const page = await openApp({
    configState: { exists: true, path: 'test-config', config: validConfig },
    transcription: { mic: true, speaker: true, mode: 'batch' }
  })
  try {
    await page.getByRole('button', { name: 'Open settings dialog' }).click()
    const dialog = page.getByRole('dialog', { name: 'Settings', exact: true })
    const button = dialog.getByRole('button', { name: 'Test connection', exact: true })
    assert.equal(await button.count(), 1)
    assert.equal(await button.isDisabled(), false)
    await button.click()
    await page.waitForFunction(() => window.lastConnectivityPayload !== undefined)
    const payload = await page.evaluate(() => window.lastConnectivityPayload)
    assert.equal(payload.mode, 'batch')
  } finally { await page.close() }
})

test('the meeting title field has no visible label and is twice as wide', async () => {
  const page = await openApp({ configState: { exists: true, path: 'test-config', config: validConfig }, running: true })
  try {
    const toolbar = page.locator('.console-toolbar')
    await toolbar.waitFor()
    const title = toolbar.getByLabel('Meeting title')
    await title.waitFor()
    // Links vom Feld steht keine Beschriftung mehr.
    assert.equal(await toolbar.locator('.meeting-title-field .field-caption').count(), 0)
    assert.equal(await title.evaluate((element) => element.closest('label')?.textContent?.trim() ?? ''), '')
    // Das Feld ist doppelt so breit wie zuvor (mindestens 360 px).
    const width = await title.evaluate((element) => element.getBoundingClientRect().width)
    assert.ok(width >= 360, `the title field is wide enough: ${width}`)
  } finally { await page.close() }
})

test('the time format in the settings switches the clock in the transcript', async () => {
  const page = await openApp({ configState: { exists: true, path: 'test-config', config: validConfig } })
  try {
    await emitSegments(page)
    const meta = page.locator('.segment-meta').first()
    await meta.waitFor()
    // Standard ist die 24-Stunden-Uhr ohne AM/PM (T-536).
    assert.match(await meta.innerText(), /14:34:42/)
    assert.doesNotMatch(await meta.innerText(), /AM|PM/)
    await page.getByRole('button', { name: 'Open settings dialog' }).click()
    const dialog = page.getByRole('dialog', { name: 'Settings', exact: true })
    const select = dialog.getByRole('combobox', { name: 'Time format' })
    assert.equal(await select.inputValue(), '24h')
    await select.selectOption('12h')
    await page.getByRole('button', { name: 'Save', exact: true }).click()
    await page.waitForFunction(() => window.lastSavedSettings?.timeFormat === '12h')
    // Die 12-Stunden-Uhr zeigt dieselbe Uhrzeit mit AM/PM.
    assert.match(await meta.innerText(), /02:34:42\sPM/)
  } finally { await page.close() }
})

test('the file workflow shows a loading animation while a WAV is selected and transcribed', async () => {
  const wav = 'D:/manual.wav'
  const page = await openApp({ configState: { exists: true, path: 'test-config', config: validConfig },
    fileTranscription: { model: 'windows-sapi' }, batchPickerResult: wav,
    batchInspections: { [wav]: { startedAt: '2026-10-25T02:15:00+01:00', estimated: false } },
    batchResult: [batchFinal], transcript: { markdownExport: { enabled: false } },
    deferBatchPick: true, deferBatch: true })
  try {
    const form = fileWorkflow(page)
    // Beim Auswaehlen der Datei laeuft die Ladeanzeige (T-535).
    await form.getByRole('button', { name: 'Select file for microphone WAV' }).click()
    await form.getByRole('status', { name: 'Loading the microphone WAV' }).waitFor()
    await page.evaluate(() => window.completeBatchPick())
    await form.getByRole('status', { name: 'Loading the microphone WAV' }).waitFor({ state: 'detached' })
    // Beim Transkribieren laeuft die Ladeanzeige am Hauptknopf (T-535).
    const transcribe = form.getByRole('button', { name: 'Transcribe', exact: true })
    await transcribe.click()
    await form.getByRole('status', { name: 'Transcribing the selected audio' }).waitFor()
    await page.evaluate(() => window.completeBatch())
    await form.getByRole('status', { name: 'Transcription in progress' }).waitFor({ state: 'detached' })
    assert.equal(await page.evaluate(() => window.batchCalls?.length), 1)
  } finally { await page.close() }
})

test('the recording start carries the detected meeting title for the WAV file names', async () => {
  const page = await openApp({ configState: { exists: true, path: 'test-config', config: validConfig } })
  try {
    await page.evaluate(() => window.emitMeetingDetected({ processName: 'teams', processId: 1, signal: 'mic', title: 'Sprint Review' }))
    await page.getByText('Meeting detected: Sprint Review', { exact: false }).waitFor()
    await page.getByRole('button', { name: 'Start live transcription' }).click()
    await page.waitForFunction(() => window.lastStartCalled === true)
    // Der Titel landet beim Start, damit die WAV-Dateien ihn tragen (T-534).
    assert.equal(await page.evaluate(() => window.lastStartMeetingTitle), 'Sprint Review')
  } finally { await page.close() }
})

test('the start page warns about two audio sources in live mode only', async () => {
  const both = await openApp({ configState: { exists: true, path: 'test-config', config: validConfig }, transcription: { mic: true, speaker: true } })
  try {
    await both.locator('.headset-hint').waitFor()
    assert.equal(await both.locator('.headset-hint').innerText(), '(Only for headset setup. May cost extra!)')
  } finally { await both.close() }

  const single = await openApp({ configState: { exists: true, path: 'test-config', config: validConfig }, transcription: { mic: true, speaker: false } })
  try {
    await single.locator('.home-workflow').first().waitFor()
    assert.equal(await single.locator('.headset-hint').count(), 0)
  } finally { await single.close() }

  const batch = await openApp({ configState: { exists: true, path: 'test-config', config: validConfig }, transcription: { mic: true, speaker: true, mode: 'batch' } })
  try {
    await batch.locator('.home-workflow').first().waitFor()
    assert.equal(await batch.locator('.headset-hint').count(), 0)
  } finally { await batch.close() }
})

test('a running file transcription can be cancelled', async () => {
  const mic = 'D:/cancel.wav'
  const page = await openApp({ timezoneId: 'Europe/Berlin', configState: { exists: true, path: 'test-config', config: validConfig },
    fileTranscription: { model: 'windows-sapi' }, batchPickerResult: mic, deferBatch: true,
    transcript: { markdownExport: { enabled: false } } })
  try {
    const form = fileWorkflow(page)
    await form.getByRole('button', { name: 'Select file for microphone WAV' }).click()
    // Die Startzeit braucht einen UTC-Offset, sonst startet die Transkription nicht.
    const start = form.getByLabel('Microphone start time')
    await start.fill('2026-10-25T02:30')
    await form.getByLabel('Microphone UTC offset').selectOption({ label: 'UTC+01:00' })
    await form.getByRole('button', { name: 'Transcribe', exact: true }).click()
    // Waehrend der Transkription gibt es einen Abbruch-Knopf.
    const cancel = form.getByRole('button', { name: 'Cancel', exact: true })
    await cancel.waitFor()
    await cancel.click()
    assert.equal(await page.evaluate(() => window.batchCancelCalls), 1)
    // Der Sidecar bricht den Lauf ab und meldet den Abbruch.
    // Der Abbruch ist eine Info, kein Fehler - die Dateien bleiben gewaehlt.
    await page.waitForTimeout(200)
    const toast = await page.evaluate(() => document.body.innerText)
    assert.match(toast, /cancelled/i)
    assert.doesNotMatch(toast, /could not be transcribed/i)
    assert.equal(await form.getByLabel('Microphone WAV file path').inputValue(), mic)
  } finally { await page.close() }
})

test('the settings dialog stays open when the mouse is released outside after a click inside', async () => {
  const page = await openApp({ timezoneId: 'Europe/Berlin', configState: { exists: true, path: 'test-config', config: validConfig } })
  try {
    await page.getByRole('button', { name: 'Open settings dialog' }).click()
    const dialog = page.getByRole('dialog', { name: 'Settings', exact: true })
    await dialog.waitFor()
    // Text markieren: die Maustaste wird im Dialog gedrueckt und ausserhalb
    // losgelassen. Der Dialog darf dabei nicht schliessen.
    const field = dialog.getByLabel('Speech recognition endpoint (stt)', { exact: true })
    const box = await field.boundingBox()
    await page.mouse.move(box.x + 5, box.y + 5)
    await page.mouse.down()
    await page.mouse.move(5, 5)
    await page.mouse.up()
    await page.waitForTimeout(100)
    assert.equal(await dialog.isVisible(), true)
    // Ein Klick ausserhalb schliesst den Dialog.
    await page.mouse.click(5, 5)
    await dialog.waitFor({ state: 'hidden' })
  } finally { await page.close() }
})