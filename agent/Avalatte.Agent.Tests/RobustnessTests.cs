using Avalatte.Agent;

namespace Avalatte.Agent.Tests;

public class WindowProcessMatchTests
{
    [Theory]
    [InlineData("Albion-Online")]
    [InlineData("albion-online")]
    public void TheGameClientWins(string name) =>
        Assert.Equal(Capture.WindowProcessMatch.Game, Capture.ClassifyWindowProcess(name));

    [Fact]
    public void TheLauncherIsOnlyAFallback() =>
        Assert.Equal(Capture.WindowProcessMatch.Unknown, Capture.ClassifyWindowProcess("AlbionLauncher"));

    [Theory]
    [InlineData("chrome")]
    [InlineData("msedge")]
    [InlineData("Discord")]
    [InlineData("Code")]
    [InlineData("Avalatte")]
    public void BrowsersEditorsAndChatAreNeverPicked(string name) =>
        Assert.Equal(Capture.WindowProcessMatch.Excluded, Capture.ClassifyWindowProcess(name));

    [Theory]
    [InlineData(null)]
    [InlineData("SomeFutureClientName")]
    public void UnknownProcessesStillWorkAsBefore(string? name) =>
        Assert.Equal(Capture.WindowProcessMatch.Unknown, Capture.ClassifyWindowProcess(name));
}

public class ChecksumParsingTests
{
    private const string Digest = "3f786850e387550fdab836ed7e6dc881de23001b3f786850e387550fdab836ed";

    [Fact]
    public void BareDigestParses() => Assert.Equal(Digest, SelfUpdater.ParseChecksum(Digest + "\n"));

    [Fact]
    public void Sha256sumStyleLineParses() => Assert.Equal(Digest, SelfUpdater.ParseChecksum($"{Digest}  Avalatte.exe"));

    [Fact]
    public void UppercaseGetFileHashOutputParses() =>
        Assert.Equal(Digest.ToUpperInvariant(), SelfUpdater.ParseChecksum(Digest.ToUpperInvariant()));

    [Fact]
    public void GarbageHasNoDigest() => Assert.Null(SelfUpdater.ParseChecksum("Not Found"));
}

public class ConfigLoadTests
{
    [Fact]
    public void UnreadableConfigIsSetAsideAndDefaultsAreUsed()
    {
        var path = AgentConfig.ConfigPath;
        var dir = Path.GetDirectoryName(path)!;
        var hadOriginal = File.Exists(path);
        var original = hadOriginal ? File.ReadAllText(path) : null;
        try
        {
            File.WriteAllText(path, "{ \"playerName\": \"Alice\", oops");

            var cfg = AgentConfig.Load();

            Assert.Equal("", cfg.PlayerName);
            Assert.Contains(AgentConfig.LoadWarnings, w => w.Contains("unreadable"));
            Assert.NotEmpty(Directory.GetFiles(dir, "avalatte-agent.json.bad-*"));
            // ...and what got written back is loadable again.
            Assert.Equal("", AgentConfig.Load().PlayerName);
        }
        finally
        {
            foreach (var bad in Directory.GetFiles(dir, "avalatte-agent.json.bad-*")) File.Delete(bad);
            if (hadOriginal) File.WriteAllText(path, original!);
            else File.Delete(path);
        }
    }

    [Fact]
    public void SaveLeavesNoTempFileBehind()
    {
        var path = AgentConfig.ConfigPath;
        var hadOriginal = File.Exists(path);
        var original = hadOriginal ? File.ReadAllText(path) : null;
        try
        {
            new AgentConfig { PlayerName = "Bob" }.Save();
            Assert.False(File.Exists(path + ".tmp"));
            Assert.Equal("Bob", AgentConfig.Load().PlayerName);
        }
        finally
        {
            if (hadOriginal) File.WriteAllText(path, original!);
            else File.Delete(path);
        }
    }
}

