using Avalatte.Agent;

namespace Avalatte.Agent.Tests;

/// <summary>Ports tests/test_parsing.py's ZoneRegistry.Match cases.</summary>
public class ZonesTests
{
    private static readonly ZoneRegistry Registry = new(new[]
    {
        new Zone { Name = "Qiitun-Qinsom", Type = "TUNNEL_HIGH" },
        new Zone { Name = "Xaves-Hutel", Type = "TUNNEL_ROYAL" },
        new Zone { Name = "Fort Sterling", Type = "PLAYERCITY_SAFEAREA" },
        new Zone { Name = "Bleachskull Desert", Type = "OPENPVP_BLACK_5" },
        new Zone { Name = "Eye of the Forest", Type = "OPENPVP_BLACK_4" },
        new Zone { Name = "Sunny Meadow", Type = "PLAYERISLAND" },
    });

    [Fact]
    public void Match_RejectsGarbage()
    {
        Assert.Null(Registry.Match("axbycz qwerty"));
        Assert.Null(Registry.Match("ab"));
    }

    [Fact]
    public void Match_RejectsPartialFragments()
    {
        // Fragments of a zone name must NOT match the full name (this was
        // the "Eye of the Forest" phantom-connection bug with partial-ratio
        // scoring).
        Assert.Null(Registry.Match("the Forest"));
        Assert.Null(Registry.Match("Forest Wisp"));
        Assert.Null(Registry.Match("Eye of the"));
    }

    [Fact]
    public void Match_AcceptsDecoratedLine()
    {
        // But a full name with tooltip decoration around it still matches.
        var zone = Registry.Match("Eye of the Forest (Black Zone)");
        Assert.NotNull(zone);
        Assert.Equal("Eye of the Forest", zone!.Name);
    }

    [Fact]
    public void Match_StripsHudTierPrefix()
    {
        // The minimap zone label prefixes the name with its tier as a roman
        // numeral ("IV Qiitun-Qinsom"); the bare name must still resolve.
        Assert.Equal("Qiitun-Qinsom", Registry.Match("IV Qiitun-Qinsom")?.Name);
        Assert.Equal("Bleachskull Desert", Registry.Match("VI Bleachskull Desert")?.Name);
    }

    [Fact]
    public void Match_StripsPlayerCountBeforeTierPrefix()
    {
        // The map-title bar on blue/yellow/red/black zones leads with a
        // player count or range before the tier numeral ("37 IV Birchcopse",
        // "31-50 V Hightree Steep") — Roads of Avalon zones show no count
        // ("VI Bleachskull Desert", already covered above).
        var registry = new ZoneRegistry(new[]
        {
            new Zone { Name = "Birchcopse", Type = "OPENPVP" },
            new Zone { Name = "Hightree Steep", Type = "OPENPVP_BLACK_5" },
            new Zone { Name = "Yew Wood", Type = "OPENPVP" },
        });
        Assert.Equal("Birchcopse", registry.Match("37 IV Birchcopse")?.Name);
        Assert.Equal("Hightree Steep", registry.Match("31-50 V Hightree Steep")?.Name);
        Assert.Equal("Yew Wood", registry.Match("1 V Yew Wood")?.Name);
    }

    [Fact]
    public void Match_RecoversNameWhenPrefixIsGarbledBeyondTheTierRegex()
    {
        // Real report: OCR misread "6-15 VII" as "6-1 5 VIR" — a stray
        // space split the range's second number, and "VII" came out as
        // "VIR" — neither of which TierPrefixRegex's exact patterns
        // anticipate, so the prefix never strips. The zone name itself
        // ("Wetgrave Marsh") was read perfectly; suffix-trimming should
        // still find it regardless of what garbage precedes it.
        var registry = new ZoneRegistry(new[]
        {
            new Zone { Name = "Wetgrave Marsh", Type = "OPENPVP_BLACK_7" },
        });
        Assert.Equal("Wetgrave Marsh", registry.Match("6-1 5 VIR Wetgrave Marsh")?.Name);
    }

    [Fact]
    public void Match_StripsTierPrefixWithStrayOcrLetter()
    {
        // Real report: OCR occasionally glues a stray letter onto the tier
        // icon ("IV" read as "IVY"), which used to break the tier-prefix \b
        // check and leave the whole blob too far from the name to fuzzy-match.
        var registry = new ZoneRegistry(new[]
        {
            new Zone { Name = "Oebos-Ixakaum", Type = "TUNNEL_LOW" },
        });
        Assert.Equal("Oebos-Ixakaum", registry.Match("IVY Oebos-lxakaum")?.Name);
    }

