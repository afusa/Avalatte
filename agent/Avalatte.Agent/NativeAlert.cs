using System.Runtime.InteropServices;

namespace Avalatte.Agent;

/// <summary>With no console window (see OutputType=WinExe in the csproj),
/// a startup failure that only wrote to Console.Error would be completely
/// silent — no window, nothing to see. This is the fallback: a plain
/// MessageBoxW, so a real failure is still visible even with no console.</summary>
internal static class NativeAlert
{
    private const uint MB_OK = 0x0;
    private const uint MB_ICONERROR = 0x10;

    public static void ShowError(string message) =>
        MessageBoxW(IntPtr.Zero, message, "Avalatte Agent", MB_OK | MB_ICONERROR);

    [DllImport("user32.dll", CharSet = CharSet.Unicode)]
    private static extern int MessageBoxW(IntPtr hWnd, string text, string caption, uint type);
}
