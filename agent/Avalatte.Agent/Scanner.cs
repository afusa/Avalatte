using System.Drawing;
using System.Drawing.Imaging;

namespace Avalatte.Agent;

public sealed class ScannerStatus
{
    public bool Running { get; set; }
    public string CurrentZone { get; set; } = "";
    public DateTimeOffset? CurrentZoneSeenAt { get; set; } // last time the map title OCR'd to a zone
    public string LastReading { get; set; } = "";
    public DateTimeOffset? LastReadingAt { get; set; }
    public int FramesScanned { get; set; }
    public List<string> Errors { get; } = new();

    // Most recent capture first, capped at 5 — see CaptureLogEntry.
    public List<CaptureLogEntry> RecentCaptures { get; } = new();
}

/// <summary>Capture -> OCR -> parse -> push. Direct port of avalatte/worker.py's
/// Scanner, minus everything that only existed to feed the old desktop app's
/// own graph view (MapGraph, PresenceStore, read_only mode) — this agent has
/// no local graph anymore, so it just pushes what it reads straight to the
/// one configured server.
///
/// Capture only ever happens on a deliberate hotkey press or "Capture Now"
/// click — never on a fixed timer. See HotkeyListener's comment for why.</summary>
public sealed class Scanner
{
    // How often to re-push presence even if the zone hasn't changed, so a
    // guildmate's "last seen" doesn't go stale just because they're sitting
    // in one map without pressing the capture hotkey again.
    private const double PresenceHeartbeatSeconds = 60.0;

    public AgentConfig Config { get; }
    public ZoneRegistry Registry { get; }
    public ISyncClient Sync { get; }
    public ScannerStatus Status { get; } = new();

    // Serializes every capture regardless of who triggered it (the hotkey
    // thread or a UI button) — GDI screen capture isn't meant to be driven
    // concurrently from multiple threads.
    private readonly SemaphoreSlim _captureLock = new(1, 1);
    private readonly Ocr _ocr;
    private HotkeyListener? _hotkey;
    private CancellationTokenSource? _cts;
    private DateTimeOffset _lastPresencePush = DateTimeOffset.MinValue;

    public Scanner(AgentConfig config, ZoneRegistry registry, ISyncClient sync, Ocr? ocr = null)
    {
        Config = config;
        Registry = registry;
        Sync = sync;
        _ocr = ocr ?? new Ocr();
        Capture.EnsureDpiAware();
    }

    public void Start()
    {
        Status.Running = true;
        _cts = new CancellationTokenSource();
        _ = Task.Run(() => HeartbeatLoopAsync(_cts.Token));
        StartHotkey();
    }

    public void Stop()
    {
        _cts?.Cancel();
        StopHotkey();
        Status.Running = false;
    }

    /// <summary>One capture-and-record cycle, triggered explicitly (hotkey or
    /// a UI button). Safe to call concurrently — captures still serialize.</summary>
    public async Task CaptureNowAsync()
    {
        await _captureLock.WaitAsync();
        try
        {
            await ScanOnceAsync();
        }
        catch (Exception ex)
        {
            NoteError($"{ex.GetType().Name}: {ex.Message}");
        }
        finally
        {
            _captureLock.Release();
        }
    }

    private void StartHotkey()
    {
        if (_hotkey is not null || string.IsNullOrEmpty(Config.CaptureHotkey)) return;
        try
        {
            _hotkey = new HotkeyListener(Config.CaptureHotkey, () => _ = CaptureNowAsync(), NoteError);
            _hotkey.Start();
        }
        catch (ArgumentException ex)
        {
            NoteError($"Bad captureHotkey '{Config.CaptureHotkey}': {ex.Message}");
        }
    }

    private void StopHotkey()
    {
        _hotkey?.Stop();
        _hotkey = null;
    }

    private async Task HeartbeatLoopAsync(CancellationToken ct)
    {
        try
        {
            while (!ct.IsCancellationRequested)
            {
                await MaybeHeartbeatPresenceAsync();
                await Task.Delay(TimeSpan.FromSeconds(1), ct);
            }
        }
        catch (OperationCanceledException)
        {
            // expected on Stop()
        }
    }

    internal async Task MaybeHeartbeatPresenceAsync()
    {
        if (string.IsNullOrEmpty(Status.CurrentZone)) return;
        var now = DateTimeOffset.UtcNow;
        if ((now - _lastPresencePush).TotalSeconds < PresenceHeartbeatSeconds) return;
        await Sync.PushPresenceAsync(Status.CurrentZone);
        _lastPresencePush = now;
    }

