using System.Drawing;
using System.Drawing.Imaging;
using System.Runtime.InteropServices;
using System.Text;

namespace Avalatte.Agent;

/// <summary>A captured frame plus the virtual-desktop offset it was taken at,
/// so cursor-relative crops can be translated into frame-local coordinates.
/// Caller owns disposal of Image.</summary>
public sealed class Frame : IDisposable
{
    public required Bitmap Image { get; init; }
    public required int MonitorLeft { get; init; }
    public required int MonitorTop { get; init; }

    public void Dispose() => Image.Dispose();
}

/// <summary>Screen capture, game-window targeting, and cursor-anchored
/// cropping. Direct port of avalatte/capture.py.</summary>
public static class Capture
{
    [DllImport("user32.dll")]
    private static extern bool IsWindowVisible(IntPtr hWnd);

    [DllImport("user32.dll")]
    private static extern bool IsIconic(IntPtr hWnd);

    [DllImport("user32.dll")]
    private static extern int GetWindowTextLength(IntPtr hWnd);

    [DllImport("user32.dll", CharSet = CharSet.Unicode)]
    private static extern int GetWindowText(IntPtr hWnd, StringBuilder text, int count);

    [DllImport("user32.dll")]
    private static extern bool GetClientRect(IntPtr hWnd, out RECT rect);

    [DllImport("user32.dll")]
    private static extern bool ClientToScreen(IntPtr hWnd, ref POINT point);

    [DllImport("user32.dll")]
    private static extern bool EnumWindows(EnumWindowsProc lpEnumFunc, IntPtr lParam);

    [DllImport("user32.dll")]
    private static extern bool GetCursorPos(out POINT lpPoint);

    [DllImport("shcore.dll")]
    private static extern int SetProcessDpiAwareness(int value);

    private delegate bool EnumWindowsProc(IntPtr hWnd, IntPtr lParam);

    [StructLayout(LayoutKind.Sequential)]
    private struct RECT { public int Left, Top, Right, Bottom; }

    [StructLayout(LayoutKind.Sequential)]
    private struct POINT { public int X, Y; }

    public readonly record struct WindowRect(int Left, int Top, int Width, int Height);

    /// <summary>Without per-monitor DPI awareness, window coordinates from
    /// user32 are virtualized and won't line up with the physical pixels
    /// CopyFromScreen captures. Call once at startup.</summary>
    public static void EnsureDpiAware()
    {
        try { SetProcessDpiAwareness(2 /* PROCESS_PER_MONITOR_DPI_AWARE */); }
        catch { /* best-effort, same as the Python client */ }
    }

    /// <summary>Locate the game's client area in virtual-desktop coordinates,
    /// or null if the game isn't running/visible. Matches the window
    /// *title*, so keep the substring specific ("albion online") — a code
    /// editor with a project folder named "Albion" open must not match.</summary>
    public static WindowRect? FindGameWindow(string titleSubstring = "albion online")
    {
        var needle = titleSubstring.ToLowerInvariant();
        WindowRect? fromGameProcess = null;
        WindowRect? fromOtherProcess = null;

        bool Callback(IntPtr hWnd, IntPtr lParam)
        {
            if (!IsWindowVisible(hWnd) || IsIconic(hWnd)) return true;
            var length = GetWindowTextLength(hWnd);
            if (length == 0) return true;
            var sb = new StringBuilder(length + 1);
            GetWindowText(hWnd, sb, sb.Capacity);
            if (!sb.ToString().ToLowerInvariant().Contains(needle)) return true;

            if (!GetClientRect(hWnd, out var rect)) return true;
            if (rect.Right < 400 || rect.Bottom < 300) return true;

            GetWindowThreadProcessId(hWnd, out var pid);
            var match = ClassifyWindowProcess(ProcessNameOf(pid));
            if (match == WindowProcessMatch.Excluded) return true;

            var origin = new POINT();
            ClientToScreen(hWnd, ref origin);
            var found = new WindowRect(origin.X, origin.Y, rect.Right, rect.Bottom);
            if (match == WindowProcessMatch.Game)
            {
                fromGameProcess = found;
                return false; // the real client — nothing can beat this
            }
            fromOtherProcess ??= found;
            return true;
        }

        EnumWindows(Callback, IntPtr.Zero);
        return fromGameProcess ?? fromOtherProcess;
    }

