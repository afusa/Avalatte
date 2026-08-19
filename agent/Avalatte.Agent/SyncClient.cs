using System.Net.Http.Json;

namespace Avalatte.Agent;

public interface ISyncClient
{
    Task PushConnectionAsync(string zoneA, string zoneB, DateTimeOffset expiresAt);
    Task PushPresenceAsync(string zone);
}

/// <summary>Push-only client for the Avalatte sync server. Unlike the Python
/// desktop client's SyncClient, this never pulls or listens — the agent no
/// longer renders a graph of its own, so there's nothing locally to keep in
/// sync. Server address/room/token are fixed configuration, not a runtime
/// choice.</summary>
public sealed class SyncClient : ISyncClient, IDisposable
{
    private readonly AgentConfig _config;
    private readonly HttpClient _http;

    public bool LastPushSucceeded { get; private set; } = true;

    public SyncClient(AgentConfig config)
    {
        _config = config;
        _http = new HttpClient
        {
            BaseAddress = new Uri(config.ServerUrl),
            Timeout = TimeSpan.FromSeconds(5),
        };
        _http.DefaultRequestHeaders.Add("X-Avalatte-Token", config.Token);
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
        try
        {
            var resp = await _http.PostAsJsonAsync(path, payload, typeInfo);
            LastPushSucceeded = resp.IsSuccessStatusCode;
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
