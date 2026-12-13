#!/usr/bin/env node
/**
 * Smoke test for the STT worker (T-541).
 *
 * Drives MeetingNotesStt.exe over its JSON-Lines protocol: handshake, model
 * load, a live stream fed from a WAV file, a file job, error cases and a clean
 * shutdown. Exits non-zero when an expected event is missing.
 *
 * Usage:
 *   node scripts/test-stt-worker.mjs --exe <path> --model <gguf> --wav <16 kHz mono wav> [--wav2 <wav>] [--realtime]
 */

import { spawn } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { createInterface } from 'node:readline'

const args = process.argv.slice(2)
const option = (name) => {
  const index = args.indexOf(name)
  return index >= 0 ? args[index + 1] : undefined
}
const exe = option('--exe')
const model = option('--model')
const wav = option('--wav')
const wav2 = option('--wav2')
const realtime = args.includes('--realtime')

if (!exe || !model || !wav) {
  console.error('Usage: node scripts/test-stt-worker.mjs --exe <path> --model <gguf> --wav <wav> [--wav2 <wav>] [--realtime]')
  process.exit(2)
}

/** Reads a 16 kHz mono PCM16 WAV and returns the sample bytes. */
function readPcm16(file) {
  const buffer = readFileSync(file)
  if (buffer.toString('ascii', 0, 4) !== 'RIFF') throw new Error(`${file}: no RIFF header`)
  let offset = 12
  let format = null
  while (offset + 8 <= buffer.length) {
    const id = buffer.toString('ascii', offset, offset + 4)
    const size = buffer.readUInt32LE(offset + 4)
    if (id === 'fmt ') {
      format = {
        channels: buffer.readUInt16LE(offset + 10),
        sampleRate: buffer.readUInt32LE(offset + 12),
        bits: buffer.readUInt16LE(offset + 22)
      }
    }
    if (id === 'data') {
      if (!format) throw new Error(`${file}: data before fmt`)
      if (format.channels !== 1 || format.sampleRate !== 16000 || format.bits !== 16) {
        throw new Error(`${file}: expected 16 kHz mono PCM16, got ${JSON.stringify(format)}`)
      }
      return buffer.subarray(offset + 8, offset + 8 + size)
    }
    offset += 8 + size + (size % 2)
  }
  throw new Error(`${file}: no data chunk`)
}

const child = spawn(exe, [], { stdio: ['pipe', 'pipe', 'pipe'] })
const events = []
const waiters = []
const failures = []

child.stderr.on('data', (chunk) => {
  const text = chunk.toString()
  if (text.trim()) console.error(`[worker stderr] ${text.trimEnd()}`)
})

createInterface({ input: child.stdout }).on('line', (line) => {
  if (!line.trim()) return
  let event
  try {
    event = JSON.parse(line)
  } catch {
    failures.push(`malformed event line: ${line}`)
    return
  }
  events.push(event)
  // Fehler des Workers sichtbar machen: sonst wartet der Test vergeblich
  // auf ein Ereignis, das nie kommen kann.
  if (event.type === 'error') console.error(`[worker event] ${JSON.stringify(event)}`)
  for (let i = waiters.length - 1; i >= 0; i -= 1) {
    if (waiters[i].predicate(event)) {
      waiters[i].resolve(event)
      waiters.splice(i, 1)
    }
  }
})

const send = (command) => child.stdin.write(`${JSON.stringify(command)}\n`)
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

function waitFor(predicate, label, timeoutMs = 120_000) {
  const existing = events.find(predicate)
  if (existing) return Promise.resolve(existing)
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      reject(new Error(`timeout waiting for ${label}`))
    }, timeoutMs)
    waiters.push({
      predicate,
      resolve: (event) => {
        clearTimeout(timer)
        resolve(event)
      }
    })
  })
}

function expect(condition, label) {
  if (condition) {
    console.log(`  ok: ${label}`)
  } else {
    failures.push(label)
    console.error(`  FAIL: ${label}`)
  }
}

const exitPromise = new Promise((resolve) => child.on('exit', (code) => resolve(code)))

