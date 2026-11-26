# Appearance and typography

Open **Settings → Appearance & typography** to set Silan's appearance mode, contrast, panel
motion, typography, language, and time format. Appearance preferences are saved separately on each
device or browser.

## Appearance mode

Choose **System** to follow your operating system's light or dark schedule, or pin Silan to
**Light** or **Dark**.

You can also run **Change appearance** from the command palette, or press `Cmd+Option+Shift+A` on
macOS / `Ctrl+Alt+Shift+A` on Windows and Linux to cycle through modes. Customize this shortcut in
**Settings → Shortcuts** (`appearance.cycle`).

## Interface

- **Contrast:** Adjust the contrast of colors and borders across the interface.
- **Panel animations** (under **Advanced**): The sidebar, right panel, and terminal drawer open and
  close immediately by default (`0 ms`). Move the slider up to `400 ms` to add motion unless reduced
  motion is enabled in your operating system. Switching between conversations snaps directly to the
  destination's panel state without replaying transitions.

## Typography

- **Interface font:** Family and size for everything outside code blocks and the terminal.
- **Monospace font:** Family and size for code blocks, diffs, file previews, and the terminal.
- **Word wrap:** Wrap long lines in code blocks, diffs, and file previews by default.
- **Separate fonts** (under **Advanced**): Configure **Prompt font**, **Code font**, and **Terminal
  font** independently instead of sharing one monospace font.
- **Font smoothing** (macOS, under **Advanced**): Use thinner grayscale text smoothing instead of
  the macOS default.

## Display

- **Language:** Switch between **English** and **Simplified Chinese** (`简体中文`).
- **Time format:** Follow your system clock or choose 12-hour / 24-hour timestamps.

## Math

Turn on **Render math** in **Settings → Interaction & notifications** to typeset LaTeX in messages
and Markdown previews. It reads `$…$`, `$$…$$`, `\(…\)`, and `\[…\]` outside of code, as well as
fenced `math` blocks. Dollar amounts such as `$5 and $10` stay literal text; write `\$` to escape
any other dollar sign. Copying a formula or exporting a table preserves the TeX source.
