using System.Runtime.InteropServices;

namespace Avalatte.Agent;

/// <summary>A Windows system tray icon via raw Shell_NotifyIcon — the visible,
/// always-there presence for a program with no console window. Same reasoning
/// as HotkeyListener: a narrow, hand-rolled Win32 wrapper rather than pulling
/// in WinForms/WPF just for one icon, and the same Start/Stop/dedicated
/// message-loop-thread shape (PostThreadMessage(WM_QUIT) to stop) already
/// proven there.
///
/// Left-click opens the dashboard directly; right-click shows Open Dashboard
/// / Exit.</summary>
public sealed class TrayIcon
{
    private const uint WM_QUIT = 0x0012;
    private const uint WM_LBUTTONUP = 0x0202;
    private const uint WM_RBUTTONUP = 0x0205;
    private const uint WM_COMMAND = 0x0111;
    private const uint WM_TRAYICON = 0x8000 + 1; // WM_APP + 1, an app-defined callback message id
    private const uint MF_STRING = 0x0000;
    private const uint MF_CHECKED = 0x0008;
    private const uint TPM_RIGHTBUTTON = 0x0002;
    private const uint NIM_ADD = 0x00000000;
    private const uint NIM_DELETE = 0x00000002;
    private const uint NIF_MESSAGE = 0x00000001;
    private const uint NIF_ICON = 0x00000002;
    private const uint NIF_TIP = 0x00000004;
    private static readonly IntPtr IDI_APPLICATION = new(32512);

    private const int ID_OPEN = 1001;
    private const int ID_EXIT = 1002;
    private const int ID_TOGGLE_SOUNDS = 1003;

    private readonly string _tooltip;
    private readonly string? _iconPath;
    private readonly Action _onOpenDashboard;
    private readonly Action _onExit;
    private readonly Func<bool> _isSoundsMuted;
    private readonly Action _onToggleSounds;

    private Thread? _thread;
    private uint _threadId;
    private WndProcDelegate? _wndProc; // kept alive: native code holds a function pointer into this
    private readonly ManualResetEventSlim _ready = new(false);

    public TrayIcon(
        string tooltip, Action onOpenDashboard, Action onExit, Func<bool> isSoundsMuted, Action onToggleSounds,
        string? iconPath = null)
    {
        _tooltip = tooltip;
        _iconPath = iconPath;
        _onOpenDashboard = onOpenDashboard;
        _onExit = onExit;
        _isSoundsMuted = isSoundsMuted;
        _onToggleSounds = onToggleSounds;
    }

    /// <summary>Loads the given file's icon — an .exe's own baked-in
    /// ApplicationIcon via System.Drawing, or a plain .ico via LoadImageW —
    /// falling back to the stock system icon if the path is missing or
    /// loading fails — a missing custom icon shouldn't take the whole tray
    /// icon down with it.</summary>
    private IntPtr LoadTrayIcon()
    {
        if (_iconPath is not null && File.Exists(_iconPath))
        {
            if (string.Equals(Path.GetExtension(_iconPath), ".exe", StringComparison.OrdinalIgnoreCase))
            {
                try
                {
                    var icon = System.Drawing.Icon.ExtractAssociatedIcon(_iconPath);
                    if (icon is not null) return icon.Handle;
                }
                catch
                {
                    // fall through to stock icon
                }
            }
            else
            {
                var loaded = LoadImageW(IntPtr.Zero, _iconPath, IMAGE_ICON, 0, 0, LR_LOADFROMFILE | LR_DEFAULTSIZE);
                if (loaded != IntPtr.Zero) return loaded;
            }
        }
        return LoadIconW(IntPtr.Zero, IDI_APPLICATION);
    }

    public void Start()
    {
        _thread = new Thread(Run) { IsBackground = true, Name = "avalatte-tray" };
        _thread.Start();
        _ready.Wait(TimeSpan.FromSeconds(2));
    }

    public void Stop()
    {
        if (_threadId != 0) PostThreadMessage(_threadId, WM_QUIT, IntPtr.Zero, IntPtr.Zero);
        _thread?.Join(TimeSpan.FromSeconds(2));
    }