try {
  console.log('handshake')
  const handshake = await waitFor((event) => event.type === 'handshake', 'handshake', 20_000)
  expect(handshake.protocol_version === '1.0.0', 'handshake reports protocol 1.0.0')
  expect(Array.isArray(handshake.capabilities) && handshake.capabilities.includes('streaming'), 'handshake advertises streaming')

  console.log('command before handshake-ack')
  send({ type: 'load', model_path: model })
  const early = await waitFor((event) => event.type === 'error', 'error before ack', 10_000)
  expect(early.code === 'HANDSHAKE_REQUIRED', 'load before handshake-ack is rejected')

  send({ type: 'handshake-ack' })
  await waitFor((event) => event.type === 'status' && event.phase === 'started', 'status started', 10_000)

  console.log('unknown command')
  send({ type: 'does-not-exist' })
  const unknown = await waitFor((event) => event.type === 'error' && event.code === 'UNKNOWN_COMMAND', 'unknown command error', 10_000)
  expect(Boolean(unknown.message), 'unknown command reports a message')

  console.log('load')
  send({ type: 'load', model_path: model })
  const loaded = await waitFor((event) => event.type === 'loaded', 'loaded', 120_000)
  expect(loaded.streaming === true, 'model advertises streaming')
  expect(loaded.arch === 'parakeet', `model arch is parakeet (got ${loaded.arch})`)
  console.log(`  model: ${loaded.variant} on ${loaded.backend}, ${loaded.languages.length} languages, load ${loaded.load_ms} ms`)

  console.log('live stream')
  const pcm = readPcm16(wav)
  const chunkBytes = 3200 // 100 ms at 16 kHz PCM16
  send({ type: 'stream-begin', stream_id: 'mic', language: 'de' })
  await waitFor((event) => event.type === 'stream-started' && event.stream_id === 'mic', 'stream-started', 30_000)

  send({ type: 'stream-begin', stream_id: 'speaker' })
  const busy = await waitFor((event) => event.type === 'error' && event.code === 'BUSY', 'busy error', 10_000)
  expect(busy.stream_id === 'speaker', 'second stream is rejected with BUSY')

  const started = Date.now()
  for (let offset = 0; offset < pcm.length; offset += chunkBytes) {
    send({
      type: 'audio',
      stream_id: 'mic',
      sample_rate: 16000,
      pcm16_base64: pcm.subarray(offset, Math.min(offset + chunkBytes, pcm.length)).toString('base64')
    })
    if (realtime) await sleep(100)
  }
  send({ type: 'stream-finalize', stream_id: 'mic' })
  const final = await waitFor((event) => event.type === 'final' && event.stream_id === 'mic', 'final', 120_000)
  const texts = events.filter((event) => event.type === 'text' && event.stream_id === 'mic')
  const audioSeconds = pcm.length / 32000
  const wallSeconds = (Date.now() - started) / 1000
  console.log(`  text events: ${texts.length}, audio ${audioSeconds.toFixed(1)} s, wall ${wallSeconds.toFixed(1)} s (${(audioSeconds / wallSeconds).toFixed(2)}x realtime)`)
  console.log(`  final: ${final.text}`)
  expect(final.text.length > 0, 'final text is not empty')
  expect(texts.length > 0, 'stream produced text events before finalize')
  expect(Array.isArray(final.tokens) && final.tokens.length > 0, 'final carries token timestamps')
  const growing = texts.every((event, index) => index === 0 || event.committed.startsWith(texts[index - 1].committed))
  expect(growing, 'committed text grows monotonically')

  console.log('invalid audio')
  // The previous stream thread needs a moment to release the model lease.
  let secondStarted = false
  for (let attempt = 0; attempt < 8 && !secondStarted; attempt += 1) {
    const before = events.filter((event) => event.type === 'stream-started').length
    send({ type: 'stream-begin', stream_id: 'mic' })
    try {
      await waitFor(
        (event) => event.type === 'stream-started' && events.filter((e) => e.type === 'stream-started').length > before,
        'second stream-started',
        5000
      )
      secondStarted = true
    } catch {
      await sleep(500)
    }
  }
  expect(secondStarted, 'a new stream starts after the previous one was finalized')
  send({ type: 'audio', stream_id: 'mic', sample_rate: 48000, pcm16_base64: 'AAA=' })
  const rate = await waitFor((event) => event.type === 'error' && event.code === 'UNSUPPORTED_RATE', 'unsupported rate', 10_000)
  expect(rate.stream_id === 'mic', 'wrong sample rate is rejected')
  send({ type: 'audio', stream_id: 'mic', sample_rate: 16000, pcm16_base64: 'not base64 !!' })
  await waitFor((event) => event.type === 'error' && event.code === 'INVALID_AUDIO', 'invalid audio', 10_000)
  send({ type: 'cancel', stream_id: 'mic' })
  await sleep(500)

  if (wav2) {
    console.log('file job')
    // No language is forced: the automatic detection was at least as good on
    // the reference files (see context/parakeet-streaming-report.md).
    send({ type: 'transcribe-file', job_id: 'job-1', path: wav2 })
    const result = await waitFor((event) => event.type === 'file-result' && event.job_id === 'job-1', 'file-result', 180_000)
    console.log(`  file text: ${result.text}`)
    expect(result.text.length > 0, 'file job returns text')
    expect(Array.isArray(result.tokens) && result.tokens.length > 0, 'file job returns token timestamps')
  }

  console.log('shutdown')
  send({ type: 'shutdown' })
  const code = await exitPromise
  const stopped = events.find((event) => event.type === 'status' && event.phase === 'stopped')
  expect(Boolean(stopped), 'worker reports status stopped')
  expect(code === 0, `worker exits with code 0 (got ${code})`)
} catch (error) {
  failures.push(error.message)
  console.error(`  FAIL: ${error.message}`)
  child.kill()
} finally {
  if (failures.length > 0) {
    console.error(`\n${failures.length} failure(s):`)
    for (const failure of failures) console.error(`  - ${failure}`)
    process.exit(1)
  }
  console.log('\nSTT worker smoke test passed.')
}
