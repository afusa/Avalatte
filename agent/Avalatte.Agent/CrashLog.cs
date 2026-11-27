namespace Avalatte.Agent;

/// <summary>Append-only log of crashes and startup failures, next to the exe.
/// The agent has no console (OutputType=WinExe), and the message box it shows
/// on a crash only has room for the message — this keeps the full exception
/// and stack trace so a crash can actually be diagnosed afterwards.</summary>
internal static class CrashLog
{
    // Trimmed back to empty past this, so a crash loop can't fill the disk.
    private const long MaxBytes = 1024 * 1024;

    private static readonly object Gate = new();

    public static string LogPath => Path.Combine(AppContext.BaseDirectory, "avalatte-crash.log");

    public static void Write(string context, object? error)
    {
        try
        {
            lock (Gate)
            {
                var info = new FileInfo(LogPath);
                if (info.Exists && info.Length > MaxBytes) info.Delete();
                File.AppendAllText(LogPath, $"[{DateTimeOffset.Now:O}] {context} (v{UpdateChecker.CurrentVersionString})\n{error}\n\n");
            }
        }
        catch
        {
            // Logging must never be the thing that fails — e.g. a read-only
            // install folder just means no log.
        }
    }
}
