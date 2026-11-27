using System.Text.Json;
using System.Text.Json.Serialization;

namespace Avalatte.Agent;

/// <summary>
/// Local agent configuration. No solo/read-only mode: the agent always
/// captures and always pushes to one server — the public one by default, or
/// a self-hosted one set by hand in the config file (see ServerUrlOverride).
/// </summary>
public sealed class AgentConfig
{
    public string PlayerName { get; set; } = "";

    // The public server everyone uses unless they self-host.
    public const string DefaultServerUrl = "https://map.afusaandco.com";

    /// <summary>"serverUrl" in the config file: a self-hosted server to push
    /// to instead of DefaultServerUrl. Deliberately hand-edit-only — there's
    /// no dashboard field for it, so a guildmate can't casually be talked
    /// into pointing their agent (and their room password) at someone else's
    /// server, and the dashboard flags it whenever it's set (see
    /// IsCustomServer). Only written back to the file when set, so a future
    /// change to DefaultServerUrl reaches everyone who never overrode it.
    /// Normalized/validated on Load — see NormalizeServerUrl.</summary>
    [JsonPropertyName("serverUrl")]
    [JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)]
    public string? ServerUrlOverride { get; set; }

    [JsonIgnore]
    public string ServerUrl => ServerUrlOverride ?? DefaultServerUrl;

    [JsonIgnore]
    public bool IsCustomServer => ServerUrlOverride is not null;

    public string Room { get; set; } = "default";
    // Rooms aren't publicly readable: whoever's first to push to/view a room
    // sets its password on the server, and everyone after has to match it.
    // Rooms are temporary — this only matters until the room empties out.
    public string RoomPassword { get; set; } = "";

    public string WindowTitle { get; set; } = "albion online";
    public int Monitor { get; set; } = 1;
    public int TooltipCropW { get; set; } = 560;
    public int TooltipCropH { get; set; } = 420;

    public string CaptureHotkey { get; set; } = "f9";

    // (x, y, w, h) as fractions of the frame, same meaning as the Python
    // client's map_title_rect. Set via the local page's Calibrate flow. The
    // whole widget is OCR'd as-is — Parsing.MatchMapTitleLine separates the
    // name from the leading count/range+tier+icon cluster and the trailing
    // clock by anchoring on the tier roman numeral as its own OCR word/token,
    // rather than a fixed pixel sub-crop (that cluster's on-screen width
    // varies by zone type, so no single pixel boundary could isolate the
    // name across all 3 known map-title layouts on the same screen).
    public double[] MapTitleRect { get; set; } = { 0.35, 0.02, 0.30, 0.06 };

    public int ZoneMatchCutoff { get; set; } = 82;
    public bool Debug { get; set; } = false;

    // Plays a Windows system sound after every manual capture attempt (hotkey
    // or "Capture Now") — success vs. anything else — so a reading's outcome
    // is known without alt-tabbing to check the dashboard. Hand-edit-only,
    // same tier as Debug above.
    public bool CaptureSounds { get; set; } = true;

    public int LocalPort { get; set; } = 8422;

    // --- paths ---

    private static string AppRoot => AppContext.BaseDirectory;
    public static string ConfigPath => Path.Combine(AppRoot, "avalatte-agent.json");
    public static string DebugDir => Path.Combine(AppRoot, "debug");

    // Problems Load fixed up on its own (an unreadable file set aside, an
    // invalid serverUrl ignored) — surfaced on the dashboard's error list so
    // they aren't silent.
    public static IReadOnlyList<string> LoadWarnings { get; private set; } = Array.Empty<string>();

    private static readonly object SaveGate = new();

    public static AgentConfig Load()
    {
        var warnings = new List<string>();
        LoadWarnings = warnings;
        var cfg = LoadOrCreate(warnings);
        cfg.ApplyServerUrlRules(warnings);
        return cfg;
    }

    /// <summary>Normalizes ServerUrlOverride, or drops it (back to the default
    /// server) with a warning when it isn't a usable server address.</summary>
    internal void ApplyServerUrlRules(List<string> warnings)
    {
        if (ServerUrlOverride is null) return;
        if (string.IsNullOrWhiteSpace(ServerUrlOverride))
        {
            ServerUrlOverride = null; // blank just means "the default"
            return;
        }
        var normalized = NormalizeServerUrl(ServerUrlOverride);
        if (normalized is null)
        {
            warnings.Add(
                $"serverUrl \"{ServerUrlOverride}\" in the config isn't a usable server address " +
                $"(https://host, or http:// only for this PC or a LAN IP) - using {DefaultServerUrl} instead.");
            ServerUrlOverride = null;
            return;
        }
        // Spelling out the default (as every config file written before
        // serverUrl became optional does) is the same as not overriding it.
        ServerUrlOverride = string.Equals(normalized, DefaultServerUrl, StringComparison.OrdinalIgnoreCase)
            ? null
            : normalized;
    }

    /// <summary>Returns the server's origin ("https://host[:port]") or null
    /// if `raw` isn't acceptable. The server's API lives at the root, so a
    /// path, query or credentials in the URL are rejected rather than
    /// silently dropped. Plain http is allowed only where the room password
    /// can't cross the internet in clear text: this PC, or a private-network
    /// IP address.</summary>
    internal static string? NormalizeServerUrl(string raw)
    {
        if (!Uri.TryCreate(raw.Trim(), UriKind.Absolute, out var uri)) return null;
        if (uri.AbsolutePath != "/" || uri.Query.Length > 0 || uri.Fragment.Length > 0 || uri.UserInfo.Length > 0)
            return null;
        var ok = uri.Scheme == Uri.UriSchemeHttps
            || (uri.Scheme == Uri.UriSchemeHttp && (uri.IsLoopback || IsPrivateIPv4(uri.Host)));
        return ok ? uri.GetLeftPart(UriPartial.Authority) : null;
    }

    private static bool IsPrivateIPv4(string host)
    {
        if (!System.Net.IPAddress.TryParse(host, out var ip)
            || ip.AddressFamily != System.Net.Sockets.AddressFamily.InterNetwork)
            return false;
        var b = ip.GetAddressBytes();
        return b[0] == 10
            || (b[0] == 172 && b[1] >= 16 && b[1] <= 31)
            || (b[0] == 192 && b[1] == 168);
    }

    private static AgentConfig LoadOrCreate(List<string> warnings)
    {
        if (File.Exists(ConfigPath))
        {
            try
            {
                var json = File.ReadAllText(ConfigPath);
                // Case-insensitivity (set on AgentJsonContext in Dto.cs) means a
                // hand-edited config with mismatched casing ("ServerUrl" instead
                // of "serverUrl") still loads — silently falling back to a blank
                // default would be a worse failure mode than being lenient here.
                var cfg = JsonSerializer.Deserialize(json, AgentJsonContext.Default.AgentConfig);
                if (cfg is not null) return cfg;
            }
            catch (JsonException ex)
            {
                // A hand-edit typo used to crash the agent on launch with no
                // way back short of deleting the file. Keep the broken copy
                // (so the edit isn't lost) and start from defaults instead.
                var backup = $"{ConfigPath}.bad-{DateTimeOffset.Now:yyyyMMdd-HHmmss}";
                File.Move(ConfigPath, backup, overwrite: true);
                warnings.Add($"Config file was unreadable ({ex.Message}) - started with defaults. The broken copy was saved as {Path.GetFileName(backup)}.");
                CrashLog.Write("Unreadable config reset to defaults", ex);
                var fresh = new AgentConfig();
                fresh.Save();
                return fresh;
            }
        }

        // First run: if the old Python desktop app's config is sitting next
        // to this exe (the common case — replacing an existing install),
        // carry over its values so Calibrate/hotkey/server settings don't
        // need to be redone by hand.
        var legacyPath = Path.Combine(AppRoot, "avalatte.json");
        var cfgFromLegacy = File.Exists(legacyPath) ? MigrateFromLegacy(legacyPath) : new AgentConfig();
        cfgFromLegacy.Save();
        return cfgFromLegacy;
    }

    /// <summary>Written to a temp file and then moved over the real one, so a
    /// crash or power loss mid-write leaves either the old config or the new
    /// one — never a truncated file. Serialized, since the dashboard and the
    /// tray menu can both save at once.</summary>
    public void Save()
    {
        lock (SaveGate)
        {
            var temp = ConfigPath + ".tmp";
            File.WriteAllText(temp, JsonSerializer.Serialize(this, AgentJsonContext.Default.AgentConfig));
            File.Move(temp, ConfigPath, overwrite: true);
        }
    }

    /// <summary>
    /// Reads the old Python client's snake_case avalatte.json directly
    /// (rather than deserializing into this camelCase-shaped class) so field
    /// naming differences between the two apps don't need to line up.
    /// </summary>
    internal static AgentConfig MigrateFromLegacy(string path)
    {
        using var doc = JsonDocument.Parse(File.ReadAllText(path));
        var root = doc.RootElement;
        var cfg = new AgentConfig();

        string S(string name, string fallback) =>
            root.TryGetProperty(name, out var v) && v.ValueKind == JsonValueKind.String ? v.GetString() ?? fallback : fallback;
        int I(string name, int fallback) =>
            root.TryGetProperty(name, out var v) && v.ValueKind == JsonValueKind.Number ? v.GetInt32() : fallback;
        bool B(string name, bool fallback) =>
            root.TryGetProperty(name, out var v) && (v.ValueKind is JsonValueKind.True or JsonValueKind.False) ? v.GetBoolean() : fallback;

        cfg.PlayerName = S("player_name", cfg.PlayerName);
        // Deliberately NOT migrating server_url: the old desktop app's
        // server is long gone, and a stale value from an old install
        // shouldn't quietly turn into a serverUrl override. Self-hosters set
        // serverUrl in the new config by hand.
        cfg.Room = S("room", cfg.Room);
        cfg.RoomPassword = S("room_password", cfg.RoomPassword);
        cfg.WindowTitle = S("window_title", cfg.WindowTitle);
        cfg.Monitor = I("monitor", cfg.Monitor);
        cfg.TooltipCropW = I("tooltip_crop_w", cfg.TooltipCropW);
        cfg.TooltipCropH = I("tooltip_crop_h", cfg.TooltipCropH);
        cfg.CaptureHotkey = S("capture_hotkey", cfg.CaptureHotkey);
        cfg.ZoneMatchCutoff = I("zone_match_cutoff", cfg.ZoneMatchCutoff);
        cfg.Debug = B("debug", cfg.Debug);
        // zones_path isn't migrated at all — the zone list is embedded into
        // this exe now (see ZoneRegistry.Load), not a configurable path.

        if (root.TryGetProperty("map_title_rect", out var rect) && rect.ValueKind == JsonValueKind.Array && rect.GetArrayLength() == 4)
        {
            cfg.MapTitleRect = rect.EnumerateArray().Select(e => e.GetDouble()).ToArray();
        }

        return cfg;
    }
}
