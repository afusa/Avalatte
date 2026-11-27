using System.Drawing;
using System.Drawing.Text;
using Avalatte.Agent;

namespace Avalatte.Agent.Tests;

/// <summary>Exercises the real Windows OCR engine (not mocked) against a
/// synthetic rendered image — this is the one piece of the port that can't be
/// verified by comparing against the Python test suite's expected values,
/// since it depends on the actual OS OCR engine/language pack being present.
/// A CI runner may not have those, so CI runs these in a separate,
/// non-blocking step (see .github/workflows/tests.yml).</summary>
[Trait("Category", "Desktop")]
public class OcrTests
{
    private static Bitmap RenderText(string text, int width = 300, int height = 80)
    {
        var bmp = new Bitmap(width, height);
        using var g = Graphics.FromImage(bmp);
        g.Clear(Color.White);
        g.TextRenderingHint = TextRenderingHint.AntiAliasGridFit;
        using var font = new Font("Segoe UI", 28, FontStyle.Regular, GraphicsUnit.Pixel);
        g.DrawString(text, font, Brushes.Black, new PointF(10, 10));
        return bmp;
    }

    [Fact]
    public async Task RecognizesClearRenderedText()
    {
        using var bmp = RenderText("Qiitun-Qinsom");
        var ocr = new Ocr();
        var lines = await ocr.LinesAsync(bmp);

        Assert.NotEmpty(lines);
        Assert.Contains(lines, l => l.Replace(" ", "").Contains("Qiitun", StringComparison.OrdinalIgnoreCase));
    }

    [Fact]
    public async Task RecognizesADurationString()
    {
        using var bmp = RenderText("4h 32m");
        var ocr = new Ocr();
        var lines = await ocr.LinesAsync(bmp);

        Assert.NotEmpty(lines);
        var duration = lines.Select(Parsing.ParseDuration).FirstOrDefault(d => d.HasValue);
        Assert.Equal(new TimeSpan(4, 32, 0), duration);
    }

    /// <summary>Approximates Albion's actual HUD look — near-white bold text
    /// with a soft dark shadow over a pale, low-contrast background — instead
    /// of the crisp black-on-white the other tests use. This is the case
    /// Preprocess's grayscale + contrast-stretch step targets.</summary>
    private static Bitmap RenderLowContrastHudText(string text, int width = 300, int height = 80)
    {
        var bmp = new Bitmap(width, height);
        using var g = Graphics.FromImage(bmp);
        g.Clear(Color.FromArgb(255, 210, 205, 222)); // pale lavender, like the map background
        g.TextRenderingHint = TextRenderingHint.AntiAliasGridFit;
        using var font = new Font("Segoe UI", 28, FontStyle.Bold, GraphicsUnit.Pixel);
        using var shadowBrush = new SolidBrush(Color.FromArgb(255, 120, 115, 130)); // low-contrast shadow
        using var textBrush = new SolidBrush(Color.FromArgb(255, 245, 245, 248)); // near-white text
        g.DrawString(text, font, shadowBrush, new PointF(11, 11));
        g.DrawString(text, font, textBrush, new PointF(10, 10));
        return bmp;
    }

    [Fact]
    public async Task RecognizesLowContrastHudStyleText()
    {
        using var bmp = RenderLowContrastHudText("Oebos-Ixakaum");
        var ocr = new Ocr();
        var lines = await ocr.LinesAsync(bmp);

        Assert.NotEmpty(lines);
        Assert.Contains(lines, l => l.Replace(" ", "").Contains("Oebos", StringComparison.OrdinalIgnoreCase));
    }
}