public class ServerUrlTests
{
    [Theory]
    [InlineData("https://map.example.com", "https://map.example.com")]
    [InlineData("https://map.example.com/", "https://map.example.com")]
    [InlineData("  https://Map.Example.com:8443/ ", "https://map.example.com:8443")]
    [InlineData("http://localhost:8420", "http://localhost:8420")]
    [InlineData("http://127.0.0.1:8420", "http://127.0.0.1:8420")]
    [InlineData("http://192.168.1.20:8420", "http://192.168.1.20:8420")]
    [InlineData("http://10.0.0.5", "http://10.0.0.5")]
    public void UsableAddressesAreNormalizedToAnOrigin(string raw, string expected) =>
        Assert.Equal(expected, AgentConfig.NormalizeServerUrl(raw));

    [Theory]
    [InlineData("map.example.com")]
    [InlineData("http://map.example.com")]
    [InlineData("http://8.8.8.8")]
    [InlineData("https://map.example.com/sub")]
    [InlineData("https://map.example.com/?x=1")]
    [InlineData("https://user:pw@map.example.com")]
    [InlineData("ftp://map.example.com")]
    public void UnusableAddressesAreRejected(string raw) =>
        Assert.Null(AgentConfig.NormalizeServerUrl(raw));

    [Fact]
    public void NoOverrideMeansTheDefaultServer()
    {
        var cfg = new AgentConfig();
        cfg.ApplyServerUrlRules(new List<string>());
        Assert.Equal(AgentConfig.DefaultServerUrl, cfg.ServerUrl);
        Assert.False(cfg.IsCustomServer);
    }

    [Fact]
    public void SpelledOutDefaultIsNotACustomServer()
    {
        var cfg = new AgentConfig { ServerUrlOverride = AgentConfig.DefaultServerUrl + "/" };
        cfg.ApplyServerUrlRules(new List<string>());
        Assert.False(cfg.IsCustomServer);
        Assert.Null(cfg.ServerUrlOverride); // so it isn't written back to the file
    }

    [Fact]
    public void ValidOverrideIsUsedAndFlagged()
    {
        var cfg = new AgentConfig { ServerUrlOverride = "https://guild.example.com/" };
        cfg.ApplyServerUrlRules(new List<string>());
        Assert.Equal("https://guild.example.com", cfg.ServerUrl);
        Assert.True(cfg.IsCustomServer);
    }

    [Fact]
    public void InvalidOverrideFallsBackToTheDefaultWithAWarning()
    {
        var warnings = new List<string>();
        var cfg = new AgentConfig { ServerUrlOverride = "http://guild.example.com" };
        cfg.ApplyServerUrlRules(warnings);
        Assert.Equal(AgentConfig.DefaultServerUrl, cfg.ServerUrl);
        Assert.Single(warnings);
    }

    [Fact]
    public void DefaultServerIsNotWrittenToTheConfigFile()
    {
        var json = System.Text.Json.JsonSerializer.Serialize(new AgentConfig(), AgentJsonContext.Default.AgentConfig);
        Assert.DoesNotContain("serverUrl", json);

        var custom = new AgentConfig { ServerUrlOverride = "https://guild.example.com" };
        var customJson = System.Text.Json.JsonSerializer.Serialize(custom, AgentJsonContext.Default.AgentConfig);
        Assert.Contains("\"serverUrl\": \"https://guild.example.com\"", customJson);
    }

    [Fact]
    public void OldConfigFilesStillLoadTheirServerUrl()
    {
        var cfg = System.Text.Json.JsonSerializer.Deserialize(
            "{\"ServerUrl\": \"https://guild.example.com\"}", AgentJsonContext.Default.AgentConfig)!;
        Assert.Equal("https://guild.example.com", cfg.ServerUrlOverride);
    }
}

public class EmbeddedDashboardTests
{
    [Theory]
    [InlineData("index.html")]
    [InlineData("i18n.js")]
    [InlineData("i18n-core.js")] // linked in from server/static, shared with the web map
    public void DashboardFileIsServedFromTheExe(string path)
    {
        var provider = new Microsoft.Extensions.FileProviders.ManifestEmbeddedFileProvider(
            typeof(AgentConfig).Assembly, "wwwroot");
        Assert.True(provider.GetFileInfo(path).Exists);
    }
}
