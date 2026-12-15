# Web version as a Windows XP desktop - design

Date: 2026-12-15. Parts 1 and 2 of 4 (Notepad and Paint get their own designs later).

## Intent

On a computer, the web version of Nekochat Reloaded stops being one client window on a beige background and becomes a
whole Windows XP in the browser: desktop, taskbar, Start menu, windows you move and minimise, games, later Notepad and
Paint. Nekochat Reloaded is one program on that desktop. You do not "log on to Windows": the system is just there, and
you sign in to your Nekochat account in a messenger-style window, like the messengers of the early 2000s.

Why: the web version becomes the showcase of the project - open the site and you are in "your own XP", not in a chat
page. The look must be one to one with the original, taken from the real XP files.

## Goals

- Desktop in the browser on a computer: wallpaper, desktop icons, taskbar, Start button, Start menu, tray with clock.
- Every picture of the taskbar and Start menu comes from the active theme's `.msstyles` (Luna: `BLUE_TASKBARBACKGROUND_BMP`,
  `BLUE_STARTBUTTON_BMP`, `BLUE_TASKBANDBUTTON_BMP`, `BLUE_TASKBARTRAY_BMP`, `BLUE_STARTUSERPANEL_BMP`,
  `BLUE_STARTPANELMFUBACKGROUND_BMP`, `BLUE_STARTPANELPLACESBACKGROUND_BMP`, `BLUE_STARTPANELMOREPROG*`,
  `BLUE_STARTPANELLOGOFF*`, separators, chevrons...), with the sizes, margins, fonts and colours from the theme's ini
  (TEXTFILE resources). Changing the theme (Luna blue/olive/silver, Royale, Zune, Classic) changes the taskbar and Start
  menu too, as in real XP. Classic has no msstyles: its taskbar and Start menu are the Classic ones (system colours,
  3D bevels).
- Icons (My Documents-style program icons, All Programs, Control Panel, Help, Log Off, Turn Off...) are taken once from
  the XP ISO (`shell32.dll`, `explorer.exe`, program files), 32-bit icons keeping their alpha channel.
- Windows of the desktop: each client window and add-on window gets a taskbar button; minimise, restore, maximise,
  close, focus by clicking its taskbar button; the active window's button is shown pressed; flashing button for a new
  message when the chat window is not active.
- Start menu (two columns, XP layout): user pane at the top with the Nekochat avatar and display name ("Guest" / "Гость"
  before signing in); left: Nekochat Reloaded, installed games and programs, "All Programs" with a submenu (Games,
  Accessories); right: Control Panel, Windows Update (Catalog), Help and Support, About; bottom: Log Off (signs out of
  Nekochat) and Turn Off Computer (an XP "Turn off computer" dialog; turning off shows a goodbye screen and closes the
  desktop to a "click to start" screen - it never closes the browser tab by itself).
- Desktop icons only for things that open: Nekochat Reloaded, installed games and add-ons, Windows Update, Help.
  Double click opens, single click selects, like XP.
- Tray: clock (local time, tooltip with the date), Nekochat icon (status, unread mark, click opens the chat window),
  sound volume icon only if it does something.
- Messenger-style sign-in (part 2): a third logon look `loginUi: 'messenger'` in the shared client: a small window with
  the Nekochat logo, user name, password, "Remember me", "Sign in automatically", status to sign in as, "Create an
  account", server choice kept where the classic logon has it. After signing in the same window becomes the contact and
  chat list. The web desktop uses it by default; on PC and phones it is a choice in Display / User Accounts settings next
  to the Welcome screen and Classic logon.
- Bilingual (ru/en) everywhere, like the rest of the client.

## Non-goals (first version)

- Phones and narrow screens: no desktop. Below a width threshold (the builder picks it, about 800 px, or a touch-only
  device) the web version stays as it is today: the client full screen.
- Desktop for the PC (Electron) and phone apps. The desktop is the web version only. The messenger logon is shared.
- My Computer, Recycle Bin, a file Explorer, Run, Search: not in this version (no icons that do nothing).
- Notepad and Paint: parts 3 and 4, designed separately (they will be Catalog add-ons that the web desktop installs by
  default).
- Right-click menus on the desktop beyond what is needed (Properties may open Display settings; nothing fake).

## Anti-goals

- A look that is "XP-ish" instead of the original: hand-drawn CSS gradients where the theme has a bitmap.
- Breaking the phone web version, the PC client, or Android/iPhone apps.
- Desktop pieces that ignore the active theme.

## Constraints

- The web version lives in `web_client/` (branch `main`) and is published only with a stable release; work is committed
  locally and not pushed before that. `assets/` and `prebuilt/` come from the PC repo through
  `web_client/tools/sync-from-pc.sh`; desktop code belongs in `web_client/web/` (web only). The shared logon change goes
  into the PC repo's `assets/` and is synced to Android, iPhone and web copies as usual.
- Windows are iframes managed by `web/host.js` (it mirrors `main.js`); the desktop builds on that window manager.
- Theme images are produced by two renderers: `tools/import_msstyles.py` (PC, also produces `prebuilt/Luna`) and
  `web/themes.js` (themes imported or installed in the web version). Both must export the new taskbar and Start menu
  parts under the same file names and CSS variables. Android/iPhone renderers do not need them.
- Magenta is the transparent colour in msstyles bitmaps; 32-bit images keep alpha.
- Theme CSS variables, not fixed colours. Check in Luna and Classic.
- Repo rules: never remove client features; commit each finished part; English in commits and anything on GitHub.

## Approaches

1. Taskbar and Start menu drawn from the active theme's `.msstyles` at theme load, icons extracted once from the ISO
   (chosen by the user: "take the assets from the theme files, one to one with the original").
2. Extract the Luna bitmaps once into static PNGs - faster, but the taskbar stays blue when the theme changes. Rejected.
3. An existing open-source XP web desktop - not built on our themes or windows, and not the original assets. Rejected.

## Decided

- Desktop only on computers; phones keep today's full-screen client.
- Taskbar and Start menu from the theme files, matching the original one to one.
- Notepad and Paint as Catalog add-ons, installed by default on the web desktop (later parts).
- Signing in is to the Nekochat account in a messenger-style window, not a Windows logon.

## Calls made while building part 1 (the user asked for a working version)

- First version takes the taskbar and Start menu from Luna (Blue) once, into `web/desktop/` (tools/extract_desktop_art.py).
  Following the active theme (renderers export the parts) comes next; until then other themes keep the Luna taskbar.
- Closing the Nekochat window hides it to the tray: its taskbar button goes, the connection stays, the tray icon and the
  desktop icon bring it back. Log Off signs out of Nekochat (leaveAccount without forgetting the saved session).
  Turn Off shows a black "safe to turn off" screen; a click starts the desktop again. Restart reloads the page.
- Wallpaper: Bliss for now (no new setting yet).
- Desktop mode: a fine pointer and a window of at least 800 x 560; anything else keeps today's full-screen client.

## Left to the builder

- Exact mapping of msstyles parts/states to CSS (sizing margins from the ini), file and variable names.
- Window manager details: drag, z-order, maximise area above the taskbar, restoring positions.
- Which ISO icons exactly, and the desktop icon grid.
- Boot sequence: whether a short XP boot screen is shown first (if so, from the real XP boot image).
