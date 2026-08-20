using System.Text.Json;
using System.Text.Json.Serialization;

namespace Avalatte.Agent;

/// <summary>
/// Local agent configuration. Server address is still a plain, settable
/// field here (same as PlayerName/Room) — there's just no in-app "Connect to
/// a different server" dialog, and no solo/read-only mode: the agent always
/// captures and always pushes to this one configured server.
/// </summary>
public sealed class AgentConfig
{
    public string PlayerName { get; set; } = "";

    // Fixed, not just defaulted: this is the one guild server, full stop —
    // no in-app picker, and (below) not something a stale legacy config can
    // override on migration either.
    public const string FixedServerUrl = "https://map.afusaandco.com";

    public string ServerUrl { get; set; } = FixedServerUrl;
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
    // client's map_title_rect. Set via the local page's Calibrate flow.
    public double[] MapTitleRect { get; set; } = { 0.35, 0.02, 0.30, 0.06 };

    // The map-title HUD widget reads, left to right: an optional player
    // count/range (open-world zones only — Roads zones show none), a tier
    // numeral, a color icon, the zone name, then a trailing clock. The clock
    // is always present and right-anchored, so MapTitleNameWidthFraction (the
    // fraction of the box's width, from the left, where the clock begins)
    // can safely exclude it outright. The leading cluster isn't as reliable —
    // its width swings with the player-count's digit count and whether it's
    // present at all — so MapTitleNameStartFraction is deliberately
    // conservative (sized to the narrowest real case: tier+icon with no
    // count) rather than tuned to the widest one, to avoid ever clipping into
    // the name itself. Both are cropped away before OCR instead of relying
    // solely on text-level stripping (Zones.TierPrefixRegex,
    // Parsing.StripTime) after the fact. Not currently user-adjustable from
    // the UI — hand-edit if a capture shows either boundary is off.
    public double MapTitleNameStartFraction { get; set; } = 0.10;
    public double MapTitleNameWidthFraction { get; set; } = 0.78;

    public int ZoneMatchCutoff { get; set; } = 82;
    public bool Debug { get; set; } = false;

    public string ZonesPath { get; set; } = "data/zones.json";
    public int LocalPort { get; set; } = 8422;

    // --- paths ---

    private static string AppRoot => AppContext.BaseDirectory;
    public static string ConfigPath => Path.Combine(AppRoot, "avalatte-agent.json");
    public static string DebugDir => Path.Combine(AppRoot, "debug");

    public static AgentConfig Load()
    {
        if (File.Exists(ConfigPath))
        {
            var json = File.ReadAllText(ConfigPath);
            // Case-insensitivity (set on AgentJsonContext in Dto.cs) means a
            // hand-edited config with mismatched casing ("ServerUrl" instead
            // of "serverUrl") still loads — silently falling back to a blank
            // default would be a worse failure mode than being lenient here.
            var cfg = JsonSerializer.Deserialize(json, AgentJsonContext.Default.AgentConfig);
            if (cfg is not null) return cfg;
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

    public void Save() =>
        File.WriteAllText(ConfigPath, JsonSerializer.Serialize(this, AgentJsonContext.Default.AgentConfig));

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
        // Deliberately NOT migrating server_url: it's fixed (see
        // FixedServerUrl above), so a stale value from an old install
        // shouldn't be able to override it.
        cfg.Room = S("room", cfg.Room);
        cfg.RoomPassword = S("room_password", cfg.RoomPassword);
        cfg.WindowTitle = S("window_title", cfg.WindowTitle);
        cfg.Monitor = I("monitor", cfg.Monitor);
        cfg.TooltipCropW = I("tooltip_crop_w", cfg.TooltipCropW);
        cfg.TooltipCropH = I("tooltip_crop_h", cfg.TooltipCropH);
        cfg.CaptureHotkey = S("capture_hotkey", cfg.CaptureHotkey);
        cfg.ZoneMatchCutoff = I("zone_match_cutoff", cfg.ZoneMatchCutoff);
        cfg.Debug = B("debug", cfg.Debug);
        // Deliberately NOT migrating zones_path: the old value is an
        // absolute path into the Python app's own install directory, which
        // won't exist wherever this agent ends up installed. The new
        // default ("data/zones.json" next to this exe) is what the agent's
        // own bundled/co-located copy should live at instead.

        if (root.TryGetProperty("map_title_rect", out var rect) && rect.ValueKind == JsonValueKind.Array && rect.GetArrayLength() == 4)
        {
            cfg.MapTitleRect = rect.EnumerateArray().Select(e => e.GetDouble()).ToArray();
        }

        return cfg;
    }
}
