# Terminal

T3 Code includes integrated terminals running on the environment's host machine, with persistent scrollback across reconnects.

## Share terminals across conversations

Open **Global terminal** from the sidebar or command palette. Its tabs belong to the connected environment and stay available when you switch projects or conversations. The conversation's own terminal stays separate. Closing or hiding the window leaves its shells running; closing a tab ends that shell. Shells end when the host server stops.

On desktop, drag and resize the separate window and use its pin button to keep it above other applications. On web, the floating panel can be resized inside the page. The native mobile app does not provide this window.

Ask an agent to “Read the global terminal tab `build`” or “Run `npm start` in the existing global tab `dev`.” Agents can list tabs and read recent output on demand. Opening a tab or sending input requires full access. Input goes to the program currently in the foreground, even when the window is hidden. Other agents and users in the environment can read the output, so keep secrets out of shared tabs.

In a skill, use `global_terminal_list` to identify the tab or `global_terminal_open` to create or reveal one. Use `global_terminal_read` to check the prompt and get the tab's current `terminalId` and `pid`. Pass both to `global_terminal_write` with `data` such as `"npm start\r"`. The final `\r` presses Enter. Omit it to type without submitting. A successful write confirms delivery only. Read the tab again to check the result.

In either a global or conversation terminal, right-click **Clear all** to clear only that tab's screen and retained scrollback. This does not stop its running command or clear other tabs.

## Choose a shell

Set `T3CODE_TERMINAL_SHELL` in the T3 server's environment to an executable name or full path (no quotes or arguments) to override the platform default shell for new terminals. This does not affect agent commands or project setup/settle scripts.

Example for Git Bash on Windows (PowerShell, then fully quit and reopen T3 Code):

```powershell
[Environment]::SetEnvironmentVariable('T3CODE_TERMINAL_SHELL', 'C:\Program Files\Git\bin\bash.exe', 'User')
```

> Note: Use `bin\bash.exe`, not `git-bash.exe`. Remove with `$null` to restore the default.

## Links that open a browser

When a command in a terminal on a Linux host opens a web page, such as `gh auth login --web` or a dev server's `--open`:

- **Desktop app on that host**: the page follows **Open links in** (**Settings → Browser**), which picks your default browser (the default) or a new tab in the thread's built-in browser.
- **Other hosts**, such as a server started with `t3` on a headless or remote machine: the page opens as a new tab in the thread's built-in browser, so you see it on web and mobile.

Pages that aren't `http` or `https`, such as local files, open in the host's default browser. T3 Code also prints the URL in the terminal, unless the command hides that output, so you can open it yourself if no page appears.

A `BROWSER` you set is kept, even an empty one. You can set it in your shell profile, in the environment that launches T3 Code, or in a provider instance's environment. If a provider instance removes `BROWSER`, it stays removed. Not available on Windows or macOS, or when the T3 Code data folder path has spaces or quotes. There, commands open pages as before.

## Scrollback and navigation

Each terminal retains up to **5,000 lines** and **8 MiB** of scrollback on the server.

Right-click **Find** in a global or conversation terminal to search the current tab’s output. Search starts at the latest match and includes text wrapped onto another line. Press `Enter` or `Shift+Enter` to cycle through matches and `Esc` to return to the terminal. On macOS you can also use `Cmd+G` and `Cmd+Shift+G` in the search field.

| Action                     | macOS                             | Windows / Linux                              |
| -------------------------- | --------------------------------- | -------------------------------------------- |
| Find text                  | `Cmd+F`                           | `Ctrl+Shift+F`                               |
| Copy                       | `Cmd+C`                           | `Ctrl+Shift+C`                               |
| Paste                      | `Cmd+V`                           | `Ctrl+V` on Windows, `Ctrl+Shift+V` on Linux |
| Clear all                  | `Cmd+K`                           | `Ctrl+Shift+K`                               |
| Add selection to chat      | `Cmd+Shift+Enter`                 | `Ctrl+Shift+Enter`                           |
| Scroll page up/down        | `Shift+PageUp` / `Shift+PageDown` | `Shift+PageUp` / `Shift+PageDown`            |
| Jump to start / latest     | `Cmd+Home` / `Cmd+End`            | `Ctrl+Shift+Home` / `Ctrl+Shift+End`         |
| Select all retained output | `Cmd+A`                           | `Ctrl+Shift+A` (`Ctrl+A` stays shell home)   |
| Next / previous terminal   | `Cmd+Shift+]` / `Cmd+Shift+[`     | `Ctrl+Alt+]` / `Ctrl+Alt+[`                  |

**Add selection to chat** is available in conversation terminals only. `Ctrl+L` still sends the shell’s clear-screen command.

On iOS/iPadOS, long-press the terminal to paste or choose **Select Text**.

## fish shell

T3 Code launches `fish` with `no-query-term` to avoid startup delays, which overrides universal `fish_features`. To keep custom flags or re-enable `query-term`, export `fish_features` in the environment that launches T3 Code.
