import type { SttModelProgress, SttModelState } from '@shared/tauri-contract'

type Props = {
  state: SttModelState | null
  progress: SttModelProgress | null
  disabled: boolean
  onDownload: () => void
  onCancel: () => void
  onRemove: () => void
}

// T-541: Panel fuer das lokale Modell. Ohne installiertes Modell kann die
// Live-Transkription nicht starten; der Download laeuft ueber die App und
// meldet seinen Fortschritt als Bridge-Event.
export function LocalModelPanel(props: Props) {
  const { state, progress, disabled } = props
  if (!state) return <p className="meta">The local model status is loading ...</p>
  const downloading = state.downloading || progress !== null
  const fraction = progress?.fraction ?? 0
  const megabytes = (bytes: number) => (bytes / 1024 / 1024).toFixed(1)
  return (
    <div className="home-fields">
      <h3 id="local-model-heading">Local model</h3>
      {state.installed ? (
        <>
          <p className="meta">{state.fileName} is installed ({megabytes(state.sizeBytes)} MB).</p>
          <button type="button" disabled={disabled} onClick={props.onRemove}>Remove local model</button>
        </>
      ) : (
        <>
          <p className="meta">
            The local model ({state.fileName}, {megabytes(state.sizeBytes)} MB) is not installed yet.
            It is downloaded on demand and stays on this device.
          </p>
          {downloading ? (
            <>
              <progress aria-label="Local model download" value={fraction * 100} max={100} />
              <p className="meta">
                {progress
                  ? `Downloading ${megabytes(progress.downloaded)} of ${megabytes(progress.total)} MB`
                  : 'Downloading the local model ...'}
              </p>
              <button type="button" disabled={disabled} onClick={props.onCancel}>Cancel download</button>
            </>
          ) : (
            <button type="button" disabled={disabled} onClick={props.onDownload}>Download local model</button>
          )}
        </>
      )}
      {state.partialBytes > 0 && !state.installed && !downloading && (
        <p className="meta">{megabytes(state.partialBytes)} MB are already downloaded; the next attempt continues.</p>
      )}
    </div>
  )
}
