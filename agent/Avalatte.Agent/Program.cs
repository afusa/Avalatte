using System.Diagnostics;
using System.Drawing;
using System.Drawing.Imaging;
using Avalatte.Agent;
using Microsoft.Extensions.FileProviders;

// With no console window (OutputType=WinExe), an exception that would
// otherwise just print a stack trace to a terminal nobody sees needs a
// visible fallback instead — plus the full trace in CrashLog, since the
// message box only has room for the message.
AppDomain.CurrentDomain.UnhandledException += (_, e) =>
{
    CrashLog.Write("Unhandled exception", e.ExceptionObject);
    NativeAlert.ShowError(
        $"Avalatte crashed:\n{(e.ExceptionObject as Exception)?.Message ?? e.ExceptionObject}\n\nDetails: {CrashLog.LogPath}");
};
// A faulted fire-and-forget task doesn't crash the process, but it shouldn't
// vanish without a trace either.
TaskScheduler.UnobservedTaskException += (_, e) =>
{
    CrashLog.Write("Unobserved task exception", e.Exception);
    e.SetObserved();
};

Capture.EnsureDpiAware();

var config = AgentConfig.Load();

ZoneRegistry registry;
try
{
    registry = ZoneRegistry.Load();
}
catch (Exception ex)
{
    var msg = $"Could not load the bundled zone list: {ex.Message}";
    Console.Error.WriteLine(msg);
    NativeAlert.ShowError(msg);
    return 1;
}

// `Avalatte.Agent.exe test-frame screenshot.png` — offline OCR/parse debug on
// a saved screenshot, no server or running game needed. Direct port of the
// Python client's `avalatte test-frame`. A console tool at heart, so errors
// stay Console-only here — no message box for a CLI invocation.
if (args.Length >= 2 && args[0] == "test-frame")
{
    return await TestFrame.RunAsync(args[1], registry, config);
}

// One agent per Windows session. A second launch (double-clicking the exe
// again, or a startup shortcut on top of a running copy) would otherwise
// fail to bind the dashboard port and pop a confusing "failed to start" —
// instead it just brings up the dashboard of the copy that's already running.
using var instanceMutex = new Mutex(initiallyOwned: true, @"Local\Avalatte.Agent", out var isFirstInstance);
if (!isFirstInstance)
{
    try
    {
        Process.Start(new ProcessStartInfo($"http://127.0.0.1:{config.LocalPort}") { UseShellExecute = true });
    }
    catch
    {
        // best-effort
    }
    return 0;
}

try
{
    RunAgent();
    return 0;
}
catch (Exception ex)
{
    Console.Error.WriteLine(ex.ToString());
    CrashLog.Write("Startup failure", ex);
    NativeAlert.ShowError($"Avalatte failed to start:\n{ex.Message}\n\nDetails: {CrashLog.LogPath}");
    return 1;
}

