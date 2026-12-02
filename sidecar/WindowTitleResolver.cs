using System;
using System.Collections.Generic;
using System.ComponentModel;
using System.Diagnostics;
using System.Runtime.InteropServices;
using System.Text;

namespace MeetingNotes.Sidecar;

/// <summary>
/// Resolves the window title of a detected meeting process (T-530).
/// Only the title bar of visible top-level windows is read, never the window
/// content. The window of the detected process id has priority; windows of
/// sibling processes with the same program name are the fallback, because
/// Teams spreads its windows over several processes.
/// </summary>
internal static class WindowTitleResolver
{
    /// <summary>Maximum length of a meeting title; longer titles are cut at a word boundary.</summary>
    private const int MaxTitleLength = 120;

    /// <summary>Marker that replaces the cut-off tail of a long title.</summary>
    private const string Ellipsis = "...";

    // App suffixes of a window title, longest first: "Microsoft Teams" must win over "Teams".
    private static readonly string[] AppSuffixes =
    {
        "Microsoft Teams", "Zoom Meeting", "Google Meet", "WhatsApp",
        "Discord", "Slack", "Skype", "Teams", "Webex", "Zoom"
    };

    // Prefixes that a meeting app puts in front of the meeting name while the
    // meeting is being joined. They disappear once the meeting window shows the
    // final title, but the first window still carries them (T-533).
    private static readonly string[] AppPrefixes =
    {
        "Besprechung beitreten", "Join meeting"
    };

    // Generic window names carry no meeting name and are dropped.
    private static readonly HashSet<string> GenericTitles = new(StringComparer.OrdinalIgnoreCase)
    {
        "Microsoft Teams", "Teams", "Zoom Meeting", "Meeting", "Chat",
        "Google Meet", "Microsoft Outlook", "Slack", "Discord", "WhatsApp", "Meeting Chat"
    };

    // Separators that may surround the meeting name inside the window title.
    private static readonly char[] Separators = { '-', '|', ':', '.', ',', ';' };

    private delegate bool EnumWindowsProc(IntPtr window, IntPtr parameter);

    [DllImport("user32.dll", SetLastError = true)]
    [return: MarshalAs(UnmanagedType.Bool)]
    private static extern bool EnumWindows(EnumWindowsProc callback, IntPtr parameter);

    [DllImport("user32.dll", SetLastError = true)]
    private static extern uint GetWindowThreadProcessId(IntPtr window, out uint processId);

    [DllImport("user32.dll", EntryPoint = "GetWindowTextLengthW", ExactSpelling = true, SetLastError = true)]
    private static extern int GetWindowTextLength(IntPtr window);

    [DllImport("user32.dll", EntryPoint = "GetWindowTextW", ExactSpelling = true, SetLastError = true, CharSet = CharSet.Unicode)]
    private static extern int GetWindowText(IntPtr window, [Out] char[] buffer, int maxCount);

    [DllImport("user32.dll", SetLastError = true)]
    [return: MarshalAs(UnmanagedType.Bool)]
    private static extern bool IsWindowVisible(IntPtr window);

    /// <summary>
    /// Returns the cleaned window title of the given process, or null when no
    /// window of that process carries a usable title.
    /// </summary>
    internal static string? ResolveForProcess(uint processId, string processName)
    {
        var own = new List<string>();
        var siblings = new List<string>();
        try
        {
            EnumWindowsProc callback = (window, _) =>
            {
                if (!IsWindowVisible(window)) return true;
                var title = ReadTitle(window);
                if (title.Length == 0) return true;
                GetWindowThreadProcessId(window, out var owner);
                if (owner == processId) own.Add(title);
                else if (MatchesProgramName(owner, processName)) siblings.Add(title);
                return true;
            };
            EnumWindows(callback, IntPtr.Zero);
        }
        catch (Exception ex)
        {
            // A missing title is not an error: the meeting keeps its fallback name.
            Logger.Error("WINDOW_TITLE_FAILED", $"The window title could not be read: {ex.Message}");
            return null;
        }
        return FirstUsableTitle(own) ?? FirstUsableTitle(siblings);
    }

