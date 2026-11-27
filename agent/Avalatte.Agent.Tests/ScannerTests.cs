using Avalatte.Agent;

namespace Avalatte.Agent.Tests;

/// <summary>Ports the presence-heartbeat cases from tests/test_worker.py.
/// (read_only is gone in the agent, so there's no equivalent of
/// test_presence_heartbeat_skipped_in_read_only here — the agent always
/// captures when running.)</summary>
public class ScannerTests
{
    private sealed class FakeSync : ISyncClient
    {
        public readonly List<string> PresenceCalls = new();
        public readonly List<(string a, string b)> ConnectionCalls = new();

        public Task PushConnectionAsync(string zoneA, string zoneB, DateTimeOffset expiresAt)
        {
            ConnectionCalls.Add((zoneA, zoneB));
            return Task.CompletedTask;
        }

        public Task PushPresenceAsync(string zone)
        {
            PresenceCalls.Add(zone);
            return Task.CompletedTask;
        }

        public bool LastPushSucceeded => true;
    }

    private static Scanner MakeScanner(FakeSync sync) =>
        new(new AgentConfig(), new ZoneRegistry(Array.Empty<Zone>()), sync);

    [Fact]
    public async Task Heartbeat_DoesNothingWithoutAKnownZone()
    {
        var sync = new FakeSync();
        var scanner = MakeScanner(sync);
        await scanner.MaybeHeartbeatPresenceAsync();
        Assert.Empty(sync.PresenceCalls);
    }

    [Fact]
    public async Task Heartbeat_PushesOnceZoneIsKnown()
    {
        var sync = new FakeSync();
        var scanner = MakeScanner(sync);
        scanner.Status.CurrentZone = "Zonea";
        scanner.Status.CurrentZoneSeenAt = DateTimeOffset.UtcNow;

        await scanner.MaybeHeartbeatPresenceAsync();

        Assert.Equal(new[] { "Zonea" }, sync.PresenceCalls);
    }

    [Fact]
    public async Task Heartbeat_StopsOnceTheZoneReadingIsStale()
    {
        // Captured once long ago, then moved on without capturing again —
        // re-announcing that old zone as "seen now" would mislead guildmates.
        var sync = new FakeSync();
        var scanner = MakeScanner(sync);
        scanner.Status.CurrentZone = "Zonea";
        scanner.Status.CurrentZoneSeenAt =
            DateTimeOffset.UtcNow - Scanner.PresenceHeartbeatMaxZoneAge - TimeSpan.FromMinutes(1);

        await scanner.MaybeHeartbeatPresenceAsync();

        Assert.Empty(sync.PresenceCalls);
    }

    [Fact]
    public async Task Heartbeat_DoesNotRepeatWithinTheInterval()
    {
        var sync = new FakeSync();
        var scanner = MakeScanner(sync);
        scanner.Status.CurrentZone = "Zonea";
        scanner.Status.CurrentZoneSeenAt = DateTimeOffset.UtcNow;

        await scanner.MaybeHeartbeatPresenceAsync();
        await scanner.MaybeHeartbeatPresenceAsync(); // immediately again: too soon

        Assert.Single(sync.PresenceCalls);
    }
}
