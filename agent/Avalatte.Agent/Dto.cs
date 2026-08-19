using System.Text.Json.Serialization;

namespace Avalatte.Agent;

// Wire-format types for the local page's API and the sync-server pushes.
// Kept as named records (rather than anonymous objects) specifically so they
// can be registered with AgentJsonContext below — trimmed/AOT publishes
// disable System.Text.Json's reflection-based fallback, so every type that
// crosses a JSON boundary needs to be source-generated.

internal record StatusResponse(
    bool Running,
    string PlayerName,
    string Room,
    string ServerUrl,
    string CaptureHotkey,
    string CurrentZone,
    string LastReading,
    int FramesScanned,
    List<string> Errors);

internal record CalibrateResult(List<string> Lines, string? MatchedZone);

internal record CalibrateRect(double X, double Y, double W, double H);

// Either field may be omitted (null) to leave it unchanged — the onboarding
// walkthrough's name step sends just PlayerName, while the dashboard's
// combined Player &amp; Room panel sends both together.
internal record ProfileUpdate(string? PlayerName, string? Room);

internal record ErrorResponse(string Error);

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
[JsonSerializable(typeof(CalibrateResult))]
[JsonSerializable(typeof(CalibrateRect))]
[JsonSerializable(typeof(ConnectionPushPayload))]
[JsonSerializable(typeof(PresencePushPayload))]
[JsonSerializable(typeof(ProfileUpdate))]
[JsonSerializable(typeof(ErrorResponse))]
internal partial class AgentJsonContext : JsonSerializerContext
{
}
