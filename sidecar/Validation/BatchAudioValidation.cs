using System.Buffers.Binary;
using System.Diagnostics;
using MeetingNotes.Sidecar;
using NAudio.Wave;

internal static class BatchAudioValidation
{
    public static async Task RunAsync(Action<bool, string> check)
    {
        var directory = Directory.CreateTempSubdirectory();
        try
        {
            const string stamp = "20261203 104805";
            const string otherStamp = "20261203 104806";
            const string micFileName = $"{stamp} mic Sprint-Review.wav";
            const string speakerFileName = $"{stamp} speaker Sprint-Review.wav";
            const string otherMicFileName = $"{otherStamp} mic Other-Meeting.wav";
            const string otherSpeakerFileName = $"{otherStamp} speaker Other-Meeting.wav";
            const long triggerMs = 1795796700000;
            // T-534: The file name carries the timestamp, the audio source and the meeting title.
            check(BatchAudioRecorder.ParseRecordingFileName(micFileName) == micFileName, "A timestamped recording file name is accepted");
            check(BatchAudioRecorder.ParseRecordingFileName(null) is null && BatchAudioRecorder.ParseRecordingFileName("  ") is null, "A missing recording file name means the source is not recorded");
            foreach (var invalid in new[] { "..\\" + micFileName, micFileName.Replace(".wav", ".mp3"), micFileName[..^1] + ":", "mic?.wav", new string('a', 121) + ".wav" })
                Reject<ArgumentException>(() => BatchAudioRecorder.ParseRecordingFileName(invalid), "An unsafe or malformed recording file name is rejected");
            var nowTicks = 10 * Stopwatch.Frequency + 5 * Stopwatch.Frequency / 1000;
            var epoch = BatchAudioRecorder.CaptureEpoch(triggerMs, triggerMs + 5, nowTicks);
            check(epoch == 10 * Stopwatch.Frequency, "The UI trigger maps to the common QPC epoch before capture initialization");
            check(BatchAudioRecorder.CaptureEpoch(triggerMs + 1, triggerMs, nowTicks) == nowTicks, "Small future wall-clock skew is clamped");
            Reject<ArgumentException>(() => BatchAudioRecorder.CaptureEpoch(triggerMs - 300001, triggerMs, nowTicks), "Stale trigger cannot cause unbounded padding");
            Reject<ArgumentException>(() => BatchAudioRecorder.CaptureEpoch(triggerMs + 1001, triggerMs, nowTicks), "Invalid future trigger is rejected");
            long Arrived(int ms) => epoch + ms * Stopwatch.Frequency / 1000;
            long Qpc(int ms) => (10000L + ms) * TimeSpan.TicksPerMillisecond;
            var failures = new List<Exception>();
            void Failed(Exception ex) { lock (failures) failures.Add(ex); }
            var mic = new BatchAudioRecorder.WaveTrack(directory.FullName, micFileName, "mic", Failed);
            var speaker = new BatchAudioRecorder.WaveTrack(directory.FullName, speakerFileName, "speaker", Failed);
            var silent = new BatchAudioRecorder.WaveTrack(directory.FullName, otherSpeakerFileName, "speaker", Failed);
            var partial = new BatchAudioRecorder.WaveTrack(directory.FullName, otherMicFileName, "mic", Failed);
            var micPath = micFileName;
            var speakerPath = speakerFileName;
            BatchAudioRecorder.WaveTrack[] pair = [mic, speaker];
            check(!File.Exists(Full(micPath)) && !File.Exists(Full(speakerPath)) && File.Exists(Full(micPath + ".partial")),
                "Opening tracks exposes only .partial paths");
            Reject<IOException>(() => BatchAudioRecorder.WaveTrack.PublishAll(pair), "Open tracks cannot be published");
            Reject<IOException>(() => new BatchAudioRecorder.WaveTrack(directory.FullName, micFileName, "mic", Failed),
                "A duplicate partial path cannot overwrite the open recording");

            // The device clock anchors both tracks, the audio itself continues without a gap.
            // One packet crosses the epoch.
            mic.Enqueue(Pcm(32, 111), epoch, Arrived(20), Qpc(-1));
            mic.Enqueue(Pcm(16, 222), epoch, Arrived(55), Qpc(8));
            mic.Enqueue(Pcm(32, 333), epoch, Arrived(60), Qpc(8));
            speaker.Enqueue(Pcm(16, 444), epoch, Arrived(50), Qpc(8));
            speaker.Enqueue(Pcm(16, 555), epoch, Arrived(101), qpc100Ns: null);
            partial.Enqueue(Pcm(16, 666), epoch, Arrived(15), Qpc(0));
            Reject<IOException>(() => partial.Enqueue([1], epoch, Arrived(16), Qpc(0)), "Malformed partial sample is rejected");

            // T-536: The device clock advances a fraction of a sample less per packet than the
            // audio holds. Placing every packet by that clock opened holes and splices in the
            // recording, which was audible as crackling in the speaker file.
            var driftName = $"{otherStamp} speaker Clock-Drift.wav";
            var drift = new BatchAudioRecorder.WaveTrack(directory.FullName, driftName, "speaker", Failed);
            var deviceClock = Qpc(0);
            for (var i = 0; i < 40; i++)
            {
                drift.Enqueue(Pcm(160, (short)(i + 1)), epoch, Arrived(20 + i * 10), deviceClock);
                deviceClock += 99957; // Ten milliseconds of device time hold 159.93 samples.
            }
            drift.Complete(6400);
            await drift.Finished;
            var driftSamples = Read(driftName + ".partial");
            var seamless = driftSamples.Length >= 6400;
            for (var i = 0; i < 6400 && seamless; i++)
            {
                if (driftSamples[i] == 0) seamless = false; // No hole inside the signal.
                if (driftSamples[i] != (short)(i / 160 + 1)) seamless = false; // No spliced packet.
            }
            check(seamless, "A device clock that drifts against the sample count leaves the recording seamless");

            const int length = 2000;
            mic.Complete(length);
            speaker.Complete(length);
            silent.Complete(length);
            partial.Complete(null); // Failure cleanup closes what is available without inventing a successful tail.
            await Task.WhenAll(mic.Finished, speaker.Finished, silent.Finished, partial.Finished);
            check(failures.Count == 0, "Synthetic WAV writers finalized without errors");
            File.WriteAllText(Full(speakerPath), "existing");
            Reject<IOException>(() => BatchAudioRecorder.WaveTrack.PublishAll(pair), "A final WAV collision prevents publication");
            check(File.ReadAllText(Full(speakerPath)) == "existing" && File.Exists(Full(micPath + ".partial")) &&
                  File.Exists(Full(speakerPath + ".partial")) && !File.Exists(Full(micPath)),
                "The collision preserves the existing file and both partial WAVs");
            File.Delete(Full(speakerPath));
            BatchAudioRecorder.WaveTrack.PublishAll(pair);
            check(Directory.EnumerateFiles(directory.FullName, stamp + "*").Select(Path.GetFileName)
                    .Order(StringComparer.Ordinal).SequenceEqual([micPath, speakerPath]) &&
                  !Directory.EnumerateDirectories(directory.FullName).Any() &&
                  !Directory.EnumerateFiles(directory.FullName, "recording.json*").Any(),
                "Clean completion publishes exactly two flat timestamped WAVs without a manifest");
            var micSamples = Read(micPath);
            var speakerSamples = Read(speakerPath);
            var silentSamples = Read(otherSpeakerFileName + ".partial");
            check(micSamples.Length == length && speakerSamples.Length == length && silentSamples.Length == length,
                "All selected tracks end on the same sample, including packetless loopback");
            check(Range(micSamples, 0, 16, 111) && Range(micSamples, 16, 32, 222) &&
                  Range(micSamples, 32, 64, 333) && Range(micSamples, 64, length, 0),
                "WAV trims pre-start samples and continues the audio without interior gaps");
            check(Range(speakerSamples, 0, 128, 0) && Range(speakerSamples, 128, 144, 444) &&
                  Range(speakerSamples, 144, 160, 555) && Range(speakerSamples, 160, length, 0) &&
                  Range(silentSamples, 0, length, 0),
                "The two tracks share a timestamp, a missing device clock continues the audio, and silence contains only zero samples");
            var partialSamples = Read(otherMicFileName + ".partial");
            Reject<IOException>(() => BatchAudioRecorder.WaveTrack.PublishAll([silent, partial]), "An unclean stop cannot be published");
            check(partialSamples.SequenceEqual(Enumerable.Repeat((short)666, 16)) &&
                  !File.Exists(Full(otherMicFileName)) && !File.Exists(Full(otherSpeakerFileName)),
                "Failure cleanup keeps readable partial audio without publishing final paths");

            const string failedFileName = $"{otherStamp} mic Failed-Recording.wav";
            var failed = new BatchAudioRecorder.WaveTrack(directory.FullName, failedFileName, "mic", Failed);
            failed.Complete(long.MaxValue); // Trigger the size guard before any padding is written.
            try { await failed.Finished; }
            catch (IOException) { }
            check(failed.Finished.IsFaulted && failures.Count == 1 && failures[0].Message.Contains("WAV size limit", StringComparison.Ordinal),
                "A writer failure is reported to the lifecycle owner");
            Reject<IOException>(() => BatchAudioRecorder.WaveTrack.PublishAll([failed]), "A failed writer cannot publish after a stop request");
            check(File.Exists(Full(failedFileName + ".partial")) && !File.Exists(Full(failedFileName)),
                "A writer failure preserves its partial path only");

            string Full(string name) => Path.Combine(directory.FullName, name);

            short[] Read(string name)
            {
                using var reader = new WaveFileReader(Full(name));
                var f = reader.WaveFormat;
                check(f.Encoding == WaveFormatEncoding.Pcm && f.SampleRate == 16000 && f.BitsPerSample == 16 && f.Channels == 1,
                    $"{name} is PCM16 16 kHz mono");
                var bytes = new byte[reader.Length];
                reader.ReadExactly(bytes);
                return Enumerable.Range(0, bytes.Length / 2).Select(i => BinaryPrimitives.ReadInt16LittleEndian(bytes.AsSpan(i * 2))).ToArray();
            }

            void Reject<T>(Action action, string description) where T : Exception
            {
                try { action(); }
                catch (T) { check(true, description); return; }
                check(false, description);
            }
        }
        finally { directory.Delete(recursive: true); }
    }

    private static byte[] Pcm(int samples, short value)
    {
        var bytes = new byte[samples * 2];
        for (var i = 0; i < samples; i++) BinaryPrimitives.WriteInt16LittleEndian(bytes.AsSpan(i * 2), value);
        return bytes;
    }

    private static bool Range(short[] samples, int start, int end, short value) =>
        samples.Length >= end && samples.AsSpan(start, end - start).IndexOfAnyExcept(value) < 0;
}
