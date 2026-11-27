using Avalatte.Agent;

namespace Avalatte.Agent.Tests;

public class LocalOriginGuardTests
{
    private const int Port = 8422;

    [Fact]
    public void DashboardOwnPostIsAllowed() =>
        Assert.True(LocalOriginGuard.IsAllowed("/api/capture-now", "POST", "http://127.0.0.1:8422", "same-origin", Port));

    [Fact]
    public void LocalhostSpellingOfTheOriginIsAllowed() =>
        Assert.True(LocalOriginGuard.IsAllowed("/api/pause", "POST", "http://localhost:8422", null, Port));

    [Fact]
    public void CrossSitePostIsRejected() =>
        Assert.False(LocalOriginGuard.IsAllowed("/api/update/apply", "POST", "https://evil.example", "cross-site", Port));

    [Fact]
    public void ForeignOriginWithoutFetchMetadataIsRejected() =>
        Assert.False(LocalOriginGuard.IsAllowed("/api/pause", "POST", "https://evil.example", null, Port));

    [Fact]
    public void OtherLocalPortIsRejected()
    {
        // A different local web server is "same-site" for an IP host, so it
        // must not pass as the dashboard.
        Assert.False(LocalOriginGuard.IsAllowed("/api/pause", "POST", "http://127.0.0.1:3000", "same-site", Port));
        Assert.False(LocalOriginGuard.IsAllowed("/api/pause", "POST", "http://127.0.0.1:3000", null, Port));
    }

    [Fact]
    public void CrossSiteImageLoadOfTheScreenshotIsRejected() =>
        Assert.False(LocalOriginGuard.IsAllowed("/api/calibrate/frame", "GET", null, "cross-site", Port));

    [Fact]
    public void TypedUrlAndNonBrowserClientsAreAllowed()
    {
        Assert.True(LocalOriginGuard.IsAllowed("/api/status", "GET", null, "none", Port));
        Assert.True(LocalOriginGuard.IsAllowed("/api/capture-now", "POST", null, null, Port));
    }

    [Fact]
    public void StaticDashboardFilesAreNotGuarded() =>
        Assert.True(LocalOriginGuard.IsAllowed("/app.js", "GET", null, "cross-site", Port));
}
