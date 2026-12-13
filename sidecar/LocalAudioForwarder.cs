using System;
using System.Collections.Generic;
using System.IO;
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

    /// <summary>100 ms PCM16 mono bei 16 kHz: 3.200 Byte.</summary>
    internal const int FrameBytes = 3200;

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
        // T-541: Der Worker verarbeitet 100-ms-Bloecke. Die Aufnahme liefert
        // kleinere WASAPI-Pakete; ohne Buendelung laeuft seine Warteschlange
        // ueber und der Stream bricht ab (AUDIO_BACKLOG).
        private readonly Packer _micPacker = new();
        private readonly Packer _speakerPacker = new();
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
                // T-541: Nur die Quelle abonnieren, die es gibt. Im lokalen
                // Modus laeuft nur das Mikrofon; ohne diese Pruefung endet der
                // Sidecar mit einer NullReference.
                if (_mic is not null)
                {
                    _mic.CaptureFailed += ex => Fail($"The microphone capture failed: {ex.Message}");
                }
                if (_speaker is not null)
                {
                    _speaker.CaptureFailed += ex => Fail($"The loopback capture failed: {ex.Message}");
                }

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
                // Der Rest des letzten Blocks gehoert noch ins Endtranskript.
                FlushFrames(discard: false);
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
                        var packer = stream == "mic" ? _micPacker : _speakerPacker;
                        packer.Add(pcm, 0, pcm.Length);
                        while (packer.TryTake(out var block))
                        {
                            Logger.Event("audio", new
                            {
                                stream,
                                pcm16_base64 = Convert.ToBase64String(block)
                            });
                        }
                    }
                }
                catch (Exception ex)
                {
                    Logger.Error("SIDECAR_UNAVAILABLE", $"The {stream} frame could not be forwarded: {ex.Message}");
                }
            };

        /// <summary>
        /// Sendet den Rest der Puffer. Beim Stop gehoert der letzte Rest in das
        /// Endtranskript, beim Pausieren wird er verworfen, weil der Worker
        /// den Stream zuruecksetzt.
        /// </summary>
        private void FlushFrames(bool discard)
        {
            lock (_gate)
            {
                FlushBuffer(_micPacker, "mic", discard);
                FlushBuffer(_speakerPacker, "speaker", discard);
            }
        }

        private static void FlushBuffer(Packer packer, string stream, bool discard)
        {
            var rest = packer.Drain();
            if (rest.Length == 0) return;
            if (!discard)
            {
                Logger.Event("audio", new
                {
                    stream,
                    pcm16_base64 = Convert.ToBase64String(rest)
                });
            }
        }

        /// <summary>
        /// Sammelt beliebig kleine Aufnahmepakete und gibt sie in Bloecken von
        /// <see cref="FrameBytes"/> weiter.
        /// </summary>
        private sealed class Packer
        {
            private byte[] _buffer = new byte[FrameBytes * 4];
            private int _count;

            public void Add(byte[] data, int offset, int count)
            {
                if (_count + count > _buffer.Length)
                {
                    Array.Resize(ref _buffer, Math.Max(_buffer.Length * 2, _count + count));
                }
                Buffer.BlockCopy(data, offset, _buffer, _count, count);
                _count += count;
            }

            public bool TryTake(out byte[] frame)
            {
                if (_count < FrameBytes)
                {
                    frame = Array.Empty<byte>();
                    return false;
                }
                frame = new byte[FrameBytes];
                Buffer.BlockCopy(_buffer, 0, frame, 0, FrameBytes);
                Buffer.BlockCopy(_buffer, FrameBytes, _buffer, 0, _count - FrameBytes);
                _count -= FrameBytes;
                return true;
            }

            public byte[] Drain()
            {
                var rest = new byte[_count];
                Buffer.BlockCopy(_buffer, 0, rest, 0, _count);
                _count = 0;
                return rest;
            }
        }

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
                    // Der Worker verwirft beim Pausieren seinen Puffer; ein
                    // halber Block davor wuerde sonst doppelt im Text landen.
                    FlushFrames(discard: true);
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