    /// <summary>
    /// Cleans a raw window title into a meeting title. Returns null when the
    /// title carries no usable name.
    /// </summary>
    internal static string? Sanitize(string? rawTitle)
    {
        if (string.IsNullOrEmpty(rawTitle)) return null;
        var text = RemoveControlCharacters(rawTitle);
        text = StripAppPrefix(text);
        text = StripAppSuffix(text);
        text = CollapseWhitespace(text);
        text = TrimSeparators(text);
        if (text.Length == 0) return null;
        if (GenericTitles.Contains(text)) return null;
        return LimitLength(text);
    }

    private static string? FirstUsableTitle(IEnumerable<string> titles)
    {
        foreach (var title in titles)
        {
            var sanitized = Sanitize(title);
            if (sanitized is not null) return sanitized;
        }
        return null;
    }

    private static string ReadTitle(IntPtr window)
    {
        var length = GetWindowTextLength(window);
        if (length <= 0) return string.Empty;
        var buffer = new char[length + 1];
        var copied = GetWindowText(window, buffer, buffer.Length);
        return copied > 0 ? new string(buffer, 0, copied) : string.Empty;
    }

    private static bool MatchesProgramName(uint owner, string? processName)
    {
        if (owner == 0 || string.IsNullOrWhiteSpace(processName)) return false;
        try
        {
            using var process = Process.GetProcessById((int)owner);
            return string.Equals(process.ProcessName, processName, StringComparison.OrdinalIgnoreCase);
        }
        catch (ArgumentException) { return false; }
        catch (InvalidOperationException) { return false; }
        catch (Win32Exception) { return false; }
    }

    private static string RemoveControlCharacters(string value)
    {
        var builder = new StringBuilder(value.Length);
        foreach (var character in value)
        {
            // char.IsControl covers C0 and C1; the protected space survives and becomes a plain space later.
            if (!char.IsControl(character)) builder.Append(character);
        }
        return builder.ToString();
    }

    private static string StripAppPrefix(string value)
    {
        foreach (var prefix in AppPrefixes)
        {
            if (!value.StartsWith(prefix, StringComparison.OrdinalIgnoreCase)) continue;
            // The separator behind the prefix belongs to the prefix and is
            // trimmed with the other separators.
            return value[prefix.Length..];
        }
        return value;
    }

    private static string StripAppSuffix(string value)
    {
        foreach (var suffix in AppSuffixes)
        {
            if (!value.EndsWith(suffix, StringComparison.OrdinalIgnoreCase)) continue;
            var head = value[..^suffix.Length];
            // The separator in front of the app suffix is optional and belongs to the suffix.
            if (head.Length > 0 && IsSeparator(head[^1])) head = head[..^1];
            return head;
        }
        return value;
    }

    private static string CollapseWhitespace(string value)
    {
        var builder = new StringBuilder(value.Length);
        var pending = false;
        foreach (var character in value)
        {
            if (!char.IsWhiteSpace(character))
            {
                if (pending && builder.Length > 0) builder.Append(' ');
                pending = false;
                builder.Append(character);
                continue;
            }
            pending = true;
        }
        return builder.ToString();
    }

    private static string TrimSeparators(string value)
    {
        var start = 0;
        var end = value.Length;
        while (start < end && IsSeparator(value[start])) start++;
        while (end > start && IsSeparator(value[end - 1])) end--;
        return value[start..end];
    }

    private static bool IsSeparator(char character)
        => char.IsWhiteSpace(character) || Array.IndexOf(Separators, character) >= 0;

    private static string LimitLength(string value)
    {
        if (value.Length <= MaxTitleLength) return value;
        var head = value[..(MaxTitleLength - Ellipsis.Length)];
        var boundary = head.LastIndexOf(' ');
        if (boundary > 0) head = head[..boundary];
        head = TrimSeparators(head);
        if (head.Length == 0) head = value[..(MaxTitleLength - Ellipsis.Length)];
        return head + Ellipsis;
    }
}
