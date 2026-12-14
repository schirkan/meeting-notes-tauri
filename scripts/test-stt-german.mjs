#!/usr/bin/env node
/**
 * Akustische Abnahme des lokalen STT-Modells mit deutschen Aufnahmen (T-541).
 *
 * Transkribiert alle WAV-Dateien eines Ordners ueber den STT-Worker und
 * vergleicht das Ergebnis mit dem Solltext aus einer JSON-Datei.
 *
 * Datenquelle und Herleitung der Dateien: context/german-test-set.md
 *
 * Usage:
 *   node scripts/test-stt-german.mjs --exe <MeetingNotesStt.exe> --model <gguf> \
 *     --wav-dir <ordner> [--expect <json>] [--min-accuracy 0.8]
 */

import { spawn } from "node:child_process"
import { readFileSync, readdirSync } from "node:fs"
import { createInterface } from "node:readline"

const args = process.argv.slice(2)
const option = (name, fallback) => {
  const index = args.indexOf(name)
  return index >= 0 ? args[index + 1] : fallback
}

const exe = option("--exe")
const model = option("--model")
const wavDir = option("--wav-dir")
const expectFile = option("--expect")
const minAccuracy = Number(option("--min-accuracy", "0.8"))

if (!exe || !model || !wavDir) {
  console.error("usage: node scripts/test-stt-german.mjs --exe <exe> --model <gguf> --wav-dir <dir> [--expect <json>] [--min-accuracy 0.8]")
  process.exit(2)
}

const expectations = new Map()
if (expectFile) {
  const parsed = JSON.parse(readFileSync(expectFile, "utf8"))
  const entries = Array.isArray(parsed) ? parsed : (parsed.sentences ?? [])
  for (const entry of entries) expectations.set(String(entry.audio_id), entry.text)
}

const normalize = (text) =>
  text
    .toLowerCase()
    .replace(/[^a-zäöüß0-9\s]/g, " ")
    .split(/\s+/)
    .filter(Boolean)

/** Wortgenaue Genauigkeit ueber die laengste gemeinsame Teilfolge. */
function accuracy(expected, actual) {
  const a = normalize(expected)
  const b = normalize(actual)
  if (a.length === 0) return 0
  const rows = a.length + 1
  const cols = b.length + 1
  const table = Array.from({ length: rows }, () => new Array(cols).fill(0))
  for (let i = 1; i < rows; i += 1) {
    for (let j = 1; j < cols; j += 1) {
      table[i][j] = a[i - 1] === b[j - 1] ? table[i - 1][j - 1] + 1 : Math.max(table[i - 1][j], table[i][j - 1])
    }
  }
  return table[a.length][b.length] / a.length
}

const child = spawn(exe, [], { stdio: ["pipe", "pipe", "pipe"] })
child.stderr.on("data", (chunk) => {
  const text = chunk.toString().trim()
  if (text) console.error(`[worker] ${text}`)
})

const waiters = []
createInterface({ input: child.stdout }).on("line", (line) => {
  if (!line.trim()) return
  let event
  try {
    event = JSON.parse(line)
  } catch {
    return
  }
  if (event.type === "error") console.error(`[worker event] ${JSON.stringify(event)}`)
  for (let i = waiters.length - 1; i >= 0; i -= 1) {
    if (waiters[i].predicate(event)) {
      waiters[i].resolve(event)
      waiters.splice(i, 1)
    }
  }
})

const send = (command) => child.stdin.write(`${JSON.stringify(command)}\n`)

function waitFor(predicate, label, timeoutMs = 300_000) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`timeout waiting for ${label}`)), timeoutMs)
    waiters.push({ predicate, resolve: (event) => { clearTimeout(timer); resolve(event) } })
  })
}

const results = []
let failed = false

try {
  await waitFor((event) => event.type === "handshake", "handshake", 20_000)
  send({ type: "handshake-ack" })
  await waitFor((event) => event.type === "status" && event.phase === "started", "status started", 20_000)
  send({ type: "load", model_path: model })
  const loaded = await waitFor((event) => event.type === "loaded", "loaded", 300_000)
  console.log(`Modell geladen: ${loaded.variant} auf ${loaded.backend}, ${loaded.load_ms} ms, ${loaded.languages.length} Sprachen`)
  console.log("")

  const files = readdirSync(wavDir).filter((name) => name.endsWith(".wav")).sort()
  for (const file of files) {
    const audioId = file.replace(/\.wav$/, "")
    const expected = expectations.get(audioId)
    const jobId = `job-${audioId}`
    const started = Date.now()
    send({ type: "transcribe-file", job_id: jobId, path: `${wavDir}\\${file}` })
    const result = await waitFor((event) => event.type === "file-result" && event.job_id === jobId, `file-result ${file}`)
    const seconds = (Date.now() - started) / 1000
    const score = expected ? accuracy(expected, result.text) : 0
    const passed = expected ? score >= minAccuracy : true
    if (!passed) failed = true
    results.push({ file, seconds, score, expected: expected ?? "", actual: result.text, passed })
    console.log(`${passed ? "ok  " : "FAIL"} ${file} (${seconds.toFixed(1)} s)${expected ? `, Genauigkeit ${(score * 100).toFixed(1)} %` : ""}`)
    if (expected) {
      console.log(`     erwartet : ${expected}`)
      console.log(`     erkannt  : ${result.text}`)
    }
  }
  send({ type: "shutdown" })
} catch (error) {
  console.error(`FEHLER: ${error.message}`)
  child.kill()
  failed = true
}

if (results.length > 0) {
  const scored = results.filter((item) => item.expected)
  if (scored.length > 0) {
    const mean = scored.reduce((sum, item) => sum + item.score, 0) / scored.length
    console.log("")
    console.log(`Mittlere Genauigkeit: ${(mean * 100).toFixed(1)} % ueber ${scored.length} Dateien (Schwelle ${(minAccuracy * 100).toFixed(0)} %)`)
  }
}

if (failed) {
  console.error("Akustische Abnahme fehlgeschlagen.")
  process.exit(1)
}
console.log("Akustische Abnahme bestanden.")