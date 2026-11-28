using System.Net.Http.Json;

namespace Avalatte.Agent;

public interface ISyncClient
{
    Task PushConnectionAsync(string zoneA, string zoneB, DateTimeOffset expiresAt);
    Task PushPresenceAsync(string zone);

    // Result of the most recent push attempt (of either kind) — best-effort
    // "is the server reachable" signal for the dashboard, not a health check.
    bool LastPushSucceeded { get; }

    // True while the server has refused the currently configured room
    // password — pushes are held back until the room or password changes.
    bool PasswordRejected => false;
}

/// <summary>Push-only client for the Avalatte sync server. Unlike the Python
/// desktop client's SyncClient, this never pulls or listens — the agent no
/// longer renders a graph of its own, so there's nothing locally to keep in
/// sync. Server address/room are fixed configuration, not a runtime
/// choice.</summary>
public sealed class SyncClient : ISyncClient, IDisposable
{
    private readonly AgentConfig _config;
    private readonly HttpClient _http;

    public bool LastPushSucceeded { get; private set; } = true;

    // The (room, password) pair the server last answered 403 to. Retrying the
    // same pair can't succeed, and every retry counts toward the server's
    // wrong-password rate limit — which is per client IP, so a heartbeating
    // agent could otherwise lock its own owner's browser out of the map.
    private (string Room, string Password)? _rejected;

    public bool PasswordRejected => _rejected == (_config.Room, _config.RoomPassword);

    public SyncClient(AgentConfig config)
    {
        _config = config;
        _http = new HttpClient
        {
            BaseAddress = new Uri(config.ServerUrl),
            Timeout = TimeSpan.FromSeconds(5),
        };
    }

    public async Task PushConnectionAsync(string zoneA, string zoneB, DateTimeOffset expiresAt)
    {
        var payload = new ConnectionPushPayload(zoneA, zoneB, expiresAt.ToString("O"), _config.PlayerName);
        await PostBestEffortAsync(
            $"/rooms/{Uri.EscapeDataString(_config.Room)}/connections", payload, AgentJsonContext.Default.ConnectionPushPayload);
    }

    public async Task PushPresenceAsync(string zone)
    {
        if (string.IsNullOrEmpty(zone)) return;
        var payload = new PresencePushPayload(_config.PlayerName, zone, DateTimeOffset.UtcNow.ToString("O"));
        await PostBestEffortAsync(
            $"/rooms/{Uri.EscapeDataString(_config.Room)}/presence", payload, AgentJsonContext.Default.PresencePushPayload);
    }

    private async Task PostBestEffortAsync<T>(string path, T payload, System.Text.Json.Serialization.Metadata.JsonTypeInfo<T> typeInfo)
    {
        if (PasswordRejected)
        {
            LastPushSucceeded = false;
            return;
        }
        try
        {
            // Per-request header, read fresh each call: RoomPassword can change
            // at runtime via the dashboard's Player &amp; Room panel. Not set on
            // DefaultRequestHeaders — that collection is shared by every
            // in-flight request and isn't safe to mutate while a presence
            // heartbeat and a capture push are both sending.
            using var request = new HttpRequestMessage(HttpMethod.Post, path)
            {
                Content = JsonContent.Create(payload, typeInfo),
            };
            request.Headers.Add("X-Avalatte-Room-Password", _config.RoomPassword);
            // Lets the server's admin portal count agents per version (and
            // tell agent pushes apart from manual adds on the web map).
            // Only the version — nothing that identifies the machine.
            request.Headers.Add("X-Avalatte-Agent-Version", UpdateChecker.CurrentVersionString);
            request.Headers.UserAgent.ParseAdd($"Avalatte-Agent/{UpdateChecker.CurrentVersionString}");
            using var resp = await _http.SendAsync(request);
            LastPushSucceeded = resp.IsSuccessStatusCode;
            _rejected = resp.StatusCode == System.Net.HttpStatusCode.Forbidden
                ? (_config.Room, _config.RoomPassword)
                : null;
        }
        catch (Exception)
        {
            // Best-effort, same as the Python client — a missed push just
            // means this one sighting never reached the server; the next
            // successful capture still gets through.
            LastPushSucceeded = false;
        }
    }

    public void Dispose() => _http.Dispose();
}
