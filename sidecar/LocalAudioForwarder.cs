using System;
using System.Collections.Generic;
using System.Threading;
using System.Threading.Tasks;
using NAudio.CoreAudioApi;
using NAudio.Wave;

namespace MeetingNotes.Sidecar;

/// <summary>
/// T-541: Leitet das aufgenommene Audio weiter, statt selbst zu erkennen.
///
/// Der Sidecar nimmt genau wie im Azure-Betrieb Mic und Speaker-Loopback in
/// 16 kHz / 16 Bit / mono auf, schickt aber jedes Frame als JSON-Lines-Ereignis
/// an den Tauri-Main. Der Main reicht es an den STT-Worker weiter; das Rohton
/// verlaesst den Renderer nicht.
///
/// Das Ereignisformat ist:
/// <c>{"type":"audio","payload":{"stream":"mic","pcm16_base64":"..."}}</c>
/// </summary>
internal static class LocalAudioForwarder
{
    /// <summary>Der Worker erwartet exakt 16 kHz PCM16 mono.</summary>
    internal const int SampleRate = 16000;

    internal static async Task<int> RunAsync(IReadOnlyDictionary<string, string?> args)
    {
        Logger.Event("handshake", new
        {
            protocol_version = ProtocolVersion.Current,
            sidecar_version = typeof(LocalAudioForwarder).Assembly.GetName().Version?.ToString() ?? "0.0.0",
            capabilities = new[] { "audio_forwarding", "pause", "resume" }
        });

        TranscriptionSettings sources;
        try
        {
            sources = ArgsParser.ParseTranscription(args);
            if (args.GetValueOrDefault("--sample-rate") is { } rate && rate != SampleRate.ToString())
                throw new ArgumentException("The local STT worker requires 16 kHz PCM audio.");
        }
        catch (ArgumentException ex)
        {
            Logger.Error("SIDECAR_START_FAILED", ex.Message);
            return 11;
        }
        if (!sources.Mic && !sources.Speaker)
        {
            Logger.Error("SIDECAR_START_FAILED", "No audio source selected for the local STT worker.");
            return 23;
        }

        var forwarder = new Forwarder(
            sources,
            args.GetValueOrDefault("--mic-device-id"),
            args.GetValueOrDefault("--speaker-device-id"));
        return await forwarder.RunAsync();
    }

    private sealed class Forwarder
    {
        private readonly TranscriptionSettings _sources;
        private readonly string? _micId;
        private readonly string? _speakerId;
        private readonly CancellationTokenSource _stop = new();
        private readonly object _gate = new();
        private AudioRecorderSource? _mic;
        private AudioRecorderSource? _speaker;
        private MMDeviceEnumerator? _devices;
        private bool _paused;

        public Forwarder(TranscriptionSettings sources, string? micId, string? speakerId)
        {
            _sources = sources;
            _micId = micId;
            _speakerId = speakerId;
        }

        public async Task<int> RunAsync()
        {
            ConsoleCancelEventHandler onCancel = (_, e) => { e.Cancel = true; RequestShutdown(); };
            Console.CancelKeyPress += onCancel;
            var ready = new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously);
            try
            {
                _devices = new MMDeviceEnumerator();
                var format = new WaveFormat(SampleRate, 16, 1);
                if (_sources.Mic)
                {
                    var device = DeviceResolver.ResolveInputDevice(_devices, _micId);
                    if (device is null)
                    {
                        Logger.Error("MIC_INIT_FAILED", "No microphone was found for the local STT worker.");
                        return 24;
                    }
                    _mic = AudioRecorderSource.Create(
                        device, loopback: false, format, "Mic", includePacketTimestamp: false, Frame("mic"));
                }
                if (_sources.Speaker)
                {
                    var device = DeviceResolver.ResolveOutputDevice(_devices, _speakerId);
                    if (device is null)
                    {
                        Logger.Error("LOOPBACK_INIT_FAILED", "No speaker device was found for the local STT worker.");
                        return 25;
                    }
                    _speaker = AudioRecorderSource.Create(
                        device, loopback: true, format, "Speaker-Loopback", includePacketTimestamp: false, Frame("speaker"));
                }
                _mic!.CaptureFailed += ex => Fail($"The microphone capture failed: {ex.Message}");
                _speaker!.CaptureFailed += ex => Fail($"The loopback capture failed: {ex.Message}");

                _ = Task.Run(async () =>
                {
                    try
                    {
                        await RecordingControl.ReadCommandsAsync(
                            Console.In, HandleCommandAsync, RequestShutdown, _stop.Token, ready.Task);
                    }
                    catch (Exception ex)
                    {
                        Fail($"The stdin reader stopped: {ex.Message}");
                    }
                });

                StartCapture();
                Logger.Event("status", new { phase = "started", running = true });
                ready.TrySetResult();

                try
                {
                    await Task.Delay(Timeout.Infinite, _stop.Token);
                }
                catch (OperationCanceledException) { }
                return 0;
            }
            catch (Exception ex)
            {
                Logger.Error("SIDECAR_UNAVAILABLE", ex.Message);
                return 1;
            }
            finally
            {
                Console.CancelKeyPress -= onCancel;
                StopCapture();
                try { _mic?.Dispose(); } catch (Exception) { }
                try { _speaker?.Dispose(); } catch (Exception) { }
                try { _devices?.Dispose(); } catch (Exception) { }
                Logger.Stopped();
            }
        }

        /// <summary>
        /// Wandelt ein Aufnahme-Frame in ein Audio-Ereignis. Die Bytes sind
        /// bereits 16 kHz / 16 Bit / mono.
        /// </summary>
        private Action<byte[], long, int, long?> Frame(string stream) =>
            (pcm, _, _, _) =>
            {
                try
                {
                    if (pcm.Length == 0) return;
                    lock (_gate)
                    {
                        if (_paused) return;
                    }
                    Logger.Event("audio", new
                    {
                        stream,
                        pcm16_base64 = Convert.ToBase64String(pcm)
                    });
                }
                catch (Exception ex)
                {
                    Logger.Error("SIDECAR_UNAVAILABLE", $"The {stream} frame could not be forwarded: {ex.Message}");
                }
            };

        private void StartCapture()
        {
            _mic?.Start();
            _speaker?.Start();
        }

        private void StopCapture()
        {
            try { _mic?.Stop(); } catch (Exception) { }
            try { _speaker?.Stop(); } catch (Exception) { }
        }

        private async Task HandleCommandAsync(string command)
        {
            switch (command)
            {
                case SidecarCommands.HandshakeAck:
                    return;
                case SidecarCommands.Pause:
                    lock (_gate)
                    {
                        _paused = true;
                    }
                    StopCapture();
                    Logger.Event("status", new { phase = "paused", running = true });
                    return;
                case SidecarCommands.Resume:
                    lock (_gate)
                    {
                        _paused = false;
                    }
                    StartCapture();
                    Logger.Event("status", new { phase = "started", running = true });
                    return;
                case SidecarCommands.Shutdown:
                    RequestShutdown();
                    return;
                default:
                    Logger.Info("command", "UNKNOWN_COMMAND", $"Ignored command '{command}'.");
                    return;
            }
        }

        private void Fail(string detail)
        {
            lock (_gate)
            {
                if (_stop.IsCancellationRequested) return;
            }
            Logger.Error("SIDECAR_UNAVAILABLE", detail);
            RequestShutdown();
        }

        private void RequestShutdown()
        {
            try { _stop.Cancel(); } catch (ObjectDisposedException) { }
        }
    }
}
