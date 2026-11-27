using Avalatte.Agent;

namespace Avalatte.Agent.Tests;

/// <summary>Ports tests/test_parsing.py's duration/tooltip cases — the
/// acceptance bar for the C# port, since each one encodes a specific
/// real-OCR bug that was already fixed once in the Python client.</summary>
public class ParsingTests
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
    public void ParseDuration_HoursMinutes() =>
        Assert.Equal(new TimeSpan(4, 32, 0), Parsing.ParseDuration("4h 32m"));

    [Fact]
    public void ParseDuration_MinutesOnly() =>
        Assert.Equal(new TimeSpan(0, 47, 0), Parsing.ParseDuration("Time remaining: 47m"));

    [Fact]
    public void ParseDuration_ColonFormat() =>
        Assert.Equal(new TimeSpan(0, 47, 12), Parsing.ParseDuration("0:47:12"));

    [Fact]
    public void ParseDuration_OcrZeroConfusion() =>
        Assert.Equal(new TimeSpan(1, 5, 0), Parsing.ParseDuration("1h 05m"));

    [Fact]
    public void ParseDuration_AcceptsFullPortalLifetime()
    {
        // Roads portals live 12-24h, so long timers must survive parsing. An
        // earlier 12h ceiling silently dropped every freshly-scouted portal.
        Assert.Equal(new TimeSpan(20, 15, 0), Parsing.ParseDuration("20h 15m"));
        Assert.Equal(new TimeSpan(23, 45, 0), Parsing.ParseDuration("23h 45m"));
        Assert.Equal(new TimeSpan(22, 14, 0), Parsing.ParseDuration("Time remaining: 22h 14m"));
    }

    [Fact]
    public void ParseDuration_RejectsImpossibleLifetimes()
    {
        // Beyond a day it's a misread, not a portal.
        Assert.Null(Parsing.ParseDuration("48h 00m"));
        Assert.Null(Parsing.ParseDuration("99h 99m"));
    }

    [Fact]
    public void ParseDuration_SurvivesMangledMinuteUnit() =>
        // Real OCR: "Closes in 3 h 20 m" was misread as "ZCloses!J3 h 20 nv" —
        // the "m" unit letter itself got mangled into "nv", silently dropping
        // the minutes and leaving just 3:00:00.
        Assert.Equal(new TimeSpan(3, 20, 0), Parsing.ParseDuration("ZCloses!J3 h 20 nv"));

    [Fact]
    public void ParseDuration_RejectsPlainText()
    {
        Assert.Null(Parsing.ParseDuration("Qiitun-Qinsom"));
        Assert.Null(Parsing.ParseDuration("Small passage"));
    }

    [Fact]
    public void ParseTooltip_HappyPath()
    {
        var reading = Parsing.ParseTooltip(new[] { "Qiitun-Qinsom", "4h 32m remaining" }, Registry);
        Assert.NotNull(reading);
        Assert.Equal("Qiitun-Qinsom", reading!.Destination.Name);
        Assert.Equal(new TimeSpan(4, 32, 0), reading.TimeLeft);
    }

    [Fact]
    public void ParseTooltip_FuzzyZoneName()
    {
        // OCR mangled the name slightly.
        var reading = Parsing.ParseTooltip(new[] { "Qiitun-Qinsorn", "1h 2m" }, Registry);
        Assert.NotNull(reading);
        Assert.Equal("Qiitun-Qinsom", reading!.Destination.Name);
    }

    [Fact]
    public void PicksTheTimerBelongingToThePortal()
    {
        // The cursor crop can catch other timed text; the portal's own timer
        // is the one next to its destination name, not whichever line
        // happens to be last.
        var reading = Parsing.ParseTooltip(
            new[] { "Qiitun-Qinsom", "Portal closes in 6h 12m", "Mount cooldown 45s" }, Registry);
        Assert.NotNull(reading);
        Assert.Equal(new TimeSpan(6, 12, 0), reading!.TimeLeft);
    }

    [Fact]
    public void PrefersTimerBelowTheZoneNameOnATie()
    {
        // Tooltips read name-first, so on equal distance the line after wins.
        var reading = Parsing.ParseTooltip(new[] { "Buff: 10m", "Qiitun-Qinsom", "6h 12m" }, Registry);
        Assert.NotNull(reading);
        Assert.Equal(new TimeSpan(6, 12, 0), reading!.TimeLeft);
    }

    [Fact]
    public void TimerOnTheSameLineAsTheName()
    {
        var reading = Parsing.ParseTooltip(new[] { "Qiitun-Qinsom — 3h 07m", "Roads of Avalon" }, Registry);
        Assert.NotNull(reading);
        Assert.Equal(new TimeSpan(3, 7, 0), reading!.TimeLeft);
    }

    [Fact]
    public void PortalLabelMergedOntoTheNameLine()
    {
        // Real tooltips read "Road of Avalon to <name>"; Windows OCR
        // sometimes merges the label and name onto one line, which used to
        // drop the match because "road of avalon to qiitun-qinsom" barely
        // resembles the bare zone name under whole-string fuzzy scoring.
        var reading = Parsing.ParseTooltip(
            new[] { "Road of Avalon to Qiitun-Qinsom", "Closes in 1 h 28 m" }, Registry);
        Assert.NotNull(reading);
        Assert.Equal("Qiitun-Qinsom", reading!.Destination.Name);
        Assert.Equal(new TimeSpan(1, 28, 0), reading.TimeLeft);
    }

    [Fact]
    public void PortalLabelAndClosesIn_FrenchClient()
    {
        // Real report: an actual capture with the game client set to French
        // read "Route d'Avalon vers <name>" / "Ferme dans <time>" instead of
        // the English "Road of Avalon to" / "Closes in" — neither was
        // recognized, so the header window and the "Closes in" timer
        // preference were both silently inactive.
        var reading = Parsing.ParseTooltip(
            new[] { "Route d'Avalon vers Qiitun-Qinsom", "Ferme dans 1 h 28 m" }, Registry);
        Assert.NotNull(reading);
        Assert.Equal("Qiitun-Qinsom", reading!.Destination.Name);
        Assert.Equal(new TimeSpan(1, 28, 0), reading.TimeLeft);
    }

    [Fact]
    public void PortalLabelAndNameOnSeparateLinesStillWorks()
    {
        var reading = Parsing.ParseTooltip(
            new[] { "Road of Avalon to", "Qiitun-Qinsom", "Closes in 1 h 28 m" }, Registry);
        Assert.NotNull(reading);
        Assert.Equal("Qiitun-Qinsom", reading!.Destination.Name);
    }

    [Fact]
    public void ParseTooltip_RequiresBothParts()
    {
        Assert.Null(Parsing.ParseTooltip(new[] { "Qiitun-Qinsom" }, Registry));
        Assert.Null(Parsing.ParseTooltip(new[] { "4h 32m" }, Registry));
        Assert.Null(Parsing.ParseTooltip(new[] { "random ui text", "inventory" }, Registry));
    }

    [Fact]
    public void IgnoresALookalikeZoneNameOutsideTheHeaderWindow()
    {
        // A wider crop can also catch an unrelated zone name elsewhere in
        // the UI (e.g. a current-zone HUD label). When the "Road of Avalon
        // to" header is present, only its own line and the next one should
        // be trusted for the destination, even if the stray line's OCR
        // happens to score higher.
        var registry = new ZoneRegistry(new[]
        {
            new Zone { Name = "Secent-Si-Qinsas", Type = "TUNNEL_HIDEOUT" },
            new Zone { Name = "Hiros-Exozlos", Type = "TUNNEL_BLACK_LOW" },
        });
        var reading = Parsing.ParseTooltip(
            new[]
            {
                "Road of Avalon to",
                "Secent-Sl-Qinsas", // garbled but still the real destination
                "Closes in 3 h 20 m",
                "FPS: 99",
                "VIV Hiros-Exozlos", // unrelated HUD zone label, cleaner OCR
            },
            registry);
        Assert.NotNull(reading);
        Assert.Equal("Secent-Si-Qinsas", reading!.Destination.Name);
    }

    [Fact]
    public void ParseTooltip_PrefersClosesInOverOtherTimersOnTheTooltip()
    {
        // Real Road of Avalon tooltip: a queue-wait clock, a "free to use"
        // toll window, and the portal's actual life all show at once, with
        // the queue-wait clock sitting closest to the name. Only "Closes in"
        // is the portal's real TimeLeft.
        var reading = Parsing.ParseTooltip(
            new[]
            {
                "Road of Avalon to Qiitun-Qinsom",
                "01:21",
                "Free to use 6 m 29 s",
                "Closes in 13 h 43 m",
            },
            Registry);
        Assert.NotNull(reading);
        Assert.Equal("Qiitun-Qinsom", reading!.Destination.Name);
        Assert.Equal(new TimeSpan(13, 43, 0), reading.TimeLeft);
    }

    [Fact]
    public void ParseTooltip_ExitPopupUsesPermanentExitTtl()
    {
        // The static-map exit popup ("<Direction> exit to <name>") shown on
        // hover has no timer at all — the connection never expires in-game —
        // so it should still produce a reading, using the default TTL.
        var registry = new ZoneRegistry(new[]
        {
            new Zone { Name = "Watchwood Bluffs", Type = "OPENPVP_BLACK_4" },
        });
        var reading = Parsing.ParseTooltip(
            new[] { "South-East exit to", "Watchwood Bluffs", "Tier", "Biome", "Zone Type" }, registry);
        Assert.NotNull(reading);
        Assert.Equal("Watchwood Bluffs", reading!.Destination.Name);
        Assert.Equal(Parsing.PermanentExitTtl, reading.TimeLeft);
    }

    [Fact]
    public void ParseTooltip_ExitPopupMergedLabelStillMatches()
    {
        var registry = new ZoneRegistry(new[]
        {
            new Zone { Name = "Hightree Dale", Type = "OPENPVP_BLACK_4" },
        });
        var reading = Parsing.ParseTooltip(
            new[] { "South-East exit to Hightree Dale", "Tier", "Biome", "Zone Type" }, registry);
        Assert.NotNull(reading);
        Assert.Equal("Hightree Dale", reading!.Destination.Name);
        Assert.Equal(Parsing.PermanentExitTtl, reading.TimeLeft);
    }

    [Fact]
    public void ParseTooltip_RejectsNonDestinationZones()
    {
        // Player islands etc. can never be behind a Roads portal, even with
        // a duration nearby (e.g. island tooltip + a buff timer on screen).
        Assert.Null(Parsing.ParseTooltip(new[] { "Sunny Meadow", "30m" }, Registry));
        // City zones are not portal destinations either.
        Assert.Null(Parsing.ParseTooltip(new[] { "Fort Sterling", "1h 10m" }, Registry));
    }

    [Fact]
    public void ExtractMapTitleName_BlueYellowRedZoneLayout() =>
        Assert.Equal("Birchcopse", Parsing.ExtractMapTitleName("37 IV Birchcopse 12:50"));

    [Fact]
    public void ExtractMapTitleName_BlackZoneRangeLayout() =>
        Assert.Equal("Hightree Steep", Parsing.ExtractMapTitleName("31-50 V Hightree Steep 12:43"));

    [Fact]
    public void ExtractMapTitleName_AvalonianZoneLayoutHasNoCount() =>
        // No player count/range at all before the tier — the anchor still
        // finds the right split without needing to know that in advance.
        Assert.Equal("Fynes-Unavtum", Parsing.ExtractMapTitleName("VI Fynes-Unavtum 12:45"));

    [Fact]
    public void ExtractMapTitleName_WorksWithoutATrailingClock() =>
        Assert.Equal("Fynes-Unavtum", Parsing.ExtractMapTitleName("VI Fynes-Unavtum"));

    [Fact]
    public void ExtractMapTitleName_ReturnsNullWhenNoTierWordIsFound() =>
        Assert.Null(Parsing.ExtractMapTitleName("random ui text"));

    [Fact]
    public void MatchMapTitleLine_HandlesAllThreeLayoutsOnTheSameRegistry()
    {
        // The 3 known map-title bar layouts: blue/yellow/red zones show a
        // player count, black zones show a range, Avalonian zones show
        // neither — all before the same tier+icon+name+clock shape, with the
        // leading cluster's on-screen width varying by layout. Anchoring on
        // the tier word resolves all three the same way a fixed pixel crop
        // boundary couldn't.
        var registry = new ZoneRegistry(new[]
        {
            new Zone { Name = "Birchcopse", Type = "OPENPVP" },
            new Zone { Name = "Hightree Steep", Type = "OPENPVP_BLACK_5" },
            new Zone { Name = "Fynes-Unavtum", Type = "TUNNEL_HIGH" },
        });

        Assert.Equal("Birchcopse", Parsing.MatchMapTitleLine(registry, "37 IV Birchcopse 12:50", 82)?.Name);
        Assert.Equal("Hightree Steep", Parsing.MatchMapTitleLine(registry, "31-50 V Hightree Steep 12:43", 82)?.Name);
        Assert.Equal("Fynes-Unavtum", Parsing.MatchMapTitleLine(registry, "VI Fynes-Unavtum 12:45", 82)?.Name);
    }

    [Fact]
    public void MatchMapTitleLine_FallsBackWhenTierWordIsntIsolated()
    {
        // Real report: OCR misread "6-15 VII" as "6-1 5 VIR" — a stray space
        // split the range and mangled the numeral, so it's no longer an
        // isolated tier word and ExtractMapTitleName can't anchor on it.
        // MatchMapTitleLine still recovers the name via the whole-line
        // fuzzy-match fallback (Zones.TierPrefixRegex's suffix-trimming).
        var registry = new ZoneRegistry(new[]
        {
            new Zone { Name = "Wetgrave Marsh", Type = "OPENPVP_BLACK_7" },
        });
        Assert.Equal("Wetgrave Marsh", Parsing.MatchMapTitleLine(registry, "6-1 5 VIR Wetgrave Marsh", 82)?.Name);
    }

    [Fact]
    public void MatchMapTitleLines_JoinsASplitLineBeforeMatching()
    {
        // Real capture: "2 [icon] VI [icon] Creag Dhor 20:41" is one visual
        // line, but Windows OCR split it into two output lines mid-word,
        // which used to make the title bar fail to match at all even though
        // every character was actually read correctly.
        var registry = new ZoneRegistry(new[]
        {
            new Zone { Name = "Creag Dhor", Type = "OPENPVP" },
        });
        var matched = Parsing.MatchMapTitleLines(registry, new[] { "VI • Crea", "hor 20:41" }, 82);
        Assert.Equal("Creag Dhor", matched?.Name);
    }

    [Fact]
    public void MatchMapTitleLines_StillMatchesASingleCleanLine()
    {
        var registry = new ZoneRegistry(new[]
        {
            new Zone { Name = "Birchcopse", Type = "OPENPVP" },
        });
        var matched = Parsing.MatchMapTitleLines(registry, new[] { "37 IV Birchcopse 12:50" }, 82);
        Assert.Equal("Birchcopse", matched?.Name);
    }

    [Fact]
    public void MatchMapTitleLines_NullOnNoLines() =>
        Assert.Null(Parsing.MatchMapTitleLines(Registry, Array.Empty<string>(), 82));

    [Fact]
    public void IsTierWord_MatchesIsolatedRomanNumeralsOnly()
    {
        Assert.True(Parsing.IsTierWord("VI"));
        Assert.True(Parsing.IsTierWord("IV"));
        Assert.True(Parsing.IsTierWord("IVY")); // stray OCR letter glued on, same tolerance as TierPrefixRegex
        Assert.False(Parsing.IsTierWord("Creag"));
        Assert.False(Parsing.IsTierWord("6-15"));
    }
}
