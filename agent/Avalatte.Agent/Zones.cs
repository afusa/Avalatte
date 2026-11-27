using System.Text.Json;
using System.Text.RegularExpressions;
using FuzzySharp;
using FuzzySharp.SimilarityRatio;
using FuzzySharp.SimilarityRatio.Scorer.StrategySensitive;

namespace Avalatte.Agent;

/// <summary>A zone name + type, enough for the agent's own OCR matching. Chest/
/// resource/dungeon detail lives only in the web page now (server-side), so
/// unlike the old Python client this doesn't carry that data at all.</summary>
public sealed class Zone
{
    public required string Name { get; init; }
    public required string Type { get; init; }

    /// <summary>Can a Roads portal lead here? Roads zones and open-world zones
    /// only — islands, arenas, dungeons, expeditions etc. are never
    /// destinations.</summary>
    public bool IsPortalDestination
    {
        get
        {
            var t = Type.ToUpperInvariant();
            return t.StartsWith("TUNNEL") || t.StartsWith("OPENPVP") || t.StartsWith("SAFEAREA") || t.StartsWith("PASSAGE");
        }
    }
}

/// <summary>Registry of Albion zone names, with fuzzy matching for OCR output.
/// Direct port of avalatte/zones.py's ZoneRegistry — see that file's comments
/// for the "why" behind each guard.</summary>
public sealed partial class ZoneRegistry
{
    private readonly List<string> _names;
    private readonly Dictionary<string, Zone> _byLower;

    public ZoneRegistry(IEnumerable<Zone> zones)
    {
        var list = zones.ToList();
        _names = list.Select(z => z.Name).ToList();
        _byLower = new Dictionary<string, Zone>(StringComparer.Ordinal);
        foreach (var z in list) _byLower.TryAdd(z.Name.ToLowerInvariant(), z);
    }

    /// <summary>Reads the zone list embedded into this assembly (see the
    /// EmbeddedResource item in the csproj) rather than a loose file next to
    /// the exe — the list is baked in at build time, so a normal self-update
    /// (which only swaps the exe) always carries the matching zone list with
    /// it.</summary>
    public static ZoneRegistry Load()
    {
        using var stream = typeof(ZoneRegistry).Assembly.GetManifestResourceStream("zones.json")
            ?? throw new InvalidOperationException("Embedded zones.json resource not found.");
        using var doc = JsonDocument.Parse(stream);
        var zones = new List<Zone>();
        foreach (var el in doc.RootElement.EnumerateArray())
        {
            if (!el.TryGetProperty("name", out var nameEl) || nameEl.ValueKind != JsonValueKind.String) continue;
            var name = nameEl.GetString();
            if (string.IsNullOrWhiteSpace(name)) continue;
            var type = el.TryGetProperty("type", out var typeEl) && typeEl.ValueKind == JsonValueKind.String
                ? typeEl.GetString() ?? ""
                : "";
            zones.Add(new Zone { Name = name, Type = type });
        }
        return new ZoneRegistry(zones);
    }

    public Zone? Get(string name) => _byLower.GetValueOrDefault(name.ToLowerInvariant());

    // Many real Roads names differ by one syllable ("Settun-Odetum" vs
    // "Settun-Al-Odetum"), so a near-tie between two candidates means we
    // cannot tell which one the OCR saw. Reject rather than guess wrong.
    private const double AmbiguityMargin = 6.0;

    // Leading roman-numeral tier shown before a zone name in some HUD
    // elements ("IV Hilitos-Aiigaum"), optionally preceded by a player
    // count or range on the map-title bar ("37 IV Birchcopse", "31-50 V
    // Hightree Steep" — blue/yellow/red/black zones show that count, Roads
    // of Avalon zones don't). Longest-first so "VI"/"VIII" aren't cut short
    // by an earlier partial alternative; \b prevents "V" from matching
    // inside "VI". The optional trailing [A-Z]? absorbs a stray letter OCR
    // sometimes glues onto the tier icon (e.g. "IVY" for "IV").
    [GeneratedRegex(@"^\s*(?:\d{1,3}(?:-\d{1,3})?\s+)?(?:VIII|VII|VI|IV|III|II|I|V)[A-Z]?\b[\s:.\-–]*", RegexOptions.IgnoreCase)]
    private static partial Regex TierPrefixRegex();