    private void Run()
    {
        _threadId = GetCurrentThreadId();
        _wndProc = WndProc;

        var className = "AvalatteTrayWindow";
        var hInstance = GetModuleHandleW(null);
        var wc = new WNDCLASS { lpfnWndProc = _wndProc, lpszClassName = className, hInstance = hInstance };
        RegisterClassW(ref wc);

        var hwnd = CreateWindowExW(0, className, "Avalatte Agent", 0, 0, 0, 0, 0, IntPtr.Zero, IntPtr.Zero, hInstance, IntPtr.Zero);

        var nid = new NOTIFYICONDATA
        {
            cbSize = Marshal.SizeOf<NOTIFYICONDATA>(),
            hWnd = hwnd,
            uID = 1,
            uFlags = NIF_MESSAGE | NIF_ICON | NIF_TIP,
            uCallbackMessage = (int)WM_TRAYICON,
            hIcon = LoadTrayIcon(),
            szTip = _tooltip,
        };
        Shell_NotifyIcon(NIM_ADD, ref nid);

        _ready.Set();

        while (GetMessageW(out var msg, IntPtr.Zero, 0, 0) > 0)
        {
            TranslateMessage(ref msg);
            DispatchMessageW(ref msg);
        }

        Shell_NotifyIcon(NIM_DELETE, ref nid);
        if (hwnd != IntPtr.Zero) DestroyWindow(hwnd);
    }

    private IntPtr WndProc(IntPtr hWnd, uint msg, IntPtr wParam, IntPtr lParam)
    {
        switch (msg)
        {
            case WM_TRAYICON:
                var evt = unchecked((uint)lParam.ToInt64());
                if (evt == WM_LBUTTONUP) _onOpenDashboard();
                else if (evt == WM_RBUTTONUP) ShowContextMenu(hWnd);
                return IntPtr.Zero;

            case WM_COMMAND:
                var id = wParam.ToInt32() & 0xFFFF;
                if (id == ID_OPEN) _onOpenDashboard();
                else if (id == ID_TOGGLE_SOUNDS) _onToggleSounds();
                else if (id == ID_EXIT) _onExit();
                return IntPtr.Zero;

            default:
                return DefWindowProcW(hWnd, msg, wParam, lParam);
        }
    }

    private void ShowContextMenu(IntPtr hwnd)
    {
        GetCursorPos(out var pt);
        var hMenu = CreatePopupMenu();
        AppendMenuW(hMenu, MF_STRING, (UIntPtr)ID_OPEN, "Open Dashboard");
        AppendMenuW(hMenu, MF_STRING | (_isSoundsMuted() ? MF_CHECKED : 0), (UIntPtr)ID_TOGGLE_SOUNDS, "Mute Sounds");
        AppendMenuW(hMenu, MF_STRING, (UIntPtr)ID_EXIT, "Exit");
        // Both calls are documented Win32 requirements for a tray icon's
        // popup menu to dismiss correctly when the user clicks elsewhere.
        SetForegroundWindow(hwnd);
        TrackPopupMenu(hMenu, TPM_RIGHTBUTTON, pt.X, pt.Y, 0, hwnd, IntPtr.Zero);
        PostMessageW(hwnd, 0 /* WM_NULL */, IntPtr.Zero, IntPtr.Zero);
        DestroyMenu(hMenu);
    }

    // --- P/Invoke plumbing ---

    private delegate IntPtr WndProcDelegate(IntPtr hWnd, uint msg, IntPtr wParam, IntPtr lParam);

