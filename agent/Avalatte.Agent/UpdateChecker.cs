using System.Net.Http.Json;

namespace Avalatte.Agent;

/// <summary>Best-effort "is a newer release out" check against the project's
/// GitHub Releases feed. Run once at startup and cached for the rest of the
/// process's life — the tray icon is meant to sit there for a whole play
/// session, so a single check per launch is enough without adding a polling
/// timer. A missed or failed check just means no banner shows this session,
/// same fire-and-forget spirit as SyncClient's pushes.</summary>
public sealed class UpdateChecker
{
    private const string ReleasesApiUrl = "https://api.github.com/repos/afusa/Avalatte/releases/latest";

    // Driven by the csproj's <Version> — bump that on every release (to
    // match the git tag) or this comparison stops meaning anything.
    private static readonly Version CurrentVersion = typeof(UpdateChecker).Assembly.GetName().Version ?? new Version(0, 0, 0);

    public bool Available { get; private set; }
    public string? LatestVersion { get; private set; }
    public string? UpdateUrl { get; private set; }

    public async Task CheckAsync()
    {
        try
        {
            using var http = new HttpClient { Timeout = TimeSpan.FromSeconds(10) };
            // Required by GitHub's API — requests with no User-Agent are rejected outright.
            http.DefaultRequestHeaders.UserAgent.ParseAdd("Avalatte-Agent");

            var release = await http.GetFromJsonAsync(ReleasesApiUrl, AgentJsonContext.Default.GitHubRelease);
            if (release is null) return;

            // Tags in this repo have been inconsistently "v"-prefixed
            // (0.0.1 vs v0.0.5) — strip it either way before parsing.
            var tag = release.TagName.TrimStart('v', 'V');
            if (!Version.TryParse(tag, out var latest) || latest <= CurrentVersion) return;

            Available = true;
            LatestVersion = tag;
            UpdateUrl = release.HtmlUrl;
        }
        catch (Exception)
        {
            // Offline, rate-limited, GitHub unreachable, malformed tag — all
            // just mean no update banner this session, never a hard failure.
        }
    }
}