    private async Task ScanOnceAsync()
    {
        Frame frame;
        if (!string.IsNullOrEmpty(Config.WindowTitle))
        {
            var found = Capture.GrabWindow(Config.WindowTitle);
            if (found is null)
            {
                NoteError($"Game window ('{Config.WindowTitle}') not found - waiting");
                LogCapture("skipped", "game window not found");
                return;
            }
            frame = found;
        }
        else
        {
            frame = Capture.GrabMonitor(Config.Monitor);
        }
        using var frameHandle = frame;
        Status.FramesScanned++;

        // 1. Current zone from the map-title region (only trust confident matches).
        using (var titleCrop = Capture.CropRectFraction(frame, Config.MapTitleRect))
        {
            foreach (var line in await _ocr.LinesAsync(titleCrop))
            {
                // A wide-enough title box can also catch a trailing clock
                // ("IV Hurites-Ouaylos   17:51") next to the zone name —
                // Registry.Match already strips a leading tier numeral, but
                // needs the same treatment ParseTooltip gives destination
                // candidates for trailing decoration like this.
                var zone = Registry.Match(line, Config.ZoneMatchCutoff)
                    ?? Registry.Match(Parsing.StripTime(line), Config.ZoneMatchCutoff);
                if (zone is null) continue;
                if (zone.Name != Status.CurrentZone)
                    await Sync.PushPresenceAsync(zone.Name);
                Status.CurrentZone = zone.Name;
                Status.CurrentZoneSeenAt = DateTimeOffset.UtcNow;
                break;
            }
        }

        // Only look for portal tooltips while the world map is actually open
        // — i.e. the title region recently read as a zone name. Tooltips
        // seen anywhere else (buffs, items, mobs also show names + durations)
        // are what created phantom connections.
        var seen = Status.CurrentZoneSeenAt;
        if (seen is null || (DateTimeOffset.UtcNow - seen.Value).TotalSeconds > 8)
        {
            LogCapture("skipped", "zone name not visible — open the world map");
            return;
        }

        // 2. Portal tooltip near the cursor.
        using var crop = Capture.CropAroundCursor(frame, Config.TooltipCropW, Config.TooltipCropH);
        if (crop is null)
        {
            LogCapture("skipped", "cursor not over a portal");
            return;
        }
        var lines = await _ocr.LinesAsync(crop);
        if (lines.Count == 0)
        {
            LogCapture("skipped", "no text near cursor");
            return;
        }

        var reading = Parsing.ParseTooltip(lines, Registry, Config.ZoneMatchCutoff);

        if (Config.Debug) SaveDebug(crop, lines, reading);

        if (reading is null)
        {
            LogCapture("skipped", "no portal timer read");
            return;
        }

        if (string.IsNullOrEmpty(Status.CurrentZone))
        {
            NoteError("Tooltip read but current zone unknown - open the map so the title is visible");
            LogCapture("skipped", "current zone unknown");
            return;
        }
        if (reading.Destination.Name == Status.CurrentZone)
        {
            LogCapture("skipped", "read own zone name");
            return; // OCR'd our own zone name, not a destination
        }

        var expiresAt = DateTimeOffset.UtcNow + reading.TimeLeft;
        await Sync.PushConnectionAsync(Status.CurrentZone, reading.Destination.Name, expiresAt);

        Status.LastReading = $"{Status.CurrentZone} <-> {reading.Destination.Name} ({reading.TimeLeft})";
        Status.LastReadingAt = DateTimeOffset.UtcNow;
        LogCapture(
            Sync.LastPushSucceeded ? "sent" : "failed",
            $"{Status.CurrentZone} → {reading.Destination.Name} ({reading.TimeLeft})");
    }

    /// <summary>Dump the crop plus every timer the OCR saw, so a reading (or a
    /// failure to produce one) can be traced to the lines it came from.</summary>
    private void SaveDebug(Bitmap crop, List<string> lines, Parsing.TooltipReading? reading)
    {
        Directory.CreateDirectory(AgentConfig.DebugDir);
        var stamp = DateTimeOffset.UtcNow.ToString("yyyyMMdd-HHmmss");
        crop.Save(Path.Combine(AgentConfig.DebugDir, $"tooltip-{stamp}.png"), ImageFormat.Png);

        var report = new List<string> { "OCR lines:" };
        for (var i = 0; i < lines.Count; i++)
        {
            var d = Parsing.ParseDuration(lines[i]);
            report.Add($"  [{i}] \"{lines[i]}\"" + (d is TimeSpan dv ? $"   <- duration {dv}" : ""));
        }
        report.Add("");
        if (reading is null)
        {
            report.Add("chosen destination: NONE (no confident zone match, or no duration found)");
        }
        else
        {
            report.Add($"chosen destination: {reading.Destination.Name}");
            report.Add($"chosen time left:   {reading.TimeLeft}");
        }
        File.WriteAllText(Path.Combine(AgentConfig.DebugDir, $"tooltip-{stamp}.txt"), string.Join("\n", report));
    }

    private void NoteError(string msg)
    {
        if (Status.Errors.Count == 0 || Status.Errors[^1] != msg)
        {
            Status.Errors.Add(msg);
            if (Status.Errors.Count > 20) Status.Errors.RemoveAt(0);
        }
    }

    private const int MaxRecentCaptures = 5;

    private void LogCapture(string state, string label)
    {
        Status.RecentCaptures.Insert(0, new CaptureLogEntry(DateTimeOffset.Now.ToString("HH:mm"), label, state));
        if (Status.RecentCaptures.Count > MaxRecentCaptures)
            Status.RecentCaptures.RemoveAt(Status.RecentCaptures.Count - 1);
    }
}
