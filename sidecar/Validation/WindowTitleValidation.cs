using System;
using System.Diagnostics;
using System.Linq;
using System.Text.Json;
using MeetingNotes.Sidecar;

internal static class WindowTitleValidation
{
    public static void Run(Action<bool, string> check)
    {
        // The app suffix belongs to the application, not to the meeting name.
        check(WindowTitleResolver.Sanitize("Sprint Review - Microsoft Teams") == "Sprint Review",
            "Microsoft Teams suffix is removed with its separator");
        check(WindowTitleResolver.Sanitize("Weekly Sync | Zoom Meeting") == "Weekly Sync",
            "Zoom Meeting suffix is removed with its separator");
        check(WindowTitleResolver.Sanitize("Project Alpha - Zoom") == "Project Alpha",
            "Zoom suffix is removed with its separator");
        check(WindowTitleResolver.Sanitize("Design Sync - Slack") == "Design Sync",
            "Slack suffix is removed with its separator");
        check(WindowTitleResolver.Sanitize("Retro - Discord") == "Retro",
            "Discord suffix is removed with its separator");
        check(WindowTitleResolver.Sanitize("Standup - WhatsApp") == "Standup",
            "WhatsApp suffix is removed with its separator");
        check(WindowTitleResolver.Sanitize("Kickoff - Skype") == "Kickoff",
            "Skype suffix is removed with its separator");
        check(WindowTitleResolver.Sanitize("Planning - Webex") == "Planning",
            "Webex suffix is removed with its separator");
        check(WindowTitleResolver.Sanitize("Daily - Google Meet") == "Daily",
            "Google Meet suffix is removed with its separator");
        check(WindowTitleResolver.Sanitize("Retro Teams") == "Retro",
            "Teams suffix is removed without a separator");

        // The join prompt in front of the meeting name is not part of the title.
        check(WindowTitleResolver.Sanitize("Besprechung beitreten | Sprint Review") == "Sprint Review",
            "The German join prefix is removed with its separator");
        check(WindowTitleResolver.Sanitize("Besprechung beitreten|Sprint Review") == "Sprint Review",
            "The join prefix is removed without a separator");
        check(WindowTitleResolver.Sanitize("Join meeting | Sprint Review") == "Sprint Review",
            "The English join prefix is removed with its separator");
        check(WindowTitleResolver.Sanitize("Besprechung beitreten | Sprint Review - Microsoft Teams") == "Sprint Review",
            "The join prefix is removed before the app suffix");
        check(WindowTitleResolver.Sanitize("Besprechung beitreten") is null,
            "A join prompt without a meeting name stays missing");
        check(WindowTitleResolver.Sanitize("Besprechung beitreten | ") is null,
            "A join prompt with an empty meeting name stays missing");

        // A generic window name is no meeting title.
        foreach (var generic in new[]
        {
            "Microsoft Teams", "Teams", "Zoom Meeting", "Meeting", "Chat",
            "Google Meet", "Microsoft Outlook", "Slack", "Discord", "WhatsApp", "Meeting Chat"
        })
            check(WindowTitleResolver.Sanitize(generic) is null, $"Generic window name '{generic}' is not a meeting title");

        // Control characters and repeated whitespace never reach the title.
        check(WindowTitleResolver.Sanitize("Sprint\u0007 Review\u001b") == "Sprint Review",
            "Control characters are removed from the title");
        check(WindowTitleResolver.Sanitize("Sprint\u0085Review") == "SprintReview",
            "C1 control characters are removed from the title");
        check(WindowTitleResolver.Sanitize("Sprint\u00A0Review") == "Sprint Review",
            "The protected space becomes a plain space");
        check(WindowTitleResolver.Sanitize("Sprint   Review") == "Sprint Review",
            "Repeated whitespace is collapsed into a single space");
        check(WindowTitleResolver.Sanitize("  - Sprint Review -  ") == "Sprint Review",
            "Leading and trailing separators and whitespace are removed");
        check(WindowTitleResolver.Sanitize("Sprint Review | Weekly") == "Sprint Review | Weekly",
            "Separators inside the title are kept");

        // An empty or meaningless title stays missing.
        check(WindowTitleResolver.Sanitize(null) is null, "A missing title stays missing");
        check(WindowTitleResolver.Sanitize("") is null, "An empty title stays missing");
        check(WindowTitleResolver.Sanitize("   ") is null, "A title of whitespace only stays missing");
        check(WindowTitleResolver.Sanitize("---") is null, "A title of separators only stays missing");

        // A long title is cut at a word boundary.
        var longTitle = string.Join(" ", Enumerable.Repeat("Segment", 40));
        var limited = WindowTitleResolver.Sanitize(longTitle);
        check(limited is not null && limited.Length <= 120, "A long title is shortened to 120 characters");
        check(limited is not null && limited.EndsWith("..."), "A shortened title ends with an ellipsis");
        check(limited is not null && limited[..^3].Split(' ').All(word => word == "Segment"),
            "A shortened title is cut at a word boundary");

        // The validation process is a console app without a visible top-level
        // window: the call must not throw and must not invent a title.
        string? resolved = null;
        Exception? failure = null;
        try
        {
            using var own = Process.GetCurrentProcess();
            resolved = WindowTitleResolver.ResolveForProcess((uint)own.Id, own.ProcessName);
        }
        catch (Exception ex)
        {
            failure = ex;
        }
        check(failure is null, "Resolving the window title of the own process does not throw");
        check(resolved is null || (resolved.Length > 0 && resolved.Length <= 120 && !resolved.Any(char.IsControl)),
            "The own-process window title is null or a sanitized title");

        // The title is an optional field of the detection event: it is sent
        // when a window title was found and omitted otherwise.
        var withTitle = JsonSerializer.Serialize(new MeetingDetectedPayload("teams", 4711, "mic", "Sprint Review"));
        check(withTitle.Contains("\"title\":\"Sprint Review\"", StringComparison.Ordinal),
            "The detection payload carries the resolved title");
        var withoutTitle = JsonSerializer.Serialize(new MeetingDetectedPayload("teams", 4711, "mic"));
        check(!withoutTitle.Contains("title", StringComparison.Ordinal),
            "The detection payload omits the title when no title was found");
        check(withoutTitle.Contains("\"process_name\":\"teams\"", StringComparison.Ordinal) &&
            withoutTitle.Contains("\"process_id\":4711", StringComparison.Ordinal) &&
            withoutTitle.Contains("\"signal\":\"mic\"", StringComparison.Ordinal),
            "The detection payload keeps its protocol fields");
    }
}
