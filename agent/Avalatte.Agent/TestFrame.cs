using System.Drawing;

namespace Avalatte.Agent;

/// <summary>`Avalatte.Agent.exe test-frame screenshot.png` — offline OCR/parse
/// debug on a saved screenshot. Direct port of avalatte/cli.py's
/// cmd_test_frame: run OCR + parsing on a saved image and show exactly what
/// was read, without needing the server, the game, or the local web page.</summary>
public static class TestFrame
{
    public static async Task<int> RunAsync(string imagePath, ZoneRegistry registry, AgentConfig config)
    {
        Bitmap image;
        try
        {
            image = new Bitmap(imagePath);
        }
        catch (Exception ex)
        {
            Console.Error.WriteLine($"Could not read image: {imagePath} ({ex.Message})");
            return 1;
        }
        using var _ = image;

        var ocr = new Ocr();
        var lines = await ocr.LinesAsync(image);
        Console.WriteLine($"OCR found {lines.Count} lines:");
        for (var i = 0; i < lines.Count; i++)
        {
            var line = lines[i];
            var zone = registry.Match(line, config.ZoneMatchCutoff);
            var dur = Parsing.ParseDuration(line);
            var notes = new List<string>();
            if (zone is not null)
                notes.Add($"zone={zone.Name}" + (zone.IsPortalDestination ? "" : " (NOT a portal destination)"));
            if (dur is TimeSpan d)
                notes.Add($"duration={d}");
            Console.WriteLine($"  [{i}] \"{line}\"" + (notes.Count > 0 ? $"   <- {string.Join(", ", notes)}" : ""));
        }

        var reading = Parsing.ParseTooltip(lines, registry, config.ZoneMatchCutoff);
        if (reading is not null)
        {
            Console.WriteLine($"\nPARSED: destination={reading.Destination.Name} time_left={reading.TimeLeft}");
            var timers = lines
                .Select((l, i) => (i, d: Parsing.ParseDuration(l)))
                .Where(t => t.d is not null)
                .ToList();
            if (timers.Count > 1)
            {
                var desc = string.Join(", ", timers.Select(t => $"line {t.i}={t.d}"));
                Console.WriteLine($"  ({timers.Count} timers were on screen: {desc} — the one nearest the zone name was used)");
            }
        }
        else
        {
            Console.WriteLine("\nNo (zone + timer) tooltip parsed from this frame.");
        }
        return 0;
    }
}