    [GeneratedRegex(@"[|:•(\[]|\s[-–]\s")]
    private static partial Regex SplitDelimitersRegex();

    // Zone names use "-" purely as a cosmetic word separator ("Qiient-In-
    // Tersom"), but Windows OCR doesn't always read that separator as a
    // hyphen — seen misread as "." at small HUD font sizes, turning
    // "Qiient-In-Tersom" into "Qiient.ln.Terso" and dropping its score from
    // 90 to 77 (below the default 82 cutoff) even though every letter but
    // one was read correctly. Comparing both sides with all punctuation
    // stripped catches this without weakening the ambiguity guard below —
    // genuinely ambiguous names (e.g. "Xebos-Emimsum" vs "Xetitos-Emimsum")
    // stay just as close together stripped as they are unstripped.
    [GeneratedRegex(@"[^a-zA-Z0-9]")]
    private static partial Regex PunctuationRegex();

    /// <summary>Best fuzzy match for an OCR'd string, or null if uncertain.
    ///
    /// Uses strict full-string ratio (NOT partial matching): a fragment like
    /// "...the forest" must not match "Eye of the Forest". To still handle
    /// decorated lines ("Casos-Aiagsum (Roads of Avalon)"), the line is also
    /// split on common delimiters and each piece tried on its own. A match is
    /// only returned if it beats every other candidate by AmbiguityMargin.</summary>
    public Zone? Match(string text, int scoreCutoff = 82)
    {
        text = text.Trim();
        if (text.Length < 3 || _names.Count == 0) return null;
        if (_byLower.TryGetValue(text.ToLowerInvariant(), out var exact)) return exact;

        var pieces = new HashSet<string> { text };
        foreach (var raw in SplitDelimitersRegex().Split(text))
        {
            var piece = raw.Trim(' ', ')', ']');
            if (piece.Length >= 3) pieces.Add(piece);
        }
        foreach (var piece in pieces.ToList())
        {
            var stripped = TierPrefixRegex().Replace(piece, "");
            if (stripped != piece && stripped.Length >= 3) pieces.Add(stripped);
        }

        // Real OCR errors in the tier/count prefix don't always match
        // TierPrefixRegex's exact patterns — a misread roman numeral ("VII"
        // as "VIR"), or a stray space splitting a number ("6-15" as
        // "6-1 5") — but the zone name itself is usually read cleanly.
        // Trying every whitespace-token suffix gives the real name a shot on
        // its own regardless of how garbled whatever precedes it is.
        foreach (var piece in pieces.ToList())
        {
            var tokens = piece.Split(' ', StringSplitOptions.RemoveEmptyEntries);
            for (var i = 1; i < tokens.Length; i++)
            {
                var suffix = string.Join(' ', tokens[i..]);
                if (suffix.Length >= 3) pieces.Add(suffix);
            }
        }

        string? bestName = null;
        double bestScore = 0;
        double runnerUp = 0;

        void ScoreAgainst(string query, Func<string, string> processor)
        {
            var results = Process
                .ExtractTop(query, _names, processor, ScorerCache.Get<DefaultRatioScorer>(), limit: 5, cutoff: 0)
                .Where(r => r.Score >= scoreCutoff);
            foreach (var r in results)
            {
                if (r.Score > bestScore)
                {
                    if (bestName is not null && r.Value != bestName) runnerUp = Math.Max(runnerUp, bestScore);
                    bestName = r.Value;
                    bestScore = r.Score;
                }
                else if (r.Value != bestName)
                {
                    runnerUp = Math.Max(runnerUp, r.Score);
                }
            }
        }

        foreach (var piece in pieces)
        {
            if (_byLower.TryGetValue(piece.ToLowerInvariant(), out var exactPiece)) return exactPiece;

            ScoreAgainst(piece, s => s.ToLowerInvariant());

            var stripped = PunctuationRegex().Replace(piece, "");
            if (stripped.Length >= 3 && stripped != piece)
                ScoreAgainst(stripped, s => PunctuationRegex().Replace(s, "").ToLowerInvariant());
        }

        if (bestName is null || bestScore - runnerUp < AmbiguityMargin) return null;
        return _byLower[bestName.ToLowerInvariant()];
    }
}
