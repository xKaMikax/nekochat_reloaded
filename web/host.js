// Browser replacement for main.js + preload.js (the same host as on Android and iPhone).
// Every Electron BrowserWindow becomes an iframe with the same desktop page; the
// ipcMain handlers below mirror main.js one to one. Platform work (themes, notifications)
// goes to window.NekoNative, implemented in JavaScript by web/native.js.
(() => {
  const native = window.NekoNative;
  const desktop = document.querySelector('#desktop');

  // ---- native RPC ------------------------------------------------------------------
  const pending = new Map();
  let requestId = 0;
  function invoke(method, ...args) {
    return new Promise((resolve, reject) => {
      const id = String(++requestId);
      pending.set(id, { resolve, reject });
      native.call(id, method, JSON.stringify(args));
    });
  }
  function resolveNative(id, ok, payload) {
    const request = pending.get(id); if (!request) return;
    pending.delete(id);
    if (ok) request.resolve(JSON.parse(payload)); else request.reject(new Error(payload));
  }

  // ---- state (same names as main.js) -------------------------------------------------
  let activeTheme;
  let activeDisplay = { language: 'ru', loginUi: 'xp', micDeviceId: '' };
  let mainWindow, settingsWindow, themeBrowserWindow, emojiBrowserWindow, emojiBrowserOwner, controlPanelWindow;
  let profileWindow, roomCreateWindow, callWindow, callOwner, closingCallWindow = false;
  const detachedChatWindows = new Map();
  const windows = new Set();
  let zIndex = 1;
  // On a computer the windows stand on an XP desktop with a taskbar (web/desktop.js); on a phone they fill the screen.
  const xpDesktop = window.NKDesktop || { enabled: false, changed() {}, unread() {}, attach() {} };

  const clone = value => value === undefined ? undefined : JSON.parse(JSON.stringify(value));

  // ---- windows -----------------------------------------------------------------------
  function createWindow({ url, width, height, minWidth = 0, minHeight = 0, parent = null, maximized = false, onClose, icon }) {
    const win = { url, parent, minWidth, minHeight, listeners: new Map(), queue: [], loaded: false, destroyed: false, onClose, closingSilently: false, icon };
    win.element = document.createElement('div');
    win.element.className = 'nk-window';
    win.frame = document.createElement('iframe');
    // Calls need the microphone and screen capture inside the window frames.
    win.frame.allow = 'microphone; display-capture; autoplay; clipboard-write';
    win.element.append(win.frame);
    desktop.append(win.element);
    windows.add(win);
    setBounds(win, { width, height }, true);
    if (maximized) win.element.classList.add('maximized');
    fitToScreen(win);
    win.frame.addEventListener('load', () => {
      win.loaded = true;
      markFocus();
      // Electron's 'ready-to-show': deliver what was sent before the page was ready.
      win.queue.splice(0).forEach(([channel, data]) => send(win, channel, data));
      xpDesktop.changed();
    });
    win.frame.src = url;
    focus(win);
    return win;
  }
  function setBounds(win, bounds, center = false) {
    const area = desktop.getBoundingClientRect();
    const width = Math.max(win.minWidth, bounds.width ?? win.width);
    const height = Math.max(win.minHeight, bounds.height ?? win.height);
    Object.assign(win, { width, height });
    win.x = center ? Math.round((area.width - width) / 2) : bounds.x ?? win.x;
    win.y = center ? Math.round((area.height - height) / 2) : bounds.y ?? win.y;
    Object.assign(win.element.style, { left: `${win.x}px`, top: `${win.y}px`, width: `${width}px`, height: `${height}px` });
  }
  // A screen smaller than the PC window sizes (a phone) opens such windows maximized.
  function fitToScreen(win) {
    const area = desktop.getBoundingClientRect();
    if (win.width > area.width || win.height > area.height) win.element.classList.add('maximized', 'auto-maximized');
    else if (win.element.classList.contains('auto-maximized')) { win.element.classList.remove('maximized', 'auto-maximized'); setBounds(win, {}, true); }
    else setBounds(win, { x: Math.min(Math.max(0, win.x), Math.max(0, area.width - win.width)), y: Math.min(Math.max(0, win.y), Math.max(0, area.height - win.height)) });
  }
  window.addEventListener('resize', () => windows.forEach(fitToScreen));

  let focusedWindow = null;
  function focus(win) {
    if (!win || win.destroyed) return;
    win.element.classList.remove('hidden');
    if (win.minimized) { win.minimized = false; win.element.style.display = ''; renderTray(); }
    win.trayHidden = false;
    win.element.style.zIndex = String(++zIndex);
    focusedWindow = win;
    markFocus();
    xpDesktop.changed();
  }
  // Like Electron's focus/blur on PC: the other windows get the inactive frame (xp-inactive).
  function markFocus() {
    windows.forEach(item => { try { item.frame.contentDocument?.documentElement.classList.toggle('xp-inactive', item !== focusedWindow); } catch {} });
  }
  function show(win) { focus(win); }
  // Minimise hides only that window (the others stay); a chip at the bottom brings it back. The main
  // window still sends the app to the background.
  const trayStyle = document.createElement('style');
  trayStyle.textContent = '.nk-tray{position:absolute;left:0;right:0;bottom:0;z-index:99999;display:flex;gap:4px;padding:3px;overflow-x:auto;background:#ece9d8;border-top:1px solid #808080}.nk-tray-chip{flex:none;max-width:48%;padding:5px 10px;overflow:hidden;border:1px solid #003c74;border-radius:3px;background:linear-gradient(#fff,#ece9d8);color:#000;font:12px Tahoma,Arial,sans-serif;text-overflow:ellipsis;white-space:nowrap}';
  document.head.append(trayStyle);
  function renderTray() {
    const hidden = [...windows].filter(item => item.minimized && !item.destroyed);
    let tray = document.querySelector('.nk-tray');
    if (!hidden.length) { tray?.remove(); return; }
    if (!tray) { tray = document.createElement('div'); tray.className = 'nk-tray'; desktop.append(tray); }
    tray.innerHTML = '';
    for (const item of hidden) {
      const chip = document.createElement('button'); chip.type = 'button'; chip.className = 'nk-tray-chip';
      let title = ''; try { title = item.frame.contentDocument?.title || ''; } catch {}
      chip.textContent = title || 'Window'; chip.onclick = () => focus(item); tray.append(chip);
    }
  }
  function minimizeWindow(win) {
    if (isDestroyed(win)) return;
    if (win === mainWindow && !xpDesktop.enabled) { native.moveToBack(); return; }
    win.minimized = true; win.element.style.display = 'none';
    const next = [...windows].reverse().find(item => !item.minimized && !item.destroyed);
    if (next) focus(next); else { focusedWindow = null; markFocus(); }
    renderTray();
    xpDesktop.changed();
  }
  function isDestroyed(win) { return !win || win.destroyed; }

  function send(win, channel, data) {
    if (isDestroyed(win)) return;
    if (!win.loaded) { win.queue.push([channel, data]); return; }
    (win.listeners.get(channel) || []).forEach(callback => { try { callback(clone(data)); } catch (error) { console.warn(error); } });
  }
  function allWindows() { return [...windows]; }

  // BrowserWindow.close(): runs the window's 'close' handler, which may prevent it.
  function close(win) {
    if (isDestroyed(win)) return;
    if (!win.closingSilently && win.onClose?.() === false) return;
    destroy(win);
  }
  function destroy(win) {
    if (isDestroyed(win)) return;
    win.destroyed = true;
    windows.delete(win);
    // Electron closes child windows together with their parent.
    allWindows().filter(child => child.parent === win).forEach(child => { child.closingSilently = true; close(child); });
    win.onClosed?.();
    renderTray();
    win.element.remove();
    if (focusedWindow === win) focusedWindow = null;
    xpDesktop.changed();
    // Windows Update and its install window may have added or removed an add-on: the desktop looks again.
    xpDesktop.addonsChanged?.();
  }

  // ---- window openers (main.js) ------------------------------------------------------
  // tab: the page of Display Properties to show (the Control Panel opens them one by one).
  function openThemeSettings(owner, tab) {
    const page = typeof tab === 'string' && /^[a-z]+$/.test(tab) ? tab : '';
    if (!isDestroyed(settingsWindow)) { focus(settingsWindow); if (page) send(settingsWindow, 'settings:show-tab', page); return; }
    settingsWindow = createWindow({ url: `assets/html/theme_settings_frame.html${page ? `?tab=${page}` : ''}`, width: 520, height: 560, minWidth: 460, minHeight: 400, parent: owner });
    settingsWindow.onClosed = () => { settingsWindow = null; };
  }
  // The "Installing Update" window (Update window and client updates): a window of its own that gets its
  // items from openInstallWindow and answers with what was done (see main.js).
  const installJobs = new Map(); let installWindow;
  function cleanInstallItems(items) {
    return (Array.isArray(items) ? items : []).slice(0, 200).map(item => ({ id: String(item?.id || '').slice(0, 120), kind: ['pack', 'theme', 'client'].includes(item?.kind) ? item.kind : 'pack', name: String(item?.name || item?.id || '').slice(0, 200),
      ...(item?.kind === 'client' && item.release && typeof item.release === 'object' ? { release: JSON.parse(JSON.stringify(item.release)) } : {}) })).filter(item => item.id);
  }
  function openInstallWindow(owner, items) {
    return new Promise(resolve => {
      if (!isDestroyed(installWindow)) { resolve({ ok: [], failed: [], busy: true }); return; }
      const job = { items: cleanInstallItems(items), resolve, done: false };
      installWindow = createWindow({ url: 'assets/html/install_update.html', width: 520, height: 420, parent: owner });
      const opened = installWindow; installJobs.set(opened, job);
      opened.onClosed = () => { if (!job.done) resolve({ ok: [], failed: [], closed: true }); installJobs.delete(opened); if (installWindow === opened) installWindow = null; };
    });
  }
  function openThemeBrowser(owner) {
    if (!isDestroyed(themeBrowserWindow)) { focus(themeBrowserWindow); return; }
    themeBrowserWindow = createWindow({ url: 'assets/html/theme_browser.html', width: 940, height: 660, minWidth: 640, minHeight: 420, parent: owner });
    themeBrowserWindow.onClosed = () => { themeBrowserWindow = null; };
  }
  function openControlPanel(owner) {
    if (!isDestroyed(controlPanelWindow)) { focus(controlPanelWindow); return; }
    controlPanelWindow = createWindow({ url: 'assets/html/control_panel.html', width: 680, height: 480, minWidth: 420, minHeight: 320, parent: owner });
    controlPanelWindow.onClosed = () => { controlPanelWindow = null; };
  }
  // Add-ons from the Catalog (games, the Theme Editor…): a pack with addon/addon.json and its files.
  // Its pages say {{APP}} for the app, {{ADDON}}file for their own files and {{BRIDGE}} for this
  // platform's bridge; they are filled in and opened from blob: URLs, like main.js does on the PC.
  const APP_ROOT = new URL('./', location.href).href;
  const BRIDGE = '<script src="assets/js/web-bridge.js"></script><link rel="stylesheet" href="assets/css/web.css">';
  const addonWindows = new Map();
  async function openAddon(owner, id, query = {}) {
    let found = null;
    for (const pack of await invoke('pack:list').catch(() => [])) {
      const manifest = pack.files?.['addon/addon.json']; if (!manifest) continue;
      try { const info = await (await fetch(manifest)).json(); if (String(info.id || pack.id) === id || pack.id === id) { found = { info, files: pack.files }; break; } } catch {}
    }
    if (!found) return false;
    const { info, files } = found; const key = String(info.id || id);
    const existing = addonWindows.get(key);
    if (!isDestroyed(existing)) { if (!Object.keys(query).length) { focus(existing); return true; } close(existing); }
    const own = Object.fromEntries(Object.entries(files).filter(([name]) => name.startsWith('addon/')).map(([name, url]) => [name.slice(6), url]));
    const processed = {};
    const fill = text => text.replace(/\{\{APP\}\}/g, APP_ROOT).replace(/\{\{BRIDGE\}\}/g, BRIDGE).replace(/\{\{ADDON\}\}([\w.-]+)/g, (_, name) => processed[name] || own[name] || '');
    for (const name of Object.keys(own).filter(item => /\.css$/i.test(item))) processed[name] = URL.createObjectURL(new Blob([fill(await (await fetch(own[name])).text())], { type: 'text/css' }));
    const urls = { ...own, ...processed };
    const entryName = String(info.entry || 'index.html');
    const html = fill(await (await fetch(own[entryName])).text()).replace(/<head>/i, `<head><script>window.NK_ADDON = ${JSON.stringify({ id: key, files: urls }).replace(/</g, '\\u003c')};</script>`);
    const search = new URLSearchParams(Object.entries(query || {}).filter(([name, value]) => /^\w+$/.test(name) && typeof value === 'string' && value.length < 300)).toString();
    const size = info.window || {};
    const win = createWindow({ url: `${URL.createObjectURL(new Blob([html], { type: 'text/html' }))}${search ? `#${search}` : ''}`, width: size.width || 640, height: size.height || 480, minWidth: size.minWidth || 200, minHeight: size.minHeight || 150, parent: owner, icon: info.icon ? own[String(info.icon)] : undefined });
    addonWindows.set(key, win);
    win.onClosed = () => { if (addonWindows.get(key) === win) addonWindows.delete(key); };
    return true;
  }
  // Games (Minesweeper, an add-on): a challenge from a chat passes the level, seed and chat.
  function openGame(owner, options = {}) {
    const level = ['beginner', 'intermediate', 'expert'].includes(options.level) ? options.level : '';
    return openAddon(owner, 'minesweeper', { ...(level ? { level } : {}), ...(/^\d{1,10}$/.test(String(options.seed || '')) ? { seed: String(options.seed) } : {}), ...(/^(room|dm):\d+$/.test(options.chat || '') ? { chat: options.chat } : {}) });
  }
  // The HTML Help viewer of XP: spec is 'catalog' or 'addon:<id>' (the Help an add-on brings).
  let helpViewerWindow;
  function openHelpViewer(owner, spec) {
    const query = /^addon:[\w.-]+$/.test(spec || '') ? `?addon=${spec.slice(6)}` : /^[a-z-]+$/.test(spec || '') ? `?book=${spec}` : '';
    if (!isDestroyed(helpViewerWindow)) close(helpViewerWindow);
    helpViewerWindow = createWindow({ url: `assets/html/help_viewer.html${query}`, width: 620, height: 460, minWidth: 380, minHeight: 300, parent: owner });
    helpViewerWindow.onClosed = () => { helpViewerWindow = null; };
  }
  // About box (XP's ShellAbout look): 'nekochat', 'catalog' or 'addon:<id>'.
  let aboutWindow;
  function openAbout(owner, appName) {
    const name = /^(nekochat|catalog|addon:[\w.-]+)$/.test(appName || '') ? appName : 'nekochat';
    if (!isDestroyed(aboutWindow)) close(aboutWindow);
    aboutWindow = createWindow({ url: `assets/html/about.html?app=${encodeURIComponent(name)}`, width: 420, height: 380, minWidth: 380, minHeight: 340, parent: owner });
    aboutWindow.onClosed = () => { aboutWindow = null; };
  }
  // Help and Support Center.
  let helpWindow;
  function openHelp(owner, topic) {
    const page = typeof topic === 'string' && /^[a-z-]+$/.test(topic) ? topic : '';
    if (!isDestroyed(helpWindow)) { focus(helpWindow); if (page) send(helpWindow, 'help:topic', page); return; }
    helpWindow = createWindow({ url: `assets/html/help_center.html${page ? `?topic=${page}` : ''}`, width: 820, height: 580, minWidth: 460, minHeight: 360, parent: owner });
    helpWindow.onClosed = () => { helpWindow = null; };
  }
  // Control Panel applets (Display, Sounds, Mouse…): Display Properties showing only their pages.
  const appletWindows = new Map();
  function openApplet(owner, applet, tab) {
    const name = typeof applet === 'string' && /^[a-z]+$/.test(applet) ? applet : 'display';
    const page = typeof tab === 'string' && /^[a-z]+$/.test(tab) ? tab : '';
    const existing = appletWindows.get(name);
    if (!isDestroyed(existing)) { focus(existing); if (page) send(existing, 'settings:show-tab', page); return; }
    const [width, height] = { display: [520, 560], backups: [520, 560], mouse: [410, 480], updates: [410, 520], assistant: [420, 360] }[name] || [440, 420];
    const win = createWindow({ url: `assets/html/theme_settings_frame.html?applet=${name}${page ? `&tab=${page}` : ''}`, width, height, minWidth: 380, minHeight: 320, parent: owner });
    appletWindows.set(name, win);
    win.onClosed = () => { if (appletWindows.get(name) === win) appletWindows.delete(name); };
  }
  // Windows opened from the Control Panel belong to the chat window, so they stay open when it closes.
  const windowOwner = win => win === controlPanelWindow ? win.parent : win;
  function openEmojiBrowser(owner) {
    emojiBrowserOwner = owner;
    if (!isDestroyed(emojiBrowserWindow)) { focus(emojiBrowserWindow); return; }
    emojiBrowserWindow = createWindow({ url: 'assets/html/emoji_browser.html', width: 520, height: 580, minWidth: 420, minHeight: 400, parent: owner });
    emojiBrowserWindow.onClosed = () => { emojiBrowserWindow = null; emojiBrowserOwner = null; };
  }
  function showSystemDialog(owner, data = {}) {
    const dialogWindow = createWindow({ url: 'assets/html/system_dialog.html', width: 380, height: 185, minWidth: 330, minHeight: 165, parent: owner });
    send(dialogWindow, 'system:update', data);
  }
  function openProfileSettings() {
    if (!isDestroyed(profileWindow)) { focus(profileWindow); return; }
    profileWindow = createWindow({ url: 'assets/html/profile_settings_frame.html', width: 700, height: 520, minWidth: 460, minHeight: 360 });
    profileWindow.onClosed = () => { profileWindow = null; };
  }
  function openRoomCreate(owner) {
    if (!isDestroyed(roomCreateWindow)) { focus(roomCreateWindow); return; }
    roomCreateWindow = createWindow({ url: 'assets/html/room_create.html', width: 400, height: 470, minWidth: 350, minHeight: 360, parent: owner });
    roomCreateWindow.onClosed = () => { roomCreateWindow = null; };
  }

  function sendCallState(state) {
    if (!isDestroyed(callWindow)) send(callWindow, 'call:update', state);
    // The call window cannot pop up over other apps, so ring through a notification.
    if (state?.incoming && !native.isForeground()) native.notifyCall(String(state.title || 'Nekochat Reloaded'), String(state.status || ''));
  }
  function openCallWindow(owner, state) {
    callOwner = owner;
    if (!isDestroyed(callWindow)) { sendCallState(state); return; }
    callWindow = createWindow({ url: 'assets/html/call.html', width: 520, height: 430, minWidth: 380, minHeight: 300, parent: owner });
    sendCallState(state);
    callWindow.onClosed = () => {
      const shouldNotify = !closingCallWindow;
      callWindow = null; closingCallWindow = false;
      native.cancelCall();
      if (shouldNotify && !isDestroyed(callOwner)) send(callOwner, 'call:action', { action: 'dismiss' });
      callOwner = null;
    };
  }
  function closeCallWindow() {
    if (isDestroyed(callWindow)) return;
    closingCallWindow = true;
    close(callWindow);
  }

  function chatKey(chat) {
    const kind = chat?.kind === 'room' ? 'room' : chat?.kind === 'dm' ? 'dm' : null;
    const id = Number(chat?.id);
    return kind && Number.isInteger(id) && id >= 1 ? { kind, id, key: `${kind}:${id}` } : null;
  }
  function openDetachedChat(owner, chat) {
    const parsed = chatKey(chat); if (!parsed) return false;
    const { kind, id, key } = parsed;
    const existing = detachedChatWindows.get(key);
    if (!isDestroyed(existing)) { focus(existing); return true; }
    const win = createWindow({
      url: `assets/html/index.html?${new URLSearchParams({ detached: '1', kind, id: String(id) })}`,
      width: 620, height: 480, minWidth: 400, minHeight: 260,
      onClose: () => {
        if (isDestroyed(mainWindow)) return true;
        returnDetachedChat(win, { kind, id });
        return false;
      },
    });
    win.onClosed = () => detachedChatWindows.delete(key);
    detachedChatWindows.set(key, win);
    return true;
  }
  function returnDetachedChat(sender, chat) {
    const parsed = chatKey(chat); if (!parsed || isDestroyed(mainWindow)) return;
    if (detachedChatWindows.get(parsed.key) !== sender) return;
    // main.js ignores drops outside the main window; here the main window fills the screen.
    show(mainWindow);
    send(mainWindow, 'chat:restore', { kind: parsed.kind, id: parsed.id });
    sender.closingSilently = true;
    close(sender);
  }
  function closeDetachedChats() {
    for (const win of detachedChatWindows.values()) { win.closingSilently = true; close(win); }
  }
  function focusDetachedChat(chat) {
    const parsed = chatKey(chat); if (!parsed) return false;
    const win = detachedChatWindows.get(parsed.key);
    if (isDestroyed(win)) return false;
    show(win);
    return true;
  }

  function notifyThemeChanged(theme) { allWindows().forEach(win => send(win, 'theme:changed', theme)); }
  function notifyDisplayChanged(settings) { allWindows().forEach(win => send(win, 'display:changed', shownDisplay(settings))); }
  // Inside the XP desktop a Windows logon would be a second Windows: Nekochat signs in like a messenger there.
  function shownDisplay(settings = activeDisplay) { return clone(xpDesktop.enabled ? { ...settings, loginUi: 'messenger' } : settings); }

  // ---- window.windowControls (preload.js) ----------------------------------------------
  function controlsFor(win) {
    const on = channel => callback => {
      if (!win.listeners.has(channel)) win.listeners.set(channel, []);
      win.listeners.get(channel).push(callback);
    };
    return {
      // There is no taskbar to restore a window from: minimising the main window does nothing,
      // other windows are closed like on a phone.
      minimize: () => minimizeWindow(win),
      maximize: () => { win.element.classList.remove('auto-maximized'); win.element.classList.toggle('maximized'); fitToScreen(win); },
      close: () => close(win),
      setWindowMeta: () => {},
      openThemeSettings: tab => openThemeSettings(windowOwner(win), tab),
      openControlPanel: () => openControlPanel(win),
      openApplet: (applet, tab) => openApplet(windowOwner(win), applet, tab),
      openHelp: topic => openHelp(windowOwner(win), topic),
      openAbout: appName => openAbout(windowOwner(win), appName),
      openHelpViewer: spec => openHelpViewer(windowOwner(win), typeof spec === 'string' ? spec : ''),
      openAddon: (id, query) => openAddon(windowOwner(win), String(id || ''), query && typeof query === 'object' ? clone(query) : {}),
      openGame: options => openGame(windowOwner(win), clone(options) || {}),
      openThemeBrowser: () => openThemeBrowser(windowOwner(win)),
      openInstallWindow: items => openInstallWindow(windowOwner(win), items),
      getInstallJob: () => Promise.resolve(installJobs.get(win)?.items || []),
      finishInstall: summary => { const job = installJobs.get(win); if (!job) return; job.done = true; job.resolve(summary && typeof summary === 'object' ? clone(summary) : { ok: [], failed: [] }); close(win); },
      openEmojiBrowser: () => openEmojiBrowser(win),
      openProfileSettings: () => openProfileSettings(),
      openRoomCreate: () => openRoomCreate(win),
      openCallWindow: state => openCallWindow(win, clone(state) || {}),
      updateCallWindow: state => sendCallState(clone(state) || {}),
      closeCallWindow: () => closeCallWindow(),
      callAction: action => { if (!isDestroyed(callOwner)) send(callOwner, 'call:action', clone(action) || {}); },
      detachChat: chat => Promise.resolve(openDetachedChat(win, clone(chat))),
      returnChat: chat => returnDetachedChat(win, clone(chat)),
      closeDetachedChats: () => closeDetachedChats(),
      focusDetachedChat: chat => Promise.resolve(focusDetachedChat(clone(chat))),
      listThemes: () => invoke('theme:list'),
      getActiveTheme: () => Promise.resolve(clone(activeTheme)),
      previewTheme: (id, scheme) => invoke('theme:preview', id, scheme),
      applyTheme: async (id, scheme) => { activeTheme = await invoke('theme:apply', id, scheme); notifyThemeChanged(activeTheme); return clone(activeTheme); },
      importTheme: () => invoke('theme:import'),
      // Updates (nekochat.js): the site is the update; reloading loads the new version.
      getUpdateInfo: () => Promise.resolve({ mode: 'reload', platform: 'web' }),
      // Settings backups (backup.js): themes travel as base64, like on Android and iPhone.
      exportThemeFiles: async () => (await invoke('backup:export-themes')).map(file => ({ path: file.path, data: Uint8Array.from(atob(file.data), char => char.charCodeAt(0)) })),
      restoreThemeFiles: archive => { let binary = ''; const bytes = new Uint8Array(archive); for (let i = 0; i < bytes.length; i += 0x8000) binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000)); return invoke('backup:restore-themes', btoa(binary)); },
      listCatalogThemes: () => invoke('theme:browser-list'),
      getCatalogThemeDetails: id => invoke('theme:browser-details', String(id || '')),
      installCatalogTheme: id => invoke('theme:browser-install', String(id || '')),
      // Cursor, sound and icon packs from the catalog (theme-browser.js, theme-settings.js, packs.js).
      listCatalogPacks: () => invoke('pack:catalog'),
      installCatalogPack: id => invoke('pack:install', String(id || '')),
      listPacks: () => invoke('pack:list'),
      removePack: id => invoke('pack:remove', String(id || '')),
      removeTheme: async id => {
        const result = await invoke('theme:remove', String(id || ''));
        if (result?.activeTheme && result.activeTheme.revision !== activeTheme?.revision) { activeTheme = result.activeTheme; notifyThemeChanged(activeTheme); }
        return result;
      },
      // Unread messages in the tab title and on the installed app's icon.
      setUnreadCount: count => { const n = Math.max(0, Number(count) || 0); document.title = n ? `(${n}) Nekochat Reloaded` : 'Nekochat Reloaded'; try { n ? navigator.setAppBadge?.(n) : navigator.clearAppBadge?.(); } catch {} xpDesktop.unread(n); },
      notifyMessage: message => native.notifyMessage(String(message?.sender || 'User'), String(message?.content || ''), String(message?.avatarUrl || '')),
      showSystemDialog: data => showSystemDialog(win, clone(data) || {}),
      systemAction: action => { if (!isDestroyed(win.parent)) send(win.parent, 'system:action', clone(action)); },
      getDisplaySettings: () => Promise.resolve(shownDisplay()),
      // Signed in or not (nekochat.js): on the XP desktop the Nekochat window is a narrow messenger window until
      // somebody signs in, then the size of the chats.
      loginState: loggedIn => {
        if (!xpDesktop.enabled || win !== mainWindow || win.element.classList.contains('maximized')) return;
        const size = loggedIn ? { width: 807, height: 562 } : { width: 330, height: 560 };
        if (win.width === size.width && win.height === size.height) return;
        const area = desktop.getBoundingClientRect();
        setBounds(win, { ...size, x: Math.max(0, Math.min(win.x + Math.round((win.width - size.width) / 2), area.width - size.width)), y: Math.max(0, Math.min(win.y, area.height - size.height)) });
      },
      // getDisplayMedia shows the browser's own picker; nekochat.js checks for support.
      prepareDisplayCapture: () => Promise.resolve(true),
      applyDisplaySettings: async settings => { activeDisplay = await invoke('display:apply', settings || {}); notifyDisplayChanged(activeDisplay); return shownDisplay(); },
      onThemeChanged: on('theme:changed'),
      onSettingsTab: on('settings:show-tab'),
      onHelpTopic: on('help:topic'),
      onDisplayChanged: on('display:changed'),
      onProfileChanged: on('profile:changed'),
      onRoomCreated: on('room:created'),
      onCallUpdate: on('call:update'),
      onCallAction: on('call:action'),
      onChatRestore: on('chat:restore'),
      onEmojiSelected: on('emoji:selected'),
      onSystemDialog: on('system:update'),
      onSystemAction: on('system:action'),
      selectEmoji: emoji => {
        if (win !== emojiBrowserWindow || typeof emoji !== 'string' || emoji.length > 32) return;
        if (!isDestroyed(emojiBrowserOwner)) send(emojiBrowserOwner, 'emoji:selected', emoji);
        close(emojiBrowserWindow);
      },
      profileChanged: user => allWindows().forEach(target => send(target, 'profile:changed', user)),
      roomCreated: room => { if (!isDestroyed(win.parent)) send(win.parent, 'room:created', room); close(win); },
      resize: (direction, dx, dy) => {
        if (win.element.classList.contains('maximized')) return;
        let { x, y, width, height } = win;
        if (direction.includes('e')) width += dx;
        if (direction.includes('s')) height += dy;
        if (direction.includes('w')) { width -= dx; x += dx; }
        if (direction.includes('n')) { height -= dy; y += dy; }
        if (width < win.minWidth) { if (direction.includes('w')) x -= win.minWidth - width; width = win.minWidth; }
        if (height < win.minHeight) { if (direction.includes('n')) y -= win.minHeight - height; height = win.minHeight; }
        setBounds(win, { x, y, width, height });
      },
    };
  }

  // Finds the window that owns a frame (the chat iframe sits inside index.html).
  function windowFor(frameWindow) {
    let current = frameWindow;
    while (current.parent && current.parent !== window) current = current.parent;
    return allWindows().find(win => win.frame.contentWindow === current);
  }

  // ---- back button -----------------------------------------------------------------------
  const backHandlers = new Map();
  let screenCaptureEnded = null;
  function topWindow() { return allWindows().filter(win => !win.element.classList.contains('hidden')).sort((a, b) => Number(b.element.style.zIndex) - Number(a.element.style.zIndex))[0]; }
  function back() {
    const win = topWindow();
    if (!win) return false;
    // Frames of the top window, innermost first: close an open <dialog> etc.
    const handlers = [...backHandlers.entries()].filter(([frameWindow]) => !frameWindow.closed && windowFor(frameWindow) === win).reverse();
    for (const [, handler] of handlers) { try { if (handler()) return true; } catch {} }
    if (win === mainWindow) return false;
    close(win);
    return true;
  }

  window.NKHost = {
    resolveNative,
    controlsFor(frameWindow) {
      const win = windowFor(frameWindow);
      if (!win) return undefined;
      win.controls ||= controlsFor(win);
      return win.controls;
    },
    focusFrom(frameWindow) { focus(windowFor(frameWindow)); },
    requestNotifications: () => native.requestNotifications(),
    moveBy(frameWindow, dx, dy) {
      const win = windowFor(frameWindow);
      if (!win || win.element.classList.contains('maximized')) return;
      setBounds(win, { x: win.x + dx, y: win.y + dy });
    },
    registerBack(frameWindow, handler) { backHandlers.set(frameWindow, handler); frameWindow.addEventListener('pagehide', () => backHandlers.delete(frameWindow)); },
    back,
    // Screen sharing hooks (used on Android; unused in the browser).
    startScreenCapture: () => invoke('screen:start'),
    stopScreenCapture: () => native.stopScreenCapture(),
    onScreenCaptureEnded(callback) { screenCaptureEnded = callback; },
    screenCaptureEnded() { const callback = screenCaptureEnded; screenCaptureEnded = null; callback?.(); },
  };

  // ---- startup (app.whenReady in main.js) ----------------------------------------------------
  Promise.all([invoke('theme:current'), invoke('display:current')]).catch(() => [null, activeDisplay]).then(([theme, display]) => {
    activeTheme = theme; activeDisplay = display || activeDisplay;
    mainWindow = createWindow({
      url: 'assets/html/index.html', width: xpDesktop.enabled ? 330 : 807, height: xpDesktop.enabled ? 560 : 562, minWidth: 320, minHeight: 180, maximized: !xpDesktop.enabled, icon: 'assets/images/nekochat_icon.png',
      // Closing the main window hides it on PC (tray); on a phone it stays on screen. On the XP desktop it goes
      // to the tray too: its taskbar button disappears, the tray icon and the desktop icon bring it back.
      onClose: () => {
        if (xpDesktop.enabled) { minimizeWindow(mainWindow); mainWindow.trayHidden = true; xpDesktop.changed(); } else native.moveToBack();
        return false;
      },
    });
    mainWindow.onClosed = () => { mainWindow = null; };
    if (xpDesktop.enabled) xpDesktop.attach(desktopApi());
  });

  // What the XP desktop (web/desktop.js) may do: the same windows the client opens from its menus.
  function desktopApi() {
    return {
      language: () => activeDisplay.language,
      windows: allWindows,
      focused: () => focusedWindow,
      main: () => mainWindow,
      focus,
      minimize: minimizeWindow,
      showMain: () => focus(mainWindow),
      openCatalog: () => openThemeBrowser(null),
      openControlPanel: () => openControlPanel(null),
      openDisplay: () => openThemeSettings(null),
      openHelp: () => openHelp(null),
      openAbout: () => openAbout(null, 'nekochat'),
      openAddon: id => openAddon(null, id),
      // Log Off signs out of Nekochat (the session stays among the saved ones), like the client's own Log Off.
      logOff: () => {
        try { mainWindow.frame.contentDocument.querySelector('#app-host')?.contentWindow?.leaveAccount?.(false); } catch {}
        focus(mainWindow);
      },
      // Installed add-ons for the desktop icons and the Start menu: id, name, icon.
      addons: async () => {
        const found = [];
        for (const pack of await invoke('pack:list').catch(() => [])) {
          const manifest = pack.files?.['addon/addon.json']; if (!manifest) continue;
          try {
            const info = await (await fetch(manifest)).json();
            if (Array.isArray(info.Platforms) && !info.Platforms.includes('web')) continue;
            // 32 x 32 for the desktop and the Start menu (icon32), 16 x 16 for All Programs (icon).
            const small = info.icon ? pack.files[`addon/${info.icon}`] : '';
            const large = info.icon32 ? pack.files[`addon/${info.icon32}`] : '';
            found.push({ id: String(info.id || pack.id), name: info.name || pack.id, icon: large || small, icon16: small || large, desktop: true });
          } catch {}
        }
        return found;
      },
    };
  }
})();
