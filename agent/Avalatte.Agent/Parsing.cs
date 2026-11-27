using System.Text.RegularExpressions;
using FuzzySharp;

namespace Avalatte.Agent;

/// <summary>Turn OCR text lines into structured portal-tooltip readings. Direct
/// port of avalatte/parsing.py — see that file's comments for the "why"
/// behind each regex/guard; kept unchanged here so behavior doesn't drift.</summary>
public static partial class Parsing
{
    // "4h 32m", "1 h 05 m", "32m", "12m 30s", "0:47:12", "47:12"
    [GeneratedRegex(@"(?:(?<h>\d{1,2})\s*h)?\s*(?:(?<m>\d{1,2})\s*m(?!s))?\s*(?:(?<s>\d{1,2})\s*s)?", RegexOptions.IgnoreCase)]
    private static partial Regex HmsRegex();

    [GeneratedRegex(@"\b(?:(\d{1,2}):)?(\d{1,2}):(\d{2})\b")]
    private static partial Regex ColonRegex();

    // Windows OCR sometimes mangles the "m" unit letter itself (seen misread
    // as "nv", turning "3 h 20 m" into "3 h 20 nv" and silently dropping the
    // minutes since HmsRegex requires a literal "m"). Once "h" anchors it as
    // a duration, don't require a clean unit letter on the following number
    // too. Uses digit lookaround rather than \b so adjacent OCR noise
    // ("!J3 h 20 nv", where "J" glues onto the "3" with no word boundary)
    // doesn't block the match.
    [GeneratedRegex(@"(?<!\d)(?<h>\d{1,2})\s*h\s*(?<m>\d{1,2})(?!\d)", RegexOptions.IgnoreCase)]
    private static partial Regex HmLooseRegex();

    // A Roads portal lives 12-24h (tunnelsystem.json: lifetimemin 43200,
    // lifetimemax 86400), so anything beyond ~a day is a misread, not a portal.
    public static readonly TimeSpan MaxPortalLife = TimeSpan.FromHours(26);

    /// <summary>Extract a remaining-time duration from a tooltip line, or null.</summary>
    public static TimeSpan? ParseDuration(string text)
    {
        var colon = ColonRegex().Match(text);
        if (colon.Success)
        {
            int ch = colon.Groups[1].Success ? int.Parse(colon.Groups[1].Value) : 0;
            var ctd = new TimeSpan(ch, int.Parse(colon.Groups[2].Value), int.Parse(colon.Groups[3].Value));
            return (ctd > TimeSpan.Zero && ctd <= MaxPortalLife) ? ctd : null;
        }

        // Normalize common OCR confusions in time strings only.
        var cleaned = text.Replace('O', '0').Replace('o', '0');
        TimeSpan? best = null;
        foreach (var pattern in new[] { HmsRegex(), HmLooseRegex() })
        {
            foreach (Match m in pattern.Matches(cleaned))
            {
                var hg = m.Groups["h"];
                var mg = m.Groups["m"];
                var sg = m.Groups["s"];
                if (!hg.Success && !mg.Success && !sg.Success) continue;
                int h = hg.Success ? int.Parse(hg.Value) : 0;
                int mi = mg.Success ? int.Parse(mg.Value) : 0;
                int s = sg.Success ? int.Parse(sg.Value) : 0;
                if (h == 0 && mi == 0 && s == 0) continue;
                var td = new TimeSpan(h, mi, s);
                if (td > TimeSpan.Zero && td <= MaxPortalLife && (best is null || td > best))
                    best = td;
            }
        }
        return best;
    }

    [GeneratedRegex(@"\b\d{1,2}\s*:\s*\d{2}(?:\s*:\s*\d{2})?\b|\b\d{1,3}\s*[hms](?:in|ec)?\b", RegexOptions.IgnoreCase)]
    private static partial Regex TimeTokensRegex();

    /// <summary>Remove timer tokens from a line so the rest can be matched as a
    /// zone name — handles tooltips that put the name and timer on one line.
    /// Zone names contain no digits, so this can't damage them.</summary>
    public static string StripTime(string text) =>
        TimeTokensRegex().Replace(text, " ").Trim(' ', '-', '–', '—', '|', ':', '•', '\t');

    // The portal tooltip's header reads "Road of Avalon to <destination>" (or,
    // with the client set to French, "Route(s) d'Avalon vers <destination>" —
    // the apostrophe is optional since OCR sometimes drops it entirely).
    // Windows OCR sometimes keeps the label and name as separate lines (in
    // which case the name alone already matches) and sometimes merges them
    // onto one line — that merge is what made matching fail intermittently,
    // since "road of avalon to soritos-alaitum" only scores ~62 against
    // "soritos-alaitum" (cutoff is 82).
    [GeneratedRegex(@"^\s*(?:roads?\s+of\s+avalon\s+to|routes?\s+d['’]?\s*avalon\s+vers)\s*[:\-–]?\s*", RegexOptions.IgnoreCase)]
    private static partial Regex PortalPrefixRegex();