    [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
    private struct WNDCLASS
    {
        public uint style;
        public WndProcDelegate lpfnWndProc;
        public int cbClsExtra;
        public int cbWndExtra;
        public IntPtr hInstance;
        public IntPtr hIcon;
        public IntPtr hCursor;
        public IntPtr hbrBackground;
        public string? lpszMenuName;
        public string lpszClassName;
    }

    [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
    private struct NOTIFYICONDATA
    {
        public int cbSize;
        public IntPtr hWnd;
        public int uID;
        public uint uFlags;
        public int uCallbackMessage;
        public IntPtr hIcon;
        [MarshalAs(UnmanagedType.ByValTStr, SizeConst = 128)]
        public string szTip;
        public int dwState;
        public int dwStateMask;
        [MarshalAs(UnmanagedType.ByValTStr, SizeConst = 256)]
        public string szInfo;
        public int uTimeoutOrVersion;
        [MarshalAs(UnmanagedType.ByValTStr, SizeConst = 64)]
        public string szInfoTitle;
        public int dwInfoFlags;
        public Guid guidItem;
        public IntPtr hBalloonIcon;
    }

    [StructLayout(LayoutKind.Sequential)]
    private struct MSG { public IntPtr hwnd; public uint message; public IntPtr wParam; public IntPtr lParam; public uint time; public int pt_x; public int pt_y; }

    [StructLayout(LayoutKind.Sequential)]
    private struct POINT { public int X; public int Y; }

    [DllImport("kernel32.dll", CharSet = CharSet.Unicode)]
    private static extern IntPtr GetModuleHandleW(string? lpModuleName);

    [DllImport("kernel32.dll")]
    private static extern uint GetCurrentThreadId();

    [DllImport("user32.dll", SetLastError = true, CharSet = CharSet.Unicode)]
    private static extern ushort RegisterClassW(ref WNDCLASS lpWndClass);

    [DllImport("user32.dll", SetLastError = true, CharSet = CharSet.Unicode)]
    private static extern IntPtr CreateWindowExW(
        int dwExStyle, string lpClassName, string lpWindowName, int dwStyle,
        int x, int y, int nWidth, int nHeight, IntPtr hWndParent, IntPtr hMenu, IntPtr hInstance, IntPtr lpParam);

    [DllImport("user32.dll")]
    private static extern IntPtr DefWindowProcW(IntPtr hWnd, uint msg, IntPtr wParam, IntPtr lParam);

    [DllImport("user32.dll")]
    private static extern bool DestroyWindow(IntPtr hWnd);

    [DllImport("user32.dll")]
    private static extern int GetMessageW(out MSG lpMsg, IntPtr hWnd, uint wMsgFilterMin, uint wMsgFilterMax);

    [DllImport("user32.dll")]
    private static extern bool TranslateMessage(ref MSG lpMsg);

    [DllImport("user32.dll")]
    private static extern IntPtr DispatchMessageW(ref MSG lpMsg);

    [DllImport("user32.dll")]
    private static extern bool PostThreadMessage(uint idThread, uint msg, IntPtr wParam, IntPtr lParam);

    [DllImport("user32.dll", CharSet = CharSet.Unicode)]
    private static extern bool PostMessageW(IntPtr hWnd, uint msg, IntPtr wParam, IntPtr lParam);

    [DllImport("user32.dll")]
    private static extern IntPtr LoadIconW(IntPtr hInstance, IntPtr lpIconName);

    private const uint IMAGE_ICON = 1;
    private const uint LR_LOADFROMFILE = 0x00000010;
    private const uint LR_DEFAULTSIZE = 0x00000040;

    [DllImport("user32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
    private static extern IntPtr LoadImageW(IntPtr hInst, string lpszName, uint uType, int cxDesired, int cyDesired, uint fuLoad);

    [DllImport("user32.dll")]
    private static extern bool GetCursorPos(out POINT lpPoint);

    [DllImport("user32.dll")]
    private static extern IntPtr CreatePopupMenu();

    [DllImport("user32.dll", CharSet = CharSet.Unicode)]
    private static extern bool AppendMenuW(IntPtr hMenu, uint uFlags, UIntPtr uIDNewItem, string lpNewItem);

    [DllImport("user32.dll")]
    private static extern bool TrackPopupMenu(IntPtr hMenu, uint uFlags, int x, int y, int nReserved, IntPtr hWnd, IntPtr prcRect);

    [DllImport("user32.dll")]
    private static extern bool SetForegroundWindow(IntPtr hWnd);

    [DllImport("user32.dll")]
    private static extern bool DestroyMenu(IntPtr hMenu);

    [DllImport("shell32.dll", CharSet = CharSet.Unicode)]
    private static extern bool Shell_NotifyIcon(uint dwMessage, ref NOTIFYICONDATA lpData);
}
