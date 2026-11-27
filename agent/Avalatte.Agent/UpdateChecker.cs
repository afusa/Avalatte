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
    internal static readonly Version CurrentVersion = typeof(UpdateChecker).Assembly.GetName().Version ?? new Version(0, 0, 0);

    // The SDK always pads AssemblyVersion to 4 parts (Revision defaults to 0
    // rather than -1), but every tag/release/doc in this project is 3-part
    // ("0.0.8") — this is what the dashboard shows next to the Avalatte
    // title (see Program.cs's /api/status), so there's exactly one place
    // this formatting lives.
    internal static string CurrentVersionString =>
        IsDevBuild ? "0.0.0-dev" : $"{CurrentVersion.Major}.{CurrentVersion.Minor}.{CurrentVersion.Build}";

    // Local builds aren't stamped with a release tag (see <Version> in the
    // csproj) — they'd otherwise compare as older than every release and
    // offer to "update" a developer's build to the last public one.
    internal static bool IsDevBuild => CurrentVersion.Major == 0 && CurrentVersion.Minor == 0 && CurrentVersion.Build == 0;

    // The exact filename whoever cuts a release is expected to upload as a
    // release asset (matching AssemblyName in the csproj) — see "Building the
    // agent" in the README. Only this exact name enables in-app update;
    // anything else (a zip, a differently-named exe, an older release with no
    // assets at all) just falls back to UpdateUrl, same as before this
    // existed.
    private const string ExeAssetName = "Avalatte.exe";

    // Published next to the exe (see "Releasing" in the README). In-app
    // update is only offered when both are present: SelfUpdater won't swap
    // in a build it can't verify, so a release missing this falls back to the
    // plain "Download update" link.
    private const string ChecksumAssetName = "Avalatte.exe.sha256";

    public bool Available { get; private set; }
    public string? LatestVersion { get; private set; }
    public string? UpdateUrl { get; private set; }
    public string? DownloadUrl { get; private set; }
    public string? ChecksumUrl { get; private set; }

    public async Task CheckAsync()
    {
        if (IsDevBuild) return;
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
            string? Asset(string name) => release.Assets?
                .FirstOrDefault(a => string.Equals(a.Name, name, StringComparison.OrdinalIgnoreCase))?
                .BrowserDownloadUrl;
            var exe = Asset(ExeAssetName);
            var checksum = Asset(ChecksumAssetName);
            if (exe is not null && checksum is not null)
            {
                DownloadUrl = exe;
                ChecksumUrl = checksum;
            }
        }
        catch (Exception)
        {
            // Offline, rate-limited, GitHub unreachable, malformed tag — all
            // just mean no update banner this session, never a hard failure.
        }
    }
}
