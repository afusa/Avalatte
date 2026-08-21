using System.Diagnostics;

namespace Avalatte.Agent;

/// <summary>Downloads the new build from a matching GitHub release asset
/// (see UpdateChecker.DownloadUrl) and swaps it in for the running exe.
/// Windows won't let a running process's own exe file be overwritten in
/// place, but it will let it be renamed aside (a running exe is only held
/// with a share-delete lock, not an exclusive one) — so applying an update is
/// rename-current-aside, move-new-into-place, relaunch. That dance can't
/// safely happen from inside this same process (it's still running out of
/// the file being renamed), so ApplyAndRestart hands it off to a short-lived
/// detached helper script instead, then this process just exits.</summary>
public sealed class SelfUpdater
{
    private const string ExeFileName = "Avalatte.exe";

    public bool Downloading { get; private set; }
    public bool ReadyToApply { get; private set; }
    public string? Error { get; private set; }

    private string? _downloadedPath;

    /// <summary>Fire-and-forget from the caller's point of view — progress is
    /// read back via Downloading/ReadyToApply/Error, polled the same way the
    /// rest of the dashboard's status already works.</summary>
    public async Task DownloadAsync(string url)
    {
        Downloading = true;
        Error = null;
        ReadyToApply = false;
        try
        {
            var dest = Path.Combine(AppContext.BaseDirectory, "Avalatte.update.exe");

            using var http = new HttpClient { Timeout = TimeSpan.FromMinutes(5) };
            http.DefaultRequestHeaders.UserAgent.ParseAdd("Avalatte-Agent");
            using var resp = await http.GetAsync(url, HttpCompletionOption.ResponseHeadersRead);
            resp.EnsureSuccessStatusCode();

            await using (var fs = File.Create(dest))
            await using (var stream = await resp.Content.ReadAsStreamAsync())
            {
                await stream.CopyToAsync(fs);
            }

            if (new FileInfo(dest).Length == 0)
                throw new IOException("downloaded file is empty");

            _downloadedPath = dest;
            ReadyToApply = true;
        }
        catch (Exception ex)
        {
            Error = ex.Message;
        }
        finally
        {
            Downloading = false;
        }
    }

    /// <summary>Writes and launches a detached helper script that waits for
    /// this process's PID to disappear from `tasklist`, then renames the
    /// current exe aside, moves the downloaded one into its place, relaunches
    /// it, and deletes the old exe plus itself. Call this and then shut this
    /// process down — there's nothing useful to await here, the script
    /// finishes its work well after this process is gone.</summary>
    public void ApplyAndRestart()
    {
        if (_downloadedPath is null) throw new InvalidOperationException("nothing downloaded yet");

        var exePath = Path.Combine(AppContext.BaseDirectory, ExeFileName);
        var oldPath = Path.Combine(AppContext.BaseDirectory, "Avalatte.old.exe");
        var scriptPath = Path.Combine(Path.GetTempPath(), $"avalatte-update-{Guid.NewGuid():N}.cmd");
        var pid = Environment.ProcessId;

        // `timeout /t 1` busy-waits for this process's own PID to leave
        // `tasklist` rather than assuming any fixed delay is long enough for
        // Windows to release the exe's share-delete lock. Deleting the
        // running script as its own last line is a well-known cmd.exe
        // pattern — safe specifically because nothing after it needs reading.
        var script = $"""
            @echo off
            :wait
            tasklist /fi "PID eq {pid}" | find "{pid}" >nul
            if not errorlevel 1 (
              timeout /t 1 /nobreak >nul
              goto wait
            )
            if exist "{oldPath}" del /f /q "{oldPath}"
            move /y "{exePath}" "{oldPath}" >nul
            move /y "{_downloadedPath}" "{exePath}" >nul
            start "" "{exePath}"
            del /f /q "{oldPath}"
            del /f /q "%~f0"
            """;
        File.WriteAllText(scriptPath, script);

        Process.Start(new ProcessStartInfo
        {
            FileName = "cmd.exe",
            Arguments = $"/c \"{scriptPath}\"",
            UseShellExecute = false,
            CreateNoWindow = true,
        });
    }
}
