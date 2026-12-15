const DEFAULT_API = 'https://nekochat.komdu.is-cool.dev';
let API = localStorage.getItem('nk_server_url') || DEFAULT_API;
// Every request to the Nekochat server tells which client it is (X-Neko-Client).
const clientId = () => window.nkClientHeader?.() || 'nekochat-reloaded/0 (pc; PC)';
const nativeFetch = window.fetch.bind(window);
window.fetch = (input, init = {}) => {
  try {
    const url = new URL(typeof input === 'string' ? input : input.url, location.href);
    if (url.origin === new URL(API).origin) {
      const headers = new Headers(init.headers || (typeof input === 'string' ? undefined : input.headers));
      if (!headers.has('X-Neko-Client')) headers.set('X-Neko-Client', clientId());
      init = { ...init, headers };
    }
  } catch {}
  return nativeFetch(input, init);
};
const xpLogonBackgrounds = [
  ['xp_1024x1280.jpg', 1024, 1280], ['xp_1024x768.jpg', 1024, 768], ['xp_1280x1024.jpg', 1280, 1024],
  ['xp_1280x768.jpg', 1280, 768], ['xp_1280x960.jpg', 1280, 960], ['xp_1360x768.jpg', 1360, 768],
  ['xp_1440x900.jpg', 1440, 900], ['xp_1920x1200.jpg', 1920, 1200], ['xp_768x1280.jpg', 768, 1280],
  ['xp_768x1360.jpg', 768, 1360], ['xp_900x1440.jpg', 900, 1440], ['xp_960x1280.jpg', 960, 1280],
];
let token = localStorage.getItem('nk_token');
const SAVED_SESSIONS_KEY = 'nk_saved_sessions';
let me; let rooms = []; let users = []; let activeTab = 'rooms'; let current; let historyKey = '';
// Real-time channel: NATS over WSS first, the plain /ws WebSocket as fallback. Both carry
// the same JSON messages; `socket` is whichever connection is currently up.
let socket; let socketRetry; let socketRetryDelay = 1000; let socketConnecting = false;
let heartbeat; let missedPongs = 0;
// The last unsent call signal of each type, delivered after reconnecting.
const pendingCallSignals = new Map();
const RESENT_CALL_SIGNALS = new Set(['call', 'call_answer', 'call_hangup']);
// Calls can travel over the WebSocket or over SSE (/stream) + HTTP/2 POST (/push).
let callTransport = localStorage.getItem('nk_call_transport') === 'sse' ? 'sse' : 'ws';
let eventStream; let eventStreamRetry; let eventStreamRetryDelay = 1000;
const CALL_EVENT_TYPES = new Set(['call', 'call_answer', 'call_hangup', 'call_audio', 'screen_start', 'screen_stop', 'screen_frame']);
const recentCallEvents = new Map();
let activeCall;
let callAudio;
let screenShare;
let remoteScreen;
let ringtone;
const $ = selector => document.querySelector(selector);
const desktopControls = window.windowControls || window.parent?.windowControls;
const esc = value => String(value ?? '').replace(/[&<>"']/g, char => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#039;' })[char]);
const windowQuery = new URLSearchParams(location.search);
const detachedChat = windowQuery.get('detached') === '1' && ['room', 'dm'].includes(windowQuery.get('kind')) && /^\d+$/.test(windowQuery.get('id') || '')
  ? { kind: windowQuery.get('kind'), id: Number(windowQuery.get('id')) }
  : null;
if (detachedChat) document.documentElement.classList.add('detached-chat');
const sounds = Object.freeze({ navigation: 'navigation.wav', notify: 'notify.wav', logon: 'logon.wav', logoff: 'logoff.wav', ringin: 'ringin.wav', ringout: 'ringout.wav', exclamation: 'exclamation.wav', default: 'default.wav', error: 'error.wav', critical: 'critical-stop.wav' });
// Sound scheme and volume from Display Properties (localStorage, shared by every window).
function soundSettings() { let scheme = 'xp', volume = 72; try { scheme = localStorage.getItem('nk_sound_scheme') || 'xp'; volume = Number(localStorage.getItem('nk_sound_volume') ?? 72); } catch {} return { scheme, volume: Math.min(100, Math.max(0, Number.isFinite(volume) ? volume : 72)) }; }
// A chat's own notification sound and volume (right click on a chat → Notification sound):
// nk_chat_sounds = { 'room:1': { sound: 'default' | 'none' | …, volume: 0–100 } }, synced.
function chatSoundSettings() { try { const value = JSON.parse(localStorage.getItem('nk_chat_sounds') || '{}'); return value && typeof value === 'object' ? value : {}; } catch { return {}; } }
function playChatSound(key) {
  const own = chatSoundSettings()[key] || {}; if (own.sound === 'none') return;
  const audio = playSound(sounds[own.sound] ? own.sound : 'notify');
  if (Number.isFinite(Number(own.volume))) audio.volume = Math.min(1, audio.volume * Number(own.volume) / 100);
}
function playSound(name) { const audio = new Audio(window.nkSoundUrl ? window.nkSoundUrl(name, sounds[name]) : `assets/sounds/${sounds[name]}`); const { scheme, volume } = soundSettings(); audio.volume = volume / 100; if (scheme !== 'none' && volume > 0) audio.play().catch(() => {}); return audio; }
function showSystemDialog(message, type = 'error', title = 'Nekochat Reloaded', options = {}) {
  if (desktopControls?.showSystemDialog) { desktopControls.showSystemDialog({ message: String(message || t('unknownError')), type, title, ...options }); return; }
  const dialog = $('#system-dialog'); if (!dialog) return;
  const validType = ['critical', 'error', 'warning', 'info', 'question'].includes(type) ? type : 'error';
  dialog.className = `xp-dialog system-dialog ${validType}`; $('#system-title').textContent = title; $('#system-message').textContent = String(message || t('unknownError'));
  playSound(validType === 'critical' ? 'critical' : validType === 'warning' ? 'exclamation' : validType === 'info' || validType === 'question' ? 'default' : 'error');
  if (!dialog.open) dialog.showModal(); requestAnimationFrame(() => $('#system-ok').focus());
}
window.alert = message => showSystemDialog(message, 'error', t('error'));
function startRingtone(name) { stopRingtone(); ringtone = playSound(name); ringtone.loop = true; }
function stopRingtone() { if (!ringtone) return; ringtone.pause(); ringtone.currentTime = 0; ringtone = null; }
function playServerSound(kind, status = 0) {
  // The API does not decide the severity: derive it locally from the transport result.
  if (kind === 'notification' || kind === 'notice') return playSound('default');
  if (kind === 'warning') return playSound('exclamation');
  if (status >= 400 && status < 500) return playSound('exclamation');
  // These mean that the gateway/service is unavailable, rather than a bad request.
  if ([502, 503, 504].includes(status)) return playSound('critical');
  if (status >= 500 || kind === 'error') return playSound('error');
  return playSound('default');
}
const translations = {
  ru: { games: 'Сапёр', gamePlay: 'Играть', gameChallenge2: '🎮 {name} вызывает вас на «{game}»: у всех одна и та же раздача. Кто лучше?', gameInviteTitle: 'Приглашение в игру', gameInviteText: '{name} приглашает вас сыграть в «{game}».', gameDecline: 'Отклонить', gameNoServer: 'Сервер Nekochat Reloaded не поддерживает игры. Обновите его до версии 0.9.', gameStartFailed: 'Не удалось начать игру.', gameEnded: 'Эта игра уже закончилась.', gameNeedsAddon: 'Чтобы играть, установите дополнение «Сапёр» в окне «Обновление Nekochat Reloaded».', gameOpenCatalog: 'Открыть обновление', watchGames: 'Смотреть игры…', watchTitle: 'Игры, которые идут сейчас', watchLink: 'Скопировать ссылку для зрителей', watchLinkDone: 'Ссылка скопирована. Отправьте её друзьям: по ней партию можно смотреть в браузере.', watchEmpty: 'Сейчас никто не играет.', watchRow: '{game}: игроков {n}, идёт {m} мин', watchClose: 'Закрыть', watchHint: 'Вы будете зрителем: ходить нельзя.', gameChallenge: '🎮 {name} вызывает на «Сапёр» ({level}). Кто пройдёт быстрее?', logonUnread: 'Непрочитанных сообщений: {count}', logonLast: 'Последний вход: {when}', loginHint: 'Чтобы начать, выберите учётную запись', loginTitle: 'Вход в Nekochat', liveMessages: 'Сообщения реального времени', username: 'Имя пользователя', password: 'Пароль', displayName: 'Отображаемое имя', createAccount: 'Создать учётную запись', backToLogin: 'Вернуться ко входу', otherUser: 'Другой пользователь', chooseOtherUser: '← Выбрать другого пользователя', changeServer: 'Сменить URL сервера', loginFooter: 'После входа можно общаться в комнатах и личных диалогах.', rooms: 'Комнаты', direct: 'Личные', theme: 'Тема', chooseChat: 'Выберите комнату или диалог.', send: 'Отправить ›', search: 'Поиск...', emoji: 'Эмодзи', allEmoji: 'Все', emojiSearch: 'Поиск emoji…', emojiFound: 'Найдено', signIn: 'Войти', register: 'Создать учётную запись', ok: 'ОК', cancel: 'Отмена', serverUrl: 'URL сервера', editProfile: 'Изменить профиль', personalize: 'Панель управления', changeUser: 'Сменить пользователя', logout: 'Выйти из аккаунта', error: 'Ошибка', loginError: 'Ошибка входа', sessionEnded: 'Сеанс завершён', sessionExpired: 'Сохранённая сессия истекла. Войдите снова.', connectionFailed: 'Не удалось подключиться к серверу. Проверьте URL сервера и подключение к сети.', serverError: 'Ошибка сервера ({status})', historyFormat: 'Сервер вернул историю в неизвестном формате.', loadMessages: 'Не удалось загрузить сообщения', socketConnecting: 'Соединение с сервером ещё устанавливается.', callStart: 'Не удалось начать звонок', callAccept: 'Не удалось принять звонок', microphone: 'Не удалось включить микрофон', sendMessage: 'Не удалось отправить сообщение', screenShare: 'Демонстрация экрана', screenAccess: 'Не удалось получить доступ к экрану. Проверьте, что в системе доступен захват экрана, и повторите попытку.', roomAudioUnsupported: 'Аудиозвонки в комнатах API не поддерживает.', screenUnsupported: 'Демонстрация экрана не поддерживается этой версией Electron.', vp8Unsupported: 'Кодек VP8 недоступен для демонстрации экрана.', opusUnsupported: 'В этой версии приложения нет поддержки Opus WebCodecs.', opusConfigUnsupported: 'Opus 48 кГц не поддержан этим Chromium.', roomCreate: 'Не удалось создать комнату', themeApply: 'Не удалось применить тему', themeImport: 'Не удалось импортировать тему', imageUpload: 'Не удалось загрузить изображение.', importingTheme: 'Импорт темы…', themeInstalled: 'Тема добавлена и применена.', call: 'Звонок', incomingCall: 'Входящий звонок: {name}', outgoingCall: 'Звонок: {name}', callWaiting: 'Ожидание ответа…', callConnecting: 'Подключение микрофона…', callConnected: 'Разговор по Opus', you: 'Вы', user: 'Пользователь' },
  en: { games: 'Minesweeper', gamePlay: 'Play', gameChallenge2: '🎮 {name} challenges you to {game}: everyone gets the same deal. Who does better?', gameInviteTitle: 'Game invitation', gameInviteText: '{name} invites you to play {game}.', gameDecline: 'Decline', gameNoServer: 'The Nekochat Reloaded server does not support games. Update it to version 0.9.', gameStartFailed: 'Could not start the game.', gameEnded: 'This game is over.', gameNeedsAddon: 'To play, install the Minesweeper add-on in Nekochat Reloaded Update.', gameOpenCatalog: 'Open Update', watchGames: 'Watch games…', watchTitle: 'Games being played now', watchLink: 'Copy the spectator link', watchLinkDone: 'Link copied. Send it to your friends: they can watch the game in a browser.', watchEmpty: 'Nobody is playing right now.', watchRow: '{game}: {n} players, {m} min', watchClose: 'Close', watchHint: 'You will be a spectator: you cannot move.', gameChallenge: '🎮 {name} challenges you to Minesweeper ({level}). Who is fastest?', logonUnread: '{count} unread messages', logonLast: 'Last logged on: {when}', loginHint: 'To begin, choose an account', loginTitle: 'Sign in to Nekochat', liveMessages: 'Real-time messages', username: 'Username', password: 'Password', displayName: 'Display name', createAccount: 'Create an account', backToLogin: 'Back to sign in', otherUser: 'Other user', chooseOtherUser: '← Choose another user', changeServer: 'Change Server URL', loginFooter: 'After signing in, you can chat in rooms and direct messages.', rooms: 'Rooms', direct: 'Direct', theme: 'Theme', chooseChat: 'Choose a room or conversation.', send: 'Send ›', search: 'Search...', emoji: 'Emoji', allEmoji: 'All', emojiSearch: 'Search emoji…', emojiFound: 'Found', signIn: 'Sign in', register: 'Create account', ok: 'OK', cancel: 'Cancel', serverUrl: 'Server URL', editProfile: 'Edit profile', personalize: 'Control Panel', changeUser: 'Change user', logout: 'Log out', error: 'Error', loginError: 'Sign-in error', sessionEnded: 'Session ended', sessionExpired: 'The saved session has expired. Sign in again.', connectionFailed: 'Could not connect to the server. Check the server URL and network connection.', serverError: 'Server error ({status})', historyFormat: 'The server returned message history in an unknown format.', loadMessages: 'Could not load messages', socketConnecting: 'The connection to the server is still being established.', callStart: 'Could not start the call', callAccept: 'Could not accept the call', microphone: 'Could not enable the microphone', sendMessage: 'Could not send the message', screenShare: 'Screen sharing', screenAccess: 'Could not access the screen. Check that screen capture is available and try again.', roomAudioUnsupported: 'The API does not support audio calls in rooms.', screenUnsupported: 'Screen sharing is not supported by this version of Electron.', vp8Unsupported: 'VP8 is unavailable for screen sharing.', opusUnsupported: 'This version of the app does not support Opus WebCodecs.', opusConfigUnsupported: 'Opus 48 kHz is not supported by this Chromium build.', roomCreate: 'Could not create the room', themeApply: 'Could not apply the theme', themeImport: 'Could not import the theme', imageUpload: 'Could not upload the image.', importingTheme: 'Importing theme…', themeInstalled: 'Theme added and applied.', call: 'Call', incomingCall: 'Incoming call: {name}', outgoingCall: 'Calling: {name}', callWaiting: 'Waiting for an answer…', callConnecting: 'Connecting microphone…', callConnected: 'Opus call', you: 'You', user: 'User' },
};
function t(key, values = {}) { return String((translations[displaySettings?.language === 'en' ? 'en' : 'ru'] || translations.ru)[key] || key).replace(/\{(\w+)\}/g, (_, name) => values[name] ?? ''); }
// Call states are keys, so the call window follows the chosen language.
function callStatusText(status) { return ({ waiting: t('callWaiting'), ringing: t('callRinging'), connecting: t('callConnecting'), connected: t('callConnected'), invite: t('roomInviteStatus') })[status] || status; }
let displaySettings = { language: 'ru', loginUi: 'xp' };
Object.assign(translations.ru, { profileOnline: 'онлайн', online: 'В сети', offline: 'Не в сети', noBio: 'Пока ничего не написано.', userNoBio: 'Пользователь пока ничего не написал.', nothingFound: 'Ничего не найдено.' });
Object.assign(translations.en, { profileOnline: 'online', online: 'Online', offline: 'Offline', noBio: 'Nothing has been written yet.', userNoBio: 'This user has not written anything yet.', nothingFound: 'Nothing found.' });
Object.assign(translations.ru, { join: 'Присоединиться', roomJoin: 'Не удалось присоединиться к комнате' });
Object.assign(translations.en, { join: 'Join', roomJoin: 'Could not join room' });
Object.assign(translations.ru, { dndOn: 'Не беспокоить', dndOff: 'Снова в сети', statusOnline: 'В сети', statusAway: 'Неактивен', statusInvisible: 'Невидимый', statusTitle: 'Статус', themeEditor: 'Редактор тем', clientLine: 'Клиент: {client}',
  updateTitle: 'Обновление Nekochat Reloaded', updateFound: 'Доступна Nekochat Reloaded {version}. У вас {current}.', updateNone: 'У вас последняя версия ({version}).',
  updateInstall: 'Обновить', updateDownload: 'Скачать', updateAltStore: 'Открыть AltStore', updateReload: 'Перезагрузить',
  updateDownloading: 'Скачивается версия {version}. Когда загрузка закончится, программа предложит перезапуск.', updateReady: 'Версия {version} скачана. Перезапустить Nekochat Reloaded и установить её?', updateRestart: 'Перезапустить', updateDownloadingPhone: 'Скачивается версия {version}, затем откроется установщик Android.',
  updatePermission: 'Разрешите Nekochat Reloaded устанавливать приложения (откроются настройки), затем нажмите «Обновить» ещё раз.', updateFailed: 'Не удалось обновиться: {error}' });
Object.assign(translations.en, { dndOn: 'Do not disturb', dndOff: 'Back online', statusOnline: 'Online', statusAway: 'Away', statusInvisible: 'Invisible', statusTitle: 'Status', themeEditor: 'Theme editor', clientLine: 'Client: {client}',
  updateTitle: 'Nekochat Reloaded update', updateFound: 'Nekochat Reloaded {version} is available. You have {current}.', updateNone: 'You have the latest version ({version}).',
  updateInstall: 'Update', updateDownload: 'Download', updateAltStore: 'Open AltStore', updateReload: 'Reload',
  updateDownloading: 'Downloading version {version}. When it is done, the app offers to restart.', updateReady: 'Version {version} is downloaded. Restart Nekochat Reloaded and install it?', updateRestart: 'Restart', updateDownloadingPhone: 'Downloading version {version}; the Android installer opens next.',
  updatePermission: 'Allow Nekochat Reloaded to install apps (the settings open now), then click Update again.', updateFailed: 'The update failed: {error}' });
Object.assign(translations.ru, { noMessagesYet: 'Сообщений пока нет. Напишите первым!', archiveTitle: 'Архив', archiveHint: 'Скрытые чаты', archiveBack: 'Назад к чатам', seenJustNow: 'был(а) только что', seenMinutes: 'был(а) {n} мин. назад', seenHours: 'был(а) {n} ч. назад', seenToday: 'был(а) сегодня в {time}', seenYesterday: 'был(а) вчера в {time}', seenDate: 'был(а) {date}', adminPanel: 'Админ-панель', adminPanelTitle: 'Админ-панель сервера', favorite: 'Избранное', draft: 'Черновик' });
Object.assign(translations.en, { noMessagesYet: 'No messages yet. Say hello!', archiveTitle: 'Archive', archiveHint: 'Hidden chats', archiveBack: 'Back to chats', seenJustNow: 'last seen just now', seenMinutes: 'last seen {n} min ago', seenHours: 'last seen {n} h ago', seenToday: 'last seen today at {time}', seenYesterday: 'last seen yesterday at {time}', seenDate: 'last seen {date}', adminPanel: 'Admin panel', adminPanelTitle: 'Server admin panel', favorite: 'Favourite', draft: 'Draft' });
Object.assign(translations.ru, { today: 'Сегодня', yesterday: 'Вчера', newMessages: 'Новые сообщения: {count}', muteChat: 'Выключить уведомления', unmuteChat: 'Включить уведомления', muted: 'Уведомления выключены', voiceNow: 'В голосовом канале: {count}', addMember: 'Добавить', addMemberPlaceholder: 'Имя пользователя' });
Object.assign(translations.en, { today: 'Today', yesterday: 'Yesterday', newMessages: 'New messages: {count}', muteChat: 'Mute notifications', unmuteChat: 'Unmute notifications', muted: 'Notifications muted', voiceNow: 'In the voice channel: {count}', addMember: 'Add', addMemberPlaceholder: 'User name' });
Object.assign(translations.ru, { retrying: 'Повторная попытка через 5 секунд…' });
Object.assign(translations.en, { retrying: 'Retrying in 5 seconds…' });
Object.assign(translations.ru, { roomChannel: 'Голосовой канал: {room}', roomInvite: '{name} в голосовом канале {room}', roomInviteStatus: 'Войти в канал?', roomParticipants: 'В канале: {count}', noAnswer: 'Абонент не ответил.', callBusy: 'Абонент занят.', callDeclined: 'Звонок отклонён.', accountBanned: 'Ваша учётная запись заблокирована на этом сервере.', serverMessage: 'Сообщение сервера', screenCodecUnsupported: 'Этот Chromium не умеет кодировать экран ни в VP9, ни в VP8.', screenCodecDecode: 'Демонстрация экрана в кодеке {codec} не поддерживается на этом устройстве.' });
Object.assign(translations.en, { roomChannel: 'Voice channel: {room}', roomInvite: '{name} is in voice channel {room}', roomInviteStatus: 'Join the channel?', roomParticipants: 'In the channel: {count}', noAnswer: 'No answer.', callBusy: 'The user is busy.', callDeclined: 'The call was declined.', accountBanned: 'Your account is banned on this server.', serverMessage: 'Server message', screenCodecUnsupported: 'This Chromium can encode the screen neither in VP9 nor in VP8.', screenCodecDecode: 'Screen sharing in the {codec} codec is not supported on this device.' });
Object.assign(translations.ru, { dns: 'DNS', dns_system: 'Системный', dns_cloudflare: 'Cloudflare (1.1.1.1)', dns_google: 'Google (8.8.8.8)', dns_quad9: 'Quad9 (9.9.9.9)', dns_adguard: 'AdGuard DNS', dns_custom: 'Свой DNS-over-HTTPS…' });
Object.assign(translations.en, { dns: 'DNS', dns_system: 'System default', dns_cloudflare: 'Cloudflare (1.1.1.1)', dns_google: 'Google (8.8.8.8)', dns_quad9: 'Quad9 (9.9.9.9)', dns_adguard: 'AdGuard DNS', dns_custom: 'Custom DNS-over-HTTPS…' });
Object.assign(translations.ru, { refreshList: 'Обновить список', searchChats: 'Поиск чатов', createRoom: 'Создать комнату', close: 'Закрыть', closeButton: 'Закрыть', userAccounts: 'Учётные записи пользователей', back: '← Назад', home: 'Домой', relatedTasks: 'Связанные задачи', help: 'Справка', profileHelp: 'Настройте профиль Nekochat.', pickTask: 'Выберите задачу…', taskDetailsLong: 'Изменить статус и описание', status: 'Статус', about: 'О себе', profileColour: 'Цвет профиля', changeAvatar: 'Сменить аватар', save: 'Сохранить', xpAppearance: 'Оформление Windows XP', themeDialogHint: 'Выберите установленную тему рамки или добавьте файл', installedThemes: 'Установленные темы', apply: 'Применить', addTheme: 'Добавить тему…', roomMembers: 'Участники комнаты' });
Object.assign(translations.en, { refreshList: 'Refresh list', searchChats: 'Search chats', createRoom: 'Create room', close: 'Close', closeButton: 'Close', userAccounts: 'User Accounts', back: '← Back', home: 'Home', relatedTasks: 'Related Tasks', help: 'Help', profileHelp: 'Set up your Nekochat profile.', pickTask: 'Pick a task…', taskDetailsLong: 'Change status and description', status: 'Status', about: 'About me', profileColour: 'Profile colour', changeAvatar: 'Change avatar', save: 'Save', xpAppearance: 'Windows XP appearance', themeDialogHint: 'Choose an installed frame theme or add a file', installedThemes: 'Installed themes', apply: 'Apply', addTheme: 'Add theme…', roomMembers: 'Room members' });
Object.assign(translations.ru, { botTag: 'БОТ', aiTag: 'ИИ', askHint: 'Вопрос для ИИ @neko: ответ придёт обычным сообщением от него.', askWaiting: '@neko думает… ответ придёт через 15–40 секунд.', unknownError: 'Неизвестная ошибка.', unknown: 'Неизвестно', messagePlaceholder: 'Сообщение...', members: 'Участники', membersTitle: 'Участники: # {name}', membersUnavailable: 'Список участников пока недоступен.', memberCount: '{count} участник(ов)', startCall: 'Позвонить', room: 'Комната', callRinging: 'Вам звонят', serverUrlInvalid: 'URL сервера должен начинаться с http:// или https://', enterAccountDetails: 'Введите данные учётной записи', taskDetails: 'Изменить сведения', taskAvatar: 'Сменить рисунок', taskBanner: 'Сменить баннер', taskColour: 'Изменить цвет профиля', themeElectronOnly: 'Настройки темы доступны только в приложении Nekochat Reloaded.', notDelivered: 'Не доставлено. Нажмите, чтобы отправить снова.' });
Object.assign(translations.en, { botTag: 'BOT', aiTag: 'AI', askHint: 'A question for the AI @neko: the answer comes as a normal message from it.', askWaiting: '@neko is thinking… the answer comes in 15–40 seconds.', unknownError: 'Unknown error.', unknown: 'Unknown', messagePlaceholder: 'Message...', members: 'Members', membersTitle: 'Members: # {name}', membersUnavailable: 'The member list is not available yet.', memberCount: '{count} member(s)', startCall: 'Call', room: 'Room', callRinging: 'Incoming call…', serverUrlInvalid: 'Server URL must start with http:// or https://', enterAccountDetails: 'Enter your account details', taskDetails: 'Change details', taskAvatar: 'Change picture', taskBanner: 'Change banner', taskColour: 'Change profile colour', themeElectronOnly: 'Theme settings are only available in the Nekochat Reloaded app.', notDelivered: 'Not delivered. Click to send again.' });
function applyDisplaySettings(settings) {
  displaySettings = { ...displaySettings, ...settings };
  const language = displaySettings.language === 'en' ? 'en' : 'ru';
  const text = translations[language];
  document.documentElement.lang = language;
  document.documentElement.dataset.loginUi = ['classic', 'messenger'].includes(displaySettings.loginUi) ? displaySettings.loginUi : 'xp';
  // The messenger sign-in writes its button and its "Signing in..." (CSS shows them from data-label).
  $('#auth-submit').dataset.label = language === 'en' ? 'Sign In' : 'Войти';
  $('#welcome-screen').dataset.label = language === 'en' ? 'Signing in...' : 'Выполняется вход...';
  renderDnsControls();
  document.querySelectorAll('[data-i18n]').forEach(node => { node.textContent = text[node.dataset.i18n] || node.textContent; });
  if (document.documentElement.dataset.loginUi === 'messenger') $('.xp-logon-brand p').textContent = language === 'en' ? 'Sign in to your account' : 'Войдите в свою учётную запись';
  // Tooltips, screen-reader labels and placeholders use data-i18n-label.
  document.querySelectorAll('[data-i18n-label]').forEach(node => { const value = text[node.dataset.i18nLabel]; if (!value) return; ['aria-label', 'title', 'placeholder'].forEach(name => { if (node.hasAttribute(name)) node.setAttribute(name, value); }); });
  $('#search').placeholder = text.search; $('#message-input').placeholder = text.messagePlaceholder;
  $('#emoji-button').setAttribute('aria-label', text.emoji); $('#emoji-button').title = text.emoji;
  $('#auth-switch').textContent = registering ? text.backToLogin : text.createAccount;
  $('#auth-submit').setAttribute('aria-label', registering ? text.register : text.signIn);
  if (me) { $('#profile-bio').textContent = me.bio || t('noBio'); $('#profile-status').textContent = me.status || `● ${t('profileOnline')}`; setOwnStatus(companion.status, false); renderList(); renderConversationHeader(); }
  updateCallWindow();
}
const api = async (path, options = {}) => {
  let response; const session = token;
  try {
    response = await fetch(API + path, { ...options, headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}), ...(options.headers || {}) } });
  } catch (error) { throw new Error(t('connectionFailed')); }
  const data = await response.json().catch(() => ({}));
  if (response.status === 401 && session && session === token && !path.startsWith('/auth/')) expireSession();
  if (!response.ok) {
    const validationError = Array.isArray(data.detail) ? data.detail.map(item => item.msg).filter(Boolean).join('; ') : '';
    const message = response.status >= 500 ? t('serverError', { status: response.status }) : (typeof data.detail === 'string' ? data.detail : validationError || t('serverError', { status: response.status }));
    const error = new Error(message); error.status = response.status; throw error;
  }
  return data;
};
function savedSessions() { try { const value = JSON.parse(localStorage.getItem(SAVED_SESSIONS_KEY) || '[]'); return Array.isArray(value) ? value : []; } catch { return []; } }
function writeSavedSessions(items) { localStorage.setItem(SAVED_SESSIONS_KEY, JSON.stringify(items.slice(0, 12))); }
function rememberSession(user) {
  if (!token || !user?.id) return;
  const key = `${API}|${user.id}`;
  const previous = savedSessions().find(item => item?.key === key) || {};
  writeSavedSessions([{ ...previous, key, server: API, token, user, lastUsed: Date.now(), unreadTotal: 0 }, ...savedSessions().filter(item => item?.key !== key)]);
}
// Windows XP's account pictures for accounts without an avatar, the same one for the same account.
const XP_PICTURES = ['airplane', 'astronaut', 'beach', 'butterfly', 'car', 'cat', 'chess', 'dirt-bike', 'dog', 'drip', 'duck', 'fish', 'frog', 'guitar', 'horses', 'kick', 'lift-off', 'palm-tree', 'pink-flower', 'red-flower', 'skater', 'snowflake', 'soccer-ball'];
const xpPicture = user => `assets/images/account-pictures/${XP_PICTURES[Math.abs([...String(user?.username || user?.id || '')].reduce((sum, char) => sum * 31 + char.charCodeAt(0) | 0, 7)) % XP_PICTURES.length]}.png`;
// Under the name, like "5 programs running" on XP's Welcome screen: the unread messages the
// account had when you left it, or when it was last used.
function savedUserNote(session) {
  if (Number(session.unreadTotal) > 0) return t('logonUnread', { count: session.unreadTotal });
  if (!session.lastUsed) return '';
  try { return t('logonLast', { when: new Date(session.lastUsed).toLocaleString(displaySettings?.language === 'en' ? 'en-GB' : 'ru-RU', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' }) }); } catch { return ''; }
}
function renderSavedUsers() {
  const sessions = savedSessions(); const list = $('#saved-users');
  list.hidden = false;
  $('#auth-screen').classList.remove('account-selected');
  list.innerHTML = sessions.map((session, index) => {
    const user = session.user || {}; const image = `<img src="${user.avatar ? `${esc(session.server)}/avatars/${encodeURIComponent(user.avatar)}` : xpPicture(user)}" alt="">`;
    const note = savedUserNote(session);
    return `<button class="saved-user" type="button" data-saved-session="${index}"><span class="xp-user-avatar">${image}</span><span><b>${esc(user.display_name || user.username)}</b><small>@${esc(user.username || '')}</small>${note ? `<small class="saved-user-note${Number(session.unreadTotal) > 0 ? ' unread' : ''}">${esc(note)}</small>` : ''}</span></button>`;
  }).join('');
  $('#show-login-form').hidden = sessions.length === 0;
  $('#auth-form').hidden = sessions.length > 0;
  $('#back-to-users').hidden = true;
}
function showAuthScreen() { $('#chat-app').hidden = true; $('#auth-screen').hidden = false; $('#welcome-screen').hidden = true; renderSavedUsers(); refreshServerInfo(); desktopControls?.loginState?.(false); }
function showLoginForm() { $('#auth-screen').classList.remove('account-selected'); $('#auth-form').hidden = false; $('#saved-users').hidden = true; $('#show-login-form').hidden = true; $('#back-to-users').hidden = savedSessions().length === 0; $('#auth-error').textContent = ''; $('#login-selected-avatar').innerHTML = '<img src="assets/images/nekochat_icon.png" alt="Nekochat">'; $('#login-selected-name').textContent = t('loginTitle'); $('#login-selected-hint').textContent = t('enterAccountDetails'); }
function showWelcome() { $('#auth-screen').hidden = false; $('#welcome-screen').hidden = false; }
async function useSavedSession(index) {
  const session = savedSessions()[index]; if (!session?.server) return;
  // Accounts restored from a backup have no session: sign in on their server with the name filled in.
  if (!session.token) { API = session.server; localStorage.setItem('nk_server_url', API); $('#server-url').value = API; $('#classic-server-url').value = API; showLoginForm(); $('#auth-username').value = session.user?.username || ''; $('#auth-password')?.focus(); return; }
  API = session.server; token = session.token; localStorage.setItem('nk_server_url', API); localStorage.setItem('nk_token', token); $('#server-url').value = API; $('#classic-server-url').value = API; showWelcome();
  try { const user = await api('/api/me'); rememberSession(user); setLoggedIn(user, true); await refresh(); }
  catch (error) {
    token = null; localStorage.removeItem('nk_token'); showAuthScreen(); showLoginForm(); $('#auth-username').value = session.user?.username || '';
    // Only a rejected token ends the saved account; no network or a server error keeps it so the user can try again.
    if (error.status === 401 || error.status === 403) { writeSavedSessions(savedSessions().filter(item => item?.key !== session.key)); showSystemDialog(t('sessionExpired'), 'warning', t('sessionEnded')); }
    else showSystemDialog(error.message, 'error', t('loadMessages'));
  }
}
const avatarColour = user => /^#[0-9a-f]{6}$/i.test(user?.profile_color || '') ? user.profile_color : '';
const avatar = user => user?.avatar ? `<img src="${API}/avatars/${encodeURIComponent(user.avatar)}" alt="">` : `<span class="avatar-fallback">${esc((user?.display_name || user?.username || '?')[0].toUpperCase())}</span>`;
function avatarFrameAttributes(user) { const colour = avatarColour(user); return colour ? ` avatar-profile-colour style="--profile-avatar-colour:${colour}"` : ''; }
function setProfileAvatarFrame(user) { const colour = avatarColour(user); document.querySelectorAll('.avatar-me').forEach(node => { node.classList.toggle('has-profile-colour', Boolean(colour)); colour ? node.style.setProperty('--profile-avatar-colour', colour) : node.style.removeProperty('--profile-avatar-colour'); }); }
function setUserAvatarFrame(node, user) { const colour = avatarColour(user); node.classList.toggle('avatar-profile-colour', Boolean(colour)); colour ? node.style.setProperty('--profile-avatar-colour', colour) : node.style.removeProperty('--profile-avatar-colour'); }
// ---- Unread counters and muted chats ---------------------------------------------------------
const chatKey = (kind, id) => `${kind}:${Number(id)}`;
// Material-style icons, drawn like the other conversation header buttons (members, call).
const ICON_BELL = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 22c1.1 0 2-.9 2-2h-4c0 1.1.89 2 2 2zm6-6v-5c0-3.07-1.64-5.64-4.5-6.32V4c0-.83-.67-1.5-1.5-1.5s-1.5.67-1.5 1.5v.68C7.63 5.36 6 7.92 6 11v5l-2 2v1h16v-1l-2-2z"/></svg>';
const ICON_BELL_OFF = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M20 18.69 7.84 6.14 5.27 3.49 4 4.76l2.8 2.8v.01c-.52.99-.8 2.16-.8 3.42v5l-2 2v1h13.73l2 2L21 19.72l-1-1.03zM12 22c1.11 0 2-.89 2-2h-4c0 1.11.89 2 2 2zm6-7.32V11c0-3.08-1.64-5.64-4.5-6.32V4c0-.83-.67-1.5-1.5-1.5s-1.5.67-1.5 1.5v.68c-.15.03-.29.08-.42.12-.1.03-.2.07-.3.11h-.01c-.01 0-.01 0-.02.01-.23.09-.46.2-.68.31 0 0-.01 0-.01.01L18 14.68z"/></svg>';
const ICON_ARCHIVE = '<svg viewBox="0 0 16 16" aria-hidden="true"><path d="M1.5 2.5h13v3h-13zm1 4h11v7h-11zm3.5 2v1h4v-1z"/></svg>';
const ICON_SPEAKER = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M3 9v6h4l5 5V4L7 9H3zm13.5 3c0-1.77-1.02-3.29-2.5-4.03v8.05c1.48-.73 2.5-2.25 2.5-4.02zM14 3.23v2.06c2.89.86 5 3.54 5 6.71s-2.11 5.85-5 6.71v2.06c4.01-.91 7-4.49 7-8.77s-2.99-7.86-7-8.77z"/></svg>';
const unread = new Map();
let mutedChats = new Set();
// Favourite chats stay at the top of the list; drafts keep unsent text per chat. Both are per
// account and shared between devices through the companion (settings, /drafts).
let favoriteChats = new Set(); let drafts = {};
// Archived chats leave the list for an "Archive" entry; notes are private notes about people.
let archivedChats = new Set(); let userNotes = {}; let showArchive = false;
const isArchived = key => archivedChats.has(key);
function saveArchive() { try { localStorage.setItem(`nk_archived:${API}|${me?.id}`, JSON.stringify([...archivedChats])); } catch {} }
function toggleArchived(key) { if (archivedChats.has(key)) archivedChats.delete(key); else archivedChats.add(key); saveArchive(); renderList(); pushCompanionSettings(); }
function saveNotes() { try { localStorage.setItem(`nk_notes:${API}|${me?.id}`, JSON.stringify(userNotes)); } catch {} }
function setUserNote(id, text) { const value = String(text || '').slice(0, 1000); if (value.trim()) userNotes[String(id)] = value; else delete userNotes[String(id)]; saveNotes(); pushCompanionSettings(); }
const isFavorite = key => favoriteChats.has(key);
function saveFavorites() { try { localStorage.setItem(`nk_favorites:${API}|${me?.id}`, JSON.stringify([...favoriteChats])); } catch {} }
function loadFavorites() { try { favoriteChats = new Set(JSON.parse(localStorage.getItem(`nk_favorites:${API}|${me?.id}`) || '[]')); } catch { favoriteChats = new Set(); } }
function toggleFavorite(key) { if (favoriteChats.has(key)) favoriteChats.delete(key); else favoriteChats.add(key); saveFavorites(); renderList(); renderConversationHeader(); pushCompanionSettings(); }
function saveDrafts() { try { localStorage.setItem(`nk_drafts:${API}|${me?.id}`, JSON.stringify(drafts)); } catch {} }
function loadDrafts() { try { drafts = JSON.parse(localStorage.getItem(`nk_drafts:${API}|${me?.id}`) || '{}') || {}; } catch { drafts = {}; } }
let draftTimer = null;
function setDraft(key, text, sync = true) {
  const value = String(text || '').slice(0, 4000);
  if ((drafts[key] || '') === value) return;
  if (value.trim()) drafts[key] = value; else delete drafts[key];
  saveDrafts(); renderList();
  if (!sync) return;
  clearTimeout(draftTimer); draftTimer = setTimeout(() => companionFetch('PUT', '/drafts', { chat: key, text: value }), 1000);
}
// ---- Nekochat Reloaded companion server ------------------------------------------------------
// Optional (Display Properties → "Nekochat Reloaded server"). It keeps settings and the read
// state of each chat, so every device of the user shows the same muted chats and unread counts.
// The Nekochat token proves the account once (/link); afterwards only the companion's own
// session token is used. When the companion is unreachable the client works without it.
const SYNCED_KEYS = ['nk_chat_sounds', 'nk_sound_scheme', 'nk_sound_volume', 'nk_chat_wallpaper', 'nk_chat_wallpaper_opacity', 'nk_chat_wallpaper_position', 'nk_chat_wallpaper_color'];
let profileUser = null;
const companion = { url: '', token: '', readState: {}, timer: null, pushTimer: null, status: 'online', statuses: {}, clients: {}, lastSeen: {}, legacyStatuses: false };
const latestIncoming = new Map(); // chat → id of the newest message that arrived while unread
// The public Nekochat Reloaded server is used unless another address is set or it is turned off
// (Display Properties → Settings); an address saved by 1.4 is kept as it is.
const DEFAULT_COMPANION = 'https://nekochat-reloaded.kamika.is-cool.dev';
function companionUrl() {
  try {
    if (localStorage.getItem('nk_reloaded_enabled') === '0') return '';
    return ((localStorage.getItem('nk_reloaded_server') || '').trim() || DEFAULT_COMPANION).replace(/\/$/, '');
  } catch { return ''; }
}
// Which app this is, shown to other Reloaded users next to the status ("Android 1.4.1").
// The desktop app names its system: Windows, Linux or macOS.
const CLIENT_NAME = (() => {
  const script = name => document.querySelector(`script[src$="${name}"]`);
  const desktop = /Win/i.test(navigator.platform) ? 'Windows' : /Mac/i.test(navigator.platform) ? 'macOS' : /Linux/i.test(navigator.platform) ? 'Linux' : 'PC';
  return `${script('android-bridge.js') ? 'Android' : script('ios-bridge.js') ? 'iPhone' : script('web-bridge.js') ? 'Web' : desktop} ${window.NEKOCHAT_RELOADED_VERSION || ''}`.trim();
})();
const companionTokenKey = () => `nk_reloaded_token:${companion.url}|${API}|${me?.id}`;
// notFound = true: answer false for a 404 (an endpoint the server does not have yet).
async function companionFetch(method, path, body, notFound = false) {
  if (!companion.url || !companion.token) return null;
  try {
    const response = await fetch(`${companion.url}${path}`, { method, headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${companion.token}` }, body: body === undefined ? undefined : JSON.stringify(body) });
    if (response.status === 401) { companion.token = ''; try { localStorage.removeItem(companionTokenKey()); localStorage.removeItem('nk_reloaded_active'); } catch {} companionConnect(); return null; }
    if (notFound && response.status === 404) return false;
    return response.ok ? response.json() : null;
  } catch { return null; }
}
function applyCompanionBundle(bundle) {
  if (!bundle) return;
  const settings = bundle.settings || {};
  if (Array.isArray(settings.muted)) { mutedChats = new Set(settings.muted.map(String)); saveMuted(); }
  if (Array.isArray(settings.favorites)) { favoriteChats = new Set(settings.favorites.map(String)); saveFavorites(); }
  if (Array.isArray(settings.archived)) { archivedChats = new Set(settings.archived.map(String)); saveArchive(); }
  if (settings.notes && typeof settings.notes === 'object') { userNotes = { ...settings.notes }; saveNotes(); }
  if (typeof bundle.hide_last_seen === 'boolean') try { localStorage.setItem('nk_hide_last_seen', bundle.hide_last_seen ? '1' : '0'); } catch {}
  // Drafts from other devices; text typed here and not synced yet wins.
  if (bundle.drafts && typeof bundle.drafts === 'object') { drafts = { ...bundle.drafts, ...drafts }; saveDrafts(); }
  // Other windows (Display Properties) follow through the storage event.
  for (const key of SYNCED_KEYS) { if (settings[key] !== undefined && settings[key] !== null) try { localStorage.setItem(key, String(settings[key])); } catch {} }
  applyWallpaper();
  applyReadState(bundle.read_state || {});
  setOwnStatus(bundle.status || 'online', false);
  renderList(); updateUnread();
}
// ---- Status (companion server): online (green), away (yellow), do not disturb (red, also
// silences notifications and sounds here) and invisible (other Reloaded users see you offline).
// "Away" is also set automatically after 10 minutes without activity and cleared on return.
const STATUSES = ['online', 'away', 'dnd', 'invisible'];
// "Away" after this many minutes without activity (User Accounts → Privacy; 0 turns it off).
function autoAwayAfter() { let minutes = 10; try { const stored = localStorage.getItem('nk_auto_away_minutes'); if (stored !== null && stored !== '') minutes = Number(stored); } catch {} return minutes > 0 ? minutes * 60 * 1000 : Infinity; }
let autoAway = false; let lastActivity = Date.now();
const isDnd = () => companion.status === 'dnd';
const statusLabel = status => t({ online: 'statusOnline', away: 'statusAway', dnd: 'dndOn', invisible: 'statusInvisible', offline: 'offline' }[status] || 'statusOnline');
function setOwnStatus(status, send = true) {
  companion.status = STATUSES.includes(status) ? status : 'online';
  const dot = document.querySelector('.online-dot');
  if (dot) { STATUSES.forEach(item => dot.classList.toggle(item, item !== 'online' && item === companion.status)); dot.title = statusLabel(companion.status); }
  if (me && !me.status) { $('#profile-status').textContent = `● ${companion.status === 'online' ? t('profileOnline') : statusLabel(companion.status)}`; STATUSES.forEach(item => $('#profile-status').classList.toggle(item, item !== 'online' && item === companion.status)); }
  // The chip shows the status; the plain "● online" line is only kept for a custom status text.
  if (me) $('#profile-status').hidden = !!companion.token && !me.status;
  const button = $('#status-button');
  if (button) { button.hidden = !companion.token; button.querySelector('.status-dot').className = `status-dot ${companion.status}`; $('#status-label').textContent = statusLabel(companion.status); }
  if (send) companionFetch('PUT', '/status', { status: companion.status, client: CLIENT_NAME });
}
function chooseStatus(status) { autoAway = false; setOwnStatus(status); $('#status-menu').hidden = true; }
// Automatic "away" only replaces a plain "online", and only it is cleared on activity.
function noteActivity() {
  lastActivity = Date.now();
  if (autoAway && companion.status === 'away') { autoAway = false; setOwnStatus('online'); }
}
['pointerdown', 'keydown', 'pointermove', 'wheel', 'touchstart'].forEach(name => window.addEventListener(name, noteActivity, { passive: true }));
setInterval(() => {
  if (companion.token && companion.status === 'online' && Date.now() - lastActivity > autoAwayAfter()) { autoAway = true; setOwnStatus('away'); }
}, 30000);
// Live status changes from the companion (server 0.6+): others see a new status at once instead
// of on the next 30-second poll, which stays as the fallback.
function closeCompanionEvents() { companion.events?.close(); companion.events = null; }
setInterval(() => {
  if (!companion.events || !companion.pingSeen || !companion.lastEvent || Date.now() - companion.lastEvent < 50000) return;
  companion.lastEvent = Date.now(); companion.pingSeen = false; openCompanionEvents(); activeGames().forEach(id => syncGame(id));
}, 10000);
function openCompanionEvents() {
  closeCompanionEvents();
  if (!companion.url || !companion.token || !window.EventSource) return;
  const source = new EventSource(`${companion.url}/events?token=${encodeURIComponent(companion.token)}`);
  companion.events = source;
  source.addEventListener('status', event => {
    let change; try { change = JSON.parse(event.data); } catch { return; }
    const id = String(change.id);
    if (change.status && change.status !== 'online') companion.statuses[id] = change.status; else delete companion.statuses[id];
    if (change.client) companion.clients[id] = change.client; else if (change.status === 'offline') delete companion.clients[id];
    renderList();
    if ($('#user-profile-dialog')?.open && profileUser && String(profileUser.id) === id) showUserProfile(profileUser);
  });
  // Games (server 0.9+): an invitation, an entry of a game's log, the end of a game.
  source.addEventListener('game_invite', event => { try { gameInvited(JSON.parse(event.data)); } catch {} });
  source.addEventListener('game', event => { try { gameEntryArrived(JSON.parse(event.data)); } catch {} });
  source.addEventListener('game_end', event => { try { gameEnded(JSON.parse(event.data).session); } catch {} });
  // After a dropped connection the entries sent meanwhile are fetched again.
  source.onopen = () => { companion.lastEvent = Date.now(); activeGames().forEach(id => syncGame(id)); };
  // The server sends a "ping" event every 15 s. A stream that stays silent for 50 s died without telling
  // (sleep, a changed network): open it again, and fetch what was missed.
  source.addEventListener('ping', () => { companion.lastEvent = Date.now(); companion.pingSeen = true; });
  // A server without /events answers 404: EventSource gives up (CLOSED) and polling carries on.
  source.onerror = () => { if (source.readyState === EventSource.CLOSED && companion.events === source) companion.events = null; };
}
async function refreshStatuses() {
  const ids = users.map(user => user.id).filter(Boolean).join(',');
  if (!ids) return;
  // /presence (server 0.5) also tells the client app; older servers only have /statuses.
  let presence = companion.legacyStatuses ? null : await companionFetch('GET', `/presence?ids=${ids}`, undefined, true);
  if (presence === false) { companion.legacyStatuses = true; presence = null; }
  if (!presence) { const statuses = await companionFetch('GET', `/statuses?ids=${ids}`); if (!statuses) return; presence = Object.fromEntries(Object.entries(statuses).map(([id, status]) => [id, { status, client: '' }])); }
  const statuses = {}; const clients = {};
  for (const [id, item] of Object.entries(presence)) { if (item?.status && item.status !== 'online') statuses[id] = item.status; if (item?.client) clients[id] = item.client; if (item?.last_seen) companion.lastSeen[id] = item.last_seen; else delete companion.lastSeen[id]; }
  const changed = JSON.stringify([statuses, clients]) !== JSON.stringify([companion.statuses, companion.clients]);
  companion.statuses = statuses; companion.clients = clients;
  if (changed) { renderList(); if ($('#user-profile-dialog')?.open && profileUser) showUserProfile(profileUser); }
}
const userStatus = id => companion.statuses[String(id)] || null;
const userClient = id => companion.clients?.[String(id)] || '';
// "last seen 5 minutes ago" for offline Reloaded users who do not hide it.
function lastSeenText(id) {
  const seconds = Number(companion.lastSeen?.[String(id)]); if (!seconds) return '';
  const diff = Math.max(0, Date.now() / 1000 - seconds); const date = new Date(seconds * 1000);
  const time = date.toLocaleTimeString(displaySettings.language === 'en' ? 'en-GB' : 'ru-RU', { hour: '2-digit', minute: '2-digit' });
  if (diff < 60) return t('seenJustNow');
  if (diff < 3600) return t('seenMinutes', { n: Math.floor(diff / 60) });
  if (diff < 6 * 3600) return t('seenHours', { n: Math.floor(diff / 3600) });
  const today = new Date(); today.setHours(0, 0, 0, 0);
  if (date >= today) return t('seenToday', { time });
  if (date >= new Date(today - 86400000)) return t('seenYesterday', { time });
  return t('seenDate', { date: date.toLocaleDateString(displaySettings.language === 'en' ? 'en-GB' : 'ru-RU', { day: 'numeric', month: 'long' }) });
}
// "Android 1.4.1" → a small badge with the platform's icon and the version in grey.
const CLIENT_ICONS = {
  Android: '<svg viewBox="0 0 16 16" aria-hidden="true"><path fill="#3ddc84" d="M3 7a5 5 0 0 1 10 0v.5H3zm2.6-3.9-1-1.6.5-.3 1 1.6zm4.8 0 1-1.6.5.3-1 1.6zM6 5.2a.7.7 0 1 0 0 1.4.7.7 0 0 0 0-1.4zm4 0a.7.7 0 1 0 0 1.4.7.7 0 0 0 0-1.4zM3 8.3h10v4.2c0 .8-.6 1.5-1.4 1.5H4.4C3.6 14 3 13.3 3 12.5z"/></svg>',
  iPhone: '<svg viewBox="0 0 16 16" aria-hidden="true"><path fill="#333" d="M11.2 8.5c0-1.6 1.3-2.3 1.4-2.4-.8-1.1-1.9-1.3-2.3-1.3-1-.1-1.9.6-2.4.6s-1.3-.6-2.1-.5c-1.1 0-2.1.6-2.6 1.6-1.1 1.9-.3 4.8.8 6.3.5.8 1.1 1.6 1.9 1.6.8 0 1-.5 2-.5s1.2.5 2 .5 1.3-.8 1.8-1.5c.6-.9.8-1.7.8-1.7s-1.3-.6-1.3-2.2zM9.6 3.6c.4-.5.7-1.2.6-1.9-.6 0-1.3.4-1.8.9-.4.4-.7 1.1-.6 1.8.7.1 1.3-.3 1.8-.8z"/></svg>',
  Web: '<svg viewBox="0 0 16 16" aria-hidden="true"><circle cx="8" cy="8" r="6.3" fill="#e8f1ff" stroke="#2a6fdb" stroke-width="1.2"/><path fill="none" stroke="#2a6fdb" stroke-width="1" d="M1.8 8h12.4M8 1.7c-2.2 2.3-2.2 10.3 0 12.6M8 1.7c2.2 2.3 2.2 10.3 0 12.6M2.8 4.8h10.4M2.8 11.2h10.4"/></svg>',
  Windows: '<img src="assets/images/WindowsLogo-small.png" alt="">',
  Linux: '<svg viewBox="0 0 16 16" aria-hidden="true"><ellipse cx="8" cy="9.2" rx="4.4" ry="5.6" fill="#222"/><ellipse cx="8" cy="10.2" rx="3" ry="4.2" fill="#fff"/><circle cx="6.6" cy="5.4" r="1" fill="#fff"/><circle cx="9.4" cy="5.4" r="1" fill="#fff"/><circle cx="6.8" cy="5.5" r=".45" fill="#222"/><circle cx="9.2" cy="5.5" r=".45" fill="#222"/><path fill="#f5b700" d="M6.6 6.6h2.8L8 8.1zM3.2 14.4c.3-1.2 1.2-1.6 2.3-1.3l.7 1.4c-.9.6-2 .6-3 0zm9.6 0c-.3-1.2-1.2-1.6-2.3-1.3l-.7 1.4c.9.6 2 .6 3 0z"/></svg>',
  PC: '<svg viewBox="0 0 16 16" aria-hidden="true"><rect x="1.5" y="2" width="13" height="9" rx="1" fill="#2a6fdb" stroke="#1b4c9c"/><rect x="3" y="3.5" width="10" height="6" fill="#9fd0ff"/><path fill="#6b7686" d="M6 11h4l.6 2H5.4zM4 13h8v1H4z"/></svg>',
};
function clientBadge(client) {
  const [platform, ...rest] = String(client).split(' ');
  return `${CLIENT_ICONS[platform] || (platform === 'macOS' ? CLIENT_ICONS.iPhone : CLIENT_ICONS.PC)}<b>${esc(platform)}</b>${rest.length ? `<small>${esc(rest.join(' '))}</small>` : ''}`;
}
// Online per Nekochat, unless the user is invisible (reported as "offline") on the companion.
const userOnline = user => user.is_online === true && userStatus(user.id) !== 'offline';
// A chat read on another device loses its unread counter here too.
function applyReadState(state) {
  companion.readState = { ...companion.readState, ...state };
  for (const [chat, lastRead] of Object.entries(state)) {
    const newest = latestIncoming.get(chat);
    if (newest !== undefined && Number(lastRead) >= Number(newest)) { latestIncoming.delete(chat); unread.delete(chat); }
  }
  renderList(); updateUnread();
}
async function companionConnect() {
  clearInterval(companion.timer);
  companion.url = companionUrl(); companion.token = '';
  // Turned off: forget the other users' statuses and hide the status menu.
  if (!companion.url) { closeCompanionEvents(); try { localStorage.removeItem('nk_reloaded_active'); } catch {} companion.statuses = {}; companion.clients = {}; if (me) { setOwnStatus('online', false); renderList(); } return; }
  if (!token || !me) return;
  try { companion.token = localStorage.getItem(companionTokenKey()) || ''; } catch {}
  let bundle = companion.token ? await companionFetch('GET', '/me') : null;
  if (!bundle) {
    try {
      const response = await fetch(`${companion.url}/link`, { method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` }, body: JSON.stringify({ server: API, device: navigator.userAgent.slice(0, 100) }) });
      if (!response.ok) return;
      bundle = await response.json(); companion.token = bundle.token;
      try { localStorage.setItem(companionTokenKey(), companion.token); } catch {}
    } catch { return; }
  }
  // Display Properties (backups) finds the session through this key.
  try { localStorage.setItem('nk_reloaded_active', companionTokenKey()); } catch {}
  applyCompanionBundle(bundle);
  companionFetch('PUT', '/status', { status: companion.status, client: CLIENT_NAME });
  refreshStatuses();
  openCompanionEvents();
  companion.timer = setInterval(async () => { const state = await companionFetch('GET', '/read-state'); if (state) applyReadState(state); refreshStatuses(); }, 30000);
}
// Settings changes are sent a moment later, together.
function pushCompanionSettings() {
  if (!companion.token) return;
  clearTimeout(companion.pushTimer);
  companion.pushTimer = setTimeout(() => {
    const settings = { muted: [...mutedChats], favorites: [...favoriteChats], archived: [...archivedChats], notes: userNotes };
    for (const key of SYNCED_KEYS) { try { const value = localStorage.getItem(key); if (value !== null) settings[key] = value; } catch {} }
    companionFetch('PUT', '/settings', settings);
  }, 800);
}
function markRead(chat, messageId) {
  if (!companion.token || messageId === undefined || messageId === null || String(messageId).startsWith('local-')) return;
  if (Number(companion.readState[chat]) >= Number(messageId)) return;
  companion.readState[chat] = String(messageId);
  companionFetch('PUT', '/read-state', { chats: { [chat]: messageId } });
}
window.addEventListener('storage', event => {
  if (event.key === 'nk_reloaded_server' || event.key === 'nk_reloaded_enabled') companionConnect();
  else if (event.key === 'nk_hide_last_seen') companionFetch('PUT', '/privacy', { hide_last_seen: event.newValue === '1' });
  else if (SYNCED_KEYS.includes(event.key)) pushCompanionSettings();
});
function loadMutedAndMore() {
  loadMuted(); loadFavorites(); loadDrafts();
  try { archivedChats = new Set(JSON.parse(localStorage.getItem(`nk_archived:${API}|${me?.id}`) || '[]')); } catch { archivedChats = new Set(); }
  try { userNotes = JSON.parse(localStorage.getItem(`nk_notes:${API}|${me?.id}`) || '{}') || {}; } catch { userNotes = {}; }
}
function loadMuted() { try { mutedChats = new Set(JSON.parse(localStorage.getItem(`nk_muted:${API}|${me?.id}`) || '[]')); } catch { mutedChats = new Set(); } }
function saveMuted() { try { localStorage.setItem(`nk_muted:${API}|${me?.id}`, JSON.stringify([...mutedChats])); } catch {} }
const isMuted = key => mutedChats.has(key);
function toggleMuted(key) { if (mutedChats.has(key)) mutedChats.delete(key); else mutedChats.add(key); saveMuted(); renderList(); renderConversationHeader(); updateUnread(); pushCompanionSettings(); }
function totalUnread() { let total = 0; unread.forEach((count, key) => { if (!isMuted(key)) total += count; }); return total; }
function updateUnread() {
  const total = totalUnread();
  // Window title and the tray / taskbar badge (desktop) show how many messages wait.
  if (!detachedChat) desktopControls?.setUnreadCount?.(total);
  const sums = { room: 0, dm: 0 };
  unread.forEach((count, key) => { if (!isMuted(key)) sums[key.split(':')[0]] += count; });
  // Like Outlook Express folders: "Rooms (2)" with the count in blue.
  document.querySelectorAll('.tab').forEach(tab => { const kind = tab.dataset.tab === 'rooms' ? 'room' : 'dm'; let count = tab.querySelector('.unread-count'); if (!sums[kind]) { count?.remove(); return; } if (!count) { count = document.createElement('span'); count.className = 'unread-count'; tab.append(count); } count.textContent = ` (${sums[kind] > 99 ? '99+' : sums[kind]})`; });
}
function clearUnread(key) { if (!unread.delete(key)) return; renderList(); updateUnread(); }
// The server sends UTC times without a zone ("2026-09-28T10:58:00"); without the Z the browser
// would read them as local time, so the sender's own message and the others' differed by hours.
const parseTime = value => new Date(typeof value === 'string' && /^\d{4}-\d\d-\d\dT\d\d:\d\d(:\d\d(\.\d+)?)?$/.test(value) ? `${value}Z` : value);
const formatTime = value => parseTime(value).toLocaleTimeString('ru-RU', { hour: '2-digit', minute: '2-digit' });
const displayName = user => user?.display_name || user?.username || t('user');
// Bots (is_bot) and the server's AI user @neko carry a small tag next to the name.
const AI_USERNAME = 'neko';
const isAi = user => user?.username === AI_USERNAME;
const botTag = user => {
  // The AI user @neko is tagged AI; any bot (the AI is one too) BOT. A word the name already has ("neko · AI") is not repeated.
  const labels = [...(isAi(user) ? [t('aiTag')] : []), ...(isAi(user) || user?.is_bot === true ? [t('botTag')] : [])];
  const label = labels.find(word => !new RegExp(`(^|[^\\p{L}])${word}($|[^\\p{L}])`, 'iu').test(displayName(user)));
  return label ? `<span class="bot-tag">${esc(label)}</span>` : '';
};
const userFor = id => users.find(user => user.id === id) || (me?.id === id ? me : null);
function fitXpLogonBackground() {
  const ratio = window.innerWidth / window.innerHeight;
  const [file] = xpLogonBackgrounds.reduce((best, candidate) => Math.abs(candidate[1] / candidate[2] - ratio) < Math.abs(best[1] / best[2] - ratio) ? candidate : best);
  $('#auth-screen').style.backgroundImage = `url("assets/images/${file}")`;
}

function setLoggedIn(user, announceLogin = false) {
  window.nkCheckVersion?.(user);
  me = user; rememberSession(user); loadMutedAndMore(); $('#welcome-screen').hidden = true; $('#auth-screen').hidden = true; $('#chat-app').hidden = false; desktopControls?.loginState?.(true);
  setProfileAvatarFrame(me);
  $('#me-avatar').innerHTML = avatar(me); $('#me-name').textContent = me.display_name; $('#me-handle').textContent = `@${me.username}`;
  $('#profile-avatar').innerHTML = avatar(me); $('#profile-name').textContent = me.display_name; $('#profile-bio').textContent = me.bio || t('noBio'); $('#profile-status').textContent = me.status || `● ${t('profileOnline')}`;
  const banner = $('.profile-banner');
  banner.style.backgroundImage = me.banner ? `url("${API}/avatars/${encodeURIComponent(me.banner)}")` : 'var(--xp-title-fill)';
  banner.style.backgroundColor = me.banner ? '' : (me.profile_color || '');
  banner.classList.toggle('has-user-banner', Boolean(me.banner));
  connectSocket(); connectEventStream(); companionConnect();
  if (announceLogin) playSound('logon');
}
let conversationOrder = new Map();
async function refresh() {
  const [roomList, userList, conversations] = await Promise.all([api('/rooms'), api('/users'), api('/users/conversations/me').catch(() => [])]);
  rooms = roomList; users = userList;
  // People you already talk to come first in Direct, newest conversation on top.
  conversationOrder = new Map((Array.isArray(conversations) ? conversations : []).slice().sort((a, b) => Number(b.conversation_id) - Number(a.conversation_id)).map((item, index) => [Number(item.user?.id), index]));
  renderList();
}
const byConversation = (a, b) => (conversationOrder.get(Number(a.id)) ?? Infinity) - (conversationOrder.get(Number(b.id)) ?? Infinity);
// Server name and version under the logon form, from /api/server-info.
async function refreshServerInfo() {
  const server = API;
  let text = '';
  try { const response = await fetch(`${server}/api/server-info`); if (response.ok) { const info = await response.json(); text = [info.name, info.version && `v${info.version}`].filter(Boolean).join(' ') + (info.description ? ` — ${info.description}` : ''); } } catch {}
  if (server !== API) return;
  document.querySelectorAll('.server-info-text').forEach(node => { node.textContent = text; node.hidden = !text; });
}
function showRoomMembers(room) {
  const members = Array.isArray(room?.members) ? room.members : [];
  $('#room-members-title').textContent = t('membersTitle', { name: room?.name || '' });
  $('#room-members-list').innerHTML = members.map(user => `<article class="room-member"><span class="avatar${avatarFrameAttributes(user)}">${avatar(user)}</span><span><b>${esc(displayName(user))}</b><small>@${esc(user.username || '')}</small></span></article>`).join('') || `<p class="room-member">${esc(t('membersUnavailable'))}</p>`;
  // Anyone in the room can add people by user name (POST /rooms/{id}/members).
  const member = members.some(user => Number(user.id) === Number(me?.id));
  $('#room-members-add').hidden = !member; $('#room-members-error').textContent = ''; $('#room-members-username').value = '';
  $('#room-members-add').onsubmit = async event => {
    event.preventDefault();
    const username = $('#room-members-username').value.trim().replace(/^@/, ''); if (!username) return;
    try {
      const updated = await api(`/rooms/${room.id}/members`, { method: 'POST', body: JSON.stringify({ username }) });
      rooms = rooms.map(item => Number(item.id) === Number(updated.id) ? updated : item);
      if (current?.kind === 'room' && Number(current.data.id) === Number(updated.id)) { current.data = updated; renderConversationHeader(); }
      renderList(); showRoomMembers(updated);
    } catch (error) { $('#room-members-error').textContent = error.message; }
  };
  if (!$('#room-members-dialog').open) $('#room-members-dialog').showModal();
}
function renderList() {
  const query = $('#search').value.trim().toLowerCase(); const list = $('#chat-list');
  const items = activeTab === 'rooms' ? rooms.filter(room => String(room.name ?? '').toLowerCase().includes(query)).map(room => ({ id: room.id, title: String(room.name ?? ''), sub: t('memberCount', { count: room.member_count ?? 0 }), icon: '#', kind: 'room', member: !Array.isArray(room.members) || room.members.some(user => Number(user.id) === Number(me?.id)) })) : users.filter(user => user.id !== me?.id && `${user.username ?? ''} ${user.display_name ?? ''}`.toLowerCase().includes(query)).sort(byConversation).map(user => ({ id: user.id, title: displayName(user), sub: `@${user.username}`, icon: avatar(user), online: userOnline(user), status: ['away', 'dnd'].includes(userStatus(user.id)) ? userStatus(user.id) : null, client: userClient(user.id), kind: 'dm', frame: avatarFrameAttributes(user) }));
  // Favourites first, the rest keeps its order.
  items.sort((a, b) => Number(isFavorite(chatKey(b.kind, b.id))) - Number(isFavorite(chatKey(a.kind, a.id))));
  // Archived chats live behind an "Archive" row at the end of the list.
  const archived = items.filter(item => isArchived(chatKey(item.kind, item.id)));
  if (showArchive && !archived.length) showArchive = false;
  const shown = showArchive ? archived : items.filter(item => !isArchived(chatKey(item.kind, item.id)));
  const archiveUnread = archived.reduce((sum, item) => sum + (unread.get(chatKey(item.kind, item.id)) || 0), 0);
  const archiveRow = showArchive
    ? `<button class="chat-item archive-row" type="button" data-archive="close"><span class="archive-icon">←</span><span class="chat-name"><b>${esc(t('archiveBack'))}</b><small>${esc(t('archiveTitle'))}</small></span></button>`
    : archived.length ? `<button class="chat-item archive-row" type="button" data-archive="open"><span class="archive-icon">${ICON_ARCHIVE}</span><span class="chat-name"><b>${esc(t('archiveTitle'))} (${archived.length})${archiveUnread ? `<span class="unread-count"> (${archiveUnread > 99 ? '99+' : archiveUnread})</span>` : ''}</b><small>${esc(t('archiveHint'))}</small></span></button>` : '';
  list.innerHTML = (showArchive ? archiveRow : '') + shown.map(item => {
    const key = chatKey(item.kind, item.id); const count = unread.get(key) || 0; const muted = isMuted(key);
    const draft = drafts[key] && !(current?.kind === item.kind && current?.data.id === item.id) ? drafts[key] : '';
    // Rooms whose voice channel is on show a speaker and how many people are in it.
    const channel = item.kind === 'room' ? activeChannel(item.id) : null;
    const voice = channel ? `<span class="voice-badge" title="${esc(t('voiceNow', { count: channel.members.size }))}">${ICON_SPEAKER}${channel.members.size}</span>` : '';
    const badge = count ? `<span class="unread-count${muted ? ' muted' : ''}"> (${count > 99 ? '99+' : count})</span>` : '';
    return `<button class="chat-item ${item.kind === 'room' && !item.member ? 'not-member' : ''} ${current?.kind === item.kind && current?.data.id === item.id ? 'active' : ''} ${count ? 'has-unread' : ''}" data-kind="${item.kind}" data-id="${item.id}"><span class="avatar${item.frame || ''} ${item.kind === 'dm' ? (item.online ? 'is-online' : 'is-offline') : ''}">${item.icon}${item.kind === 'dm' ? `<i class="presence-dot ${item.online ? (item.status || 'online') : 'offline'}" title="${esc(statusLabel(item.online ? (item.status || 'online') : 'offline') + (item.online && item.client ? ` · ${item.client}` : ''))}"></i>` : ''}</span><span class="chat-name"><b>${esc(item.title)}${badge}${muted ? ' <span class="muted-icon" title="' + esc(t('muted')) + '">' + ICON_BELL_OFF + '</span>' : ''}${isFavorite(key) ? ` <span class="favorite-icon" title="${esc(t('favorite'))}">★</span>` : ''}</b><small>${draft ? `<span class="draft-label">${esc(t('draft'))}:</span> ${esc(draft.split('\n')[0].slice(0, 60))}` : esc(item.sub)}${voice}</small></span></button>`;
  }).join('') + (showArchive ? '' : archiveRow) || `<p style="padding:12px;color:#777">${esc(t('nothingFound'))}</p>`;
}
function showUserProfile(user) {
  const online = userOnline(user);
  $('#user-profile-avatar').innerHTML = avatar(user);
  setUserAvatarFrame($('#user-profile-avatar'), user);
  $('#user-profile-name').innerHTML = `${esc(displayName(user))}${botTag(user)}`;
  $('#user-profile-handle').textContent = `@${user.username}`;
  const shown = !userOnline(user) ? 'offline' : ['away', 'dnd'].includes(userStatus(user.id)) ? userStatus(user.id) : 'online';
  const seen = shown === 'offline' ? lastSeenText(user.id) : '';
  $('#user-profile-status').textContent = `● ${shown === 'online' ? t('online') : statusLabel(shown)}${seen ? ` · ${seen}` : ''}${user.status ? ` · ${user.status}` : ''}`;
  ['away', 'dnd'].forEach(item => $('#user-profile-status').classList.toggle(item, shown === item));
  $('#user-profile-status').classList.toggle('offline', !online);
  // The app they use, from the Nekochat Reloaded server; nothing for offline or invisible users.
  const client = online ? userClient(user.id) : '';
  $('#user-profile-client').hidden = !client; $('#user-profile-client').innerHTML = client ? clientBadge(client) : ''; $('#user-profile-client').title = client ? t('clientLine', { client }) : '';
  profileUser = user;
  $('#user-profile-bio').textContent = user.bio || t('userNoBio');
  const banner = $('#user-profile-banner');
  banner.style.backgroundImage = user.banner ? `url("${API}/avatars/${encodeURIComponent(user.banner)}")` : 'var(--xp-title-fill)';
  banner.style.backgroundColor = user.banner ? '' : (user.profile_color || '');
  banner.classList.toggle('has-user-banner', Boolean(user.banner));
  $('#user-profile-dialog').showModal();
}
// A reply starts with "> Author: quoted text" lines (plain text, so official clients show it as a
// quote too); Reloaded draws those lines as a quote block above the answer.
function renderMessageContent(content) {
  const lines = String(content ?? '').split('\n'); const quote = [];
  while (lines.length > 1 && lines[0].startsWith('> ')) quote.push(lines.shift().slice(2));
  // A game challenge ([minesweeper:level:seed]) gets a Play button; other clients see the text.
  let game = '';
  const challenge = lines.join('\n').match(/\[minesweeper:(beginner|intermediate|expert):(\d{1,10})\]/);
  if (challenge) { lines.splice(0, lines.length, ...lines.join('\n').replace(challenge[0], '').trimEnd().split('\n')); game = `<button type="button" class="game-challenge" data-game="minesweeper" data-level="${challenge[1]}" data-seed="${challenge[2]}"><img src="assets/images/games/minesweeper-32.png" alt="">${esc(t('gamePlay'))}</button>`; }
  // A challenge for another game ([nkchallenge:<add-on>:<seed>[:<option>]]) gets a Play button too.
  const generic = lines.join('\n').match(/\[nkchallenge:([\w-]{1,40}):(\d{1,10})(?::([\w-]{1,20}))?\]/);
  if (generic) { lines.splice(0, lines.length, ...lines.join('\n').replace(generic[0], '').trimEnd().split('\n')); const icon = window.nkAddonList?.().find(item => item.id === generic[1])?.icon32; game = `<button type="button" class="game-challenge" data-addon="${esc(generic[1])}" data-seed="${generic[2]}" data-level="${esc(generic[3] || '')}">${icon ? `<img src="${esc(icon)}" alt="">` : ''}${esc(t('gamePlay'))}</button>`; }
  // A file kept in Infinity Memory (📎 name (size) ∞ link) is drawn as a file card; other clients see the text.
  const file = window.nkFileCard?.(lines.join('\n'));
  if (file) { return `${quote.length ? `<blockquote class="reply-quote">${esc(quote.join('\n'))}</blockquote>` : ''}${file.rest ? `<p>${formatText(file.rest)}</p>` : ''}${window.nkFileCardHtml(file)}`; }
  return `${quote.length ? `<blockquote class="reply-quote">${esc(quote.join('\n'))}</blockquote>` : ''}<p>${formatText(lines.join('\n'))}</p>${game}`;
}
// Sends a message to any chat: the open one the usual way, another straight over the socket.
function sendToChat(key, content) {
  const [kind, id] = String(key).split(':'); const chatId = Number(id);
  if (current && current.kind === kind && Number(current.data.id) === chatId) { sendChatMessage(content); return; }
  sendSocketMessage(kind === 'room' ? { type: 'room_message', room_id: chatId, content } : { type: 'direct_message', to_id: chatId, content });
}
// Games: Play on a challenge opens the game; its result comes back through localStorage.
document.addEventListener('click', event => {
  const button = event.target.closest('.game-challenge'); if (!button || !current) return;
  const addon = button.dataset.addon || button.dataset.game;
  const play = () => button.dataset.addon ? desktopControls?.openAddon?.(addon, { seed: button.dataset.seed, level: button.dataset.level, chat: chatKey(current.kind, current.data.id) }) : desktopControls?.openGame?.({ game: button.dataset.game, level: button.dataset.level, seed: button.dataset.seed, chat: chatKey(current.kind, current.data.id) });
  (window.nkHasAddon ? window.nkHasAddon(addon) : Promise.resolve(false)).then(has => has ? play() : offerCatalog());
});
// A game is an add-on from the Catalog: without it, Play offers to open the Catalog.
function offerCatalog() {
  let dialog = $('#addon-needed-dialog');
  if (!dialog) { dialog = document.createElement('dialog'); dialog.id = 'addon-needed-dialog'; dialog.className = 'xp-dialog chat-sound-dialog'; document.body.append(dialog); }
  dialog.innerHTML = `<div class="dialog-title">${esc(t('games'))}</div><div class="chat-sound-body"><p>${esc(t('gameNeedsAddon'))}</p><div class="chat-sound-actions"><button type="button" class="xp-button" data-do="catalog">${esc(t('gameOpenCatalog'))}</button><button type="button" class="xp-button" data-do="cancel">${esc(t('cancel'))}</button></div></div>`;
  dialog.querySelector('[data-do="catalog"]').onclick = () => { dialog.close(); desktopControls?.openThemeBrowser?.(); };
  dialog.querySelector('[data-do="cancel"]').onclick = () => dialog.close();
  dialog.showModal();
}
window.addEventListener('storage', event => {
  if (event.key !== 'nk_game_result' || !event.newValue) return;
  try { const result = JSON.parse(event.newValue); if (/^(room|dm):\d+$/.test(result.chat) && result.text && Date.now() - Number(result.at) < 60000) sendToChat(result.chat, String(result.text).slice(0, 300)); } catch {}
});
// ---- Games between users (companion server 0.9+). A game is an add-on from the Catalog (its window);
// the companion server carries the moves: every entry of a session's log is kept in localStorage
// (nk_game_log:<session>), which the game window reads and watches. The window writes what it wants to
// send to nk_game_out and this window posts it to the companion.
const gameLogKey = id => `nk_game_log:${id}`;
function gameLogRead(id) { try { return JSON.parse(localStorage.getItem(gameLogKey(id))) || null; } catch { return null; } }
function activeGames() { try { return JSON.parse(localStorage.getItem('nk_game_logs') || '[]').filter(id => !gameLogRead(id)?.ended); } catch { return []; } }
function gameLogWrite(id, log) {
  try {
    localStorage.setItem(gameLogKey(id), JSON.stringify(log));
    const list = JSON.parse(localStorage.getItem('nk_game_logs') || '[]').filter(item => item !== id); list.push(id);
    while (list.length > 12) localStorage.removeItem(gameLogKey(list.shift()));
    localStorage.setItem('nk_game_logs', JSON.stringify(list));
  } catch {}
}
function gameEntryArrived(entry) {
  // A live entry (a ball's position) is not part of the log: the game window reads the latest one.
  if (entry.kind === 'live') { try { localStorage.setItem(`nk_game_live:${entry.session}`, JSON.stringify({ from: entry.from, name: entry.name, payload: entry.payload, t: Date.now(), r: Math.random() })); } catch {} return; }
  const log = gameLogRead(entry.session) || { entries: [], ended: false };
  if (log.entries.some(item => item.seq === entry.seq)) return;
  const { session, ...item } = entry; log.entries.push(item); log.entries.sort((a, b) => a.seq - b.seq);
  gameLogWrite(session, log);
}
function gameEnded(id) {
  const log = gameLogRead(id); if (log) { log.ended = true; gameLogWrite(id, log); }
  const dialog = $('#game-invite-dialog'); if (dialog?.open && dialog.dataset.session === id) dialog.close();
}
async function syncGame(id) {
  const game = await companionFetch('GET', `/games/${encodeURIComponent(id)}`); if (!game) return null;
  gameLogWrite(id, { entries: game.log || [], ended: Boolean(game.closed), game: game.game, host: game.host, hostName: game.host_name, watch: game.watch || '', chat: game.chat || '' });
  return game;
}
function openGameWindow(game) {
  desktopControls?.openAddon?.(game.game, { session: game.id, me: String(me.id), name: displayName(me), host: Number(game.host) === Number(me.id) ? '1' : '0', hostName: game.host_name || '', chat: game.chat || '' });
}
// The other side of a "Play with…" from the chat menu: makes the session (which invites the chat) and opens the window.
async function startGame(chat, addonId) {
  const game = await companionFetch('POST', '/games', { game: addonId, chat }, true);
  if (game === false) { showSystemDialog(t('gameNoServer'), 'warning', t('games')); return; }
  if (!game) { showSystemDialog(t('gameStartFailed'), 'error', t('games')); return; }
  gameLogWrite(game.id, { entries: game.log || [], ended: false, game: game.game, host: game.host, hostName: game.host_name, watch: game.watch || '', chat: game.chat || '' });
  openGameWindow(game);
}
function gameName(id) { const addon = window.nkAddonList?.().find(item => item.id === id); return addon?.name?.[displaySettings?.language === 'en' ? 'en' : 'ru'] || addon?.name?.en || id; }
function gameInvited(invite) {
  if (Number(invite.from) === Number(me?.id) || isDnd() || !invite.session) return;
  if (String(invite.chat).startsWith('room:') && !rooms.some(room => `room:${room.id}` === invite.chat)) return;
  playSound('notify');
  let dialog = $('#game-invite-dialog');
  if (!dialog) { dialog = document.createElement('dialog'); dialog.id = 'game-invite-dialog'; dialog.className = 'xp-dialog chat-sound-dialog game-invite-dialog'; document.body.append(dialog); }
  dialog.dataset.session = invite.session;
  dialog.innerHTML = `<div class="dialog-title">${esc(t('gameInviteTitle'))}</div><div class="chat-sound-body"><p>${esc(t('gameInviteText', { name: invite.name || t('user'), game: gameName(invite.game) }))}</p><div class="chat-sound-actions"><button type="button" class="xp-button" data-do="play">${esc(t('gamePlay'))}</button><button type="button" class="xp-button" data-do="decline">${esc(t('gameDecline'))}</button></div></div>`;
  dialog.querySelector('[data-do="decline"]').onclick = () => dialog.close();
  dialog.querySelector('[data-do="play"]').onclick = async () => {
    dialog.close();
    if (!(window.nkHasAddon ? await window.nkHasAddon(invite.game) : false)) { offerCatalog(); return; }
    const game = await syncGame(invite.session);
    if (!game || game.closed) { showSystemDialog(t('gameEnded'), 'warning', t('games')); return; }
    openGameWindow(game);
  };
  dialog.show();
}
// ---- Watching a game (a spectator). The companion server shows every game under its own id for watching (/watch/<id>, no sign-in):
// the public entries of the session. This window keeps asking for them and writes them into the log (nk_game_log:<id>) the game
// window reads, the same as for a player; the spectator is a user id nobody has (me=-1), so the game window cannot move.
const watchers = new Set();
function startWatcher(watch, game) {
  if (watchers.has(watch) || !companion.url) return;
  watchers.add(watch);
  let seq = 0; const log = { entries: [], ended: false, game, host: 0 };
  gameLogWrite(watch, log);
  (async () => {
    const started = Date.now();
    while (watchers.has(watch) && Date.now() - started < 3 * 3600 * 1000) {
      try {
        const response = await fetch(`${companion.url}/watch/${encodeURIComponent(watch)}?since=${seq}&wait=15`);
        if (response.status === 404) { log.ended = true; gameLogWrite(watch, log); break; }
        if (!response.ok) { await new Promise(resolve => setTimeout(resolve, 3000)); continue; }
        const data = await response.json();
        log.host = Number(data.host) || log.host;
        for (const entry of data.entries || []) if (entry.seq > seq) { log.entries.push(entry); seq = entry.seq; }
        if (data.closed) log.ended = true;
        gameLogWrite(watch, log);
        if (data.closed) break;
      } catch { await new Promise(resolve => setTimeout(resolve, 3000)); }
    }
    watchers.delete(watch);
  })();
}
// The link a friend opens in a browser to watch the newest game of this user that is still going (the server's own address for spectators).
function spectatorLink() {
  for (const id of activeGames().reverse()) { const log = gameLogRead(id); if (log?.watch && !watchers.has(log.watch) && companion.url) return `${companion.url}/watch.html?id=${encodeURIComponent(log.watch)}`; }
  return '';
}
async function copySpectatorLink() {
  const link = spectatorLink(); if (!link) return;
  try { await navigator.clipboard.writeText(link); showSystemDialog(t('watchLinkDone'), 'info', t('watchLink')); } catch { showSystemDialog(link, 'info', t('watchLink')); }
}
async function watchGames() {
  if (!companion.url || !companion.token) { showSystemDialog(t('gameNoServer'), 'warning', t('games')); return; }
  let list = [];
  try { const response = await fetch(`${companion.url}/live?server=${encodeURIComponent(API)}`); if (response.ok) list = (await response.json()).games || []; } catch {}
  let dialog = $('#watch-games-dialog');
  if (!dialog) { dialog = document.createElement('dialog'); dialog.id = 'watch-games-dialog'; dialog.className = 'xp-dialog chat-sound-dialog game-invite-dialog'; document.body.append(dialog); }
  const rows = list.map(item => `<button type="button" class="xp-button watch-row" data-watch="${esc(item.watch)}" data-game="${esc(item.game)}">${esc(t('watchRow', { game: gameName(item.game), n: item.players, m: Math.max(0, Math.floor((Date.now() / 1000 - Number(item.created)) / 60)) }))}</button>`).join('');
  dialog.innerHTML = `<div class="dialog-title">${esc(t('watchTitle'))}</div><div class="chat-sound-body"><div class="watch-list" style="display:grid;gap:6px;margin-bottom:8px">${rows || `<p>${esc(t('watchEmpty'))}</p>`}</div>${rows ? `<p class="small">${esc(t('watchHint'))}</p>` : ''}<div class="chat-sound-actions"><button type="button" class="xp-button" data-do="close">${esc(t('watchClose'))}</button></div></div>`;
  dialog.querySelector('[data-do="close"]').onclick = () => dialog.close();
  dialog.querySelectorAll('.watch-row').forEach(button => button.onclick = async () => {
    const { watch, game } = button.dataset; dialog.close();
    if (!(window.nkHasAddon ? await window.nkHasAddon(game) : false)) { offerCatalog(); return; }
    startWatcher(watch, game);
    desktopControls?.openAddon?.(game, { session: watch, me: '-1', name: '', host: '0', hostName: '', chat: '' });
  });
  dialog.showModal();
}
window.addEventListener('storage', event => {
  if (event.key !== 'nk_game_out' || !event.newValue) return;
  let out; try { out = JSON.parse(event.newValue); } catch { return; }
  if (!/^[\w-]{6,40}$/.test(String(out.session || '')) || Date.now() - Number(out.at) > 60000) return;
  if (watchers.has(out.session)) return;   // a spectator's window sends nothing
  const id = encodeURIComponent(out.session);
  if (out.cmd === 'sync') { syncGame(out.session); return; }
  if (out.cmd === 'end') { companionFetch('DELETE', `/games/${id}`); return; }
  const send = () => companionFetch('POST', `/games/${id}/send`, { kind: String(out.kind || '').slice(0, 24), payload: out.payload ?? null, ...(Array.isArray(out.to) ? { to: out.to.map(Number).filter(Number.isFinite) } : {}) });
  send().then(result => { if (!result && out.kind !== 'live') setTimeout(() => send(), 1500); });
});
// Markdown-like formatting: ```code blocks```, `code`, **bold**, *italic* / _italic_, ~~strike~~,
// clickable links and @mentions (yours highlighted). Everything is escaped first.
const URL_PATTERN = /https?:\/\/[^\s<>"']+[^\s<>"'.,:;!?)\]]/g;
function formatInline(raw) {
  let out = ''; let at = 0;
  for (const match of raw.matchAll(URL_PATTERN)) {
    out += formatPlain(raw.slice(at, match.index));
    out += `<a href="${esc(match[0])}" target="_blank" rel="noopener noreferrer">${esc(match[0])}</a>`;
    at = match.index + match[0].length;
  }
  return out + formatPlain(raw.slice(at));
}
function formatPlain(raw) {
  const me_ = String(me?.username || '').toLowerCase();
  return esc(raw)
    .replace(/\*\*(?=\S)([\s\S]*?\S)\*\*/g, '<b>$1</b>')
    .replace(/~~(?=\S)([\s\S]*?\S)~~/g, '<s>$1</s>')
    .replace(/(^|[\s(])\*(?=\S)([^*\n]*?\S)\*(?=$|[\s).,!?:;])/g, '$1<i>$2</i>')
    .replace(/(^|[\s(])_(?=\S)([^_\n]*?\S)_(?=$|[\s).,!?:;])/g, '$1<i>$2</i>')
    .replace(/(^|[\s(])@([\w.-]{2,32})/g, (all, before, name) => `${before}<span class="mention${name.toLowerCase() === me_ ? ' me' : ''}" data-mention="${name}">@${name}</span>`);
}
function formatText(raw) {
  return String(raw).split(/(```[\s\S]*?```)/g).map(part => {
    if (part.startsWith('```') && part.endsWith('```') && part.length >= 6) return `<pre class="code-block"><code>${esc(part.slice(3, -3).replace(/^\w*\n/, ''))}</code></pre>`;
    return part.split(/(`[^`\n]+`)/g).map(piece => piece.length > 2 && piece.startsWith('`') && piece.endsWith('`') ? `<code>${esc(piece.slice(1, -1))}</code>` : formatInline(piece)).join('');
  }).join('');
}
// Does a message mention me (@username)?
const mentionsMe = content => Boolean(me?.username) && new RegExp(`(^|[\\s(])@${String(me.username).replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?![\\w.-])`, 'i').test(String(content || ''));
function messageKey(message) { return `${message.id ?? ''}:${message.created_at ?? ''}:${message.content ?? ''}`; }
// "Today", "Yesterday" or the date, shown between messages of different days.
function dayLabel(date) {
  const day = new Date(date.getFullYear(), date.getMonth(), date.getDate());
  const today = new Date(); today.setHours(0, 0, 0, 0);
  const diff = Math.round((today - day) / 86400000);
  if (diff === 0) return t('today');
  if (diff === 1) return t('yesterday');
  return date.toLocaleDateString(displaySettings.language === 'en' ? 'en-GB' : 'ru-RU', { day: 'numeric', month: 'long', ...(date.getFullYear() !== today.getFullYear() ? { year: 'numeric' } : {}) });
}
function appendMessage(message, mine, key = messageKey(message), pending = false, { incoming = false } = {}) {
  const sender = message.user || message.sender || userFor(message.user_id || message.sender_id) || { display_name: t('unknown') };
  const profileId = sender.id ? ` data-profile-id="${sender.id}"` : '';
  if (isAi(sender) && askWaitingTimer) stopAskWaiting();
  const list = $('#messages'); list.querySelector('.messages-empty')?.remove();
  // Only follow the conversation when the reader is already at the bottom.
  const atBottom = list.scrollHeight - list.scrollTop - list.clientHeight < 80;
  const created = parseTime(message.created_at || Date.now());
  const day = Number.isNaN(created.getTime()) ? '' : created.toDateString();
  const lastArticle = [...list.querySelectorAll('article')].pop();
  if (day && lastArticle?.dataset.day !== day) list.insertAdjacentHTML('beforeend', `<div class="day-separator"><span>${esc(dayLabel(created))}</span></div>`);
  list.insertAdjacentHTML('beforeend', `<article class="message ${mine ? 'mine' : ''}" data-key="${esc(key)}" data-day="${esc(day)}" data-content="${esc(message.content)}"${pending ? ' data-pending="true"' : ''}><span class="avatar profile-trigger"${profileId}>${avatar(sender)}</span><div class="message-body"><div class="message-meta profile-trigger"${profileId}>${esc(displayName(sender))}${botTag(sender)}<time>${formatTime(message.created_at)}</time>${mine && current?.kind === 'dm' ? '<span class="receipt"></span>' : ''}</div>${renderMessageContent(message.content)}<div class="reactions"></div></div></article>`);
  const added = list.lastElementChild; if (/^\d+$/.test(String(message.id ?? ''))) added.dataset.id = String(message.id); added.dataset.author = displayName(sender);
  window.chatExtras?.decorate(added);
  if (!incoming || atBottom || mine) { list.scrollTop = list.scrollHeight; hideNewMessages(); }
  else showNewMessages();
}
// "New messages ↓" when a message arrives while the reader looks at older ones.
let newMessagesCount = 0;
function showNewMessages() {
  newMessagesCount += 1;
  let button = $('#new-messages');
  if (!button) { button = document.createElement('button'); button.id = 'new-messages'; button.type = 'button'; button.className = 'xp-button new-messages'; button.onclick = () => { const list = $('#messages'); list.scrollTop = list.scrollHeight; hideNewMessages(); }; $('#messages').after(button); }
  button.textContent = `${t('newMessages', { count: newMessagesCount })} ↓`; button.hidden = false;
}
document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible' && current) clearUnread(chatKey(current.kind, current.data.id)); });
$('#messages').addEventListener('scroll', () => { const list = $('#messages'); if (list.scrollHeight - list.scrollTop - list.clientHeight < 40) hideNewMessages(); });
function hideNewMessages() { newMessagesCount = 0; const button = $('#new-messages'); if (button) button.hidden = true; }
function renderConversationHeader() {
  if (!current) return;
  const { kind, data } = current;
  const title = kind === 'room' ? `# ${data.name ?? ''}` : displayName(data); const seen = kind === 'dm' && !userOnline(data) ? lastSeenText(data.id) : ''; const subtitle = kind === 'room' ? t('memberCount', { count: data.member_count ?? 0 }) : seen || `@${data.username}`; const frame = kind === 'dm' ? avatarFrameAttributes(data) : '';
  const profileId = kind === 'dm' ? ` data-profile-id="${data.id}"` : '';
  $('#conversation-header').innerHTML = `<span class="avatar${frame} ${kind === 'dm' ? 'profile-trigger' : ''}"${profileId}>${kind === 'room' ? '#' : avatar(data)}</span><span class="${kind === 'dm' ? 'profile-trigger' : ''}"${profileId}><h1>${esc(title)}${kind === 'dm' ? botTag(data) : ''}</h1><small>${esc(subtitle)}</small></span><span class="header-actions">${kind === 'room' ? `<button class="call-button member-button" id="room-members" type="button" aria-label="${esc(t('members'))}" title="${esc(t('members'))}"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M16 11c1.66 0 2.99-1.34 2.99-3S17.66 5 16 5s-3 1.34-3 3 1.34 3 3 3zm-8 0c1.66 0 2.99-1.34 2.99-3S9.66 5 8 5 5 6.34 5 8s1.34 3 3 3zm0 2c-2.33 0-7 1.17-7 3.5V19h14v-2.5C15 14.17 10.33 13 8 13zm8 0c-.29 0-.62.02-.97.05 1.16.84 1.97 1.97 1.97 3.45V19h6v-2.5c0-2.33-4.67-3.5-7-3.5z"/></svg></button>` : ''}<button class="call-button" id="start-call" type="button" aria-label="${esc(t('startCall'))}" title="${esc(t('startCall'))}"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6.62 10.79a15.46 15.46 0 0 0 6.59 6.59l2.2-2.2a1 1 0 0 1 1.02-.24c1.12.37 2.32.57 3.57.57a1 1 0 0 1 1 1V20a1 1 0 0 1-1 1C10.61 21 3 13.39 3 4a1 1 0 0 1 1-1h3.5a1 1 0 0 1 1 1c0 1.25.2 2.45.57 3.57a1 1 0 0 1-.24 1.02z"/></svg></button></span>`;
}
async function openChat(kind, id, { force = false } = {}) {
  const data = kind === 'room' ? rooms.find(room => room.id === id) : users.find(user => user.id === id); if (!data) return;
  if (!force && !detachedChat && await desktopControls?.focusDetachedChat?.({ kind, id })) return;
  current = { kind, data }; $('#messages').innerHTML = ''; $('#empty-state').hidden = true; hideNewMessages();
  clearUnread(chatKey(kind, id));
  historyKey = '';
  $('#message-input').disabled = false; document.querySelectorAll('#composer button').forEach(button => { button.disabled = false; });
  $('#message-input').placeholder = t('messagePlaceholder');
  $('#composer button').title = '';
  renderConversationHeader();
  renderList();
  await refreshCurrentHistory();
}
async function fetchHistory(chat) {
  const response = await api(chat.kind === 'room' ? `/rooms/${chat.data.id}/messages` : `/users/${chat.data.id}/messages`);
  const history = Array.isArray(response) ? response : (response.messages || response.items || []);
  if (!Array.isArray(history)) throw new Error(t('historyFormat'));
  return history;
}
async function refreshCurrentHistory() {
  if (!current) return;
  const selected = current;
  try {
    const history = await fetchHistory(selected);
    if (current !== selected) return;
    const key = history.map(message => `${message.id}:${message.created_at}:${message.content}`).join('|');
    // An empty chat has an empty key too: mark it so it still gets rendered once.
    const stamp = key || 'empty';
    if (stamp === historyKey) return;
    historyKey = stamp; $('#messages').innerHTML = '';
    history.forEach(message => appendMessage(message, (message.user?.id || message.sender?.id) === me.id));
    // An empty chat keeps the message area (and the composer at the bottom) with a hint.
    if (!history.length) $('#messages').innerHTML = `<p class="messages-empty">${esc(t('noMessagesYet'))}</p>`;
    const last = history[history.length - 1]; if (last) markRead(chatKey(selected.kind, selected.data.id), last.id);
  } catch (error) {
    if (current !== selected) return;
    $('#messages').innerHTML = '';
    const warning = /not a member|forbidden|access denied/i.test(String(error.message));
    showSystemDialog(error.message, error.status >= 500 ? 'critical' : warning ? 'warning' : 'error', t('loadMessages'), warning && selected.kind === 'room' ? { action: { type: 'join-room', roomId: selected.data.id }, actionLabel: t('join') } : {});
  }
}
function websocketUrl() {
  const url = new URL(API);
  url.protocol = url.protocol === 'https:' ? 'wss:' : 'ws:';
  url.pathname = `${url.pathname.replace(/\/$/, '')}/ws`.replace(/^\/\//, '/');
  url.search = ''; url.searchParams.set('token', token); url.searchParams.set('c', clientId());
  return url.href;
}
// The server explains a rejected action in {type:'error', message}; repeats are shown once.
let lastServerError = { text: '', time: 0 };
function showServerError(text) {
  if (text === lastServerError.text && Date.now() - lastServerError.time < 5000) return;
  lastServerError = { text, time: Date.now() };
  showSystemDialog(text, 'error', t('serverMessage'));
}
function socketMessage(payload) {
  const type = payload?.type;
  if (CALL_EVENT_TYPES.has(type) && isDuplicateCallEvent(payload)) return;
  if (type === 'status') {
    const user = users.find(item => item.id === (payload.user_id ?? payload.user?.id));
    if (user) { user.is_online = payload.is_online ?? payload.online ?? true; renderList(); }
    return;
  }
  if (type === 'presence_update' && payload.user?.id != null) {
    // Name, picture, status or colour of someone changed: show it without a reload.
    const user = users.find(item => item.id === payload.user.id);
    if (user) { Object.assign(user, payload.user); renderList(); }
    return;
  }
  if (type === 'error' && payload.message) { showServerError(String(payload.message)); return; }
  if (type === 'error' || type === 'warning' || type === 'notification' || type === 'notice') {
    playServerSound(type);
    return;
  }
  if (type === 'call' || type === 'call_answer' || type === 'call_hangup') { handleCallSignal(payload); return; }
  if (type === 'screen_start' || type === 'screen_stop' || type === 'screen_frame') { handleScreenSignal(payload); return; }
  if (type === 'call_audio') { receiveCallAudio(payload); return; }
  if (type !== 'room_message' && type !== 'direct_message') return;
  const message = payload.message || payload;
  const roomId = payload.room_id ?? message.room_id;
  const otherId = payload.to_id ?? payload.user_id ?? message.to_id ?? message.user_id;
  const matchingRoom = current?.kind === 'room' && Number(roomId) === Number(current.data.id);
  const mine = Number(message.user?.id || message.sender?.id || message.user_id || message.sender_id) === Number(me?.id);
  // The server echoes our own direct message without to_id: it belongs to the open chat when
  // a message with the same text is waiting there for its confirmation.
  const ownEcho = mine && type === 'direct_message' && current?.kind === 'dm' && [...document.querySelectorAll('#messages article[data-pending="true"], #messages article[data-failed="true"]')].some(node => node.dataset.content === String(message.content));
  const matchingDirect = current?.kind === 'dm' && (ownEcho || [message.user_id, message.sender_id, message.to_id, payload.from_id, payload.to_id].some(id => Number(id) === Number(current.data.id)));
  const sender = message.user || message.sender || userFor(message.user_id || message.sender_id || payload.from_id) || { display_name: t('user') };
  // An open conversation is already the notification: do not interrupt the user
  // with a toast for messages they can see immediately. A hidden window (tray on PC,
  // background on phones) shows nothing, so the open chat gets a notification too.
  const seen = (matchingRoom || matchingDirect) && document.visibilityState === 'visible';
  const key = type === 'room_message' ? chatKey('room', roomId) : chatKey('dm', message.sender_id ?? payload.from_id ?? message.user_id);
  // A muted chat still counts unread messages, but never notifies or plays a sound.
  if (!mine && !seen) {
    unread.set(key, (unread.get(key) || 0) + 1); if (message.id !== undefined) latestIncoming.set(key, message.id); renderList(); updateUnread();
    // A mention of you notifies even in a muted chat (Do not disturb still stays quiet).
    if ((!isMuted(key) || mentionsMe(message.content)) && !isDnd()) desktopControls?.notifyMessage?.({ sender: displayName(sender), content: String(message.content || ''), avatarUrl: sender.avatar ? `${API}/avatars/${encodeURIComponent(sender.avatar)}` : '' });
  }
  if (!matchingRoom && !matchingDirect) { if (!mine && !isMuted(key) && !isDnd()) playChatSound(key); return; }
  const messageId = messageKey(message);
  if ([...document.querySelectorAll('#messages article')].some(node => node.dataset.key === messageId)) return;
  if (mine) {
    const pending = [...document.querySelectorAll('#messages article[data-pending="true"], #messages article[data-failed="true"]')].find(node => node.dataset.content === String(message.content));
    if (pending) { markDelivered(pending, messageId); return; }
  }
  appendMessage(message, mine, messageId, false, { incoming: !mine });
  if (seen) markRead(key, message.id);
}
// ---- /ws/media: calls and screen sharing as binary frames (Nekochat servers from 2026-09-27) --
// Frame, little-endian: u8 version 1 | u8 kind (1 audio, 2 video) | u16 flags (bit 0: room) |
// u32 target (room or user id; from the server: the sender's id) | u32 length | payload.
// The payload is the Opus / video chunk that call_audio / screen_frame carry in base64.
// Signalling stays on /ws; without the socket (older servers, SSE transport, turned off in
// Display Properties) frames go over /ws as before.
const MEDIA_AUDIO = 1; const MEDIA_VIDEO = 2; const MEDIA_ROOM = 1; const MEDIA_HEADER = 12;
const media = { socket: null, open: false, wanted: false, retry: null, attempts: 0, failures: 0, probeAfter: 0, audioSeq: new Map(), videoSeq: 0 };
function mediaEnabled() { try { return localStorage.getItem('nk_media_socket') !== '0'; } catch { return true; } }
function mediaUrl() { const url = new URL(websocketUrl()); url.pathname = url.pathname.replace(/\/ws$/, '/ws/media'); return url.href; }
function openMediaSocket() {
  if (!token || callTransport !== 'ws' || !mediaEnabled() || media.socket) return;
  // A server without /ws/media fails the handshake; ask again only every 10 minutes.
  if (Date.now() < media.probeAfter) return;
  media.wanted = true; clearTimeout(media.retry);
  let ws; try { ws = new WebSocket(mediaUrl()); } catch { return; }
  ws.binaryType = 'arraybuffer'; media.socket = ws;
  const session = token; let opened = false;
  const handshake = setTimeout(() => { if (ws.readyState === WebSocket.CONNECTING) try { ws.close(); } catch {} }, 10000);
  ws.onopen = () => { clearTimeout(handshake); opened = true; media.open = true; media.attempts = 0; media.failures = 0; };
  ws.onmessage = event => { if (typeof event.data !== 'string') receiveMediaFrame(event.data); };
  ws.onerror = () => {};
  ws.onclose = event => {
    clearTimeout(handshake);
    if (media.socket === ws) { media.socket = null; media.open = false; }
    if (!media.wanted || token !== session) return;
    if (event.code === 4401 || event.code === 4403) return; // the /ws connection reports the session problem
    if (!opened && (event.code === 4404 || ++media.failures >= 2)) { media.failures = 0; media.probeAfter = Date.now() + 10 * 60 * 1000; return; }
    media.retry = setTimeout(openMediaSocket, Math.min(1000 * 2 ** Math.min(media.attempts++, 2), 4000) + Math.random() * 300);
  };
}
function closeMediaSocket() { media.wanted = false; clearTimeout(media.retry); const ws = media.socket; media.socket = null; media.open = false; media.probeAfter = 0; try { ws?.close(); } catch {} }
function sendMediaFrame(kind, payload) {
  const ws = media.socket; const target = activeCall?.target;
  if (!media.open || !ws || ws.readyState !== WebSocket.OPEN || !target) return false;
  const room = target.room_id != null; const id = Number(room ? target.room_id : target.to_id); if (!Number.isFinite(id)) return false;
  const frame = new Uint8Array(MEDIA_HEADER + payload.byteLength); const view = new DataView(frame.buffer);
  view.setUint8(0, 1); view.setUint8(1, kind); view.setUint16(2, room ? MEDIA_ROOM : 0, true); view.setUint32(4, id >>> 0, true); view.setUint32(8, payload.byteLength, true);
  frame.set(payload, MEDIA_HEADER);
  try { ws.send(frame); return true; } catch { return false; }
}
// Binary frames carry no key-frame flag: read it from the bitstream (VP8, VP9, AV1).
function isKeyFrame(codec, bytes) {
  const first = bytes[0] ?? 0xff; const name = String(codec || '').toLowerCase();
  if (name.startsWith('vp8')) return (first & 1) === 0;
  if (name.startsWith('vp09') || name === 'vp9') {
    const profile = ((first >> 5) & 1) | (((first >> 4) & 1) << 1); const bit = profile === 3 ? 2 : 3;
    if ((first >> bit) & 1) return false; // show_existing_frame
    return ((first >> (bit - 1)) & 1) === 0;
  }
  if (name.startsWith('av01')) { let at = 0; while (at < bytes.length) { const type = (bytes[at] >> 3) & 15; if (type === 1) return true; if (type === 6 || type === 3) return false; const extension = (bytes[at] >> 2) & 1; at += 1 + extension; let size = 0; let shift = 0; while (at < bytes.length) { const byte = bytes[at++]; size |= (byte & 127) << shift; shift += 7; if (!(byte & 128)) break; } at += size; } return false; }
  return true;
}
function receiveMediaFrame(buffer) {
  if (buffer.byteLength < MEDIA_HEADER) return;
  const view = new DataView(buffer); if (view.getUint8(0) !== 1) return;
  const kind = view.getUint8(1); const flags = view.getUint16(2, true); const from = view.getUint32(4, true); const length = view.getUint32(8, true);
  if (buffer.byteLength < MEDIA_HEADER + length || !activeCall || activeCall.incoming || !from || from === Number(me?.id)) return;
  // The frame names only the sender; it belongs to the current call or channel.
  if (Boolean(flags & MEDIA_ROOM) !== Boolean(activeCall.room)) return;
  if (!activeCall.room && from !== Number(activeCall.target.to_id)) return;
  const bytes = new Uint8Array(buffer, MEDIA_HEADER, length);
  if (kind === MEDIA_AUDIO) {
    if (!callAudio) return;
    if (activeCall.room) { noteRoomPresence({ room_id: activeCall.target.room_id }, from); addParticipant(from); }
    const seq = media.audioSeq.get(from) || 0; media.audioSeq.set(from, seq + 1);
    playCallAudio(from, seq, bytes);
  } else if (kind === MEDIA_VIDEO && remoteScreen && (!remoteScreen.senderId || remoteScreen.senderId === from)) {
    decodeScreenFrame(isKeyFrame(remoteScreen.codec, bytes), media.videoSeq++, bytes);
  }
}
function openWebSocketConnection() {
  return new Promise((resolve, reject) => {
    let ws;
    try { ws = new WebSocket(websocketUrl()); } catch (error) { reject(error); return; }
    let open = false; let closed = false;
    const connection = {
      kind: 'ws',
      send: payload => { if (ws.readyState !== WebSocket.OPEN) throw new Error(t('socketConnecting')); ws.send(JSON.stringify(payload)); },
      close: () => finish(),
    };
    function finish() {
      if (closed) return; closed = true;
      try { ws.close(); } catch {}
      if (open) connection.onclose?.(); else { const error = new Error('WebSocket closed.'); error.code = connection.closeCode; reject(error); }
    }
    ws.onopen = () => { open = true; resolve(connection); };
    ws.onmessage = event => { try { connection.onmessage?.(JSON.parse(event.data)); } catch {} };
    // The server closes with 4401 (bad token) or 4403 (banned); 'error' is always followed by 'close'.
    ws.onclose = event => { connection.closeCode = event.code; finish(); };
    ws.onerror = () => {};
  });
}
function natsUrl(url) {
  // The server reports its internal http:// URL; the tunnel serves NATS over the API's scheme.
  const target = new URL(url || `${API.replace(/\/$/, '')}/nats`, API);
  target.protocol = new URL(API).protocol === 'https:' || target.protocol === 'https:' || target.protocol === 'wss:' ? 'wss:' : 'ws:';
  return target.href;
}
async function openNatsConnection() {
  if (!window.NekoNats) throw new Error('NATS client is not loaded.');
  const creds = await api('/nats/creds');
  const connection = { kind: 'nats' };
  const nats = await window.NekoNats.connect({
    url: natsUrl(creds.url), user: creds.user, pass: creds.password, subscribe: `nkc.out.${creds.uid}`,
    onMessage: text => { try { connection.onmessage?.(JSON.parse(text)); } catch {} },
    onClose: () => connection.onclose?.(),
  });
  connection.send = payload => nats.publish(`nkc.in.${creds.uid}`, JSON.stringify(payload));
  connection.close = () => nats.close();
  // nats-server can be up while the chat backend is not bridged to it: use NATS only once
  // the backend answers a ping on nkc.out.<uid>, otherwise fall back to /ws.
  const early = [];
  const answered = await new Promise(resolve => {
    const timer = setTimeout(() => resolve(false), 5000);
    connection.onmessage = payload => { if (payload?.type === 'pong') { clearTimeout(timer); resolve(true); } else early.push(payload); };
    try { connection.send({ type: 'ping' }); } catch { clearTimeout(timer); resolve(false); }
  });
  connection.onmessage = null;
  if (!answered) { nats.close(); throw new Error('the chat backend did not answer over NATS.'); }
  connection.early = early;
  return connection;
}
function stopHeartbeat() { clearInterval(heartbeat); heartbeat = null; missedPongs = 0; }
function startHeartbeat(connection) {
  stopHeartbeat();
  // Cloudflare drops idle connections after ~125 s without telling the client, so send a
  // data ping every 10 s and drop the connection when two pongs in a row are missing.
  heartbeat = setInterval(() => {
    if (socket !== connection) return;
    if (missedPongs >= 2) { connection.close(); return; }
    missedPongs += 1;
    try { connection.send({ type: 'ping' }); } catch { connection.close(); }
  }, 10000);
}
function scheduleReconnect() {
  clearTimeout(socketRetry);
  if (!token) return;
  socketRetry = setTimeout(connectSocket, socketRetryDelay);
  socketRetryDelay = Math.min(socketRetryDelay * 2, 15000);
}
function flushPendingCallSignals() {
  const now = Date.now();
  for (const [type, { payload, time }] of [...pendingCallSignals]) {
    pendingCallSignals.delete(type);
    if (now - time > 60000) continue;
    try { socket.send(payload); } catch { pendingCallSignals.set(type, { payload, time }); }
  }
}
// Reconnecting cannot fix these: an expired token needs a new sign-in, a ban ends the session.
function handleCloseCode(code) {
  if (code === 4401) { expireSession(); return true; }
  if (code === 4403) { accountBanned(); return true; }
  return false;
}
function accountBanned() {
  if (!token) return;
  const username = me?.username || '';
  leaveAccount(true); showLoginForm(); $('#auth-username').value = username;
  showSystemDialog(t('accountBanned'), 'critical', t('sessionEnded'));
}
let hadConnection = false;
// Appends messages of the open chat that are not shown yet, keeping local (pending or
// undelivered) bubbles in place, unlike refreshCurrentHistory() which redraws the chat.
async function catchUpHistory() {
  const chat = current; if (!chat) return;
  let history; try { history = await fetchHistory(chat); } catch { return; }
  if (current !== chat) return;
  const shown = new Set([...document.querySelectorAll('#messages article')].map(node => node.dataset.key));
  for (const message of history) {
    const key = messageKey(message);
    if (shown.has(key)) continue;
    const mine = Number(message.user?.id || message.sender?.id || message.user_id || message.sender_id) === Number(me?.id);
    const local = mine && [...document.querySelectorAll('#messages article[data-pending="true"], #messages article[data-failed="true"]')].find(node => node.dataset.content === String(message.content));
    if (local) { markDelivered(local, key); continue; }
    appendMessage(message, mine, key);
  }
}
async function connectSocket() {
  if (!token || socket || socketConnecting) return;
  clearTimeout(socketRetry);
  socketConnecting = true;
  const session = token;
  let connection = null;
  try { connection = await openNatsConnection(); }
  catch (error) { console.warn('NATS unavailable, falling back to WebSocket:', error.message); }
  let closeCode;
  if (!connection && token === session) { try { connection = await openWebSocketConnection(); } catch (error) { closeCode = error.code; } }
  socketConnecting = false;
  if (token === session && handleCloseCode(closeCode)) return;
  if (token !== session) { connection?.close(); if (token) connectSocket(); return; }
  if (!connection) { scheduleReconnect(); return; }
  const reconnected = hadConnection; hadConnection = true;
  socket = connection; socketRetryDelay = 1000;
  connection.onmessage = payload => { if (payload?.type === 'pong') { missedPongs = 0; return; } socketMessage(payload); };
  connection.early?.splice(0).forEach(payload => connection.onmessage(payload));
  connection.onclose = () => { if (socket !== connection) return; socket = null; stopHeartbeat(); if (!handleCloseCode(connection.closeCode)) scheduleReconnect(); };
  startHeartbeat(connection);
  try { connection.send({ type: 'ping' }); } catch {}
  flushPendingCallSignals();
  openMediaSocket();
  // Messages sent while the connection was down never arrive as events: load what was missed.
  if (reconnected) { refresh().catch(() => {}); catchUpHistory(); }
}
function disconnectSocket() { closeMediaSocket(); clearTimeout(socketRetry); socketRetryDelay = 1000; stopHeartbeat(); pendingCallSignals.clear(); const connection = socket; socket = null; connection?.close(); }
function sendSocketMessage(payload) {
  if (!socket) {
    connectSocket();
    // Call signals must not be lost while reconnecting: keep the latest and send it later.
    if (RESENT_CALL_SIGNALS.has(payload?.type)) { pendingCallSignals.set(payload.type, { payload, time: Date.now() }); return; }
    throw new Error(t('socketConnecting'));
  }
  try { socket.send(payload); }
  catch (error) {
    if (RESENT_CALL_SIGNALS.has(payload?.type)) { pendingCallSignals.set(payload.type, { payload, time: Date.now() }); socket.close(); return; }
    throw error;
  }
}
function isDuplicateCallEvent(payload) {
  // The server may relay a call event to both the WebSocket and the SSE stream.
  const now = Date.now();
  for (const [key, time] of recentCallEvents) { if (now - time <= 3000) break; recentCallEvents.delete(key); }
  const key = [payload.type, payload.call_id, payload.seq ?? '', payload.from_id ?? payload.sender_id ?? payload.user_id ?? '', payload.reason ?? ''].join('|');
  if (recentCallEvents.has(key)) return true;
  recentCallEvents.set(key, now);
  // A new screen share restarts its frame numbers, so forget the previous one.
  if (payload.type === 'screen_stop') [...recentCallEvents.keys()].forEach(item => { if (item.startsWith(`screen_start|${payload.call_id}|`) || item.startsWith(`screen_frame|${payload.call_id}|`)) recentCallEvents.delete(item); });
  return false;
}
function eventStreamUrl() {
  const url = new URL(`${API.replace(/\/$/, '')}/stream`);
  url.searchParams.set('token', token); url.searchParams.set('c', clientId());
  return url.href;
}
function eventStreamMessage(event, data) {
  let payload; try { payload = JSON.parse(data); } catch { return; }
  if (payload && !payload.type && event && event !== 'message') payload.type = event;
  // Chat messages keep arriving over the WebSocket; SSE carries only call traffic.
  if (CALL_EVENT_TYPES.has(payload?.type)) socketMessage(payload);
}
function connectEventStream() {
  if (!token || callTransport !== 'sse' || eventStream) return;
  clearTimeout(eventStreamRetry);
  const controller = new AbortController(); eventStream = controller;
  (async () => {
    // fetch() instead of EventSource: it negotiates HTTP/2 and accepts any event name.
    const response = await fetch(eventStreamUrl(), { headers: { Accept: 'text/event-stream' }, cache: 'no-store', signal: controller.signal });
    if (response.status === 401 && eventStream === controller) expireSession();
    if (!response.ok || !response.body) throw new Error(`SSE ${response.status}`);
    eventStreamRetryDelay = 1000;
    const reader = response.body.pipeThrough(new TextDecoderStream()).getReader();
    let buffer = ''; let event = ''; let data = [];
    for (;;) {
      const { value, done } = await reader.read(); if (done) break;
      buffer += value; const lines = buffer.split(/\r\n|\r|\n/); buffer = lines.pop();
      for (const line of lines) {
        if (!line) { if (data.length) eventStreamMessage(event, data.join('\n')); event = ''; data = []; continue; }
        if (line.startsWith(':')) continue;
        const colon = line.indexOf(':'); const field = colon < 0 ? line : line.slice(0, colon); const text = colon < 0 ? '' : line.slice(colon + 1).replace(/^ /, '');
        if (field === 'event') event = text; else if (field === 'data') data.push(text);
      }
    }
  })().catch(() => {}).finally(() => {
    if (eventStream !== controller) return;
    eventStream = null;
    if (token && callTransport === 'sse') { eventStreamRetry = setTimeout(connectEventStream, eventStreamRetryDelay); eventStreamRetryDelay = Math.min(eventStreamRetryDelay * 2, 15000); }
  });
}
function disconnectEventStream() { clearTimeout(eventStreamRetry); eventStreamRetryDelay = 1000; const controller = eventStream; eventStream = null; controller?.abort(); }
function sendCallMessage(payload) {
  if (callTransport === 'sse') return api('/push', { method: 'POST', body: JSON.stringify(payload) });
  try { sendSocketMessage(payload); return Promise.resolve(); } catch (error) { return Promise.reject(error); }
}
function setCallTransport(value) {
  const next = value === 'sse' ? 'sse' : 'ws';
  if (next === callTransport) return;
  callTransport = next; localStorage.setItem('nk_call_transport', next);
  if (next === 'sse') { connectEventStream(); closeMediaSocket(); } else { disconnectEventStream(); if (socket) openMediaSocket(); }
  updateCallWindow();
}
function callId() { return globalThis.crypto?.randomUUID?.() || `call-${Date.now()}-${Math.random().toString(16).slice(2)}`; }
function callTarget(source = current) { return source?.kind === 'room' ? { room_id: source.data.id } : { to_id: source?.data.id }; }
function callPerson(target = current) { return target?.kind === 'room' ? { display_name: `# ${target.data.name ?? ''}` } : target?.data || { display_name: t('user') }; }
function bytesToBase64(bytes) { let text = ''; for (let start = 0; start < bytes.length; start += 0x8000) text += String.fromCharCode(...bytes.subarray(start, start + 0x8000)); return btoa(text); }
function base64ToBytes(value) { const text = atob(value); return Uint8Array.from(text, char => char.charCodeAt(0)); }
// Releases whatever part of the call audio exists; safe to call again for parts created later.
function releaseCallAudio(state) {
  if (state.processor) { state.processor.onaudioprocess = null; if (state.processor.port) state.processor.port.onmessage = null; state.processor.disconnect(); state.processor = null; }
  state.source?.disconnect(); state.source = null; state.silence?.disconnect(); state.silence = null;
  state.stream?.getTracks().forEach(track => track.stop()); state.stream = null;
  try { state.encoder?.close(); } catch {} state.encoder = null;
  state.peers?.forEach(peer => { try { peer.decoder.close(); } catch {} }); state.peers?.clear();
  state.denoiser?.destroy(); state.denoiser = null;
  if (state.context && state.context.state !== 'closed') state.context.close().catch(() => {});
}
function stopCallAudio() { media.audioSeq.clear(); const state = callAudio; if (!state) return; callAudio = null; releaseCallAudio(state); }
function setCallSpeaking(side, value) { if (!activeCall || activeCall[`${side}Speaking`] === value) return; activeCall[`${side}Speaking`] = value; updateCallWindow(); }
// Each remote speaker has its own Opus decoder and playback clock; their buffers play into the
// same AudioContext, which mixes them (N−1 in a room voice channel, one peer in a direct call).
function peerMuted(key) { return activeCall?.room ? Boolean(activeCall.participants?.get(key)?.muted) : Boolean(activeCall?.remoteMuted); }
function setPeerSpeaking(key, value) {
  if (!activeCall?.room) { setCallSpeaking('remote', value); return; }
  const participant = activeCall.participants?.get(key);
  if (!participant || participant.speaking === value) return;
  participant.speaking = value; updateCallWindow();
}
function playDecodedAudio(key, audioData) {
  const peer = callAudio?.peers?.get(key);
  // A participant muted in the call window is not played (and not shown as speaking).
  if (!callAudio?.context || !peer || peerMuted(key)) { audioData.close(); setPeerSpeaking(key, false); return; }
  const frames = audioData.numberOfFrames;
  const buffer = callAudio.context.createBuffer(audioData.numberOfChannels, frames, audioData.sampleRate);
  let energy = 0; for (let channel = 0; channel < audioData.numberOfChannels; channel += 1) { const samples = buffer.getChannelData(channel); audioData.copyTo(samples, { planeIndex: channel }); if (channel === 0) energy = Math.sqrt(samples.reduce((sum, value) => sum + value * value, 0) / Math.max(1, samples.length)); }
  setPeerSpeaking(key, energy > .018);
  audioData.close();
  const source = callAudio.context.createBufferSource(); source.buffer = buffer; source.connect(callAudio.context.destination);
  peer.playAt = Math.max(peer.playAt || 0, callAudio.context.currentTime + .04);
  source.start(peer.playAt); peer.playAt += buffer.duration;
}
function peerFor(key) {
  if (!callAudio?.peers) return null;
  let peer = callAudio.peers.get(key);
  if (!peer) {
    peer = { playAt: 0, decoder: new AudioDecoder({ output: data => playDecodedAudio(key, data), error: error => console.warn('Opus decode failed:', error) }) };
    peer.decoder.configure(OPUS_CONFIG);
    callAudio.peers.set(key, peer);
  }
  return peer;
}
const OPUS_CONFIG = { codec: 'opus', sampleRate: 48000, numberOfChannels: 1, bitrate: 32000 };
// RNNoise (neural noise suppression), loaded only when chosen in Display Properties.
async function createNoiseSuppressor() {
  if (!window.createRNNWasmModuleSync) {
    await new Promise((resolve, reject) => {
      const script = document.createElement('script');
      script.src = 'assets/js/vendor/rnnoise-sync.js';
      script.onload = resolve; script.onerror = () => reject(new Error('RNNoise failed to load.'));
      document.head.append(script);
    });
  }
  const module = await window.createRNNWasmModuleSync();
  const noise = module._rnnoise_create(); const pointer = module._malloc(480 * 4);
  return {
    // RNNoise works on 10 ms frames (480 samples at 48 kHz) in the 16-bit sample range.
    process(frame) {
      for (let start = 0; start + 480 <= frame.length; start += 480) {
        const part = frame.subarray(start, start + 480); const heap = module.HEAPF32.subarray(pointer >> 2, (pointer >> 2) + 480);
        for (let index = 0; index < 480; index += 1) heap[index] = part[index] * 32768;
        module._rnnoise_process_frame(noise, pointer, pointer);
        for (let index = 0; index < 480; index += 1) part[index] = heap[index] / 32768;
      }
    },
    destroy() { module._rnnoise_destroy(noise); module._free(pointer); },
  };
}
async function startCallAudio() {
  if (!activeCall?.target || callAudio) return;
  if (!globalThis.AudioEncoder || !globalThis.AudioDecoder || !navigator.mediaDevices?.getUserMedia) throw new Error(t('opusUnsupported'));
  const opus = OPUS_CONFIG;
  const support = await AudioEncoder.isConfigSupported(opus);
  if (!support.supported) throw new Error(t('opusConfigUnsupported'));
  if (!activeCall?.target || callAudio) return;
  const context = new AudioContext({ sampleRate: 48000 });
  const state = { context, sequence: 0, frameIndex: 0, lastVoice: -Infinity, peers: new Map(), call: activeCall };
  // callAudio owns the state from the start: a hangup during any await below releases it, and
  // a failure (no microphone, access denied) must not leave the AudioContext open.
  callAudio = state;
  const cancelled = () => { if (callAudio === state) return false; releaseCallAudio(state); return true; };
  try {
    await context.resume(); if (cancelled()) return;
    state.encoder = new AudioEncoder({ output: chunk => {
      if (!activeCall || activeCall !== state.call || chunk.byteLength === 0) return;
      const bytes = new Uint8Array(chunk.byteLength); chunk.copyTo(bytes);
      // Binary /ws/media frame when the server has it; JSON over /ws otherwise.
      const seq = state.sequence++;
      if (!sendMediaFrame(MEDIA_AUDIO, bytes)) sendCallMessage({ type: 'call_audio', ...activeCall.target, call_id: activeCall.callId, seq, audio: bytesToBase64(bytes) }).catch(() => {});
    }, error: error => console.warn('Opus encode failed:', error) });
    state.encoder.configure(opus);
    const display = await desktopControls?.getDisplaySettings?.(); if (cancelled()) return;
    const micDeviceId = display?.micDeviceId;
    const noiseSuppression = ['off', 'rnnoise'].includes(display?.noiseSuppression) ? display.noiseSuppression : 'webrtc';
    if (noiseSuppression === 'rnnoise') { try { state.denoiser = await createNoiseSuppressor(); } catch (error) { console.warn('RNNoise unavailable, using WebRTC noise suppression:', error); } if (cancelled()) return; }
    state.stream = await navigator.mediaDevices.getUserMedia({ audio: { deviceId: micDeviceId ? { exact: micDeviceId } : undefined, channelCount: 1, sampleRate: 48000, echoCancellation: true, noiseSuppression: noiseSuppression === 'webrtc' || (noiseSuppression === 'rnnoise' && !state.denoiser), autoGainControl: true }, video: false });
    if (cancelled()) return;
    state.stream.getAudioTracks().forEach(track => { track.enabled = !activeCall?.muted; });
    state.source = context.createMediaStreamSource(state.stream); state.silence = context.createGain(); state.silence.gain.value = 0; state.silence.connect(context.destination);
    await connectCallCapture(state);
  } catch (error) { if (callAudio === state) callAudio = null; releaseCallAudio(state); throw error; }
}
function processCallFrame(state, frame) {
  if (callAudio !== state || state.encoder?.state !== 'configured') return;
  // With RNNoise the speaking indicator follows the cleaned signal, not the room noise.
  state.denoiser?.process(frame);
  const now = performance.now();
  if (Math.sqrt(frame.reduce((sum, value) => sum + value * value, 0) / frame.length) > .018) state.lastVoice = now;
  setCallSpeaking('self', now - state.lastVoice < 300);
  const data = new AudioData({ format: 'f32', sampleRate: 48000, numberOfFrames: 960, numberOfChannels: 1, timestamp: state.frameIndex++ * 20000, data: frame });
  state.encoder.encode(data); data.close();
}
async function connectCallCapture(state) {
  // AudioWorklet cuts 20 ms frames off the main thread; ScriptProcessor stays as the fallback
  // for WebViews without it.
  if (state.context.audioWorklet && globalThis.AudioWorkletNode) {
    try {
      await state.context.audioWorklet.addModule('assets/js/call-capture-worklet.js');
      if (callAudio !== state || !state.source) return;
      state.processor = new AudioWorkletNode(state.context, 'nekochat-capture', { numberOfInputs: 1, numberOfOutputs: 1, channelCount: 1, channelCountMode: 'explicit' });
      state.processor.port.onmessage = event => processCallFrame(state, event.data);
      state.source.connect(state.processor); state.processor.connect(state.silence);
      return;
    } catch (error) { console.warn('AudioWorklet unavailable, using ScriptProcessor:', error); }
  }
  if (callAudio !== state || !state.source) return;
  let pending = new Float32Array(0);
  state.processor = state.context.createScriptProcessor(4096, 1, 1);
  state.processor.onaudioprocess = event => {
    const input = event.inputBuffer.getChannelData(0);
    const joined = new Float32Array(pending.length + input.length); joined.set(pending); joined.set(input, pending.length);
    let offset = 0;
    for (; joined.length - offset >= 960; offset += 960) processCallFrame(state, joined.slice(offset, offset + 960));
    pending = joined.slice(offset);
  };
  state.source.connect(state.processor); state.processor.connect(state.silence);
}
function receiveCallAudio(payload) {
  const senderId = senderOf(payload);
  if (payload.room_id != null) noteRoomPresence(payload, senderId);
  if (!callAudio || !activeCall || !payload.audio || !sameCall(payload) || (senderId && senderId === Number(me?.id))) return;
  // A late participant is picked up by their first audio frame (from_id).
  if (activeCall.room && senderId) addParticipant(senderId);
  playCallAudio(senderId, Number(payload.seq || 0), base64ToBytes(payload.audio));
}
function playCallAudio(senderId, seq, bytes) {
  const peer = peerFor(senderId || 'remote'); if (!peer) return;
  try { peer.decoder.decode(new EncodedAudioChunk({ type: 'key', timestamp: seq * 20000, data: bytes })); } catch (error) { console.warn('Invalid Opus frame:', error); }
}
// Both sides can share at once: each keeps its own picture and the call window shows the one
// chosen with the button under that person, so the two streams no longer overwrite each other.
function refreshScreenView(prefer) {
  if (!activeCall) return;
  const available = [screenShare && 'self', remoteScreen && 'remote'].filter(Boolean);
  activeCall.previews ||= { self: '', remote: '' };
  if (!screenShare) activeCall.previews.self = '';
  if (!remoteScreen) activeCall.previews.remote = '';
  activeCall.screenView = available.includes(prefer) ? prefer : available.includes(activeCall.screenView) ? activeCall.screenView : available[0] || null;
  updateCallWindow();
}
function updateScreenPreview(frame, state, side) {
  if (!activeCall || Date.now() - (state.lastPreview || 0) < 160) return;
  state.lastPreview = Date.now();
  const width = Math.max(1, Math.min(frame.displayWidth || frame.codedWidth, 960));
  const height = Math.max(1, Math.round(width * (frame.displayHeight || frame.codedHeight) / (frame.displayWidth || frame.codedWidth)));
  state.canvas ||= document.createElement('canvas'); state.canvas.width = width; state.canvas.height = height;
  state.canvas.getContext('2d').drawImage(frame, 0, 0, width, height);
  activeCall.previews ||= { self: '', remote: '' };
  activeCall.previews[side] = state.canvas.toDataURL('image/jpeg', .7);
  if (activeCall.screenView === side) updateCallWindow();
}
function stopScreenShare(notify = true) {
  if (!screenShare) return;
  screenShare.reader?.cancel().catch(() => {}); screenShare.stream?.getTracks().forEach(track => track.stop()); try { screenShare.encoder?.close(); } catch {}
  if (notify && activeCall?.target) sendCallMessage({ type: 'screen_stop', ...activeCall.target, call_id: activeCall.callId }).catch(() => {});
  screenShare = null; refreshScreenView();
}
function stopRemoteScreen() { try { remoteScreen?.decoder?.close(); } catch {} remoteScreen = null; }
// Screen sharing codec (Display Properties): VP9 by default, VP8 and AV1 on request; the first
// one this Chromium can encode is used, and the receiver decodes whatever screen_start names.
const SCREEN_CODECS = { vp8: 'vp8', vp9: 'vp09.00.41.08', av1: 'av01.0.08M.08' };
async function screenEncoderConfig(width, height) {
  let choice = 'auto'; try { choice = localStorage.getItem('nk_screen_codec') || 'auto'; } catch {}
  const order = [...new Set([...(SCREEN_CODECS[choice] ? [choice] : []), 'vp9', 'vp8'])];
  for (const name of order) {
    const config = { codec: SCREEN_CODECS[name], width, height, bitrate: name === 'av1' ? 1_000_000 : 1_500_000, framerate: 12 };
    try { if ((await VideoEncoder.isConfigSupported(config)).supported) return config; } catch {}
  }
  return null;
}
async function toggleScreenShare() {
  if (!activeCall?.target || activeCall.incoming || activeCall.status !== 'connected') return;
  if (screenShare) return stopScreenShare();
  if (!globalThis.VideoEncoder || !globalThis.MediaStreamTrackProcessor || !navigator.mediaDevices?.getDisplayMedia) throw new Error(t('screenUnsupported'));
  await desktopControls?.prepareDisplayCapture?.();
  const stream = await navigator.mediaDevices.getDisplayMedia({ video: { frameRate: { ideal: 12, max: 15 } }, audio: false });
  const track = stream.getVideoTracks()[0]; const settings = track.getSettings(); const width = settings.width || 1280; const height = settings.height || 720;
  const config = await screenEncoderConfig(width, height);
  if (!config) { stream.getTracks().forEach(item => item.stop()); throw new Error(t('screenCodecUnsupported')); }
  const state = { stream, sequence: 0, lastPreview: 0 }; screenShare = state;
  state.encoder = new VideoEncoder({ output: chunk => { if (screenShare !== state || !activeCall) return; const bytes = new Uint8Array(chunk.byteLength); chunk.copyTo(bytes); const seq = state.sequence++; if (!sendMediaFrame(MEDIA_VIDEO, bytes)) sendCallMessage({ type: 'screen_frame', ...activeCall.target, call_id: activeCall.callId, seq, key: chunk.type === 'key', data: bytesToBase64(bytes) }).catch(() => {}); }, error: error => console.warn('Screen encode failed:', error) });
  state.encoder.configure(config); state.reader = new MediaStreamTrackProcessor({ track }).readable.getReader();
  refreshScreenView('self');
  try { await sendCallMessage({ type: 'screen_start', ...activeCall.target, call_id: activeCall.callId, codec: config.codec, width, height }); }
  catch (error) { if (screenShare === state) stopScreenShare(false); throw error; }
  track.onended = () => { if (screenShare === state) stopScreenShare(); };
  (async () => { while (screenShare === state) { const { value: frame, done } = await state.reader.read(); if (done || !frame) break; updateScreenPreview(frame, state, 'self'); state.encoder.encode(frame, { keyFrame: state.sequence % 72 === 0 }); frame.close(); } })().catch(error => console.warn('Screen capture failed:', error));
}
function handleScreenSignal(payload) {
  if (!activeCall || activeCall.incoming || !sameCall(payload)) return;
  const senderId = senderOf(payload); if (senderId && senderId === Number(me?.id)) return;
  if (payload.type === 'screen_start') {
    // A room has one sharer: a new screen_start switches the screen to that person.
    stopRemoteScreen(); const codec = payload.codec || 'vp8'; const state = { lastPreview: 0, senderId, codec };
    media.videoSeq = 0;
    const config = { codec, codedWidth: Number(payload.width) || 1280, codedHeight: Number(payload.height) || 720 };
    remoteScreen = state;
    (globalThis.VideoDecoder ? VideoDecoder.isConfigSupported(config).catch(() => ({ supported: false })) : Promise.resolve({ supported: false })).then(support => {
      if (remoteScreen !== state) return;
      if (!support.supported) { remoteScreen = null; showSystemDialog(t('screenCodecDecode', { codec }), 'warning', t('screenShare')); return; }
      try {
        state.decoder = new VideoDecoder({ output: frame => { if (remoteScreen === state) updateScreenPreview(frame, state, 'remote'); frame.close(); }, error: error => console.warn('Screen decode failed:', error) });
        state.decoder.configure(config);
        if (activeCall?.room && senderId) addParticipant(senderId);
        refreshScreenView('remote');
      } catch (error) { remoteScreen = null; console.warn('Screen share unavailable:', error); }
    });
    return;
  }
  if (payload.type === 'screen_stop') {
    // In a room only the current sharer's screen_stop turns the screen off.
    if (activeCall.room && remoteScreen?.senderId && senderId && remoteScreen.senderId !== senderId) return;
    stopRemoteScreen(); refreshScreenView(); return;
  }
  if (!remoteScreen?.decoder || !payload.data) return;
  decodeScreenFrame(Boolean(payload.key), Number(payload.seq || 0), base64ToBytes(payload.data));
}
function decodeScreenFrame(key, seq, bytes) {
  if (!remoteScreen?.decoder || remoteScreen.decoder.state !== 'configured') return;
  try { remoteScreen.decoder.decode(new EncodedVideoChunk({ type: key ? 'key' : 'delta', timestamp: seq * 83333, data: bytes })); } catch (error) { console.warn('Invalid screen frame:', error); }
}
function updateCallWindow() {
  if (!activeCall) return;
  const person = activeCall.person || { display_name: t('user') };
  const remoteName = displayName(person);
  const room = Boolean(activeCall.room);
  const participants = room ? [...activeCall.participants.values()] : [];
  // In a room the screen belongs to whoever shares it; show that person on the screen stage.
  const sharer = room && remoteScreen?.senderId ? (userFor(remoteScreen.senderId) || { display_name: t('user') }) : null;
  const remote = sharer || person;
  const title = !room ? (activeCall.incoming ? t('incomingCall', { name: remoteName }) : t('outgoingCall', { name: remoteName }))
    : activeCall.incoming ? t('roomInvite', { name: displayName(userFor(activeCall.invitedBy) || { display_name: t('user') }), room: remoteName }) : t('roomChannel', { room: remoteName });
  const status = room && activeCall.status === 'connected' ? t('roomParticipants', { count: participants.length + 1 }) : callStatusText(activeCall.status || 'connecting');
  desktopControls?.openCallWindow({
    title, status, avatar: room ? '#' : avatar(person), room,
    incoming: Boolean(activeCall.incoming), audioAvailable: false, muted: Boolean(activeCall.muted), direct: Boolean(activeCall.target.to_id), connected: activeCall.status === 'connected', self: { avatar: avatar(me || {}), name: me ? displayName(me) : t('you'), frame: avatarColour(me), speaking: Boolean(activeCall.selfSpeaking) }, remote: { avatar: room && !sharer ? '#' : avatar(remote), name: sharer ? displayName(sharer) : remoteName, frame: avatarColour(remote), speaking: Boolean(activeCall.remoteSpeaking) }, sharing: activeCall.screenView || null, screenPreview: activeCall.previews?.[activeCall.screenView] || '', selfSharing: Boolean(screenShare), remoteSharing: Boolean(remoteScreen), remoteMuted: Boolean(activeCall.remoteMuted), transport: callTransport,
    participants: participants.map(item => ({ id: item.id, avatar: avatar(item.user), name: displayName(item.user), frame: avatarColour(item.user), speaking: Boolean(item.speaking), muted: Boolean(item.muted) })),
  });
}
function endCall(reason, notify = true) {
  // Dismissing a room invite is local: call_hangup in a room means leaving the channel.
  if (activeCall?.room && activeCall.incoming) notify = false;
  if (activeCall?.room) reason = 'leave';
  if (activeCall && notify) {
    sendCallMessage({ type: 'call_hangup', call_id: activeCall.callId, ...activeCall.target, ...(reason ? { reason } : {}) }).catch(() => {});
  }
  clearTimeout(activeCall?.ringTimer); clearInterval(activeCall?.presenceTimer);
  stopRingtone();
  stopScreenShare(false);
  stopRemoteScreen();
  stopCallAudio();
  activeCall = null;
  desktopControls?.closeCallWindow();
}
const RING_TIMEOUT = 45000;
function startCall() {
  if (!current || activeCall) return;
  const target = callTarget();
  if (!target.to_id && !target.room_id) return;
  if (target.room_id) { joinRoomChannel(target.room_id); return; }
  activeCall = { callId: callId(), target, kind: current.kind, person: callPerson(), incoming: false, status: 'waiting' };
  updateCallWindow();
  startRingtone('ringout');
  const id = activeCall.callId;
  // Nobody answered: hang up with reason no-answer instead of ringing forever.
  activeCall.ringTimer = setTimeout(() => {
    if (activeCall?.callId !== id || activeCall.status !== 'waiting') return;
    endCall('no-answer'); showSystemDialog(t('noAnswer'), 'info', t('call'));
  }, RING_TIMEOUT);
  sendCallMessage({ type: 'call', call_id: id, ...target }).catch(error => {
    if (activeCall?.callId !== id) return;
    clearTimeout(activeCall.ringTimer); stopRingtone(); activeCall = null; desktopControls?.closeCallWindow(); showSystemDialog(error.message, 'error', t('callStart'));
  });
}

// ---- Room voice channels --------------------------------------------------------------------
// The server only relays: `call` with room_id announces joining, `call_answer` accepts an invite,
// `call_audio` goes to everyone else in the channel and `call_hangup` (reason leave) leaves it.
// Who is in a channel is derived from those messages (from_id), there is no REST list.
const roomChannels = new Map(); // room id → { callId, members: Map(user id → last seen) }
const PRESENCE_TIMEOUT = 20000;
const senderOf = payload => Number(payload.from_id ?? payload.sender_id ?? payload.user_id ?? payload.user?.id) || 0;
function sameCall(payload) {
  if (!activeCall) return false;
  return activeCall.room ? payload.room_id != null && Number(payload.room_id) === Number(activeCall.target.room_id) : payload.call_id === activeCall.callId;
}
function noteRoomPresence(payload, senderId) {
  const roomId = Number(payload.room_id);
  if (!roomId || !senderId || senderId === Number(me?.id)) return;
  const channel = roomChannels.get(roomId) || { callId: payload.call_id, members: new Map() };
  const before = channel.members.size;
  if (payload.type === 'call_hangup') channel.members.delete(senderId);
  else { channel.members.set(senderId, Date.now()); if (payload.call_id) channel.callId = payload.call_id; }
  roomChannels.set(roomId, channel);
  if (channel.members.size !== before) renderList();
}
// People who stop sending frames leave the speaker badge after PRESENCE_TIMEOUT.
setInterval(() => { if ([...roomChannels.values()].some(channel => channel.members.size)) renderList(); }, 10000);
function activeChannel(roomId) {
  const channel = roomChannels.get(Number(roomId)); if (!channel) return null;
  for (const [id, seen] of channel.members) if (Date.now() - seen > PRESENCE_TIMEOUT) channel.members.delete(id);
  return channel.members.size ? channel : null;
}
function addParticipant(userId) {
  if (!activeCall?.room || !userId || userId === Number(me?.id)) return;
  const existing = activeCall.participants.get(userId);
  if (existing) { existing.seen = Date.now(); return; }
  activeCall.participants.set(userId, { id: userId, user: userFor(userId) || { id: userId, display_name: t('user') }, seen: Date.now(), speaking: false, muted: false });
  updateCallWindow();
}
function removeParticipant(userId) {
  if (!activeCall?.room || !activeCall.participants.delete(userId)) return;
  const peer = callAudio?.peers?.get(userId);
  if (peer) { try { peer.decoder.close(); } catch {} callAudio.peers.delete(userId); }
  if (remoteScreen?.senderId === userId) { stopRemoteScreen(); refreshScreenView(); }
  updateCallWindow();
}
function roomCall(roomId, fields) {
  const room = rooms.find(item => Number(item.id) === Number(roomId));
  const participants = new Map();
  const call = { target: { room_id: Number(roomId) }, kind: 'room', room: true, person: { display_name: `# ${room?.name || t('room')}` }, participants, ...fields };
  // Someone who left without call_hangup disappears when their frames stop.
  call.presenceTimer = setInterval(() => {
    if (activeCall !== call) return;
    for (const [id, item] of participants) if (Date.now() - item.seen > PRESENCE_TIMEOUT) removeParticipant(id);
  }, 5000);
  return call;
}
function joinRoomChannel(roomId, invite) {
  const channel = activeChannel(roomId);
  const id = invite?.callId || channel?.callId || callId();
  activeCall = roomCall(roomId, { callId: id, incoming: false, status: 'connecting' });
  channel?.members.forEach((seen, userId) => addParticipant(userId));
  updateCallWindow();
  // Accepting an invite (or joining a channel that is already on) is call_answer; opening it is call.
  sendCallMessage({ type: invite || channel ? 'call_answer' : 'call', call_id: id, room_id: Number(roomId) }).catch(() => {});
  startCallAudio().then(() => { if (activeCall?.callId === id) { activeCall.status = 'connected'; updateCallWindow(); } }).catch(error => endCall() || showSystemDialog(error.message, 'error', t('microphone')));
}
function handleRoomSignal(payload, senderId) {
  noteRoomPresence(payload, senderId);
  if (senderId && senderId === Number(me?.id)) return; // the server echoes our own announce
  if (activeCall?.room && sameCall(payload)) {
    if (payload.type === 'call_hangup') removeParticipant(senderId);
    else addParticipant(senderId);
    // Everyone left before the invite was answered: nothing to join any more.
    if (activeCall?.incoming && !activeCall.participants.size) endCall(undefined, false);
    return;
  }
  // Not in this channel: an invite that rings like a call (no busy reply to a room, though).
  if (payload.type !== 'call' || activeCall || !senderId) return;
  activeCall = roomCall(payload.room_id, { callId: payload.call_id, incoming: true, status: 'invite', invitedBy: senderId });
  activeChannel(payload.room_id)?.members.forEach((seen, userId) => addParticipant(userId));
  const invite = activeCall;
  invite.ringTimer = setTimeout(() => { if (activeCall === invite && invite.incoming) endCall(undefined, false); }, RING_TIMEOUT);
  startRingtone('ringin');
  updateCallWindow();
}
function handleCallSignal(payload) {
  const senderId = senderOf(payload);
  if (payload.room_id != null) { handleRoomSignal(payload, senderId); return; }
  const isOwnEcho = activeCall?.callId === payload.call_id && !senderId || senderId === Number(me?.id);
  if (payload.type === 'call') {
    if (isOwnEcho) return;
    const target = payload.room_id != null ? { room_id: payload.room_id } : senderId ? { to_id: senderId } : null;
    if (!target) return;
    if (activeCall) { sendCallMessage({ type: 'call_hangup', call_id: payload.call_id, ...target, reason: 'busy' }).catch(() => {}); return; }
    activeCall = { callId: payload.call_id, target, kind: payload.room_id != null ? 'room' : 'dm', person: payload.room_id != null ? { display_name: `# ${rooms.find(room => Number(room.id) === Number(payload.room_id))?.name || t('room')}` } : userFor(senderId) || { display_name: t('user') }, incoming: true, status: 'ringing' };
    // If the caller's hangup is lost, stop ringing a little after they would have given up.
    const incoming = activeCall;
    incoming.ringTimer = setTimeout(() => { if (activeCall === incoming && incoming.incoming) endCall(undefined, false); }, RING_TIMEOUT + 15000);
    startRingtone('ringin');
    updateCallWindow(); return;
  }
  if (!activeCall || activeCall.callId !== payload.call_id) return;
  if (payload.type === 'call_answer') {
    clearTimeout(activeCall.ringTimer);
    stopRingtone();
    activeCall.incoming = false; activeCall.status = 'connecting'; updateCallWindow();
    startCallAudio().then(() => { if (activeCall?.callId === payload.call_id) { activeCall.status = 'connected'; updateCallWindow(); } }).catch(error => endCall('mic') || showSystemDialog(error.message, 'error', t('microphone')));
  }
  if (payload.type === 'call_hangup') {
    const calling = !activeCall.incoming && activeCall.status === 'waiting';
    clearTimeout(activeCall.ringTimer); stopRingtone(); stopCallAudio(); stopScreenShare(false); stopRemoteScreen(); activeCall = null; desktopControls?.closeCallWindow();
    // Tell the caller why the call did not start.
    const reasonText = calling && { busy: t('callBusy'), declined: t('callDeclined'), 'no-answer': t('noAnswer') }[payload.reason];
    if (reasonText) showSystemDialog(reasonText, 'info', t('call'));
  }
}
let bootRetry;
async function boot() {
  clearTimeout(bootRetry);
  const session = token;
  try {
    const user = await api('/api/me');
    if (token !== session) return;   // the session was switched while this request was in flight
    setLoggedIn(user);
    await refresh();
    if (token !== session) return;
    if (detachedChat) await openChat(detachedChat.kind, detachedChat.id);
  } catch (error) {
    disconnectSocket(); disconnectEventStream(); me = null;
    if (token !== session) return;
    // Only a rejected token ends the session. No network or a server error (5xx) keeps it
    // and tries again, instead of signing the user out whenever the server is down.
    if (error.status === 401 || error.status === 403) { token = null; localStorage.removeItem('nk_token'); showAuthScreen(); $('#auth-error').textContent = t('sessionExpired'); return; }
    showAuthScreen(); $('#auth-error').textContent = `${error.message} ${t('retrying')}`;
    bootRetry = setTimeout(() => { if (token === session && !me) boot(); }, 5000);
  }
}

let registering = false;
$('#auth-switch').onclick = () => { registering = !registering; $('.login-card').classList.toggle('registering', registering); applyDisplaySettings(displaySettings); };
$('#classic-cancel').onclick = () => { $('#auth-password').value = ''; $('#auth-error').textContent = ''; };
$('#show-login-form').onclick = showLoginForm;
$('#back-to-users').onclick = renderSavedUsers;
$('#saved-users').onclick = event => { const button = event.target.closest('[data-saved-session]'); if (button) useSavedSession(Number(button.dataset.savedSession)); };
$('#server-url').value = API; $('#classic-server-url').value = API;
$('#change-server').onclick = () => { const hidden = !$('#server-switch').hidden; $('#server-switch').hidden = hidden; $('#dns-switch').hidden = hidden; $('#server-url').focus(); };
// The XP footer and the classic logon form each have their own server URL field.
function applyServerUrl(value) {
  try {
    const url = new URL(value.trim() || DEFAULT_API);
    if (!/^https?:$/.test(url.protocol)) throw new Error();
    API = url.href.replace(/\/$/, ''); localStorage.setItem('nk_server_url', API); $('#server-url').value = API; $('#classic-server-url').value = API; $('#auth-error').textContent = '';
    return true;
  } catch { $('#auth-error').textContent = t('serverUrlInvalid'); return false; }
}
$('#server-url').onchange = () => { if (applyServerUrl($('#server-url').value)) { renderSavedUsers(); refreshServerInfo(); } };
$('#classic-server-url').onchange = () => { if (applyServerUrl($('#classic-server-url').value)) refreshServerInfo(); };
// DNS resolver (desktop only): chosen on the logon screen or in Display Properties.
const DNS_CHOICES = ['system', 'cloudflare', 'google', 'quad9', 'adguard', 'custom'];
let dnsDraft;
function renderDnsControls() {
  const supported = Boolean(desktopControls?.dnsSupported);
  const dns = dnsDraft || displaySettings.dns || 'system';
  document.querySelectorAll('.dns-control').forEach(node => node.classList.toggle('dns-unsupported', !supported));
  document.querySelectorAll('.dns-select').forEach(select => { select.innerHTML = DNS_CHOICES.map(id => `<option value="${id}">${esc(t(`dns_${id}`))}</option>`).join(''); select.value = dns; });
  document.querySelectorAll('.dns-custom').forEach(input => { if (document.activeElement !== input) input.value = displaySettings.dnsCustom || ''; input.hidden = dns !== 'custom'; });
}
async function saveDns(dns, dnsCustom) {
  try { dnsDraft = null; applyDisplaySettings(await desktopControls.applyDisplaySettings({ dns, dnsCustom })); $('#auth-error').textContent = ''; }
  catch (error) { $('#auth-error').textContent = String(error.message).replace(/^Error invoking remote method '[^']+': (Error: )?/, ''); renderDnsControls(); }
}
document.addEventListener('change', event => {
  const select = event.target.closest('.dns-select');
  if (select) {
    // A custom resolver needs its address first: show the field and save once it is filled.
    if (select.value === 'custom' && !displaySettings.dnsCustom) { dnsDraft = 'custom'; renderDnsControls(); select.parentElement.querySelector('.dns-custom')?.focus(); return; }
    saveDns(select.value, displaySettings.dnsCustom || '');
    return;
  }
  const input = event.target.closest('.dns-custom');
  if (input) saveDns('custom', input.value.trim());
});
renderDnsControls();
$('#auth-form').addEventListener('submit', async event => { event.preventDefault(); if (displaySettings.loginUi === 'classic' && !applyServerUrl($('#classic-server-url').value)) return; const username = $('#auth-username').value.trim(); const password = $('#auth-password').value; $('#auth-error').textContent = ''; showWelcome(); try { const body = registering ? { username, password, display_name: $('#auth-display').value.trim() || username } : { username, password }; const result = await api(registering ? '/auth/register' : '/auth/login', { method: 'POST', body: JSON.stringify(body) }); token = result.access_token; localStorage.setItem('nk_token', token); rememberSession(result.user); setLoggedIn(result.user, true); await refresh(); } catch (error) { $('#welcome-screen').hidden = true; showSystemDialog(error.message, 'critical', t('loginError')); } });
$('#chat-list').addEventListener('click', event => {
  const archiveRow = event.target.closest('[data-archive]');
  if (archiveRow) { showArchive = archiveRow.dataset.archive === 'open'; renderList(); return; }
  const button = event.target.closest('[data-kind]');
  if (!button) return;
  if (button.dataset.kind === 'dm' && event.target.closest('.avatar')) return showUserProfile(users.find(user => user.id === Number(button.dataset.id)));
  openChat(button.dataset.kind, Number(button.dataset.id));
});
function openProfileFromTrigger(event) {
  const trigger = event.target.closest('[data-profile-id]');
  const user = trigger && userFor(Number(trigger.dataset.profileId));
  if (user) showUserProfile(user);
}
$('#conversation-header').addEventListener('click', openProfileFromTrigger);
$('#conversation-header').addEventListener('click', event => { if (event.target.closest('#mute-chat') && current) { toggleMuted(chatKey(current.kind, current.data.id)); return; } if (event.target.closest('#start-call')) startCall(); if (event.target.closest('#room-members') && current?.kind === 'room') showRoomMembers(current.data); });
$('#conversation-header').addEventListener('pointerdown', event => {
  if (!current || event.button !== 0 || event.target.closest('button, .profile-trigger')) return;
  const start = { x: event.screenX, y: event.screenY };
  const header = event.currentTarget;
  header.setPointerCapture(event.pointerId);
  header.classList.add('detaching');
  const finish = move => {
    header.classList.remove('detaching');
    if (Math.hypot(move.screenX - start.x, move.screenY - start.y) < 24) return;
    const chat = { kind: current.kind, id: current.data.id };
    if (detachedChat) desktopControls?.returnChat?.({ ...chat, point: { x: move.screenX, y: move.screenY } });
    else {
      const detach = desktopControls?.detachChat;
      if (!detach) return;
      detach(chat).then(opened => {
        if (!opened || !current || current.kind !== chat.kind || Number(current.data.id) !== Number(chat.id)) return;
        current = null; historyKey = ''; $('#empty-state').hidden = false; $('#messages').innerHTML = ''; $('#conversation-header').innerHTML = '';
        $('#message-input').disabled = true; document.querySelectorAll('#composer button').forEach(button => { button.disabled = true; });
      });
    }
  };
  header.addEventListener('pointerup', finish, { once: true });
  header.addEventListener('pointercancel', () => header.classList.remove('detaching'), { once: true });
});
desktopControls?.onChatRestore?.(chat => openChat(chat.kind, Number(chat.id), { force: true }));
$('#messages').addEventListener('click', openProfileFromTrigger);
document.querySelectorAll('.tab').forEach(button => button.onclick = () => { activeTab = button.dataset.tab; current = null; historyKey = ''; $('#empty-state').hidden = false; $('#messages').innerHTML = ''; $('#conversation-header').innerHTML = ''; $('#message-input').disabled = true; document.querySelectorAll('#composer button').forEach(button => { button.disabled = true; }); $('#message-input').placeholder = t('messagePlaceholder'); $('#send-message').title = ''; document.querySelectorAll('.tab').forEach(tab => tab.classList.toggle('active', tab === button)); renderList(); });
$('#system-ok').onclick = () => $('#system-dialog').close(); $('#system-close').onclick = () => $('#system-dialog').close();
$('#search').oninput = renderList;
$('#refresh-chats').onclick = async () => { const button = $('#refresh-chats'); button.disabled = true; try { await refresh(); if (current?.kind === 'room') current.data = rooms.find(room => room.id === current.data.id) || current.data; } catch (error) { showSystemDialog(error.message, 'error', t('loadMessages')); } finally { button.disabled = false; } };
// /ask <question> sends a question to the server's AI (@neko); it answers in 15-40 s as a normal message.
let askWaitingTimer = 0;
const askHint = (() => { const node = document.createElement('div'); node.id = 'ask-hint'; node.className = 'ask-hint'; node.hidden = true; $('#composer').before(node); return node; })();
function updateAskHint(waiting = false) {
  const value = $('#message-input').value;
  const asking = /^\/ask(\s|$)/i.test(value) || (current?.kind === 'dm' && isAi(current.data) && value.trim());
  askHint.textContent = waiting ? t('askWaiting') : asking ? t('askHint') : '';
  askHint.hidden = !askHint.textContent;
}
function stopAskWaiting() { clearTimeout(askWaitingTimer); askWaitingTimer = 0; updateAskHint(); }
$('#message-input').addEventListener('input', () => { if (!askWaitingTimer) updateAskHint(); });
$('#composer').addEventListener('submit', async event => {
  event.preventDefault();
  const content = $('#message-input').value.trim();
  if (!content || !current) return;
  const submit = $('#send-message'); submit.disabled = true;
  try { sendChatMessage(content); $('#message-input').value = ''; if (/^\/ask\s+\S/i.test(content) || (current.kind === 'dm' && isAi(current.data))) { clearTimeout(askWaitingTimer); askWaitingTimer = setTimeout(stopAskWaiting, 60000); updateAskHint(true); } else updateAskHint(); }
  catch (error) { showSystemDialog(error.message, 'error', t('sendMessage')); }
  finally { submit.disabled = false; }
});
// A connection can look open for up to ~30 s after it silently died (until two pongs are
// missed), so a sent message is only trusted once the server echoes it back.
const DELIVERY_TIMEOUT = 8000;
function sendChatMessage(content) {
  const chat = current;
  sendSocketMessage(chat.kind === 'room'
    ? { type: 'room_message', room_id: chat.data.id, content }
    : { type: 'direct_message', to_id: chat.data.id, content });
  appendMessage({ id: `local-${Date.now()}`, content, created_at: new Date().toISOString(), user: me }, true, `local:${Date.now()}:${content}`, true);
  const node = $('#messages article:last-child'); const connection = socket;
  setTimeout(() => confirmDelivery(node, chat, connection), DELIVERY_TIMEOUT);
}
function markDelivered(node, key) { node.dataset.key = key; delete node.dataset.pending; delete node.dataset.failed; node.classList.remove('failed'); node.removeAttribute('title'); node.querySelector('.delivery-error')?.remove(); }
async function confirmDelivery(node, chat, connection) {
  if (node.dataset.pending !== 'true' || !node.isConnected) return;
  // No echo: the message may still have reached the server, so ask the history first.
  let delivered;
  try {
    const shown = new Set([...document.querySelectorAll('#messages article')].map(item => item.dataset.key));
    delivered = (await fetchHistory(chat)).slice(-50).find(message => Number(message.user?.id || message.sender?.id || message.user_id || message.sender_id) === Number(me?.id) && String(message.content) === node.dataset.content && !shown.has(messageKey(message)));
  } catch {}
  if (node.dataset.pending !== 'true' || !node.isConnected) return;
  if (delivered) { markDelivered(node, messageKey(delivered)); return; }
  delete node.dataset.pending; node.dataset.failed = 'true'; node.classList.add('failed'); node.title = t('notDelivered');
  node.querySelector('.message-body')?.insertAdjacentHTML('beforeend', `<small class="delivery-error">${esc(t('notDelivered'))}</small>`);
  if (socket && socket === connection) socket.close();
}
$('#messages').addEventListener('click', event => {
  const node = event.target.closest('article[data-failed="true"]');
  if (!node || event.target.closest('.profile-trigger') || !current) return;
  const content = node.dataset.content;
  try { sendChatMessage(content); node.remove(); } catch (error) { showSystemDialog(error.message, 'error', t('sendMessage')); }
});
$('#emoji-button').onclick = () => desktopControls?.openEmojiBrowser?.();
desktopControls?.onEmojiSelected?.(emoji => {
  if (typeof emoji !== 'string') return;
  const input = $('#message-input');
  const start = input.selectionStart ?? input.value.length;
  const end = input.selectionEnd ?? start;
  input.setRangeText(emoji, start, end, 'end');
  input.focus();
});
$('#add-chat').onclick = () => {
  if (activeTab !== 'rooms') return;
  desktopControls?.openRoomCreate?.();
};
desktopControls?.onRoomCreated?.(async room => { try { await refresh(); await openChat('room', Number(room.id)); } catch (error) { showSystemDialog(error.message, 'error', t('roomCreate')); } });
desktopControls?.onSystemAction?.(async action => {
  if (action?.type !== 'join-room' || !Number.isFinite(Number(action.roomId))) return;
  const roomId = Number(action.roomId);
  try {
    await api(`/rooms/${roomId}/join`, { method: 'POST' });
    await refresh();
    await openChat('room', roomId, { force: true });
  } catch (error) { showSystemDialog(error.message, 'error', t('roomJoin')); }
});
$('#profile-button').onclick = () => $('#profile-dialog').showModal(); document.querySelectorAll('[data-close]').forEach(button => button.onclick = () => document.querySelector(`#${button.dataset.close}`).close());
function leaveAccount(forgetSession) {
  // Remember the unread messages of the account you leave: the Welcome screen shows them.
  try { const total = [...unread.values()].reduce((sum, count) => sum + Number(count || 0), 0); const key = me?.id !== undefined ? `${API}|${me.id}` : ''; if (key) writeSavedSessions(savedSessions().map(item => item?.key === key ? { ...item, unreadTotal: total, lastUsed: Date.now() } : item)); } catch {}
  hadConnection = false; closeCompanionEvents(); try { localStorage.removeItem('nk_reloaded_active'); } catch {} clearInterval(companion.timer); companion.status = 'online'; companion.statuses = {}; companion.clients = {}; companion.legacyStatuses = false; autoAway = false; document.querySelector('.online-dot')?.classList.remove('away', 'dnd', 'invisible'); if ($('#status-button')) { $('#status-button').hidden = true; $('#profile-status').hidden = false; } if (forgetSession && companion.token) { companionFetch('POST', '/logout'); try { localStorage.removeItem(companionTokenKey()); } catch {} } companion.token = ''; if (activeCall) endCall(); stopRingtone(); playSound('logoff'); desktopControls?.closeDetachedChats?.(); disconnectSocket(); disconnectEventStream(); if (forgetSession) writeSavedSessions(savedSessions().filter(item => item?.key !== `${API}|${me?.id}`)); token = null; me = null; localStorage.removeItem('nk_token'); $('#profile-dialog').close(); showAuthScreen(); }
function expireSession() {
  if (!token || !me) return;
  const username = me.username || '';
  leaveAccount(true); showLoginForm(); $('#auth-username').value = username;
  showSystemDialog(t('sessionExpired'), 'warning', t('sessionEnded'));
}
// Closing or reloading the page must not leave the microphone or screen capture running.
window.addEventListener('pagehide', () => { if (activeCall) endCall(); });
$('#change-user').onclick = () => leaveAccount(false);
$('#logout').onclick = () => leaveAccount(true);
async function acceptCall() {
  if (!activeCall?.incoming) return;
  if (activeCall.room) {
    // Joining from an invite: keep the channel's call_id so everyone matches.
    const invite = activeCall; clearTimeout(invite.ringTimer); clearInterval(invite.presenceTimer); stopRingtone(); activeCall = null;
    joinRoomChannel(invite.target.room_id, { callId: invite.callId });
    return;
  }
  try {
    clearTimeout(activeCall.ringTimer);
    stopRingtone();
    const id = activeCall.callId;
    await sendCallMessage({ type: 'call_answer', call_id: id, ...activeCall.target });
    if (activeCall?.callId !== id) return;
    activeCall.incoming = false; activeCall.status = 'connecting'; updateCallWindow();
    startCallAudio().then(() => { if (activeCall?.callId === id) { activeCall.status = 'connected'; updateCallWindow(); } }).catch(error => endCall('mic') || showSystemDialog(error.message, 'error', t('microphone')));
  }
  catch (error) { showSystemDialog(error.message, 'error', t('callAccept')); }
}
desktopControls?.onCallAction?.(({ action, transport, side, id } = {}) => {
  if (action === 'accept') acceptCall();
  else if (action === 'transport') setCallTransport(transport);
  else if (action === 'decline') endCall('declined');
  else if (action === 'mute') {
    if (!activeCall) return;
    activeCall.muted = !activeCall.muted;
    callAudio?.stream?.getAudioTracks().forEach(track => { track.enabled = !activeCall.muted; });
    updateCallWindow();
  }
  else if (action === 'mute-remote') {
    if (!activeCall) return;
    const participant = activeCall.room ? activeCall.participants.get(Number(id)) : null;
    if (participant) participant.muted = !participant.muted; else activeCall.remoteMuted = !activeCall.remoteMuted;
    updateCallWindow();
  }
  else if (action === 'screen-view') refreshScreenView(side === 'self' ? 'self' : 'remote');
  else if (action === 'share') toggleScreenShare().catch(error => showSystemDialog(error.name === 'NotSupportedError' ? t('screenAccess') : error.message, 'warning', t('screenShare')));
  else if (action === 'hangup' || action === 'dismiss') endCall(activeCall?.incoming ? 'declined' : undefined);
});
document.addEventListener('click', event => { if (event.target.closest('button, .avatar, .profile-trigger')) playSound('navigation'); });
async function uploadProfileImage(path, file) {
  if (!file) return;
  const form = new FormData(); form.append('file', file);
  const response = await fetch(API + path, { method: 'POST', headers: { Authorization: `Bearer ${token}` }, body: form });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(data.detail || t('imageUpload'));
  me = { ...me, ...data }; setLoggedIn(me); renderList();
}
function openProfileTask(task) {
  const titles = { details: t('taskDetails'), avatar: t('taskAvatar'), banner: t('taskBanner'), colour: t('taskColour') };
  $('#account-tasks').hidden = false; $('#profile-form').hidden = true; $('#profile-back').hidden = true;
  if (!task) return;
  if (task === 'avatar') return $('#edit-avatar-file').click();
  if (task === 'banner') return $('#edit-banner-file').click();
  $('#account-tasks').hidden = true; $('#profile-form').hidden = false; $('#profile-back').hidden = false;
  $('#profile-task-title').textContent = titles[task];
  $('#edit-status').parentElement.hidden = task === 'colour'; $('#edit-bio').parentElement.hidden = task === 'colour'; $('#edit-colour').parentElement.hidden = task !== 'colour';
  $('.editor-upload').hidden = task !== 'details';
}
$('#edit-profile').onclick = () => desktopControls?.openProfileSettings();
// Desktop only: the admin panel of the current server (sign-in with the hash from its console).
$('#status-button').onclick = event => { event.stopPropagation(); $('#status-menu').hidden = !$('#status-menu').hidden; };
$('#status-menu').onclick = event => { const item = event.target.closest('[data-status]'); if (item) chooseStatus(item.dataset.status); };
document.addEventListener('click', event => { if (!event.target.closest('.status-picker')) $('#status-menu').hidden = true; });
// The server admin panel button is off unless turned on in Display Properties → Settings.
// The Admin Panel, the Theme Editor and Minesweeper are add-ons from the Catalog: their buttons
// show only while they are installed.
const hasAddon = id => Boolean(desktopControls?.openAddon && window.nkAddonInstalled?.(id));
function refreshAdminButton() { let shown = false; try { shown = localStorage.getItem('nk_show_admin_button') === '1'; } catch {} $('#admin-panel-button').hidden = !desktopControls?.openAdminPanel || !shown || !hasAddon('admin'); }
function refreshAddonButtons() { refreshAdminButton(); $('#theme-editor-profile').hidden = !desktopControls?.openThemeEditor || !hasAddon('theme-editor'); $('#games-profile').hidden = !desktopControls?.openGame || !hasAddon('minesweeper'); }
window.addEventListener('nk-addons-ready', refreshAddonButtons);
window.nkAddons?.().catch(() => {});
window.addEventListener('storage', event => { if (event.key === 'nk_show_admin_button') refreshAdminButton(); });
$('#admin-panel-button').onclick = () => { $('#profile-dialog').close(); desktopControls.openAdminPanel(API); };
// The theme editor needs the desktop app (it writes theme folders).
$('#theme-editor-profile').onclick = () => { $('#profile-dialog').close(); desktopControls.openThemeEditor(); };
// Minesweeper on its own (a challenge is sent from a chat's right-click menu).
$('#games-profile').onclick = () => { $('#profile-dialog').close(); desktopControls.openGame({ game: 'minesweeper' }); };
$('#personalize').onclick = () => { $('#profile-dialog').close(); (desktopControls?.openControlPanel || desktopControls?.openThemeSettings)?.(); };
document.querySelectorAll('[data-profile-task]').forEach(button => button.onclick = () => openProfileTask(button.dataset.profileTask));
$('#profile-back').onclick = () => openProfileTask(); $('#profile-cancel').onclick = () => $('#profile-editor').close();
desktopControls?.onProfileChanged(user => { if (!user?.id || user.id !== me?.id) return; setLoggedIn(user); renderList(); });
$('#edit-avatar').onclick = () => $('#edit-avatar-file').click(); $('#edit-banner').onclick = () => $('#edit-banner-file').click();
$('#edit-avatar-file').onchange = async event => { try { await uploadProfileImage('/users/me/avatar', event.target.files[0]); } catch (error) { alert(error.message); } event.target.value = ''; };
$('#edit-banner-file').onchange = async event => { try { await uploadProfileImage('/users/me/banner', event.target.files[0]); } catch (error) { alert(error.message); } event.target.value = ''; };
$('#profile-form').onsubmit = async event => { event.preventDefault(); try { me = await api('/users/me/profile', { method: 'PUT', body: JSON.stringify({ status: $('#edit-status').value.trim(), bio: $('#edit-bio').value.trim(), profile_color: $('#edit-colour').value }) }); setLoggedIn(me); renderList(); $('#profile-editor').close(); } catch (error) { alert(error.message); } };
async function renderThemeList(selected) {
  if (!desktopControls) throw new Error(t('themeElectronOnly'));
  const themes = await desktopControls.listThemes();
  $('#theme-list').innerHTML = themes.map(theme => `<option value="${esc(theme.id)}">${esc(theme.name)}</option>`).join('');
  if (selected) $('#theme-list').value = selected;
}
function refreshWindowTheme(revision) { parent.postMessage({ type: 'xp-window-theme', revision }, '*'); }
const themeSettingsButton = $('#theme-settings'); if (themeSettingsButton) themeSettingsButton.onclick = () => desktopControls?.openThemeSettings();
$('#theme-apply').onclick = async () => { try { $('#theme-error').textContent = ''; const result = await desktopControls.applyTheme($('#theme-list').value); refreshWindowTheme(result.revision); $('#theme-dialog').close(); } catch (error) { $('#theme-error').textContent = ''; showSystemDialog(error.message, 'error', t('themeApply')); } };
$('#theme-import').onclick = async () => { try { $('#theme-error').textContent = t('importingTheme'); const result = await desktopControls.importTheme(); if (!result) { $('#theme-error').textContent = ''; return; } await renderThemeList(); refreshWindowTheme(result.revision); $('#theme-error').textContent = t('themeInstalled'); } catch (error) { $('#theme-error').textContent = ''; showSystemDialog(error.message, 'error', t('themeImport')); } };
fitXpLogonBackground();
window.addEventListener('resize', fitXpLogonBackground);
// Chat background from Display Properties; the storage event updates open windows at once.
function applyWallpaper() {
  let choice = 'none', image = ''; try { choice = localStorage.getItem('nk_chat_wallpaper') || 'none'; image = localStorage.getItem('nk_chat_wallpaper_image') || ''; } catch {}
  let packUrl = ''; try { packUrl = localStorage.getItem('nk_chat_wallpaper_pack') || ''; } catch {}
  const url = choice.startsWith('pack:') ? packUrl : { bliss: 'assets/images/Bliss.jpg', logon: 'assets/images/xp_1920x1200.jpg', custom: image }[choice] || '';
  let visibility = 35; try { visibility = Number(localStorage.getItem('nk_chat_wallpaper_opacity') ?? 35); } catch {}
  const veil = 100 - Math.min(100, Math.max(5, Number.isFinite(visibility) ? visibility : 35));
  // A veil of the window colour over the picture keeps the messages readable.
  // Position and colour, like XP's Desktop tab: stretch (cover), center or tile, on the colour.
  let position = 'stretch', colour = ''; try { position = localStorage.getItem('nk_chat_wallpaper_position') || 'stretch'; colour = localStorage.getItem('nk_chat_wallpaper_color') || ''; } catch {}
  const list = $('#messages'); list.classList.toggle('has-wallpaper', Boolean(url || colour));
  list.style.backgroundImage = url ? `linear-gradient(color-mix(in srgb, var(--xp-theme-window, #ece9d8) ${veil}%, transparent), color-mix(in srgb, var(--xp-theme-window, #ece9d8) ${veil}%, transparent)), url("${url}")` : '';
  list.style.backgroundSize = url ? `100% 100%, ${position === 'stretch' ? 'cover' : 'auto'}` : '';
  list.style.backgroundRepeat = url ? `no-repeat, ${position === 'tile' ? 'repeat' : 'no-repeat'}` : '';
  list.style.backgroundPosition = url ? `0 0, ${position === 'tile' ? '0 0' : 'center'}` : '';
  list.style.backgroundColor = /^#[0-9a-f]{6}$/i.test(colour) ? `color-mix(in srgb, var(--xp-theme-window, #ece9d8) ${veil}%, ${colour})` : '';
}
applyWallpaper();
window.addEventListener('storage', event => { if (event.key?.startsWith('nk_chat_wallpaper')) applyWallpaper(); });
window.addEventListener('message', event => {
  if (event.data?.type === 'xp-display-settings') applyDisplaySettings(event.data.settings || {});
  if (event.data?.type === 'xp-theme-refresh') { const link = document.querySelector('#nekochat-style'); if (link) link.href = `assets/css/nekochat.css?theme=${event.data.revision}`; const theme = document.querySelector('#nekochat-theme'); if (theme && event.data.cssUrl) theme.href = event.data.cssUrl; refreshStartPanelIcons(); }
});
desktopControls?.getActiveTheme().then(theme => {
  const link = document.querySelector('#nekochat-theme');
  if (link && theme?.cssUrl) link.href = theme.cssUrl;
});
desktopControls?.getDisplaySettings().then(applyDisplaySettings);
// Themes from .msstyles bring the Start menu footer icons (Turn off, Log off): Sign out and
// Change user use them; Classic keeps the app's own icons. The stylesheet has no reliable load
// event for file:// links, so look again shortly after a change.
function refreshStartPanelIcons() {
  [0, 150, 500, 1500].forEach(delay => setTimeout(() => document.documentElement.classList.toggle('xp-startpanel', getComputedStyle(document.documentElement).getPropertyValue('--xp-turnoff-icon').trim() !== ''), delay));
}
refreshStartPanelIcons();

// Chosen packs are stored with their file URLs; the web version's blob URLs live only as long as
// the page, so resolve them again at start.
(async () => {
  if (!desktopControls?.listPacks) return;
  const chosen = key => { try { const value = localStorage.getItem(key) || ''; return value.startsWith('pack:') ? value.slice(5) : null; } catch { return null; } };
  const ids = { sound: chosen('nk_sound_scheme'), cursor: chosen('nk_cursor_scheme'), icon: chosen('nk_icon_scheme'), wallpaper: chosen('nk_chat_wallpaper'), assistant: chosen('nk_assistant') };
  if (!ids.sound && !ids.cursor && !ids.icon && !ids.wallpaper && !ids.assistant) return;
  let packs = []; try { packs = await desktopControls.listPacks(); } catch { return; }
  const find = id => packs.find(pack => pack.id === id);
  try {
    if (ids.sound) localStorage.setItem('nk_sound_pack', JSON.stringify(find(ids.sound)?.sounds || {}));
    if (ids.cursor) localStorage.setItem('nk_cursor_pack', JSON.stringify(find(ids.cursor)?.cursors || {}));
    if (ids.icon) localStorage.setItem('nk_icon_pack', JSON.stringify(find(ids.icon)?.icons || {}));
    // pack:<id>/<name>; the choice is synced, so on another device the pack may be missing.
    if (ids.assistant) { localStorage.setItem('nk_assistant_pack', JSON.stringify(find(ids.assistant)?.assistant || null)); window.nkAssistant?.change(); }
    if (ids.wallpaper) { const [id, ...name] = ids.wallpaper.split('/'); localStorage.setItem('nk_chat_wallpaper_pack', find(id)?.wallpapers?.[name.join('/')] || ''); }
  } catch {}
  window.nkPacks?.applyCursors(); window.nkPacks?.applyIcons(); applyWallpaper();
})();

// ---- Updates -------------------------------------------------------------------------------
// Apps look for a newer GitHub release; the web version compares its version.js with the one
// on the site. Installing is up to the platform (desktopControls.installUpdate): the Windows
// installer and the AppImage update themselves, Android downloads the APK and opens the system
// installer, iPhone opens AltStore, the portable exe and the .deb open the download.
const UPDATE_API = 'https://api.github.com/repos/xKaMikax/nekochat_reloaded/releases?per_page=20';
const UPDATE_EVERY = 6 * 60 * 60 * 1000;
let updateOffered = ''; let updateMode = null;
function versionParts(text) {
  const match = String(text || '').match(/(\d+(?:\.\d+)*)(?:[-.]?beta[-.]?(\d+))?/i); if (!match) return null;
  return { numbers: match[1].split('.').map(Number), beta: match[2] === undefined ? null : Number(match[2]) };
}
function compareVersions(a, b) {
  for (let i = 0; i < Math.max(a.numbers.length, b.numbers.length); i += 1) { const diff = (a.numbers[i] || 0) - (b.numbers[i] || 0); if (diff) return diff; }
  if (a.beta === b.beta) return 0; if (a.beta === null) return 1; if (b.beta === null) return -1; return a.beta - b.beta;
}
const storedFlag = (key, fallback) => { try { const value = localStorage.getItem(key); return value === null ? fallback : value === '1'; } catch { return fallback; } };
// Automatic Updates (Control Panel): auto (download, install on quit), download (download, ask to
// restart), notify (ask first) or off. Downloading by itself works where the app installs itself.
function updatePolicy() {
  let mode = ''; try { mode = localStorage.getItem('nk_update_mode') || ''; } catch {}
  if (['auto', 'download', 'notify', 'off'].includes(mode)) return mode;
  return storedFlag('nk_update_auto', true) ? 'notify' : 'off';
}
async function checkForUpdates(manual = false) {
  const policy = updatePolicy();
  if (!manual && policy === 'off') return;
  try {
    updateMode ||= (await desktopControls?.getUpdateInfo?.())?.mode || 'download';
    const current = versionParts(window.NEKOCHAT_RELOADED_VERSION);
    let found = null;
    if (updateMode === 'reload') {
      // Web: the site itself is the update; its version.js tells which version it serves.
      const text = await (await fetch(`assets/js/version.js?t=${Date.now()}`, { cache: 'no-store' })).text();
      const version = text.match(/NEKOCHAT_RELOADED_VERSION\s*=\s*'([^']+)'/)?.[1];
      if (version && current && compareVersions(versionParts(version), current) > 0) found = { version, tag: version, assets: [] };
    } else {
      const releases = await (await fetch(UPDATE_API, { headers: { Accept: 'application/vnd.github+json' } })).json();
      const beta = storedFlag('nk_update_beta', false);
      for (const release of Array.isArray(releases) ? releases : []) {
        if (release.draft || (release.prerelease && !beta)) continue;
        const parts = versionParts(release.tag_name); if (!parts || !current || compareVersions(parts, current) <= 0) continue;
        if (!found || compareVersions(parts, versionParts(found.version)) > 0) found = { version: release.tag_name.replace(/^build_v/i, ''), tag: release.tag_name, page: release.html_url, prerelease: release.prerelease, assets: (release.assets || []).map(asset => ({ name: asset.name, url: asset.browser_download_url, size: asset.size })) };
      }
    }
    if (!found) { if (manual) showSystemDialog(t('updateNone', { version: window.NEKOCHAT_RELOADED_VERSION }), 'info', t('updateTitle')); return; }
    if (!manual && updateOffered === found.version) return;
    updateOffered = found.version;
    if (!manual && (policy === 'auto' || policy === 'download') && updateMode === 'install' && desktopControls?.onUpdateStatus) { installUpdate(found, { quiet: true, installOnQuit: policy === 'auto' }); return; }
    const label = { install: 'updateInstall', download: 'updateDownload', altstore: 'updateAltStore', reload: 'updateReload' }[updateMode] || 'updateDownload';
    showSystemDialog(t('updateFound', { version: found.version, current: window.NEKOCHAT_RELOADED_VERSION }), 'info', t('updateTitle'), { action: { type: 'update-install', release: found }, actionLabel: t(label) });
  } catch (error) { if (manual) showSystemDialog(t('updateFailed', { error: error.message }), 'error', t('updateTitle')); }
}
async function installUpdate(release, options = {}) {
  try {
    if (updateMode === 'reload') { await navigator.serviceWorker?.getRegistration().then(registration => registration?.update()).catch(() => {}); location.reload(); return; }
    // Android answers only after the download; say that it is running.
    if (updateMode === 'install' && !desktopControls?.onUpdateStatus) showSystemDialog(t('updateDownloadingPhone', { version: release.version }), 'info', t('updateTitle'));
    const result = await desktopControls?.installUpdate?.(release, options);
    if (result?.mode === 'install' && !options.quiet) showSystemDialog(t('updateDownloading', { version: release.version }), 'info', t('updateTitle'));
    else if (result?.state === 'permission') showSystemDialog(t('updatePermission'), 'warning', t('updateTitle'));
    else if (!result) window.open(release.page || 'https://github.com/xKaMikax/nekochat_reloaded/releases', '_blank');
  } catch (error) { showSystemDialog(t('updateFailed', { error: error.message }), 'error', t('updateTitle')); }
}
desktopControls?.onSystemAction?.(action => {
  if (action?.type === 'update-install' && action.release) installUpdate(action.release);
  if (action?.type === 'update-restart') desktopControls.restartToUpdate?.();
});
desktopControls?.onUpdateStatus?.(status => {
  if (status?.state === 'downloaded') showSystemDialog(t('updateReady', { version: status.version }), 'question', t('updateTitle'), { action: { type: 'update-restart' }, actionLabel: t('updateRestart') });
  if (status?.state === 'error') showSystemDialog(t('updateFailed', { error: status.message }), 'error', t('updateTitle'));
});
// "Check now" in Display Properties → Settings.
window.addEventListener('storage', event => { if (event.key === 'nk_update_check' && event.newValue) checkForUpdates(true); });
// Binary media socket turned on or off in Display Properties → Settings.
window.addEventListener('storage', event => { if (event.key !== 'nk_media_socket') return; if (mediaEnabled()) { if (socket) openMediaSocket(); } else closeMediaSocket(); });
setTimeout(() => checkForUpdates(false), 15000);
setInterval(() => checkForUpdates(false), UPDATE_EVERY);

if (token) boot(); else showAuthScreen();
