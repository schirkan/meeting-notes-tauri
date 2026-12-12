using System.Diagnostics;
using System.Text.Json;

namespace MeetingNotes.Sidecar;

/// <summary>
/// T-541: Prueft den PCM-Weiterleitungsmodus des Sidecars.
///
/// Der Modus darf keinen Azure-Key brauchen, muss die Faehigkeit
/// "audio_forwarding" melden und muss auf Shutdown geordnet enden.
/// Ohne Aufnahmegeraet ist ein klarer Fehler erlaubt - ein Haenger nicht.
/// </summary>
internal static class LocalSttValidation
{
    public static async Task RunBinaryAsync(string executable, Action<ProcessStartInfo> configure, Action<bool, string> check)
    {
        async Task<(int Exit, JsonElement[] Events)> RunUntilExit(params string[] args)
        {
            var start = new ProcessStartInfo(executable)
            {
                UseShellExecute = false,
                CreateNoWindow = true,
                RedirectStandardInput = true,
                RedirectStandardOutput = true,
                RedirectStandardError = true
            };
            foreach (var arg in args) start.ArgumentList.Add(arg);
            configure(start);
            using var process = Process.Start(start)!;
            var events = new List<JsonElement>();
            var gate = new object();
            var reader = Task.Run(async () =>
            {
                while (await process.StandardOutput.ReadLineAsync() is { } line)
                {
                    if (string.IsNullOrWhiteSpace(line)) continue;
                    using var json = JsonDocument.Parse(line);
                    lock (gate) events.Add(json.RootElement.Clone());
                }
            });
            var errors = process.StandardError.ReadToEndAsync();
            try
            {
                // Auf den Start warten: entweder laeuft die Aufnahme, oder der
                // Sidecar meldet einen klaren Fehler und beendet sich.
                var deadline = DateTime.UtcNow.AddSeconds(15);
                while (DateTime.UtcNow < deadline)
                {
                    await Task.Delay(200);
                    bool started, failed;
                    lock (gate)
                    {
                        started = events.Any(e => e.GetProperty("type").GetString() == "status" &&
                            e.GetProperty("payload").GetProperty("phase").GetString() == "started");
                        failed = events.Any(e => e.GetProperty("type").GetString() == "error");
                    }
                    if (started || failed) break;
                }
                try
                {
                    await process.StandardInput.WriteLineAsync("{\"type\":\"shutdown\"}");
                    await process.StandardInput.FlushAsync();
                }
                catch (IOException) { }
                await process.WaitForExitAsync().WaitAsync(TimeSpan.FromSeconds(20));
                await reader;
                check(string.IsNullOrEmpty(await errors), "The local STT sidecar has no stderr failure");
                lock (gate) return (process.ExitCode, events.ToArray());
            }
            finally { if (!process.HasExited) process.Kill(true); }
        }

        // Eine andere Abtastrate ist ein Startfehler, kein stiller Wechsel.
        var wrongRate = await RunUntilExit("--recognition-provider", "local-stt", "--sample-rate", "8000");
        check(wrongRate.Exit == 11 &&
            wrongRate.Events.Any(e => e.TryGetProperty("code", out var code) && code.GetString() == "SIDECAR_START_FAILED" &&
                (e.GetProperty("message").GetString() ?? string.Empty).Contains("16 kHz", StringComparison.OrdinalIgnoreCase)),
            "The local STT mode rejects a sample rate other than 16 kHz");

        // Der Normalfall: Handshake, Faehigkeit, kein Azure, geordnetes Ende.
        var forwarded = await RunUntilExit(
            "--recognition-provider", "local-stt",
            "--transcription-mic", "true",
            "--transcription-speaker", "false",
            "--sample-rate", "16000");
        check(forwarded.Events.Length > 0 &&
            forwarded.Events[0].GetProperty("type").GetString() == "handshake" &&
            forwarded.Events[0].GetProperty("payload").GetProperty("protocol_version").GetString() == "2.0.0",
            "The local STT mode starts with the sidecar handshake");
        check(forwarded.Events[0].GetProperty("payload").GetProperty("capabilities").EnumerateArray()
                .Any(c => c.GetString() == "audio_forwarding"),
            "The handshake advertises the audio forwarding capability");
        check(forwarded.Events.All(e => e.GetProperty("type").GetString() != "azure" &&
                (!e.TryGetProperty("code", out var code) || code.GetString() != "azure_incomplete")),
            "The local STT mode has no Azure fallback");
        check(forwarded.Events.All(e => e.GetProperty("type").GetString() != "audio" ||
                e.GetProperty("payload").GetProperty("stream").GetString() is "mic" or "speaker"),
            "Forwarded audio events carry a known stream name");
        check(forwarded.Events.Any(e => e.GetProperty("type").GetString() == "status" &&
                e.GetProperty("payload").GetProperty("phase").GetString() == "stopped"),
            "The local STT mode reports the stopped phase");
    }
}
