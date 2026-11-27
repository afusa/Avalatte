using System.Drawing;

namespace Avalatte.Agent;

/// <summary>Locates the map-title bar's zone-color diamond logo by its flat
/// fill color, so the icon (and whatever precedes it) can be cropped away
/// before re-OCRing just the name+time — a fallback used only when the
/// normal full-line OCR/match already failed (see Scanner.ScanOnceAsync).
///
/// Colors sampled directly from real captures: a black/Avalonian-zone logo
/// reads as a near-black navy diamond (e.g. RGB (13,13,20), (27,27,41)); a
/// red-zone logo reads as pure saturated red (e.g. RGB (255,10,0),
/// (127,5,0)). Both are flat-shaded game UI graphics with no lighting, so a
/// loose color rule is enough — no need for an exact-distance template.
///
/// Color alone can't tell this logo apart from the leading pop-count badge
/// icon, which uses a similarly dark fill — real captures showed the badge's
/// border matching the same "near-black navy" rule. That's why callers must
/// pass searchFrom: the tier numeral's on-screen position (from OCR's
/// word-level boxes, which — unlike the icons — Windows OCR reads reliably).
/// The badge always sits before the tier numeral and the diamond always sits
/// right after it, so restricting the search to x >= searchFrom rules the
/// badge out structurally instead of needing color to do it.</summary>
public static class LogoDetector
{
    // Shorter runs are anti-aliasing/text-stroke noise, not the icon itself
    // (real samples measured ~10-20px wide).
    private const int MinRunWidth = 6;

    // Small margin past the detected edge, same spirit as CropRectFraction's
    // padding — avoids clipping the first character of the name.
    private const int RightMargin = 3;

    private static bool IsBlackZoneLogo(Color c)
    {
        var max = Math.Max(c.R, Math.Max(c.G, c.B));
        return max < 60 && c.B > c.R && c.B > c.G && c.B - Math.Max(c.R, c.G) >= 4;
    }

    private static bool IsRedZoneLogo(Color c) =>
        c.R > 80 && c.G < 45 && c.B < 45 && c.R > 3 * Math.Max(c.G, c.B);

    private static bool IsLogoColor(Color c) => IsBlackZoneLogo(c) || IsRedZoneLogo(c);

    /// <summary>Returns the x-coordinate just past the first qualifying
    /// logo-colored run at or after <paramref name="searchFrom"/>, or null if
    /// none was found. The *first* run (not the widest/most-saturated) is
    /// deliberate: the diamond always sits immediately after the tier word,
    /// so the first match at or after that point is structurally guaranteed
    /// to be it, regardless of what other logo-colored noise might exist
    /// deeper in the name/time text.</summary>
    public static int? FindLogoRightEdge(Bitmap crop, int searchFrom = 0)
    {
        var w = crop.Width;
        var h = crop.Height;
        searchFrom = Math.Clamp(searchFrom, 0, w);

        var runStart = -1;
        for (var x = searchFrom; x < w; x++)
        {
            var columnMatches = false;
            for (var y = 0; y < h; y++)
            {
                if (!IsLogoColor(crop.GetPixel(x, y))) continue;
                columnMatches = true;
                break;
            }

            if (columnMatches)
            {
                if (runStart < 0) runStart = x;
            }
            else if (runStart >= 0)
            {
                if (x - runStart >= MinRunWidth) return Math.Min(w, x + RightMargin);
                runStart = -1;
            }
        }

        if (runStart >= 0 && w - runStart >= MinRunWidth) return w;
        return null;
    }
}
