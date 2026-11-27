using System.Diagnostics;
using System.Security.Cryptography;
using System.Text.RegularExpressions;

namespace Avalatte.Agent;

/// <summary>Downloads the new build from a matching GitHub release asset
/// (see UpdateChecker.DownloadUrl), verifies it against the release's
/// published SHA-256, and swaps it in for the running exe.
/// Windows won't let a running process's own exe file be overwritten in
/// place, but it will let it be renamed aside (a running exe is only held
/// with a share-delete lock, not an exclusive one) — so applying an update is
/// rename-current-aside, move-new-into-place, relaunch. That dance can't
/// safely happen from inside this same process (it's still running out of
/// the file being renamed), so ApplyAndRestart hands it off to a short-lived
/// detached helper script instead, then this process just exits.
///
/// The previous exe is kept until the new one proves it can start (it writes
/// a marker file once its dashboard is listening — see ConfirmStartup); if
/// that marker doesn't show up in time, the script puts the old exe back and
/// relaunches it, so a broken build can't leave a player with no agent.</summary>
public sealed partial class SelfUpdater
{
    private const string UpdateFileName = "Avalatte.update.exe";
    private const string OldFileName = "Avalatte.old.exe";
    private const string StartedMarkerName = "Avalatte.update-ok";

    // How long the helper script waits for the new build to confirm it
    // started before rolling back.
    private const int StartupConfirmSeconds = 30;

    public bool Downloading { get; private set; }
    public bool ReadyToApply { get; private set; }
    public string? Error { get; private set; }

    private string? _downloadedPath;

    private static string AppDir => AppContext.BaseDirectory;

    // The exe actually running — not a hard-coded "Avalatte.exe", so a
    // renamed copy updates itself rather than dropping a second exe beside it.
    private static string ExePath => Environment.ProcessPath ?? Path.Combine(AppDir, "Avalatte.exe");

    /// <summary>Fire-and-forget from the caller's point of view — progress is
    /// read back via Downloading/ReadyToApply/Error, polled the same way the
    /// rest of the dashboard's status already works.</summary>
    public async Task DownloadAsync(string url, string checksumUrl)
    {
        Downloading = true;
        Error = null;
        ReadyToApply = false;
        var dest = Path.Combine(AppDir, UpdateFileName);
        try
        {
            using var http = new HttpClient { Timeout = TimeSpan.FromMinutes(5) };
            http.DefaultRequestHeaders.UserAgent.ParseAdd("Avalatte-Agent");

            var expected = ParseChecksum(await http.GetStringAsync(checksumUrl))
                ?? throw new InvalidDataException("release checksum file has no SHA-256 in it");

            using (var resp = await http.GetAsync(url, HttpCompletionOption.ResponseHeadersRead))
            {
                resp.EnsureSuccessStatusCode();
                await using var fs = File.Create(dest);
                await using var stream = await resp.Content.ReadAsStreamAsync();
                await stream.CopyToAsync(fs);
            }

            string actual;
            await using (var fs = File.OpenRead(dest))
            {
                actual = Convert.ToHexString(await SHA256.HashDataAsync(fs));
            }
            if (!actual.Equals(expected, StringComparison.OrdinalIgnoreCase))
                throw new InvalidDataException("downloaded build doesn't match the release's SHA-256 — not installing it");

            _downloadedPath = dest;
            ReadyToApply = true;
        }
        catch (Exception ex)
        {
            Error = ex.Message;
            try { File.Delete(dest); } catch { /* best-effort */ }
        }
        finally
        {
            Downloading = false;
        }
    }

    /// <summary>Pulls the hex digest out of a checksum file — either a bare
    /// digest or the usual `sha256sum` / `Get-FileHash` style "digest  name"
    /// line.</summary>
    internal static string? ParseChecksum(string text)
    {
        var m = Sha256Hex().Match(text);
        return m.Success ? m.Value : null;
    }

    [GeneratedRegex(@"\b[0-9a-fA-F]{64}\b")]
    private static partial Regex Sha256Hex();

    /// <summary>Called once this process is up and serving its dashboard. If
    /// it was launched by an update (the previous exe is still parked beside
    /// it), this tells the waiting helper script the new build works, so the
    /// script can delete the old one instead of rolling back.</summary>
    public static void ConfirmStartup()
    {
        try
        {
            if (File.Exists(Path.Combine(AppDir, OldFileName)))
                File.WriteAllText(Path.Combine(AppDir, StartedMarkerName), DateTimeOffset.UtcNow.ToString("O"));
        }
        catch
        {
            // best-effort — worst case the script rolls back a working build
        }
    }

    /// <summary>Writes and launches a detached helper script that waits for
    /// this process's PID to disappear from `tasklist`, then parks the current
    /// exe aside, moves the downloaded one into its place and launches it. It
    /// then waits for that build's ConfirmStartup marker: on success it
    /// deletes the parked exe, otherwise it kills the new build, restores the
    /// old one and relaunches that instead. Call this and then shut this
    /// process down — the script finishes its work well after this process is
    /// gone.</summary>
    public void ApplyAndRestart()
    {
        if (_downloadedPath is null) throw new InvalidOperationException("nothing downloaded yet");

        var exePath = ExePath;
        var exeName = Path.GetFileName(exePath);
        var oldPath = Path.Combine(AppDir, OldFileName);
        var marker = Path.Combine(AppDir, StartedMarkerName);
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
            if exist "{marker}" del /f /q "{marker}"
            move /y "{exePath}" "{oldPath}" >nul
            move /y "{_downloadedPath}" "{exePath}" >nul
            start "" "{exePath}"
            set /a tries=0
            :confirm
            if exist "{marker}" goto ok
            set /a tries+=1
            if %tries% geq {StartupConfirmSeconds} goto rollback
            timeout /t 1 /nobreak >nul
            goto confirm
            :rollback
            taskkill /f /im "{exeName}" >nul 2>&1
            timeout /t 1 /nobreak >nul
            del /f /q "{exePath}"
            move /y "{oldPath}" "{exePath}" >nul
            start "" "{exePath}"
            goto done
            :ok
            del /f /q "{marker}"
            del /f /q "{oldPath}"
            :done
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
