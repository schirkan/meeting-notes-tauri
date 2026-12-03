/**
 * T-535: Loading indicator for long-running actions (file selection and
 * transcription). The label is announced by screen readers.
 */
export function Spinner({ label }: { label: string }) {
  return <span className="spinner" role="status" aria-label={label} />
}