    /// <summary>Remove a leading "Road(s) of Avalon to"/"Route(s) d'Avalon vers" tooltip label, if present.</summary>
    public static string StripPortalLabel(string text) => PortalPrefixRegex().Replace(text, "").Trim();

    [GeneratedRegex(@"^\s*(?:roads?\s+of\s+avalon\s+to|routes?\s+d['’]?\s*avalon\s+vers)\b", RegexOptions.IgnoreCase)]
    private static partial Regex HeaderLineRegex();

    // The static-map exit popup ("South-East exit to <destination>") shown
    // when hovering an exit arrow on the world map — distinct tooltip shape
    // from the Roads-of-Avalon one above, with no timer of its own since the
    // connection it describes never expires in-game.
    [GeneratedRegex(@"^\s*\S+(?:\s+\S+)?\s+exit\s+to\s*[:\-–]?\s*", RegexOptions.IgnoreCase)]
    private static partial Regex ExitPrefixRegex();

    [GeneratedRegex(@"^\s*\S+(?:\s+\S+)?\s+exit\s+to\b", RegexOptions.IgnoreCase)]
    private static partial Regex ExitHeaderLineRegex();

    /// <summary>Remove a leading "<Direction> exit to" tooltip label, if present.</summary>
    public static string StripExitLabel(string text) => ExitPrefixRegex().Replace(text, "").Trim();

    // The Roads-of-Avalon tooltip shows several timers at once (a queue-wait
    // clock, a "free to use" toll window, and the portal's actual remaining
    // life) — only the "Closes in" one is the portal's TimeLeft. Anchoring on
    // that label avoids grabbing whichever timer happens to sit closest to
    // the destination name. French client: "Se ferme dans" (server/static/
    // i18n.js's own closes_in string), seen in an actual OCR capture
    // truncated to just "Ferme dans" — the optional "se" covers both.
    [GeneratedRegex(@"\b(?:closes?\s+in|(?:se\s+)?ferme\s+dans)\b", RegexOptions.IgnoreCase)]
    private static partial Regex ClosesInRegex();

    // Static-map exits between blue/yellow/red/black zones never expire
    // in-game (no timer is ever shown), but the sync server requires every
    // connection to carry an expires_at. Push a short TTL so a bad reading
    // ages out quickly rather than lingering on the map.
    public static readonly TimeSpan PermanentExitTtl = TimeSpan.FromHours(12);

    // The map-title bar's tier numeral as an isolated OCR word/token (not a
    // substring match — see ExtractMapTitleName). The optional trailing
    // [A-Z]? absorbs a stray letter OCR sometimes glues onto the tier icon
    // ("IV" read as "IVY"), same as Zones.TierPrefixRegex.
    [GeneratedRegex(@"^(?:VIII|VII|VI|IV|III|II|I|V)[A-Z]?$", RegexOptions.IgnoreCase)]
    private static partial Regex TierWordRegex();

    // The trailing HUD clock ("12:50") as an isolated OCR word/token.
    [GeneratedRegex(@"^\d{1,2}:\d{2}$")]
    private static partial Regex ClockWordRegex();

    /// <summary>Whether a single OCR word/token is the map-title bar's tier
    /// roman numeral, isolated (see TierWordRegex) — exposed so Scanner can
    /// find the same word's on-screen position via Windows OCR's word-level
    /// bounding boxes, to anchor a logo-color search past it.</summary>
    public static bool IsTierWord(string word) => TierWordRegex().IsMatch(word);

    /// <summary>Extract just the zone name from a map-title bar OCR line, by
    /// anchoring on the tier roman numeral rather than assuming a fixed pixel
    /// position. The bar's leading cluster (population count, a range, or
    /// nothing at all for Roads zones) varies in on-screen width by zone
    /// type, so no single pixel boundary can separate it from the name
    /// across every layout — but the numeral is always recognized as its own
    /// word regardless of what precedes it, so splitting on it there adapts
    /// automatically. Returns null if no tier word is found (caller should
    /// fall back to fuzzy-matching the whole line instead — this can't
    /// distinguish "OCR didn't see a numeral" from "there wasn't one").</summary>
    public static string? ExtractMapTitleName(string line)
    {
        var words = line.Split(' ', StringSplitOptions.RemoveEmptyEntries);
        var tierIdx = Array.FindIndex(words, TierWordRegex().IsMatch);
        if (tierIdx < 0) return null;

        var nameWords = words.Skip(tierIdx + 1).TakeWhile(w => !ClockWordRegex().IsMatch(w));
        var name = string.Join(' ', nameWords).Trim();
        return name.Length >= 3 ? name : null;
    }

    /// <summary>Match a map-title bar OCR line to a zone: prefer the
    /// tier-anchored name (handles all 3 known layouts uniformly), falling
    /// back to fuzzy-matching the whole line — with and without the trailing
    /// clock stripped — when the anchor isn't found.</summary>
    public static Zone? MatchMapTitleLine(ZoneRegistry registry, string line, int cutoff)
    {
        var name = ExtractMapTitleName(line);
        return (name is not null ? registry.Match(name, cutoff) : null)
            ?? registry.Match(line, cutoff)
            ?? registry.Match(StripTime(line), cutoff);
    }

