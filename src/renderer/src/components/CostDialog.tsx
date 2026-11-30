import type { SpeechModel } from '@shared/config-contract'
import { LIVE_MODELS } from '@shared/speech-models'
import { SettingsDialog } from './SettingsDialog'

type CostDialogProps = {
  isOpen: boolean
  onClose: () => void
  onOpenPricing: () => Promise<void>
}

type CostEntry = {
  model: SpeechModel
  summary: string
  extras: string[]
}

// No prices are hard-coded here: they depend on the region, the Azure contract
// and the current promotions, and the app knows none of them. The dialog shows
// what is billed and what is not, and links to the official price list.
const COST_ENTRIES: CostEntry[] = [
  {
    model: 'standard',
    summary: 'Azure Speech to Text. Billed by your own Azure resource per audio hour.',
    extras: [
      'Live: billed for the audio that is sent. Microphone and speaker loopback are separate streams, so recording both counts the meeting twice.',
      'Files: Fast Transcription is billed for the duration of the uploaded WAV, not for the processing time.',
      'Speaker recognition is available with this model. The price list shows whether it costs extra in your region.',
      'Free of charges: the app itself, the local recording and the WAV files on your disk.'
    ]
  },
  {
    model: 'mai-transcribe-2-streaming',
    summary: 'Azure MAI Transcribe. Billed by your own Azure resource per audio hour, at the price of this preview model.',
    extras: [
      'Preview: price, free quota and terms can change while the model is in preview.',
      'Live: billed for the audio that is sent. Speaker recognition is not available with this model.',
      'Files: billed for the duration of the uploaded WAV.',
      'Whether this is cheaper than Azure Speech (standard) depends on your contract - the app does not claim a saving.'
    ]
  },
  {
    model: 'windows-sapi',
    summary: 'No Azure charges. The recognition runs on the local Windows speech engine.',
    extras: [
      'Local: no audio leaves the machine and no Azure usage is billed.',
      'Files: local transcription of your WAV files, also without Azure.',
      'No speaker recognition, and the quality is clearly weaker than Azure.',
      'Needs a Windows speech engine on the machine.'
    ]
  },
  {
    model: 'web-speech',
    summary: 'No Azure charges. WebView2 may send microphone audio to its online speech service.',
    extras: [
      'Live only: no transcription of files.',
      'No speaker recognition.',
      'No Azure bill, but microphone audio can leave the machine.',
      'Availability depends on the WebView2 runtime and on the browser service.'
    ]
  }
]

export function CostDialog({ isOpen, onClose, onOpenPricing }: CostDialogProps) {
  return (
    <SettingsDialog isOpen={isOpen} onClose={onClose} title="Cost per model" scrollable className="cost-dialog"
      footer={<div className="cost-dialog-footer">
        <p className="meta">Prices change and depend on your region and your Azure contract. This overview shows what is billed, not your invoice.</p>
        <button type="button" className="secondary-button" onClick={() => void onOpenPricing()}>Open Azure pricing</button>
      </div>}
    >
      <div className="cost-dialog-content">
        <p className="meta">Meeting Notes is free (MIT). Only the Azure models cause charges, and your own Azure resource is billed for them.</p>
        {COST_ENTRIES.map((entry) => (
          <section key={entry.model} className="cost-model" aria-labelledby={`cost-model-${entry.model}`}>
            <h3 id={`cost-model-${entry.model}`}>{LIVE_MODELS[entry.model].label}</h3>
            <p className="cost-model-summary">{entry.summary}</p>
            <ul>
              {entry.extras.map((extra) => <li key={extra}>{extra}</li>)}
            </ul>
          </section>
        ))}
      </div>
    </SettingsDialog>
  )
}
