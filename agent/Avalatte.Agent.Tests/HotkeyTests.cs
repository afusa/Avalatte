using Avalatte.Agent;

namespace Avalatte.Agent.Tests;

/// <summary>Ports tests/test_hotkey.py's ParseHotkey cases.</summary>
public class HotkeyTests
{
    private const uint MOD_ALT = 0x0001;
    private const uint MOD_CONTROL = 0x0002;
    private const uint MOD_SHIFT = 0x0004;
    private const uint MOD_NOREPEAT = 0x4000;

    [Fact]
    public void BareFunctionKey()
    {
        var (modifiers, vk) = HotkeyListener.ParseHotkey("f9");
        Assert.Equal(0x78u, vk); // VK_F9
        Assert.Equal(MOD_NOREPEAT, modifiers); // always set, so holding the key doesn't flood triggers
    }

    [Fact]
    public void ModifiersCombine()
    {
        var (modifiers, vk) = HotkeyListener.ParseHotkey("ctrl+alt+f9");
        Assert.Equal(MOD_NOREPEAT | MOD_CONTROL | MOD_ALT, modifiers);
        Assert.Equal(0x78u, vk);
    }

    [Fact]
    public void SingleLetterKey()
    {
        var (modifiers, vk) = HotkeyListener.ParseHotkey("shift+c");
        Assert.Equal(MOD_NOREPEAT | MOD_SHIFT, modifiers);
        Assert.Equal((uint)'C', vk);
    }

    [Fact]
    public void CaseInsensitive() =>
        Assert.Equal(HotkeyListener.ParseHotkey("CTRL+F9"), HotkeyListener.ParseHotkey("ctrl+f9"));

    [Fact]
    public void RejectsEmptySpec() =>
        Assert.Throws<ArgumentException>(() => HotkeyListener.ParseHotkey(""));

    [Fact]
    public void RejectsUnknownModifier() =>
        Assert.Throws<ArgumentException>(() => HotkeyListener.ParseHotkey("meta+f9"));

    [Fact]
    public void RejectsUnsupportedKey() =>
        Assert.Throws<ArgumentException>(() => HotkeyListener.ParseHotkey("f25"));

    [Fact]
    public void RejectsMultiCharNonFunctionKey() =>
        Assert.Throws<ArgumentException>(() => HotkeyListener.ParseHotkey("escape"));
}
