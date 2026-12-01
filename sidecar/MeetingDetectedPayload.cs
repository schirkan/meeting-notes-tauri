using System.Text.Json.Serialization;

namespace MeetingNotes.Sidecar;

/// <summary>
/// Payload of the meeting_detected event (T-530). The title is optional: a
/// sidecar without a usable window title omits the field instead of sending an
/// empty value, so the protocol version stays unchanged.
/// </summary>
internal sealed record MeetingDetectedPayload(
    [property: JsonPropertyName("process_name")] string ProcessName,
    [property: JsonPropertyName("process_id")] uint ProcessId,
    [property: JsonPropertyName("signal")] string Signal,
    [property: JsonPropertyName("title"), JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)] string? Title = null);