    internal enum WindowProcessMatch { Game, Unknown, Excluded }

    // Apps whose window titles routinely contain whatever page/file is open —
    // a browser tab on the Albion wiki or a Discord channel named after the
    // game must never be mistaken for the game window and screenshotted.
    private static readonly HashSet<string> ExcludedProcesses = new(StringComparer.OrdinalIgnoreCase)
    {
        "chrome", "msedge", "firefox", "opera", "opera_gx", "brave", "vivaldi", "iexplore", "arc",
        "discord", "slack", "teams", "ms-teams", "telegram",
        "code", "devenv", "rider64", "notepad", "notepad++", "explorer",
        "obs64", "obs32", "streamlabs obs", "steamwebhelper",
        "avalatte",
    };

    /// <summary>A title match from a process with "albion" in its name is
    /// the game client itself and always wins; known browsers/editors/chat
    /// apps are never picked; anything else is a fallback, so a client
    /// renamed in some future patch still works the way title matching
    /// always did.</summary>
    internal static WindowProcessMatch ClassifyWindowProcess(string? processName)
    {
        if (string.IsNullOrEmpty(processName)) return WindowProcessMatch.Unknown;
        // The launcher is an Albion process too, but only a fallback — with
        // both open, the game client's window must win.
        if (processName.Contains("albion", StringComparison.OrdinalIgnoreCase))
            return processName.Contains("launcher", StringComparison.OrdinalIgnoreCase)
                ? WindowProcessMatch.Unknown
                : WindowProcessMatch.Game;
        return ExcludedProcesses.Contains(processName) ? WindowProcessMatch.Excluded : WindowProcessMatch.Unknown;
    }

    private static string? ProcessNameOf(uint pid)
    {
        try
        {
            using var process = System.Diagnostics.Process.GetProcessById((int)pid);
            return process.ProcessName;
        }
        catch
        {
            return null; // exited, or not ours to inspect — treated as unknown
        }
    }

    [DllImport("user32.dll")]
    private static extern uint GetWindowThreadProcessId(IntPtr hWnd, out uint processId);

    public static (int x, int y) CursorPos()
    {
        GetCursorPos(out var pt);
        return (pt.X, pt.Y);
    }

    /// <summary>Capture just the game window's client area, or null if not found.</summary>
    public static Frame? GrabWindow(string titleSubstring)
    {
        var rect = FindGameWindow(titleSubstring);
        return rect is WindowRect r ? GrabRegion(r.Left, r.Top, r.Width, r.Height) : null;
    }

    /// <summary>Capture the whole configured monitor. monitor=0 is the full
    /// virtual desktop (all monitors combined); monitor=1 is the primary
    /// monitor, matching the Python client's mss-based numbering.</summary>
    public static Frame GrabMonitor(int monitor)
    {
        var rect = MonitorRect(monitor);
        return GrabRegion(rect.Left, rect.Top, rect.Width, rect.Height);
    }

    private static Frame GrabRegion(int left, int top, int width, int height)
    {
        var bitmap = new Bitmap(width, height, PixelFormat.Format32bppArgb);
        using (var g = Graphics.FromImage(bitmap))
        {
            g.CopyFromScreen(left, top, 0, 0, new Size(width, height), CopyPixelOperation.SourceCopy);
        }
        return new Frame { Image = bitmap, MonitorLeft = left, MonitorTop = top };
    }

    [DllImport("user32.dll")]
    private static extern int GetSystemMetrics(int index);

    private const int SM_XVIRTUALSCREEN = 76, SM_YVIRTUALSCREEN = 77, SM_CXVIRTUALSCREEN = 78, SM_CYVIRTUALSCREEN = 79;