    [Fact]
    public void Match_TolerantOfHyphenMisreadAsPeriod()
    {
        // Real report: Windows OCR read "Qiient-In-Tersom" as "Qiient.ln.Terso"
        // at small HUD font sizes — every letter but one came through fine,
        // but the two "-" -> "." misreads alone dropped the score from 90 to
        // 77, just under the 82 cutoff.
        var registry = new ZoneRegistry(new[]
        {
            new Zone { Name = "Qiient-In-Tersom", Type = "TUNNEL_HIGH" },
        });
        Assert.Equal("Qiient-In-Tersom", registry.Match("Qiient.ln.Terso")?.Name);
    }

    [Fact]
    public void AmbiguousMatchIsRefused()
    {
        // Real Roads names often differ by one syllable; a mangled read that
        // sits between two of them must be refused rather than guessed.
        var registry = new ZoneRegistry(new[]
        {
            new Zone { Name = "Settun-Odetum", Type = "TUNNEL_LOW" },
            new Zone { Name = "Settun-Al-Odetum", Type = "TUNNEL_LOW" },
        });
        Assert.Null(registry.Match("Settun-l-Odetum"));
        // …but exact names still resolve to themselves.
        Assert.Equal("Settun-Odetum", registry.Match("Settun-Odetum")?.Name);
        Assert.Equal("Settun-Al-Odetum", registry.Match("Settun-Al-Odetum")?.Name);
    }

    [Fact]
    public void AmbiguousMatchStaysRefusedWithPunctuationStripped()
    {
        // The punctuation-insensitive comparison added for the hyphen/period
        // case above (Match_TolerantOfHyphenMisreadAsPeriod) must not weaken
        // this guard — a real ambiguous OCR read ("Xedtos-EmImsum", scoring
        // 89 vs "Xebos-Emimsum" and 90 vs "Xetitos-Emimsum") stays just as
        // close together with "-" stripped from all three as it is unstripped.
        var registry = new ZoneRegistry(new[]
        {
            new Zone { Name = "Xebos-Emimsum", Type = "TUNNEL_BLACK_LOW" },
            new Zone { Name = "Xetitos-Emimsum", Type = "TUNNEL_BLACK_LOW" },
        });
        Assert.Null(registry.Match("Xedtos-EmImsum"));
    }

    [Fact]
    public void Match_TrailingClockTimeIsHandledViaStripTime()
    {
        // Real report: a wide-enough map-title box also catches a trailing
        // HUD clock ("IV Hurites-Ouaylos   17:51"). Registry.Match alone
        // doesn't strip that; Scanner falls back to Parsing.StripTime first,
        // which this test exercises directly.
        var registry = new ZoneRegistry(new[]
        {
            new Zone { Name = "Hurites-Ouaylos", Type = "TUNNEL_LOW" },
            new Zone { Name = "Cieites-Ugumlos", Type = "TUNNEL_HIGH" },
        });

        foreach (var (raw, expected) in new[]
                 {
                     ("IV Hurites-Ouaylos   17:51", "Hurites-Ouaylos"),
                     ("VI Cieites-Ugumlos   17:52", "Cieites-Ugumlos"),
                 })
        {
            var zone = registry.Match(raw) ?? registry.Match(Parsing.StripTime(raw));
            Assert.NotNull(zone);
            Assert.Equal(expected, zone!.Name);
        }
    }

    [Fact]
    public void IsPortalDestination_MatchesPythonRules()
    {
        Assert.True(new Zone { Name = "A", Type = "TUNNEL_HIGH" }.IsPortalDestination);
        Assert.True(new Zone { Name = "B", Type = "OPENPVP_BLACK_4" }.IsPortalDestination);
        Assert.True(new Zone { Name = "C", Type = "SAFEAREA" }.IsPortalDestination);
        Assert.True(new Zone { Name = "D", Type = "PASSAGE" }.IsPortalDestination);
        Assert.False(new Zone { Name = "E", Type = "PLAYERISLAND" }.IsPortalDestination);
        Assert.False(new Zone { Name = "F", Type = "PLAYERCITY_SAFEAREA" }.IsPortalDestination);
    }
}
