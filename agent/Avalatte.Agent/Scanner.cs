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

    // Written from capture/hotkey threads while /api/status serializes them
    // on a request thread, so both lists are only touched under _listLock
    // and handed out as copies — serializing the live list could otherwise
    // throw "Collection was modified" mid-capture.
    private readonly object _listLock = new();
    private readonly List<string> _errors = new();
    private readonly List<CaptureLogEntry> _recentCaptures = new();

    private const int MaxErrors = 20;
    private const int MaxRecentCaptures = 5;

    public List<string> Errors { get { lock (_listLock) return new(_errors); } }

    // Most recent capture first, capped at 5 — see CaptureLogEntry.
    public List<CaptureLogEntry> RecentCaptures { get { lock (_listLock) return new(_recentCaptures); } }

    /// <summary>Appends an error unless it repeats the most recent one.</summary>
    public void AddError(string msg)
    {
        lock (_listLock)
        {
            if (_errors.Count > 0 && _errors[^1] == msg) return;
            _errors.Add(msg);
            if (_errors.Count > MaxErrors) _errors.RemoveAt(0);
        }
    }

    public void AddCapture(CaptureLogEntry entry)
    {
        lock (_listLock)
        {
            _recentCaptures.Insert(0, entry);
            if (_recentCaptures.Count > MaxRecentCaptures) _recentCaptures.RemoveAt(_recentCaptures.Count - 1);
        }
    }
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

    // The heartbeat re-stamps CurrentZone as "seen just now", so it must stop
    // once that zone reading itself is old: someone who captured once and then
    // walked on through other maps would otherwise show up in their last
    // captured zone, looking fresh, forever — defeating the server's own
    // presence expiry. Past this, guildmates see the last real sighting age
    // and it goes stale/expires normally until the next capture.
    internal static readonly TimeSpan PresenceHeartbeatMaxZoneAge = TimeSpan.FromMinutes(10);

    internal async Task MaybeHeartbeatPresenceAsync()
    {
        if (string.IsNullOrEmpty(Status.CurrentZone)) return;
        var now = DateTimeOffset.UtcNow;
        if (Status.CurrentZoneSeenAt is not DateTimeOffset seenAt || now - seenAt > PresenceHeartbeatMaxZoneAge) return;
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
            var titleOcr = await _ocr.ReadAsync(titleCrop);
            var titleLines = titleOcr.Lines;
            var matched = Parsing.MatchMapTitleLines(Registry, titleLines, Config.ZoneMatchCutoff);

            // Recovery pass: the normal whole-crop OCR failed to produce a
            // confident match (often because the leading population-count
            // and tier-numeral cluster confused Windows OCR's segmentation of
            // the name itself). Find the tier numeral's own on-screen
            // position — short, isolated text, which OCR reads reliably even
            // when it mangles the name next to it — and re-OCR just
            // everything past the zone-color logo that follows it, which is
            // a much cleaner crop for the name+time alone. See LogoDetector
            // for why the tier word's position (not just its color) is
            // needed to find the right logo.
            if (matched is null)
            {
                RectangleF? tierRect = null;
                foreach (var word in titleOcr.Words)
                {
                    if (!Parsing.IsTierWord(word.Text)) continue;
                    tierRect = word.Rect;
                    break;
                }

                if (tierRect is RectangleF tr)
                {
                    var searchFrom = (int)Math.Ceiling(tr.Right);
                    var edge = LogoDetector.FindLogoRightEdge(titleCrop, searchFrom);
                    if (edge is int x && x < titleCrop.Width - 10)
                    {
                        using var nameCrop = titleCrop.Clone(
                            new Rectangle(x, 0, titleCrop.Width - x, titleCrop.Height), titleCrop.PixelFormat);
                        var nameLines = await _ocr.LinesAsync(nameCrop);
                        var nameMatch = Parsing.MatchMapTitleLines(Registry, nameLines, Config.ZoneMatchCutoff);
                        if (nameMatch is not null)
                        {
                            matched = nameMatch;
                            titleLines = nameLines; // so the debug dump reflects what actually matched
                        }
                    }
                }
            }

            // Unlike the tooltip crop below, this fires on every read
            // (match or not) — a failed title-crop match otherwise leaves
            // no trace at all of what the OCR actually saw.
            if (Config.Debug) SaveTitleDebug(titleCrop, titleLines, matched);

            if (matched is not null)
            {
                if (matched.Name != Status.CurrentZone)
                    await Sync.PushPresenceAsync(matched.Name);
                Status.CurrentZone = matched.Name;
                Status.CurrentZoneSeenAt = DateTimeOffset.UtcNow;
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
        if (Sync.PasswordRejected)
            NoteError($"The server rejected the password for room '{Config.Room}' - fix it on the Room card");

        Status.LastReading = $"{Status.CurrentZone} <-> {reading.Destination.Name} ({reading.TimeLeft})";
        Status.LastReadingAt = DateTimeOffset.UtcNow;
        LogCapture(
            Sync.LastPushSucceeded ? "sent" : "failed",
            $"{Status.CurrentZone} → {reading.Destination.Name} ({reading.TimeLeft})");
    }

    /// <summary>Dump the map-title crop plus what the OCR/matcher made of it,
    /// so a missed or wrong zone-name read can be traced to the actual
    /// pixels and text it came from instead of guessing blind.</summary>
    private void SaveTitleDebug(Bitmap crop, List<string> lines, Zone? matched)
    {
        Directory.CreateDirectory(AgentConfig.DebugDir);
        var stamp = DateTimeOffset.UtcNow.ToString("yyyyMMdd-HHmmss-fff");
        crop.Save(Path.Combine(AgentConfig.DebugDir, $"title-{stamp}.png"), ImageFormat.Png);

        var report = new List<string> { "OCR lines:" };
        for (var i = 0; i < lines.Count; i++) report.Add($"  [{i}] \"{lines[i]}\"");
        report.Add("");
        report.Add(matched is null ? "matched zone: NONE" : $"matched zone: {matched.Name}");
        File.WriteAllText(Path.Combine(AgentConfig.DebugDir, $"title-{stamp}.txt"), string.Join("\n", report));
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

    private void NoteError(string msg) => Status.AddError(msg);

    private void LogCapture(string state, string label)
    {
        Status.AddCapture(new CaptureLogEntry(DateTimeOffset.Now.ToString("HH:mm"), label, state));

        // Every LogCapture call corresponds to one deliberate capture attempt
        // (hotkey or "Capture Now" — never a timer), so a sound here reads as
        // direct feedback on that press: "sent" is the only real success,
        // everything else (skipped for any reason, or a push failure) is not.
        if (Config.CaptureSounds)
        {
            if (state == "sent") Sounds.PlaySuccess();
            else Sounds.PlayFailure();
        }
    }
}
