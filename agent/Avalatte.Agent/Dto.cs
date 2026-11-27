using System.Text.Json.Serialization;

namespace Avalatte.Agent;

// Wire-format types for the local page's API and the sync-server pushes.
// Kept as named records (rather than anonymous objects) specifically so they
// can be registered with AgentJsonContext below — trimmed/AOT publishes
// disable System.Text.Json's reflection-based fallback, so every type that
// crosses a JSON boundary needs to be source-generated.

internal record StatusResponse(
    string AgentVersion,
    bool Running,
    string PlayerName,
    string Room,
    string RoomPassword,
    string ServerUrl,
    string CaptureHotkey,
    string CurrentZone,
    string? CurrentZoneSeenAt,
    string LastReading,
    string? LastReadingAt,
    int FramesScanned,
    bool ServerReachable,
    double[] MapTitleRect,
    List<CaptureLogEntry> RecentCaptures,
    List<string> Errors,
    bool UpdateAvailable,
    string? LatestVersion,
    string? UpdateUrl,
    // In-app update: whether the release carries a matching downloadable exe
    // (see UpdateChecker), and SelfUpdater's own download/apply state — all
    // server-tracked, so the dashboard just reflects whatever this says
    // rather than keeping its own copy of the state machine.
    bool UpdateAssetAvailable,
    bool UpdateDownloading,
    bool UpdateReady,
    string? UpdateError,
    bool CaptureSounds,
    // True when serverUrl in the config points somewhere other than the
    // public server — flagged on the dashboard so it's never invisible.
    bool CustomServer);

// One outcome per manual capture (hotkey press or "Capture Now" click) — the
// agent never polls, so this is a short, meaningful log rather than noise.
// State is "sent" | "skipped" | "failed".
public record CaptureLogEntry(string Time, string Label, string State);

internal record PauseResponse(bool Running);

internal record MuteSoundsResponse(bool CaptureSounds);

internal record CalibrateResult(List<string> Lines, string? MatchedZone);

internal record CalibrateRect(double X, double Y, double W, double H);

// Any field may be omitted (null) to leave it unchanged — the onboarding
// walkthrough's name step sends just PlayerName, while the dashboard's
// combined Player &amp; Room panel sends all three together.
internal record ProfileUpdate(string? PlayerName, string? Room, string? RoomPassword);

internal record ErrorResponse(string Error);

// GitHub REST shape (only the fields UpdateChecker actually reads) — snake_case
// to match GitHub's API, independent of the local page's own camelCase.
internal record GitHubRelease(
    [property: JsonPropertyName("tag_name")] string TagName,
    [property: JsonPropertyName("html_url")] string HtmlUrl,
    List<GitHubReleaseAsset>? Assets);

internal record GitHubReleaseAsset(
    string Name,
    [property: JsonPropertyName("browser_download_url")] string BrowserDownloadUrl,
    long Size);

// snake_case to match the Python sync server's existing REST contract
// (server/main.py), independent of the local page's own camelCase.
internal record ConnectionPushPayload(
    [property: JsonPropertyName("zone_a")] string ZoneA,
    [property: JsonPropertyName("zone_b")] string ZoneB,
    [property: JsonPropertyName("expires_at")] string ExpiresAt,
    [property: JsonPropertyName("reported_by")] string ReportedBy);

internal record PresencePushPayload(
    [property: JsonPropertyName("player_name")] string PlayerName,
    string Zone,
    [property: JsonPropertyName("updated_at")] string UpdatedAt);

[JsonSourceGenerationOptions(
    WriteIndented = true,
    PropertyNamingPolicy = JsonKnownNamingPolicy.CamelCase,
    PropertyNameCaseInsensitive = true)]
[JsonSerializable(typeof(AgentConfig))]
[JsonSerializable(typeof(StatusResponse))]
[JsonSerializable(typeof(CaptureLogEntry))]
[JsonSerializable(typeof(PauseResponse))]
[JsonSerializable(typeof(MuteSoundsResponse))]
[JsonSerializable(typeof(CalibrateResult))]
[JsonSerializable(typeof(CalibrateRect))]
[JsonSerializable(typeof(ConnectionPushPayload))]
[JsonSerializable(typeof(PresencePushPayload))]
[JsonSerializable(typeof(ProfileUpdate))]
[JsonSerializable(typeof(ErrorResponse))]
[JsonSerializable(typeof(GitHubRelease))]
[JsonSerializable(typeof(GitHubReleaseAsset))]
internal partial class AgentJsonContext : JsonSerializerContext
{
}
