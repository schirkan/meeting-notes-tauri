import type { AppConfigState } from '@shared/config-contract'
import type { ConfigDraft } from '../config-utils'

type ConfigPanelProps = {
  configState: AppConfigState | null
  configDraft: ConfigDraft
  statusRunning: boolean
  liveAzure: boolean
  liveEndpointRequired: boolean
  setConfigDraft: React.Dispatch<React.SetStateAction<ConfigDraft>>
}

export function ConfigPanel(props: ConfigPanelProps) {
  const {
    configState,
    configDraft,
    statusRunning, liveAzure, liveEndpointRequired,
    setConfigDraft
  } = props

  return (
    <section className="panel settings">
      <div className="panel-header">
        <h2>Azure</h2>
      </div>

      {!configState?.config && (
        <div className="settings-inline-hint">
          {!liveAzure ? 'Local recording and Windows models do not require Azure credentials. Enter them to transcribe files with Azure.'
            : 'No valid Azure configuration found. Please enter and save one now.'}
        </div>
      )}

      <div className="settings-block">
        <label title={liveEndpointRequired ? 'Endpoint of your Azure Speech resource for live speech recognition, for example https://<resource>.cognitiveservices.azure.com' : 'Used only by Azure Speech live transcription'}>
          Speech recognition endpoint (stt)
          <input
            type="text"
            value={configDraft.endpoint}
            onChange={(event) => setConfigDraft((prev) => ({ ...prev, endpoint: event.target.value }))}
            placeholder="https://..."
            disabled={statusRunning}
          />
        </label>

        <label title="HTTPS endpoint of your Azure Speech resource without a path. Used for file transcription.">
          Resource endpoint
          <input type="text" value={configDraft.batchEndpoint} placeholder="https://<resource>.cognitiveservices.azure.com"
            disabled={statusRunning} onChange={(event) => {
              const batchEndpoint = event.currentTarget.value
              setConfigDraft((prev) => ({ ...prev, batchEndpoint }))
            }} />
        </label>

        <label title="Enter the region of your Azure Speech resource, such as westeurope">
          Region
          <input
            type="text"
            value={configDraft.region}
            onChange={(event) => setConfigDraft((prev) => ({ ...prev, region: event.target.value }))}
            placeholder="westeurope"
            disabled={statusRunning}
          />
        </label>

        <label title="Enter an access key from your Azure Speech resource">
          Speech Key
          <input
            type="password"
            value={configDraft.speechKey}
            onChange={(event) => setConfigDraft((prev) => ({ ...prev, speechKey: event.target.value }))}
            placeholder="Azure Speech Key"
            disabled={statusRunning}
          />
        </label>
      </div>
    </section>
  )
}