    /// <summary>Match OCR'd map-title-bar lines to a zone, trying the lines
    /// joined into one string before trying each individually. The title bar
    /// is always a single visual line, so Windows OCR splitting it into
    /// multiple output lines is always a segmentation artifact, never real
    /// content — a real report split "2 VI [icon] Creag Dhor 20:41" into
    /// "VI • Crea" / "hor 20:41", breaking the name mid-word so neither line
    /// alone could match. Falls back to per-line matching in case joining
    /// introduces noise a single real line wouldn't have had.</summary>
    public static Zone? MatchMapTitleLines(ZoneRegistry registry, IReadOnlyList<string> lines, int cutoff)
    {
        if (lines.Count == 0) return null;
        if (lines.Count > 1)
        {
            var joined = MatchMapTitleLine(registry, string.Join(' ', lines), cutoff);
            if (joined is not null) return joined;
        }
        foreach (var line in lines)
        {
            var matched = MatchMapTitleLine(registry, line, cutoff);
            if (matched is not null) return matched;
        }
        return null;
    }

    public sealed record TooltipReading(Zone Destination, TimeSpan TimeLeft);

    /// <summary>Parse OCR lines from a screen crop into a (destination, time-left)
    /// reading. Requires BOTH a confident zone-name match and a duration
    /// somewhere in the lines — this is what makes scanning arbitrary screen
    /// regions safe: random UI text virtually never contains both.</summary>
    public static TooltipReading? ParseTooltip(IReadOnlyList<string> lines, ZoneRegistry registry, int scoreCutoff = 82)
    {
        Zone? dest = null;
        int destLine = 0;
        double bestScore = 0;

        // A wider crop can also catch an unrelated zone name elsewhere on
        // screen (e.g. the current-zone HUD label), which can outscore the
        // real destination on OCR cleanliness alone. Where the "Road of
        // Avalon to" header is visible, trust only its own line and the one
        // right after it — the destination always appears there, merged or
        // on its own line.
        int? headerIdx = null;
        bool isExitHeader = false;
        for (var i = 0; i < lines.Count; i++)
        {
            if (HeaderLineRegex().IsMatch(lines[i])) { headerIdx = i; break; }
            if (ExitHeaderLineRegex().IsMatch(lines[i])) { headerIdx = i; isExitHeader = true; break; }
        }
        var searchIndices = headerIdx is int h0
            ? Enumerable.Range(h0, Math.Min(2, lines.Count - h0))
            : Enumerable.Range(0, lines.Count);

        foreach (var i in searchIndices)
        {
            var line = lines[i];
            var candidates = new[]
            {
                line, StripTime(line),
                StripPortalLabel(line), StripPortalLabel(StripTime(line)),
                StripExitLabel(line), StripExitLabel(StripTime(line)),
            }.Distinct();
            foreach (var candidate in candidates)
            {
                if (candidate.Length < 3) continue;
                var zone = registry.Match(candidate, scoreCutoff);
                if (zone is null) continue;
                if (!zone.IsPortalDestination) continue; // islands, arenas, dungeons… can't be behind a portal
                var score = Fuzz.WeightedRatio(candidate.ToLowerInvariant(), zone.Name.ToLowerInvariant());
                if (score > bestScore) { dest = zone; bestScore = score; destLine = i; }
                break;
            }
        }

        if (dest is null) return null;

        // 1. An explicit "Closes in" line is the portal's actual remaining
        // life — prefer it outright over any other timer on screen (queue
        // wait, toll window, mount cooldown, a clock).
        TimeSpan? chosen = null;
        foreach (var line in lines)
        {
            if (!ClosesInRegex().IsMatch(line)) continue;
            var d = ParseDuration(line);
            if (d is TimeSpan dv) { chosen = dv; break; }
        }

        // 2. The exit-popup format never shows a timer at all — the
        // connection it describes is permanent — so fall back to the
        // bounded default TTL instead of discarding the reading.
        if (chosen is null && isExitHeader) chosen = PermanentExitTtl;

        if (chosen is null)
        {
            var timed = new List<(int i, TimeSpan d)>();
            for (var i = 0; i < lines.Count; i++)
            {
                var d = ParseDuration(lines[i]);
                if (d is TimeSpan dv) timed.Add((i, dv));
            }
            if (timed.Count == 0) return null;

            // 3. Fallback for tooltip shapes without a "Closes in" label:
            // take the timer nearest the destination name, preferring the
            // line at or below it since tooltips read name-first.
            chosen = timed
                .OrderBy(t => Math.Abs(t.i - destLine))
                .ThenBy(t => t.i >= destLine ? 0 : 1)
                .ThenByDescending(t => t.d)
                .First().d;
        }

        return new TooltipReading(dest, chosen.Value);
    }
}
