using System.Drawing;
using Avalatte.Agent;

namespace Avalatte.Agent.Tests;

/// <summary>Exercises real screen capture (not mocked) against whatever
/// desktop this runs on — can't assert exact pixels, but confirms the Win32
/// interop and GDI+ capture path don't throw and produce sane output.</summary>
public class CaptureTests
{
    [Fact]
    public void GrabMonitor_ProducesANonEmptyFrame()
    {
        using var frame = Capture.GrabMonitor(0); // full virtual desktop
        Assert.True(frame.Image.Width > 0);
        Assert.True(frame.Image.Height > 0);
    }

    [Fact]
    public void FindGameWindow_ReturnsNullWhenNotRunning()
    {
        var rect = Capture.FindGameWindow("a window title that will never exist 12345");
        Assert.Null(rect);
    }

    [Fact]
    public void CropRectFraction_PadsOutwardByAFractionOfHeight()
    {
        // The crop is padded outward beyond the requested rect (see
        // CropRectFraction's doc comment) so a tightly hand-drawn calibration
        // box doesn't clip the first/last character. Pad = max(3, 15% of the
        // requested height), applied to all four sides.
        using var bmp = new Bitmap(1000, 800);
        using var frame = new Frame { Image = bmp, MonitorLeft = 0, MonitorTop = 0 };
        using var crop = Capture.CropRectFraction(frame, new[] { 0.1, 0.1, 0.2, 0.1 });
        // Requested rect: 200x80 at (100, 80). Pad = round(80 * 0.15) = 12.
        Assert.Equal(200 + 2 * 12, crop.Width);
        Assert.Equal(80 + 2 * 12, crop.Height);
    }

    [Fact]
    public void CropRectFraction_ClampsPaddingToFrameBounds()
    {
        using var bmp = new Bitmap(1000, 800);
        using var frame = new Frame { Image = bmp, MonitorLeft = 0, MonitorTop = 0 };
        // A rect flush against the frame edge must not pad past it.
        using var crop = Capture.CropRectFraction(frame, new[] { 0.0, 0.0, 0.2, 0.1 });
        Assert.True(crop.Width <= 1000);
        Assert.True(crop.Height <= 800);
    }

    [Fact]
    public void NarrowRectFraction_ExcludesOnlyTheTrailingClock()
    {
        // startFraction=0 keeps the left edge in place: y/height and the
        // left edge stay put, only the right edge moves in.
        var narrowed = Capture.NarrowRectFraction(new[] { 0.5, 0.2, 0.4, 0.1 }, 0, 0.75);
        var expected = new[] { 0.5, 0.2, 0.3, 0.1 };
        for (var i = 0; i < expected.Length; i++) Assert.Equal(expected[i], narrowed[i], precision: 10);
    }

    [Fact]
    public void NarrowRectFraction_ExcludesBothTheLeadingClusterAndTheClock()
    {
        // A non-zero startFraction also trims the leading tier/icon/count
        // cluster (see AgentConfig.MapTitleNameStartFraction) — the left
        // edge moves in by startFraction of the original width, and the
        // resulting width spans only the [start, end] slice.
        var narrowed = Capture.NarrowRectFraction(new[] { 0.5, 0.2, 0.4, 0.1 }, 0.1, 0.75);
        var expected = new[] { 0.5 + 0.4 * 0.1, 0.2, 0.4 * 0.65, 0.1 };
        for (var i = 0; i < expected.Length; i++) Assert.Equal(expected[i], narrowed[i], precision: 10);
    }

    [Fact]
    public void CropAroundCursor_ReturnsNullWhenCursorOffFrame()
    {
        using var bmp = new Bitmap(100, 100);
        // A frame planted far away from wherever the real cursor is.
        using var frame = new Frame { Image = bmp, MonitorLeft = -1_000_000, MonitorTop = -1_000_000 };
        var crop = Capture.CropAroundCursor(frame, 50, 50);
        Assert.Null(crop);
    }
}