void RunAgent()
{
    var builder = WebApplication.CreateBuilder(args);
    builder.WebHost.UseUrls($"http://127.0.0.1:{config.LocalPort}");
    // Binding to loopback alone doesn't stop a DNS-rebinding page (some
    // attacker.example that re-resolves to 127.0.0.1) from talking to this
    // server as if it were same-origin — and /api/status carries the room
    // password while /api/calibrate/frame is a full screenshot. The built-in
    // host-filtering middleware reads this setting and 400s any request whose
    // Host header isn't one of these.
    builder.Configuration["AllowedHosts"] = "127.0.0.1;localhost";
    builder.Logging.SetMinimumLevel(LogLevel.Warning);
    // Trimmed/AOT publishes disable System.Text.Json's reflection-based
    // fallback — this makes minimal-API parameter binding and Results.Json
    // use the source-generated AgentJsonContext (see Dto.cs) instead.
    builder.Services.ConfigureHttpJsonOptions(options =>
        options.SerializerOptions.TypeInfoResolverChain.Insert(0, AgentJsonContext.Default));
    var app = builder.Build();

    var dashboardUrl = $"http://127.0.0.1:{config.LocalPort}";
    void OpenDashboard()
    {
        try
        {
            Process.Start(new ProcessStartInfo(dashboardUrl) { UseShellExecute = true });
        }
        catch
        {
            // best-effort — headless/CI environments just won't have a browser
        }
    }

    var ocr = new Ocr();
    var sync = new SyncClient(config);
    var scanner = new Scanner(config, registry, sync, ocr);
    foreach (var configWarning in AgentConfig.LoadWarnings) scanner.Status.AddError(configWarning);
    scanner.Start();

    var updateChecker = new UpdateChecker();
    _ = updateChecker.CheckAsync();
    var selfUpdater = new SelfUpdater();

    // Shared by the dashboard's mute button and the tray icon's menu item —
    // both just flip the one persisted setting Scanner.LogCapture reads.
    bool ToggleCaptureSounds()
    {
        config.CaptureSounds = !config.CaptureSounds;
        config.Save();
        return config.CaptureSounds;
    }

    var tray = new TrayIcon(
        string.IsNullOrEmpty(config.PlayerName) ? "Avalatte" : $"Avalatte — {config.PlayerName}",
        onOpenDashboard: OpenDashboard,
        onExit: () => app.Lifetime.StopApplication(),
        // wwwroot is embedded (no physical favicon.ico next to the exe
        // anymore), so the tray icon is pulled from this exe's own baked-in
        // icon resource instead (see ApplicationIcon in the csproj).
        iconPath: Environment.ProcessPath,
        isSoundsMuted: () => !config.CaptureSounds,
        onToggleSounds: () => ToggleCaptureSounds());
    tray.Start();

    // Tells a pending self-update's helper script this build started fine,
    // so it keeps it instead of rolling back — see SelfUpdater.
    app.Lifetime.ApplicationStarted.Register(SelfUpdater.ConfirmStartup);

    app.Lifetime.ApplicationStopping.Register(() =>
    {
        scanner.Stop();
        sync.Dispose();
        tray.Stop();
    });

    // Other websites open in the same browser can still *send* requests here
    // (a cross-origin form POST or <img src> needs no CORS permission), which
    // would let any page trigger a capture, pause the agent or apply an
    // update. Only the dashboard itself may call /api — see LocalOriginGuard.
    app.Use(async (ctx, next) =>
    {
        if (!LocalOriginGuard.IsAllowed(
                ctx.Request.Path, ctx.Request.Method,
                ctx.Request.Headers.Origin, ctx.Request.Headers["Sec-Fetch-Site"], config.LocalPort))
        {
            ctx.Response.StatusCode = StatusCodes.Status403Forbidden;
            return;
        }
        await next();
    });

    // wwwroot is embedded into this assembly (see the csproj) rather than
    // read from a physical folder, so a self-update that only swaps the exe
    // still carries the matching dashboard UI with it.
    var wwwroot = new ManifestEmbeddedFileProvider(typeof(Program).Assembly, "wwwroot");
    app.UseDefaultFiles(new DefaultFilesOptions { FileProvider = wwwroot });
    // No caching: this is a local single-user page served fresh on every
    // request, and without explicit headers browsers will happily cache
    // app.js/index.html heuristically — which silently serves a stale page
    // after the agent is rebuilt, with no visible sign anything is wrong.
    app.UseStaticFiles(new StaticFileOptions
    {
        FileProvider = wwwroot,
        OnPrepareResponse = ctx =>
        {
            ctx.Context.Response.Headers.CacheControl = "no-store, no-cache, must-revalidate";
            ctx.Context.Response.Headers.Pragma = "no-cache";
            ctx.Context.Response.Headers.Expires = "0";
        },
    });

    app.MapGet("/api/status", () => Results.Json(
        new StatusResponse(
            UpdateChecker.CurrentVersionString,
            scanner.Status.Running,
            config.PlayerName,
            config.Room,
            config.RoomPassword,
            config.ServerUrl,
            config.CaptureHotkey,
            scanner.Status.CurrentZone,
            scanner.Status.CurrentZoneSeenAt?.ToString("O"),
            scanner.Status.LastReading,
            scanner.Status.LastReadingAt?.ToString("O"),
            scanner.Status.FramesScanned,
            sync.LastPushSucceeded,
            config.MapTitleRect,
            scanner.Status.RecentCaptures,
            scanner.Status.Errors,
            updateChecker.Available,
            updateChecker.LatestVersion,
            updateChecker.UpdateUrl,
            updateChecker.DownloadUrl is not null,
            selfUpdater.Downloading,
            selfUpdater.ReadyToApply,
            selfUpdater.Error,
            config.CaptureSounds,
            config.IsCustomServer),
        AgentJsonContext.Default.StatusResponse));

    // Toggles the same Start/Stop the tray icon's Exit path already relies
    // on — "paused" means the hotkey listener and presence heartbeat are
    // torn down, same as a clean shutdown short of exiting the process.
    app.MapPost("/api/pause", () =>
    {
        if (scanner.Status.Running) scanner.Stop(); else scanner.Start();
        return Results.Json(new PauseResponse(scanner.Status.Running), AgentJsonContext.Default.PauseResponse);
    });

    // Same toggle the tray icon's menu item drives — see ToggleCaptureSounds above.
    app.MapPost("/api/mute-sounds", () =>
        Results.Json(new MuteSoundsResponse(ToggleCaptureSounds()), AgentJsonContext.Default.MuteSoundsResponse));

    // Same shape the sync server itself validates room names against
    // (server/main.py's ROOM_RE) — checked here too so a bad name fails
    // fast and visibly instead of quietly rejecting every push afterward.
    var roomNameRegex = new System.Text.RegularExpressions.Regex("^[A-Za-z0-9_-]{1,40}$");

    // Either field may be omitted to leave it as-is — the onboarding
    // walkthrough's name step only ever sends PlayerName, so it can't
    // accidentally blank out a room the template config already set.
    app.MapPost("/api/config/profile", (ProfileUpdate body) =>
    {
        if (body.Room is not null)
        {
            // Room names are case-insensitive server-side ("Afusa" and
            // "afusa" are the same room) — normalize here too so the config
            // file and the dashboard always show what the server sees.
            var room = body.Room.Trim().ToLowerInvariant();
            if (!roomNameRegex.IsMatch(room))
            {
                return Results.Json(
                    new ErrorResponse("Room must be 1-40 characters: letters, digits, underscore, hyphen."),
                    AgentJsonContext.Default.ErrorResponse,
                    statusCode: 400);
            }
            config.Room = room;
        }
        if (body.RoomPassword is not null)
        {
            config.RoomPassword = body.RoomPassword.Trim();
        }
        if (body.PlayerName is not null)
        {
            var name = body.PlayerName.Trim();
            if (name.Length is 0 or > 40)
            {
                return Results.Json(
                    new ErrorResponse("Player name must be 1-40 characters."),
                    AgentJsonContext.Default.ErrorResponse,
                    statusCode: 400);
            }
            config.PlayerName = name;
        }
        config.Save();
        return Results.Ok();
    });

    app.MapPost("/api/capture-now", async () =>
    {
        await scanner.CaptureNowAsync();
        return Results.Ok();
    });

    // Fire-and-forget, same spirit as UpdateChecker.CheckAsync above — the
    // dashboard learns progress by polling /api/status (updateDownloading/
    // updateReady/updateError), not from this response.
    app.MapPost("/api/update/download", () =>
    {
        if (updateChecker.DownloadUrl is null)
            return Results.Json(
                new ErrorResponse("No downloadable build for this release."),
                AgentJsonContext.Default.ErrorResponse,
                statusCode: 400);
        if (!selfUpdater.Downloading && !selfUpdater.ReadyToApply)
            _ = selfUpdater.DownloadAsync(updateChecker.DownloadUrl, updateChecker.ChecksumUrl!);
        return Results.Ok();
    });

    // Renames this exe aside, moves the downloaded one into its place, and
    // relaunches — see SelfUpdater.ApplyAndRestart. The short delay lets this
    // response actually reach the browser before the process exits.
    app.MapPost("/api/update/apply", () =>
    {
        if (!selfUpdater.ReadyToApply)
            return Results.Json(
                new ErrorResponse("Update not downloaded yet."),
                AgentJsonContext.Default.ErrorResponse,
                statusCode: 400);
        selfUpdater.ApplyAndRestart();
        _ = Task.Run(async () =>
        {
            await Task.Delay(300);
            app.Lifetime.StopApplication();
        });
        return Results.Ok();
    });

    // Grabs whatever the scanner itself would grab (window if configured,
    // otherwise the configured monitor) — same frame the real scan pipeline
    // sees, so Calibrate lines up with what capture actually reads.
    // `fallbackUsed` is true when a window title was configured but not
    // found, so this is a raw monitor grab standing in for it — the caller
    // has no way to tell that apart from a genuine window capture just by
    // looking at the image (it might show something else's monitor entirely,
    // e.g. a browser on a different display), so it's surfaced separately.
    (Avalatte.Agent.Frame frame, bool fallbackUsed) GrabCurrentFrame()
    {
        if (string.IsNullOrEmpty(config.WindowTitle))
            return (Capture.GrabMonitor(config.Monitor), false);

        var found = Capture.GrabWindow(config.WindowTitle);
        return found is not null ? (found, false) : (Capture.GrabMonitor(config.Monitor), true);
    }

    app.MapGet("/api/calibrate/frame", (HttpContext ctx) =>
    {
        var (frame, fallbackUsed) = GrabCurrentFrame();
        using var frameHandle = frame;
        ctx.Response.Headers["X-Capture-Fallback"] = fallbackUsed ? "true" : "false";
        using var ms = new MemoryStream();
        frame.Image.Save(ms, ImageFormat.Png);
        return Results.File(ms.ToArray(), "image/png");
    });

    app.MapPost("/api/calibrate/save", async (CalibrateRect rect) =>
    {
        config.MapTitleRect = new[] { rect.X, rect.Y, rect.W, rect.H };
        config.Save();

        var (frame, _) = GrabCurrentFrame();
        using var frameHandle = frame;
        using var crop = Capture.CropRectFraction(frame, config.MapTitleRect);
        var lines = await ocr.LinesAsync(crop);
        // Same matching Scanner.ScanOnceAsync uses so this preview reflects
        // what a real scan would actually read.
        var matched = lines
            .Select(l => Parsing.MatchMapTitleLine(registry, l, config.ZoneMatchCutoff))
            .FirstOrDefault(z => z is not null);

        return Results.Json(new CalibrateResult(lines, matched?.Name), AgentJsonContext.Default.CalibrateResult);
    });

    // First-run convenience — the tray icon's "Open Dashboard" covers every
    // launch after this one.
    OpenDashboard();

    app.Run();
}
