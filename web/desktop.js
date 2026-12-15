// The Windows XP desktop of the web version on a computer: wallpaper, desktop icons, taskbar with a button for every
// window, Start menu, tray with the clock. On a phone or a touch screen nothing changes: the client stays full screen.
// The windows are the host's (web/host.js); it calls NKDesktop.attach() with what the desktop may do, and
// NKDesktop.changed() whenever a window opens, closes, gets the focus or is minimised.
(() => {
  const enabled = matchMedia('(pointer: fine)').matches && innerWidth >= 800 && innerHeight >= 560;
  const desktop = { enabled, attach() {}, changed() {}, unread() {} };
  window.NKDesktop = desktop;
  if (!enabled) return;
  document.documentElement.classList.add('nk-desktop');

  const ART = 'web/desktop/';
  const TEXT = {
    en: { start: 'start', nekochat: 'Nekochat Reloaded', nekochatSub: 'Chats and calls', update: 'Windows Update', updateSub: 'Themes, games, helpers', allPrograms: 'All Programs',
      games: 'Games', controlPanel: 'Control Panel', display: 'Display', help: 'Help and Support', about: 'About Nekochat Reloaded', logOff: 'Log Off', turnOff: 'Turn Off Computer',
      guest: 'Guest', turnOffTitle: 'Turn off computer', standBy: 'Stand By', turnOffButton: 'Turn Off', restart: 'Restart', cancel: 'Cancel', off: 'It is now safe to turn off your computer. Click to start it again.',
      empty: '(Empty)', online: 'Nekochat Reloaded' },
    ru: { start: 'пуск', nekochat: 'Nekochat Reloaded', nekochatSub: 'Чаты и звонки', update: 'Windows Update', updateSub: 'Темы, игры, помощники', allPrograms: 'Все программы',
      games: 'Игры', controlPanel: 'Панель управления', display: 'Экран', help: 'Справка и поддержка', about: 'О Nekochat Reloaded', logOff: 'Выход из системы', turnOff: 'Выключение',
      guest: 'Гость', turnOffTitle: 'Выключить компьютер', standBy: 'Ждущий режим', turnOffButton: 'Выключение', restart: 'Перезагрузка', cancel: 'Отмена', off: 'Теперь питание компьютера можно отключить. Щёлкните, чтобы включить его снова.',
      empty: '(Пусто)', online: 'Nekochat Reloaded' },
  };
  let api = null;
  let text = TEXT.ru;
  let addons = [];
  let unread = 0;
  const NEKO = 'assets/images/nekochat_icon.png';
  const NEKO_UNREAD = 'assets/images/nekochat_icon_unread.png';

  const el = (tag, className, html) => { const node = document.createElement(tag); if (className) node.className = className; if (html !== undefined) node.innerHTML = html; return node; };
  const esc = value => String(value ?? '').replace(/[&<>"']/g, char => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[char]);
  const nine = node => { node.classList.add('xp-nine'); return node; };
  const nameOf = addon => (typeof addon.name === 'object' ? addon.name?.[text === TEXT.ru ? 'ru' : 'en'] || addon.name?.en : addon.name) || addon.id;

  // ---- desktop icons ------------------------------------------------------------------------------------------------
  const icons = el('div', 'xp-icons');
  function renderIcons() {
    icons.innerHTML = '';
    const items = [
      { icon: NEKO, label: text.nekochat, open: () => api.showMain() },
      { icon: `${ART}windows-update-32.png`, label: text.update, open: () => api.openCatalog() },
      ...addons.filter(addon => addon.desktop).map(addon => ({ icon: addon.icon || `${ART}program-32.png`, label: nameOf(addon), open: () => api.openAddon(addon.id) })),
      { icon: `${ART}help-32.png`, label: text.help, open: () => api.openHelp() },
    ];
    for (const item of items) {
      const button = el('button', 'xp-icon', `<img src="${esc(item.icon)}" alt=""><span>${esc(item.label)}</span>`);
      button.type = 'button';
      button.addEventListener('mousedown', () => { icons.querySelectorAll('.selected').forEach(node => node.classList.remove('selected')); button.classList.add('selected'); });
      button.addEventListener('dblclick', item.open);
      button.addEventListener('keydown', event => { if (event.key === 'Enter') item.open(); });
      icons.append(button);
    }
  }
  // A click on the empty desktop takes the selection away.
  document.addEventListener('mousedown', event => { if (!event.target.closest('.xp-icon')) icons.querySelectorAll('.selected').forEach(node => node.classList.remove('selected')); });

  // ---- taskbar ------------------------------------------------------------------------------------------------------
  const taskbar = el('div', 'xp-taskbar');
  const start = el('button', 'xp-start'); start.type = 'button';
  const bands = el('div', 'xp-bands');
  const tray = nine(el('div', 'xp-tray'));
  const trayIcon = el('img'); trayIcon.alt = '';
  const clock = el('span', 'clock');
  tray.append(trayIcon, clock);
  taskbar.append(start, bands, tray);
  trayIcon.addEventListener('click', () => api?.showMain());

  function titleOf(win) { try { return win.frame.contentDocument?.title || ''; } catch { return ''; } }
  function renderBands() {
    if (!api) return;
    const focused = api.focused();
    const list = api.windows().filter(win => !win.destroyed && !win.trayHidden);
    const existing = new Map([...bands.children].map(node => [node.win, node]));
    bands.innerHTML = '';
    for (const win of list) {
      const band = existing.get(win) || nine(el('button', 'xp-band', '<img alt=""><span></span>'));
      band.type = 'button'; band.win = win;
      band.querySelector('img').src = win.icon || `${ART}program-16.png`;
      band.querySelector('span').textContent = titleOf(win) || text.nekochat;
      band.title = titleOf(win);
      const active = win === focused && !win.minimized;
      band.classList.toggle('active', active);
      if (active) band.classList.remove('flash');
      band.onclick = () => { if (win === api.focused() && !win.minimized) api.minimize(win); else api.focus(win); };
      bands.append(band);
    }
    trayIcon.src = unread ? NEKO_UNREAD : NEKO;
    trayIcon.title = unread ? `${text.online}: ${unread}` : text.online;
  }
  // Titles change inside the windows (a chat opens, a game starts): look again now and then.
  setInterval(renderBands, 1500);
  function tick() { clock.textContent = new Date().toLocaleTimeString(text === TEXT.ru ? 'ru-RU' : 'en-US', { hour: 'numeric', minute: '2-digit' }); clock.title = new Date().toLocaleDateString(text === TEXT.ru ? 'ru-RU' : 'en-US', { weekday: 'long', year: 'numeric', month: 'long', day: 'numeric' }); }
  setInterval(tick, 5000);

  // ---- Start menu ---------------------------------------------------------------------------------------------------
  const menu = el('div', 'xp-menu');
  let flyouts = [];
  function closeFlyouts(from = 0) { flyouts.slice(from).forEach(node => node.remove()); flyouts = flyouts.slice(0, from); }
  function closeMenu() { menu.classList.remove('open'); start.classList.remove('open'); catcher.remove(); closeFlyouts(); }
  function run(action) { closeMenu(); action(); }

  // The account signed in now (the client keeps it among its saved sessions), for the user pane.
  function currentUser() {
    try {
      const token = localStorage.getItem('nk_token');
      if (!token) return null;
      const sessions = JSON.parse(localStorage.getItem('nk_saved_sessions') || '[]');
      return sessions.find(session => session?.token === token)?.user || null;
    } catch { return null; }
  }
  const PICTURES = ['airplane', 'astronaut', 'beach', 'butterfly', 'car', 'cat', 'chess', 'dirt-bike', 'dog', 'drip', 'duck', 'fish', 'frog', 'guitar', 'horses', 'kick', 'lift-off', 'palm-tree', 'pink-flower', 'red-flower', 'skater', 'snowflake', 'soccer-ball'];
  // The same XP account picture the client gives an account without an avatar (nekochat.js, xpPicture).
  const xpPicture = user => `assets/images/account-pictures/${PICTURES[Math.abs([...String(user?.username || user?.id || '')].reduce((sum, char) => sum * 31 + char.charCodeAt(0) | 0, 7)) % PICTURES.length]}.png`;

  function item(icon, title, sub, action, strong = false) {
    const button = el('button', `xp-item${strong ? ' strong' : ''}`, `<img src="${esc(icon)}" alt=""><span class="text">${sub !== undefined ? `<b>${esc(title)}</b><small>${esc(sub)}</small>` : esc(title)}</span>`);
    button.type = 'button'; button.addEventListener('click', () => run(action));
    button.addEventListener('mouseenter', () => closeFlyouts());
    return button;
  }
  function renderMenu() {
    const user = currentUser();
    const name = user ? user.display_name || user.username : text.guest;
    const picture = user ? user.avatar_url || user.avatar || xpPicture(user) : 'assets/images/account-pictures/chess.png';
    menu.innerHTML = '';
    const head = nine(el('div', 'user', `<span class="picture xp-nine"><img alt=""></span><span class="name"></span>`));
    head.querySelector('img').src = picture; head.querySelector('img').onerror = function () { this.src = xpPicture(user); };
    head.querySelector('.name').textContent = name;
    const left = nine(el('div', 'left')); const list = el('div', 'list');
    list.append(item(NEKO, text.nekochat, text.nekochatSub, () => api.showMain()), item(`${ART}windows-update-32.png`, text.update, text.updateSub, () => api.openCatalog()));
    if (addons.length) list.append(el('div', 'separator-left'));
    for (const addon of addons.slice(0, 6)) list.append(item(addon.icon || `${ART}program-32.png`, nameOf(addon), undefined, () => api.openAddon(addon.id)));
    const more = nine(el('button', 'more', `<span>${esc(text.allPrograms)}</span><i></i>`)); more.type = 'button';
    more.addEventListener('mouseenter', () => openAllPrograms(more));
    more.addEventListener('click', () => openAllPrograms(more));
    left.append(list, el('div', 'separator-left'), more);
    const right = nine(el('div', 'right'));
    right.append(item(`${ART}control-panel-24.png`, text.controlPanel, undefined, () => api.openControlPanel(), true), item(`${ART}display-24.png`, text.display, undefined, () => api.openDisplay()),
      el('div', 'separator-right'), item(`${ART}help-24.png`, text.help, undefined, () => api.openHelp()), item(NEKO, text.about, undefined, () => api.openAbout()));
    const columns = el('div', 'columns'); columns.append(left, right);
    const bottom = nine(el('div', 'bottom'));
    const logOff = el('button', '', `<img src="${ART}log-off-24.png" alt="">${esc(text.logOff)}`); logOff.type = 'button';
    logOff.addEventListener('click', () => run(() => api.logOff()));
    const turnOff = el('button', '', `<img src="${ART}turn-off-24.png" alt="">${esc(text.turnOff)}`); turnOff.type = 'button';
    turnOff.addEventListener('click', () => run(showTurnOff));
    bottom.append(logOff, turnOff);
    menu.append(head, columns, bottom);
  }
  function flyout(anchor, rows, level) {
    closeFlyouts(level);
    const box = nine(el('div', 'xp-flyout'));
    if (!rows.length) box.append(el('div', 'empty', esc(text.empty)));
    for (const row of rows) {
      const button = el('button', `row${row.children ? ' folder' : ''}`, `<img src="${esc(row.icon)}" alt="">${esc(row.label)}`); button.type = 'button';
      button.addEventListener('mouseenter', () => { box.querySelectorAll('.open').forEach(node => node.classList.remove('open')); if (row.children) { button.classList.add('open'); flyout(button, row.children, level + 1); } else closeFlyouts(level + 1); });
      if (!row.children) button.addEventListener('click', () => run(row.open));
      box.append(button);
    }
    document.body.append(box); flyouts.push(box);
    const place = anchor.getBoundingClientRect();
    const bottomLimit = innerHeight - 30;
    box.style.left = `${place.right}px`;
    box.style.top = `${Math.max(0, Math.min(level === 0 ? place.bottom - box.offsetHeight : place.top - 3, bottomLimit - box.offsetHeight))}px`;
  }
  function openAllPrograms(anchor) {
    anchor.classList.add('open');
    const games = addons.map(addon => ({ icon: addon.icon16 || addon.icon || `${ART}program-16.png`, label: nameOf(addon), open: () => api.openAddon(addon.id) }));
    flyout(anchor, [
      { icon: `${ART}programs-16.png`, label: text.games, children: games },
      { icon: NEKO, label: text.nekochat, open: () => api.showMain() },
      { icon: `${ART}windows-update-16.png`, label: text.update, open: () => api.openCatalog() },
    ], 0);
  }
  start.addEventListener('click', () => {
    if (menu.classList.contains('open')) { closeMenu(); return; }
    renderMenu(); document.body.append(catcher); menu.classList.add('open'); start.classList.add('open');
  });
  document.addEventListener('mousedown', event => { if (!event.target.closest('.xp-menu, .xp-flyout, .xp-start')) closeMenu(); });
  // The windows are iframes and a click inside one never reaches this document: while the menu is open a clear
  // layer lies over them and a click on it closes the menu, as a click anywhere does in XP.
  const catcher = el('div', 'xp-catcher');
  catcher.addEventListener('mousedown', () => closeMenu());
  document.addEventListener('keydown', event => { if (event.key === 'Escape') closeMenu(); });

  // ---- Turn off computer ----------------------------------------------------------------------------------------------
  function showTurnOff() {
    const shade = el('div', 'xp-shade');
    const dialog = el('div', 'xp-turnoff', `<div class="head"><span>${esc(text.turnOffTitle)}</span><img src="${ART}flag.png" alt=""></div>
      <div class="choices"><button type="button" disabled><img src="${ART}log-off-32.png" alt="">${esc(text.standBy)}</button><button type="button" data-do="off"><img src="${ART}turn-off-32.png" alt="">${esc(text.turnOffButton)}</button><button type="button" data-do="restart"><img src="${ART}restart-32.png" alt="">${esc(text.restart)}</button></div>
      <div class="foot"><button type="button" data-do="cancel">${esc(text.cancel)}</button></div>`);
    const close = () => { shade.remove(); dialog.remove(); };
    dialog.addEventListener('click', event => {
      const action = event.target.closest('[data-do]')?.dataset.do; if (!action) return;
      close();
      if (action === 'restart') location.reload();
      if (action === 'off') {
        const off = el('div', 'xp-off', esc(text.off));
        document.querySelector('#desktop').style.visibility = 'hidden'; taskbar.style.visibility = 'hidden';
        off.addEventListener('click', () => location.reload());
        document.body.append(off);
      }
    });
    document.body.append(shade, dialog);
  }

  // ---- connection with the host -----------------------------------------------------------------------------------------
  desktop.attach = async host => {
    api = host;
    text = TEXT[host.language() === 'en' ? 'en' : 'ru'];
    start.textContent = text.start;
    document.querySelector('#desktop').prepend(icons);
    document.body.append(taskbar, menu);
    tick(); renderIcons(); renderBands();
    try { addons = await host.addons(); } catch { addons = []; }
    renderIcons(); renderBands();
  };
  desktop.changed = () => renderBands();
  // An add-on installed or removed in Windows Update (packs.js writes nk_packs_changed).
  window.addEventListener('storage', event => { if (event.key === 'nk_packs_changed') desktop.addonsChanged(); });
  desktop.addonsChanged = async () => { try { addons = await api.addons(); } catch {} renderIcons(); };
  desktop.unread = count => {
    const before = unread; unread = Math.max(0, Number(count) || 0); renderBands();
    // A new message while the chats are not in front: the taskbar button of Nekochat flashes, like in XP.
    if (unread > before && api) {
      const main = api.main();
      if (main && (main !== api.focused() || main.minimized)) [...bands.children].find(node => node.win === main)?.classList.add('flash');
    }
  };
})();
