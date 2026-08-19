using System.Drawing;
using System.Drawing.Drawing2D;
using System.Drawing.Imaging;
using System.Runtime.InteropServices.WindowsRuntime;
using Windows.Globalization;
using Windows.Graphics.Imaging;
using Windows.Media.Ocr;
using Windows.Storage.Streams;

namespace Avalatte.Agent;

/// <summary>OCR backend using Windows' built-in engine (Windows.Media.Ocr) —
/// the same WinRT API the Python client's `winocr` dependency wraps, called
/// natively here instead. Direct port of avalatte/ocr.py's behavior.</summary>
public sealed class Ocr
{
    private readonly OcrEngine _engine;

    public Ocr(string lang = "en")
    {
        _engine = OcrEngine.TryCreateFromLanguage(new Language(lang))
            ?? OcrEngine.TryCreateFromUserProfileLanguages()
            ?? throw new InvalidOperationException(
                $"No Windows OCR language available for '{lang}' — install the OCR language pack " +
                "in Settings > Time & Language > Language & region.");
    }

    /// <summary>OCR an image and return its text lines (empty list on failure
    /// or if none found) — never throws, matching the Python client's
    /// fail-soft behavior since a bad reading should just mean "no match"
    /// downstream, not a crash.</summary>
    public async Task<List<string>> LinesAsync(Bitmap imageBgr)
    {
        try
        {
            using var prepared = Preprocess(imageBgr);
            using var softwareBitmap = await ToSoftwareBitmapAsync(prepared);
            var result = await _engine.RecognizeAsync(softwareBitmap);
            return result.Lines
                .Select(l => l.Text.Trim())
                .Where(t => t.Length > 0)
                .ToList();
        }
        catch
        {
            return new List<string>();
        }
    }

    /// <summary>Upscale small crops — Windows OCR struggles below ~20px
    /// glyphs, and Albion tooltip text is small at 1080p.</summary>
    private static Bitmap Preprocess(Bitmap image)
    {
        if (image.Height >= 400) return (Bitmap)image.Clone();

        var scaled = new Bitmap(image.Width * 2, image.Height * 2, PixelFormat.Format32bppArgb);
        using var g = Graphics.FromImage(scaled);
        g.InterpolationMode = InterpolationMode.HighQualityBicubic;
        g.DrawImage(image, 0, 0, scaled.Width, scaled.Height);
        return scaled;
    }

    /// <summary>GDI+ Bitmap -> WinRT SoftwareBitmap via a PNG round-trip
    /// through BitmapDecoder — simpler and less error-prone than hand-copying
    /// raw pixel buffers (stride padding, channel order), and cheap next to
    /// the OCR call itself.</summary>
    private static async Task<SoftwareBitmap> ToSoftwareBitmapAsync(Bitmap image)
    {
        using var stream = new InMemoryRandomAccessStream();
        // Deliberately not disposed: Stream.Dispose() on the .AsStreamForWrite()
        // wrapper also closes the underlying IRandomAccessStream, which then
        // throws ObjectDisposedException on the Seek() below.
        var netStream = stream.AsStreamForWrite();
        image.Save(netStream, ImageFormat.Png);
        await netStream.FlushAsync();
        stream.Seek(0);
        var decoder = await BitmapDecoder.CreateAsync(stream);
        return await decoder.GetSoftwareBitmapAsync();
    }
}
