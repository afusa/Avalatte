using System.Runtime.InteropServices;

namespace Avalatte.Agent;

/// <summary>Plays the user's own Windows system sounds for capture feedback,
/// via winmm's PlaySound rather than pulling in WinForms/WPF just for
/// System.Media.SystemSounds (same "raw P/Invoke over a UI framework" choice
/// as NativeAlert/TrayIcon/HotkeyListener). Aliases resolve through the
/// current sound scheme, so this respects whatever the user has muted or
/// customized in Windows' own sound settings.</summary>
internal static class Sounds
{
    private const uint SND_ALIAS = 0x00010000;
    private const uint SND_ASYNC = 0x0001;
    private const uint SND_NODEFAULT = 0x0002;

    public static void PlaySuccess() => Play("SystemNotification");
    public static void PlayFailure() => Play("SystemHand");

    private static void Play(string alias)
    {
        try
        {
            PlaySound(alias, IntPtr.Zero, SND_ALIAS | SND_ASYNC | SND_NODEFAULT);
        }
        catch
        {
            // Best-effort feedback only — a sound driver hiccup shouldn't affect capture.
        }
    }

    [DllImport("winmm.dll", CharSet = CharSet.Unicode, SetLastError = true)]
    private static extern bool PlaySound(string? pszSound, IntPtr hmod, uint fdwSound);
}
