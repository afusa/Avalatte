using System.Drawing;
using System.Drawing.Drawing2D;
using System.Drawing.Imaging;
using System.Runtime.InteropServices;
using System.Runtime.InteropServices.WindowsRuntime;
using Windows.Globalization;
using Windows.Graphics.Imaging;
using Windows.Media.Ocr;
using Windows.Storage.Streams;

namespace Avalatte.Agent;

/// <summary>One OCR'd word and its bounding box, in the coordinate space of
/// the original image passed to <see cref="Ocr.ReadAsync"/> — i.e. already
/// scaled back down from whatever internal upscaling Preprocess applied.</summary>
public readonly record struct OcrWord(string Text, RectangleF Rect);

/// <summary>Full result of one OCR pass: plain text lines (what every
/// existing caller wants) plus word-level boxes (needed only to locate a
/// specific known word on screen, e.g. the map-title bar's tier numeral).</summary>
public sealed record OcrReading(List<string> Lines, List<OcrWord> Words);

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
    /// downstream, not a crash. Thin wrapper over ReadAsync for the (common)
    /// case where word-level positions aren't needed.</summary>
    public async Task<List<string>> LinesAsync(Bitmap imageBgr) => (await ReadAsync(imageBgr)).Lines;

    /// <summary>OCR an image and return both its text lines and per-word
    /// bounding boxes (empty on failure — same fail-soft contract as
    /// LinesAsync). The boxes are needed to locate a specific recognized word
    /// on screen (e.g. anchoring a pixel-color search past the map-title
    /// bar's tier numeral) — something the plain text alone can't give.</summary>
    public async Task<OcrReading> ReadAsync(Bitmap imageBgr)
    {
        try
        {
            using var prepared = Preprocess(imageBgr, out var scale);
            using var softwareBitmap = await ToSoftwareBitmapAsync(prepared);
            var result = await _engine.RecognizeAsync(softwareBitmap);
            var lines = result.Lines
                .Select(l => l.Text.Trim())
                .Where(t => t.Length > 0)
                .ToList();
            var words = result.Lines
                .SelectMany(l => l.Words)
                .Select(w => new OcrWord(w.Text, new RectangleF(
                    (float)(w.BoundingRect.X / scale),
                    (float)(w.BoundingRect.Y / scale),
                    (float)(w.BoundingRect.Width / scale),
                    (float)(w.BoundingRect.Height / scale))))
                .ToList();
            return new OcrReading(lines, words);
        }
        catch
        {
            return new OcrReading(new List<string>(), new List<OcrWord>());
        }
    }

    /// <summary>Grayscale + contrast-stretch, then upscale small crops.
    /// Windows OCR is tuned for document-style black-on-white text; Albion's
    /// HUD is white/shadowed text over a pale, often low-contrast, colored
    /// background, which the engine misreads more than plain contrast would.
    /// Upscaling alone (the original behavior) doesn't fix that — Windows OCR
    /// also struggles below ~20px glyphs, and Albion tooltip text is small at
    /// 1080p, so both steps run. Reports the scale factor applied so word
    /// bounding boxes can be mapped back to the original image's pixels.</summary>
    private static Bitmap Preprocess(Bitmap image, out double scale)
    {
        using var enhanced = EnhanceContrast(image);
        if (enhanced.Height >= 400) { scale = 1.0; return (Bitmap)enhanced.Clone(); }

        scale = 2.0;
        var scaled = new Bitmap(enhanced.Width * 2, enhanced.Height * 2, PixelFormat.Format32bppArgb);
        using var g = Graphics.FromImage(scaled);
        g.InterpolationMode = InterpolationMode.HighQualityBicubic;
        g.DrawImage(enhanced, 0, 0, scaled.Width, scaled.Height);
        return scaled;
    }

    /// <summary>Convert to grayscale and stretch the 1st-99th luminance
    /// percentile range to full black-white contrast. A percentile clip
    /// (rather than raw min/max) keeps a few stray bright/dark pixels — glow
    /// effects, anti-aliasing specks — from compressing the useful range.</summary>
    private static Bitmap EnhanceContrast(Bitmap image)
    {
        var gray = new Bitmap(image.Width, image.Height, PixelFormat.Format32bppArgb);
        using (var g = Graphics.FromImage(gray))
            g.DrawImage(image, 0, 0, image.Width, image.Height);

        var rect = new Rectangle(0, 0, gray.Width, gray.Height);
        var data = gray.LockBits(rect, ImageLockMode.ReadWrite, PixelFormat.Format32bppArgb);
        try
        {
            var stride = data.Stride;
            var bytes = stride * gray.Height;
            var buffer = new byte[bytes];
            Marshal.Copy(data.Scan0, buffer, 0, bytes);

            var luminance = new byte[gray.Width * gray.Height];
            var hist = new int[256];
            for (var y = 0; y < gray.Height; y++)
            {
                var rowStart = y * stride;
                for (var x = 0; x < gray.Width; x++)
                {
                    var i = rowStart + x * 4; // GDI+ 32bppArgb byte order is B,G,R,A
                    var lum = (byte)(0.299 * buffer[i + 2] + 0.587 * buffer[i + 1] + 0.114 * buffer[i]);
                    luminance[y * gray.Width + x] = lum;
                    hist[lum]++;
                }
            }

            var total = luminance.Length;
            var clip = total / 100;
            int lowVal = 0, cum = 0;
            for (var v = 0; v < 256; v++) { cum += hist[v]; if (cum > clip) { lowVal = v; break; } }
            int highVal = 255; cum = 0;
            for (var v = 255; v >= 0; v--) { cum += hist[v]; if (cum > clip) { highVal = v; break; } }
            if (highVal <= lowVal) highVal = lowVal + 1; // degenerate flat image — avoid divide by zero

            var scale = 255.0 / (highVal - lowVal);
            for (var y = 0; y < gray.Height; y++)
            {
                var rowStart = y * stride;
                for (var x = 0; x < gray.Width; x++)
                {
                    var i = rowStart + x * 4;
                    var v = (byte)Math.Clamp((int)((luminance[y * gray.Width + x] - lowVal) * scale), 0, 255);
                    buffer[i] = v;
                    buffer[i + 1] = v;
                    buffer[i + 2] = v;
                    buffer[i + 3] = 255;
                }
            }

            Marshal.Copy(buffer, 0, data.Scan0, bytes);
        }
        finally
        {
            gray.UnlockBits(data);
        }
        return gray;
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
