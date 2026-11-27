using System.Drawing;
using Avalatte.Agent;

namespace Avalatte.Agent.Tests;

/// <summary>Exercises the pixel-color logo scan against small synthetic
/// bitmaps (same approach as CaptureTests) rather than real screenshots, so
/// the expected edge is exact and doesn't depend on OS OCR output. Reference
/// colors match real captures — see LogoDetector's doc comment.</summary>
public class LogoDetectorTests
{
    private const int Height = 28;

    private static Bitmap MakeCrop(int width, Color background, (int x0, int x1, Color color)? block = null)
    {
        var bmp = new Bitmap(width, Height);
        using var g = Graphics.FromImage(bmp);
        g.Clear(background);
        if (block is var (x0, x1, color))
        {
            using var brush = new SolidBrush(color);
            g.FillRectangle(brush, x0, 0, x1 - x0, Height);
        }
        return bmp;
    }

    [Fact]
    public void FindsARedZoneLogo()
    {
        using var bmp = MakeCrop(200, Color.Beige, (80, 100, Color.FromArgb(255, 10, 0)));
        var edge = LogoDetector.FindLogoRightEdge(bmp);
        Assert.Equal(103, edge); // block ends at 100, +3px margin
    }

    [Fact]
    public void FindsABlackZoneLogo()
    {
        using var bmp = MakeCrop(200, Color.Beige, (60, 80, Color.FromArgb(15, 15, 22)));
        var edge = LogoDetector.FindLogoRightEdge(bmp);
        Assert.Equal(83, edge);
    }

    [Fact]
    public void ReturnsNullWhenNoLogoColorPresent()
    {
        using var bmp = MakeCrop(200, Color.Beige);
        Assert.Null(LogoDetector.FindLogoRightEdge(bmp));
    }

    [Fact]
    public void IgnoresRunsNarrowerThanTheMinimumWidth()
    {
        // A 3px-wide fleck (anti-aliasing/noise) shouldn't count as the icon.
        using var bmp = MakeCrop(200, Color.Beige, (60, 63, Color.FromArgb(15, 15, 22)));
        Assert.Null(LogoDetector.FindLogoRightEdge(bmp));
    }

    [Fact]
    public void SkipsAMatchBeforeSearchFrom()
    {
        // The leading pop-count badge shares the same dark-navy fill as the
        // real zone-color diamond further right — this is exactly why
        // Scanner anchors searchFrom on the tier word's position rather than
        // scanning from x=0. Both blocks use the same color here to prove
        // the earlier one is skipped purely by position, not by being a
        // different color.
        using var bmp = new Bitmap(200, Height);
        using (var g = Graphics.FromImage(bmp))
        {
            g.Clear(Color.Beige);
            using var brush = new SolidBrush(Color.FromArgb(15, 15, 22));
            g.FillRectangle(brush, 5, 0, 15, Height);   // pop-count badge, before searchFrom
            g.FillRectangle(brush, 90, 0, 20, Height);  // real diamond, at/after searchFrom
        }

        var edge = LogoDetector.FindLogoRightEdge(bmp, searchFrom: 50);
        Assert.Equal(113, edge); // the 90-110 block, not the 5-20 one
    }

    [Fact]
    public void RunExtendingToTheEdgeOfTheCropStillCounts()
    {
        using var bmp = MakeCrop(120, Color.Beige, (100, 120, Color.FromArgb(15, 15, 22)));
        var edge = LogoDetector.FindLogoRightEdge(bmp);
        Assert.Equal(120, edge); // clamped to crop width, no room for the margin
    }
}
