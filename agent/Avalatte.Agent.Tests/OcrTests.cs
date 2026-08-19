using System.Drawing;
using System.Drawing.Text;
using Avalatte.Agent;

namespace Avalatte.Agent.Tests;

/// <summary>Exercises the real Windows OCR engine (not mocked) against a
/// synthetic rendered image — this is the one piece of the port that can't be
/// verified by comparing against the Python test suite's expected values,
/// since it depends on the actual OS OCR engine/language pack being present.</summary>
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
}