    private static WindowRect MonitorRect(int monitor)
    {
        if (monitor <= 0)
        {
            return new WindowRect(
                GetSystemMetrics(SM_XVIRTUALSCREEN), GetSystemMetrics(SM_YVIRTUALSCREEN),
                GetSystemMetrics(SM_CXVIRTUALSCREEN), GetSystemMetrics(SM_CYVIRTUALSCREEN));
        }

        var monitors = EnumerateMonitors();
        var index = Math.Min(monitor, monitors.Count) - 1;
        return monitors.Count > 0 ? monitors[index] : MonitorRect(0);
    }

    private delegate bool MonitorEnumProc(IntPtr hMonitor, IntPtr hdc, ref RECT rect, IntPtr lParam);

    [DllImport("user32.dll")]
    private static extern bool EnumDisplayMonitors(IntPtr hdc, IntPtr lprcClip, MonitorEnumProc lpfnEnum, IntPtr dwData);

    private static List<WindowRect> EnumerateMonitors()
    {
        var list = new List<WindowRect>();
        EnumDisplayMonitors(IntPtr.Zero, IntPtr.Zero, (IntPtr _, IntPtr _, ref RECT rect, IntPtr _) =>
        {
            list.Add(new WindowRect(rect.Left, rect.Top, rect.Right - rect.Left, rect.Bottom - rect.Top));
            return true;
        }, IntPtr.Zero);
        return list;
    }

    /// <summary>Crop a region around the cursor. Albion tooltips open next to
    /// the pointer, so this crop is where a portal tooltip will be if one is
    /// shown. Centered on the cursor: near a screen edge the game flips the
    /// tooltip to whichever side stays on-screen, and a biased crop clips the
    /// flipped side.</summary>
    public static Bitmap? CropAroundCursor(Frame frame, int width, int height)
    {
        var (cx, cy) = CursorPos();
        var x = cx - frame.MonitorLeft;
        var y = cy - frame.MonitorTop;
        var w = frame.Image.Width;
        var h = frame.Image.Height;
        if (x < 0 || x >= w || y < 0 || y >= h) return null; // cursor on another monitor

        var x0 = Math.Max(0, x - width / 2);
        var y0 = Math.Max(0, y - height / 2);
        var x1 = Math.Min(w, x0 + width);
        var y1 = Math.Min(h, y0 + height);
        if (x1 - x0 < 40 || y1 - y0 < 20) return null;

        return frame.Image.Clone(new Rectangle(x0, y0, x1 - x0, y1 - y0), frame.Image.PixelFormat);
    }

    /// <summary>Crop a (x, y, w, h) rectangle given as fractions of the frame size.
    /// The rect is padded outward a little before cropping: a hand-drawn
    /// calibration box is easy to draw a few pixels too tight, which clips the
    /// first/last character and quietly drops the OCR match score below the
    /// fuzzy-match cutoff. The pad scales with the box's own height so it
    /// stays proportional across resolutions and box sizes.</summary>
    public static Bitmap CropRectFraction(Frame frame, double[] rect)
    {
        var w = frame.Image.Width;
        var h = frame.Image.Height;
        var x0 = (int)(rect[0] * w);
        var y0 = (int)(rect[1] * h);
        var x1 = Math.Min(w, x0 + (int)(rect[2] * w));
        var y1 = Math.Min(h, y0 + (int)(rect[3] * h));

        var pad = Math.Max(3, (int)Math.Round((y1 - y0) * 0.15));
        x0 = Math.Max(0, x0 - pad);
        y0 = Math.Max(0, y0 - pad);
        x1 = Math.Min(w, x1 + pad);
        y1 = Math.Min(h, y1 + pad);

        return frame.Image.Clone(new Rectangle(x0, y0, Math.Max(1, x1 - x0), Math.Max(1, y1 - y0)), frame.Image.PixelFormat);
    }
}
