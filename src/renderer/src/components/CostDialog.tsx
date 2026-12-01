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
  price: string
  extras: string[]
}

// Azure list prices for the region Sweden Central, read from the official
// price list on 30.11.2026 (region Sweden Central, currency EUR). Prices depend
// on the region and on the Azure contract, so the dialog names both.
const COST_ENTRIES: CostEntry[] = [
  {
    model: 'standard',
    price: 'Live €0.898/h · Files €0.324/h',
    extras: [
      'Speaker recognition +€0.270/h (live only)',
      'Auto language detection +€0.270/h (live only)',
      'Live with both add-ons: €1.438/h · files include both',
      'Microphone and speaker are billed separately'
    ]
  },
  {
    model: 'mai-transcribe-2-streaming',
    price: 'Live and files €0.090/h',
    extras: [
      'Promo price until 31.12.2026',
      'Automatic language detection included',
      'Speaker recognition works for files only',
      'Files use the Fast Transcription API'
    ]
  },
  {
    model: 'windows-sapi',
    price: '€0.00/h',
    extras: [
      'Runs on the machine, no Azure usage',
      'Files are transcribed locally too',
      'No speaker recognition, lower quality'
    ]
  },
  {
    model: 'web-speech',
    price: '€0.00/h Azure',
    extras: [
      'Live only, no files',
      'Audio can go to the browser service',
      'No speaker recognition'
    ]
  }
]

export function CostDialog({ isOpen, onClose, onOpenPricing }: CostDialogProps) {
  return (
    <SettingsDialog isOpen={isOpen} onClose={onClose} title="Cost per model" scrollable className="cost-dialog"
      footer={<div className="cost-dialog-footer">
        <p className="meta">Azure list prices, Sweden Central, 30.11.2026. Your contract may differ.</p>
        <button type="button" className="secondary-button" onClick={() => void onOpenPricing()}>Open Azure pricing</button>
      </div>}
    >
      <div className="cost-dialog-content">
        <p className="meta">Meeting Notes is free (MIT). Azure prices per audio hour, billed on your own Azure resource.</p>
        {COST_ENTRIES.map((entry) => (
          <section key={entry.model} className="cost-model" aria-labelledby={`cost-model-${entry.model}`}>
            <h3 id={`cost-model-${entry.model}`}>{LIVE_MODELS[entry.model].label}</h3>
            <p className="cost-model-price">{entry.price}</p>
            <ul>
              {entry.extras.map((extra) => <li key={extra}>{extra}</li>)}
            </ul>
          </section>
        ))}
      </div>
    </SettingsDialog>
  )
}
