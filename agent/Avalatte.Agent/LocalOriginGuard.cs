namespace Avalatte.Agent;

/// <summary>Decides whether a request to the local dashboard's /api may run.
/// Loopback binding plus host filtering (see Program.cs) stop other sites
/// from *reading* responses, but a browser still lets any page *send* a
/// cross-origin request with no CORS check — a plain form POST or an
/// &lt;img src&gt; — so without this, any website could trigger a capture,
/// pause the agent, or apply an update just by being open.
///
/// Two independent signals, so an older browser missing one is still covered:
/// - Sec-Fetch-Site, when present, must say the request came from this same
///   origin ("same-origin") or was typed/bookmarked by the user ("none").
///   "same-site" is rejected too: for IP hosts the port isn't part of the
///   site, so any other local web server counts as same-site.
/// - Origin, when present on a state-changing request, must be exactly this
///   dashboard's own origin.
/// A request with neither header (curl, scripts) isn't from a browser page
/// and so can't be a cross-site forgery — it's allowed.</summary>
internal static class LocalOriginGuard
{
    public static bool IsAllowed(string path, string method, string? origin, string? secFetchSite, int port)
    {
        if (!path.StartsWith("/api/", StringComparison.OrdinalIgnoreCase)) return true;

        if (!string.IsNullOrEmpty(secFetchSite)
            && !secFetchSite.Equals("same-origin", StringComparison.OrdinalIgnoreCase)
            && !secFetchSite.Equals("none", StringComparison.OrdinalIgnoreCase))
            return false;

        var safeMethod = HttpMethods.IsGet(method) || HttpMethods.IsHead(method) || HttpMethods.IsOptions(method);
        if (!safeMethod && !string.IsNullOrEmpty(origin))
        {
            return origin.Equals($"http://127.0.0.1:{port}", StringComparison.OrdinalIgnoreCase)
                || origin.Equals($"http://localhost:{port}", StringComparison.OrdinalIgnoreCase);
        }
        return true;
    }
}
