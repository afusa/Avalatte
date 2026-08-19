using System.Runtime.InteropServices;

namespace Avalatte.Agent;

/// <summary>A single global hotkey via the Win32 RegisterHotKey API.
///
/// Deliberately NOT a system-wide keyboard hook — that intercepts every
/// keystroke typed anywhere, which is its own can of worms around anti-cheat
/// and other software's suspicion. RegisterHotKey is the OS-sanctioned,
/// narrowly-scoped way to bind exactly one key combo: Windows tells us only
/// when that combo is pressed, nothing else. Direct port of
/// avalatte/hotkey.py.</summary>
public sealed class HotkeyListener : IDisposable
{
    private const uint MOD_ALT = 0x0001;
    private const uint MOD_CONTROL = 0x0002;
    private const uint MOD_SHIFT = 0x0004;
    private const uint MOD_NOREPEAT = 0x4000; // one trigger per press, not a flood while held down

    private const uint WM_HOTKEY = 0x0312;
    private const int HOTKEY_ID = 1;

    [DllImport("user32.dll", SetLastError = true)]
    private static extern bool RegisterHotKey(IntPtr hWnd, int id, uint fsModifiers, uint vk);

    [DllImport("user32.dll", SetLastError = true)]
    private static extern bool UnregisterHotKey(IntPtr hWnd, int id);

    [DllImport("user32.dll")]
    private static extern int GetMessage(out MSG lpMsg, IntPtr hWnd, uint wMsgFilterMin, uint wMsgFilterMax);

    [DllImport("user32.dll")]
    private static extern bool PostThreadMessage(uint idThread, uint Msg, IntPtr wParam, IntPtr lParam);

    [StructLayout(LayoutKind.Sequential)]
    private struct MSG
    {
        public IntPtr hwnd;
        public uint message;
        public IntPtr wParam;
        public IntPtr lParam;
        public uint time;
        public int pt_x;
        public int pt_y;
    }

    private readonly uint _modifiers;
    private readonly uint _vk;
    private readonly string _hotkeyStr;
    private readonly Action _onTrigger;
    private readonly Action<string> _onError;
    private Thread? _thread;
    private uint _threadId;

    public HotkeyListener(string hotkey, Action onTrigger, Action<string>? onError = null)
    {
        (_modifiers, _vk) = ParseHotkey(hotkey); // raise early, in the caller's thread
        _hotkeyStr = hotkey;
        _onTrigger = onTrigger;
        _onError = onError ?? (_ => { });
    }

    public void Start()
    {
        _thread = new Thread(Run) { IsBackground = true, Name = "avalatte-hotkey" };
        _thread.Start();
    }

    public void Stop()
    {
        if (_threadId != 0) PostThreadMessage(_threadId, 0x0012 /* WM_QUIT */, IntPtr.Zero, IntPtr.Zero);
        _thread?.Join(TimeSpan.FromSeconds(2));
    }

    public void Dispose() => Stop();

    private void Run()
    {
        _threadId = GetCurrentThreadId();
        if (!RegisterHotKey(IntPtr.Zero, HOTKEY_ID, _modifiers, _vk))
        {
            _onError(
                $"Could not register hotkey '{_hotkeyStr}' — it's probably already bound by another app. " +
                "Use \"Capture Now\" instead, or set a different captureHotkey in the agent config.");
            return;
        }
        try
        {
            while (GetMessage(out var msg, IntPtr.Zero, 0, 0) > 0)
            {
                if (msg.message == WM_HOTKEY && (int)msg.wParam == HOTKEY_ID)
                    _onTrigger();
            }
        }
        finally
        {
            UnregisterHotKey(IntPtr.Zero, HOTKEY_ID);
        }
    }

    [DllImport("kernel32.dll")]
    private static extern uint GetCurrentThreadId();

    private static readonly Dictionary<string, uint> ModifierNames = new(StringComparer.OrdinalIgnoreCase)
    {
        ["ctrl"] = MOD_CONTROL,
        ["control"] = MOD_CONTROL,
        ["alt"] = MOD_ALT,
        ["shift"] = MOD_SHIFT,
    };

    private const uint VK_F1 = 0x70; // VK_F1..VK_F24 are sequential

    private static uint VkCode(string key)
    {
        key = key.Trim().ToLowerInvariant();
        if (key.StartsWith('f') && int.TryParse(key.AsSpan(1), out var n) && n is >= 1 and <= 24)
            return VK_F1 + (uint)(n - 1);
        if (key.Length == 1 && char.IsLetterOrDigit(key[0]))
            return char.ToUpperInvariant(key[0]); // VK codes for A-Z/0-9 match their ASCII value
        throw new ArgumentException($"unsupported hotkey key '{key}' (use a function key like 'f9', or a letter/digit)");
    }

    /// <summary>'ctrl+alt+f9' -> (modifiers, vkCode).</summary>
    public static (uint modifiers, uint vk) ParseHotkey(string spec)
    {
        var parts = spec.Split('+', StringSplitOptions.RemoveEmptyEntries | StringSplitOptions.TrimEntries);
        if (parts.Length == 0) throw new ArgumentException("empty hotkey");

        var modifiers = MOD_NOREPEAT;
        for (var i = 0; i < parts.Length - 1; i++)
        {
            if (!ModifierNames.TryGetValue(parts[i], out var mod))
                throw new ArgumentException($"unknown modifier '{parts[i]}' (use ctrl/alt/shift)");
            modifiers |= mod;
        }
        return (modifiers, VkCode(parts[^1]));
    }
}
