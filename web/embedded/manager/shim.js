// Stand-in for Manager's native side, for the copy of the app that runs in a
// plain browser page (web/public/embedded/manager/, built by sync.mjs).
//
// The real front end talks to Rust through `window.__TAURI_INTERNALS__`
// (`@tauri-apps/api`). This file defines that object before the bundle loads
// and answers every command from a store kept in memory:
//   - nothing is saved (the page's localStorage and sessionStorage are
//     replaced by in-memory ones, so each visit is a fresh install);
//   - nothing leaves the page (requests to another origin are refused);
//   - nothing on the visitor's machine is touched: autostart, tray, windows,
//     notifications, updater, external links, OAuth, the app blocker and the
//     timer widget answer harmlessly and do nothing.
//
// URL parameters: `?lang=en` (French otherwise), `?tour=0` (skip the
// app's first-launch tour) and `?theme=dark|light` (the app's own light/dark
// setting; it follows the system otherwise).
(function () {
  'use strict';

  // Dark Reader stays out of this page: it would repaint an interface that
  // already has its own themes. Its own source removes its work from a page
  // that carries this tag (darkreader/src/inject/dynamic-theme/index.ts).
  if (!document.querySelector('meta[name="darkreader-lock"]')) {
    var lock = document.createElement('meta');
    lock.name = 'darkreader-lock';
    document.head.appendChild(lock);
  }
  if (window.__TAURI_INTERNALS__) return;

  var script = document.currentScript;
  var APP_VERSION = (script && script.dataset.appVersion) || '0.0.0';
  var params = new URLSearchParams(window.location.search);
  var LANG = params.get('lang') === 'en' ? 'en' : 'fr';
  var MODE = params.get('theme') === 'dark' || params.get('theme') === 'light' ? params.get('theme') : null;
  // `?look=<id>`: one of the app's own themes (THEME_IDS in src/js/features/appearance.js), as if
  // the visitor had picked it in Settings. `theme` above is only its light or dark mode.
  var LOOK = /^[a-z]+$/.test(params.get('look') || '') ? params.get('look') : null;

  // ── Browser guards ──

  function memoryStorage() {
    var items = new Map();
    return {
      get length() { return items.size; },
      key: function (index) { return Array.from(items.keys())[index] ?? null; },
      getItem: function (key) { return items.has(String(key)) ? items.get(String(key)) : null; },
      setItem: function (key, value) { items.set(String(key), String(value)); },
      removeItem: function (key) { items.delete(String(key)); },
      clear: function () { items.clear(); },
    };
  }
  ['localStorage', 'sessionStorage'].forEach(function (name) {
    try {
      Object.defineProperty(window, name, { configurable: true, value: memoryStorage() });
    } catch (error) {
      console.warn('[manager shim] ' + name + ' could not be replaced', error);
    }
  });
  // The app's account library takes a browser lock around its session ("sb-…-auth-token"). There
  // is no account here (the app runs in its offline-only mode), and in Firefox the lock fails at
  // once inside a frame, as an error nobody catches. A lock that is always free, in memory.
  try {
    Object.defineProperty(navigator, 'locks', {
      configurable: true,
      value: {
        request: function (name, optionsOrCallback, maybeCallback) {
          var callback = typeof optionsOrCallback === 'function' ? optionsOrCallback : maybeCallback;
          return Promise.resolve().then(function () { return callback({ name: String(name), mode: 'exclusive' }); });
        },
        query: function () { return Promise.resolve({ held: [], pending: [] }); },
      },
    });
  } catch (error) {
    console.warn('[manager shim] navigator.locks could not be replaced', error);
  }

  // The app's own "tour already seen" flag (features/tutorial.js).
  if (params.get('tour') === '0') {
    try { window.localStorage.setItem('manager-tutorial-seen-v3', '1'); } catch (error) { /* ignore */ }
  }

  // In the desktop app `window.Notification` belongs to Tauri. Here it would
  // be the browser's: never ask the visitor for permission, never notify.
  function SilentNotification() {}
  SilentNotification.permission = 'denied';
  SilentNotification.requestPermission = function () { return Promise.resolve('denied'); };
  try {
    Object.defineProperty(window, 'Notification', { configurable: true, writable: true, value: SilentNotification });
  } catch (error) { /* keeps the browser's own */ }

  var refused = new Set();
  function sameOrigin(url) {
    try {
      var target = new URL(String(url), window.location.href);
      return target.origin === window.location.origin || target.protocol === 'data:' || target.protocol === 'blob:';
    } catch (error) {
      return false;
    }
  }
  function refuse(url) {
    var origin = '';
    try { origin = new URL(String(url), window.location.href).origin; } catch (error) { origin = String(url); }
    if (!refused.has(origin)) {
      refused.add(origin);
      console.warn('[manager shim] request refused, this page stays offline: ' + origin);
    }
  }
  var nativeFetch = window.fetch ? window.fetch.bind(window) : null;
  window.fetch = function (input, init) {
    var url = typeof input === 'string' ? input : (input && input.url) || String(input);
    if (nativeFetch && sameOrigin(url)) return nativeFetch(input, init);
    refuse(url);
    return Promise.reject(new TypeError('Failed to fetch'));
  };
  if (window.XMLHttpRequest) {
    var nativeOpen = window.XMLHttpRequest.prototype.open;
    window.XMLHttpRequest.prototype.open = function (method, url) {
      if (!sameOrigin(url)) {
        refuse(url);
        throw new DOMException('Request refused', 'NetworkError');
      }
      return nativeOpen.apply(this, arguments);
    };
  }
  ['WebSocket', 'EventSource'].forEach(function (name) {
    if (!window[name]) return;
    window[name] = function (url) {
      refuse(url);
      throw new DOMException('Connection refused', 'SecurityError');
    };
  });
  if (navigator.sendBeacon) {
    try { navigator.sendBeacon = function (url) { refuse(url); return false; }; } catch (error) { /* ignore */ }
  }
  window.open = function () { return null; };

  // Built without cloud credentials, the app has no sign-in flow: its
  // "Sign in" button would open a form nothing listens to. Remove the
  // button, and keep that form harmless should it ever show.
  document.addEventListener('DOMContentLoaded', function () {
    var signIn = document.getElementById('account-signin-btn');
    if (signIn) signIn.remove();
  });
  document.addEventListener('submit', function (event) {
    if (event.target && event.target.id === 'auth-form') event.preventDefault();
  }, true);
  document.addEventListener('click', function (event) {
    var target = event.target;
    if (!(target instanceof Element) || !target.closest('#auth-skip')) return;
    var overlay = document.getElementById('auth-overlay');
    if (overlay) overlay.style.display = 'none';
  }, true);

  // ── Small helpers ──

  function pad(value) { return String(value).padStart(2, '0'); }
  function dayKey(date) { return date.getFullYear() + '-' + pad(date.getMonth() + 1) + '-' + pad(date.getDate()); }
  function today() { return dayKey(new Date()); }
  function parseDay(key) {
    var match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(key == null ? '' : key).trim());
    if (!match) return null;
    var date = new Date(Number(match[1]), Number(match[2]) - 1, Number(match[3]));
    return date.getMonth() === Number(match[2]) - 1 && date.getDate() === Number(match[3]) ? date : null;
  }
  function addDays(key, count) {
    var date = parseDay(key) || new Date();
    date.setDate(date.getDate() + count);
    return dayKey(date);
  }
  // Monday = 0 … Sunday = 6, as the app counts weekdays.
  function weekday(date) { return (date.getDay() + 6) % 7; }
  function mondayOf(key) {
    var date = parseDay(key);
    return date ? addDays(key, -weekday(date)) : null;
  }
  function nowIso() { return new Date().toISOString(); }
  function localRfc3339(date) {
    var offset = -date.getTimezoneOffset();
    var sign = offset < 0 ? '-' : '+';
    var abs = Math.abs(offset);
    return dayKey(date) + 'T' + pad(date.getHours()) + ':' + pad(date.getMinutes()) + ':' + pad(date.getSeconds())
      + sign + pad(Math.floor(abs / 60)) + ':' + pad(abs % 60);
  }
  // "HH:MM" or "HH:MM:SS" → seconds since midnight, or null.
  function clockSeconds(text) {
    var match = /^(\d{1,2}):(\d{2})(?::(\d{2}))?$/.exec(String(text == null ? '' : text));
    if (!match) return null;
    var h = Number(match[1]);
    var m = Number(match[2]);
    var s = Number(match[3] || 0);
    return h > 23 || m > 59 || s > 59 ? null : h * 3600 + m * 60 + s;
  }
  function atClock(day, seconds) {
    return new Date(day.getFullYear(), day.getMonth(), day.getDate(), 0, 0, seconds);
  }
  function uuid() {
    if (window.crypto && window.crypto.randomUUID) return window.crypto.randomUUID();
    var bytes = new Uint8Array(16);
    if (window.crypto && window.crypto.getRandomValues) window.crypto.getRandomValues(bytes);
    else for (var i = 0; i < 16; i++) bytes[i] = Math.floor(Math.random() * 256);
    bytes[6] = (bytes[6] & 0x0f) | 0x40;
    bytes[8] = (bytes[8] & 0x3f) | 0x80;
    var hex = Array.from(bytes, function (b) { return b.toString(16).padStart(2, '0'); }).join('');
    return hex.slice(0, 8) + '-' + hex.slice(8, 12) + '-' + hex.slice(12, 16) + '-' + hex.slice(16, 20) + '-' + hex.slice(20);
  }
  function int(value, fallback) {
    var number = Math.trunc(Number(value));
    return Number.isFinite(number) ? number : (fallback === undefined ? 0 : fallback);
  }
  function text(value) { return value == null ? '' : String(value); }
  function optional(value) { return value == null ? null : String(value); }
  // Commands receive camelCase keys (Tauri maps them to Rust's snake_case).
  function arg(args, name) {
    if (args[name] !== undefined) return args[name];
    var snake = name.replace(/[A-Z]/g, function (c) { return '_' + c.toLowerCase(); });
    return args[snake];
  }
  // A focus session's local day: a zoned timestamp is converted, a bare day
  // already names its day.
  function sessionDay(completedAt) {
    var value = text(completedAt);
    if (/Z$/.test(value) || /[+-]\d\d:\d\d$/.test(value)) {
      var date = new Date(value);
      if (!Number.isNaN(date.getTime())) return dayKey(date);
    }
    return value.slice(0, 10);
  }
  // A bare day becomes an instant at local noon; anything else is kept.
  function dayToInstant(value) {
    var date = parseDay(value);
    if (!date) return text(value);
    date.setHours(12, 0, 0, 0);
    return date.toISOString();
  }
  function byText(a, b) { return a < b ? -1 : a > b ? 1 : 0; }
  // What the real commands answer to a value they refuse (a malformed day, a
  // rating outside 1–5): the database layer's generic error text.
  var INVALID = 'Query is not read-only';

  // ── The store: a fresh install ──

  var ids = {};
  function nextId(table) {
    ids[table] = (ids[table] || 0) + 1;
    return ids[table];
  }

  var db = {
    dayCounter: { count: 0, last_check_in: null },
    currentFocus: '',
    settings: new Map([['lang', LANG]].concat(MODE ? [['mode', MODE]] : [], LOOK ? [['theme', LOOK]] : [])),
    tasks: [],
    slots: [],
    overrides: [],
    checks: [],
    presets: [],
    sessions: [],
    quotes: [],
    logs: [],
    history: new Map(),
    coachProfile: null,
    coachMessages: [],
    noteProjects: [],
    notes: [],
    noteImages: [],
    countdowns: [],
    autostart: false,
  };

  function emptyCoachProfile() {
    return {
      north_star: null, target_90d: null, non_negotiables: null, blockers: null, stakes: null,
      onboarding_day: 0, onboarding_last_answered_at: null, onboarding_completed_at: null, updated_at: null,
    };
  }
  db.coachProfile = emptyCoachProfile();
  // The four presets every new database starts with.
  [['Pomodoro', 25, 5, 4], ['Deep Work', 50, 10, 3], ['Sprint', 15, 3, 6], ['Flow', 90, 15, 2]].forEach(function (row) {
    db.presets.push({
      id: nextId('presets'), name: row[0], work_minutes: row[1], break_minutes: row[2], rounds: row[3],
      is_custom: false, deleted: false,
    });
  });

  var live = function (row) { return !row.deleted; };
  function find(table, id) {
    var wanted = Number(id);
    return table.find(function (row) { return row.id === wanted; }) || null;
  }

  // ── Tasks ──

  var PRIORITIES = ['high', 'medium', 'low'];

  function taskView(row) {
    var minutes = 0;
    db.sessions.forEach(function (session) {
      if (!session.deleted && session.task_sync_id && session.task_sync_id === row.sync_id) minutes += session.duration_minutes;
    });
    return {
      id: row.id, title: row.title, priority: row.priority, completed: row.completed, date: row.date,
      position: row.position, repeat_daily: row.repeat_daily, track_time: row.track_time,
      sync_id: row.sync_id, focus_minutes: minutes,
    };
  }
  function tasksOn(date) {
    return db.tasks
      .filter(function (row) { return !row.deleted && row.date === date; })
      .sort(function (a, b) { return a.position - b.position || a.id - b.id; });
  }
  function nextTaskPosition(date) {
    return tasksOn(date).reduce(function (max, row) { return Math.max(max, row.position); }, -1) + 1;
  }
  function insertTask(title, priority, date, repeatDaily, trackTime) {
    if (PRIORITIES.indexOf(priority) === -1) throw 'CHECK constraint failed: priority';
    var row = {
      id: nextId('tasks'), title: text(title), priority: priority, completed: false, date: text(date),
      position: nextTaskPosition(text(date)), repeat_daily: !!repeatDaily, track_time: !!trackTime,
      sync_id: uuid(), deleted: false,
    };
    db.tasks.push(row);
    return row;
  }

  // ── Schedule ──

  function slotView(row) {
    return {
      id: row.id, day_of_week: row.day_of_week, start_time: row.start_time, end_time: row.end_time,
      title: row.title, color: row.color, sync_id: row.sync_id,
    };
  }
  function overrideView(row) {
    return {
      id: row.id, week_start: row.week_start, day_of_week: row.day_of_week, start_time: row.start_time,
      end_time: row.end_time, title: row.title, color: row.color, sync_id: row.sync_id, all_day: row.all_day,
    };
  }
  function slotOrder(a, b) {
    return a.day_of_week - b.day_of_week || byText(a.start_time, b.start_time);
  }
  function validDay(day) {
    var value = int(day, -1);
    if (value < 0 || value > 6) throw 'CHECK constraint failed: day_of_week';
    return value;
  }
  function liveCheck(slotId, date) {
    return db.checks.find(function (row) { return !row.deleted && row.slot_id === slotId && row.date === date; }) || null;
  }
  function writeCheck(slotId, date, status) {
    var row = db.checks.find(function (item) { return item.slot_id === slotId && item.date === date; });
    if (row) {
      row.status = status;
      row.checked_at = localRfc3339(new Date());
      row.deleted = false;
    } else {
      db.checks.push({ id: nextId('checks'), slot_id: slotId, date: date, checked_at: localRfc3339(new Date()), status: status, deleted: false });
    }
  }
  // The window a slot can be ticked in: from its start until ten minutes
  // after its end, on its own day.
  function slotWindow(row, date, isOverride) {
    var day = parseDay(date);
    if (!row || row.deleted || !day) return null;
    if (isOverride) {
      if (addDays(row.week_start, row.day_of_week) !== date) return null;
    } else if (weekday(day) !== row.day_of_week) {
      return null;
    }
    var start = clockSeconds(row.start_time);
    var end = clockSeconds(row.end_time);
    if (start == null || end == null) return null;
    return { start: atClock(day, start), cutoff: atClock(day, end + 600) };
  }
  function insideWindow(win) {
    var now = new Date();
    return !!win && now >= win.start && now <= win.cutoff;
  }

  // ── Focus ──

  function presetView(row) {
    return {
      id: row.id, name: row.name, work_minutes: row.work_minutes, break_minutes: row.break_minutes,
      rounds: row.rounds, is_custom: row.is_custom,
    };
  }
  function sessionView(row) {
    return {
      id: row.id, duration_minutes: row.duration_minutes, preset_name: row.preset_name, completed_at: row.completed_at,
      quality: row.quality, task_type: row.task_type, task_sync_id: row.task_sync_id, distractions: row.distractions,
    };
  }
  function liveSessions() { return db.sessions.filter(live); }
  function focusMinutesOn(date) {
    return liveSessions().reduce(function (sum, row) {
      return sessionDay(row.completed_at) === date ? sum + row.duration_minutes : sum;
    }, 0);
  }
  function insertSession(duration, presetName, completedAt, taskType, taskSyncId, distractions) {
    var row = {
      id: nextId('sessions'), duration_minutes: int(duration), preset_name: optional(presetName),
      completed_at: dayToInstant(completedAt), quality: null, task_type: optional(taskType),
      task_sync_id: taskSyncId ? String(taskSyncId) : null, distractions: Math.max(0, int(distractions)), deleted: false,
    };
    db.sessions.push(row);
    return row;
  }

  // ── Daily history ──

  function historyRow(date) {
    var row = db.history.get(date);
    if (!row) {
      row = {
        date: date, day_counter_value: 0, tasks_total: 0, tasks_completed: 0, focus_minutes: 0,
        all_tasks_done: false, is_day_off: false, sleep_hours: null, grace_used: false, schedule_broken: false,
      };
      db.history.set(date, row);
    }
    return row;
  }
  function historyNewestFirst() {
    return Array.from(db.history.values()).sort(function (a, b) { return byText(b.date, a.date); });
  }
  function dayOffsBefore(date) {
    var from = addDays(date, -6);
    return historyNewestFirst().filter(function (row) { return row.is_day_off && row.date >= from && row.date < date; }).length;
  }

  // ── Notes ──

  var MAX_TITLE = 200;
  var MAX_PROJECT_NAME = 120;
  var SNIPPET = 160;
  var HIDDEN_CHARS = /[\u0000-\u001f\u007f-\u009f\u200b\u200e\u200f\u061c\ufeff\u202a-\u202e\u2066-\u2069]/g;

  function collapse(value) { return text(value).split(/\s+/).filter(Boolean).join(' '); }
  function fold(title) { return collapse(title).toLowerCase(); }
  function cleanTitle(raw) {
    var cut = Array.from(collapse(text(raw).replace(/[\[\]|#]/g, ' ').replace(HIDDEN_CHARS, ' '))).slice(0, MAX_TITLE).join('').trim();
    return cut || null;
  }
  function cleanName(raw) {
    var cut = Array.from(collapse(text(raw).replace(HIDDEN_CHARS, ' '))).slice(0, MAX_PROJECT_NAME).join('').trim();
    return cut || null;
  }
  function optionalId(value) {
    var id = value == null ? '' : String(value).trim();
    return id || null;
  }
  function liveProject(syncId) {
    return db.noteProjects.find(function (row) { return !row.deleted && row.sync_id === syncId; }) || null;
  }
  function liveNote(syncId) {
    return db.notes.find(function (row) { return !row.deleted && row.sync_id === syncId; }) || null;
  }
  function projectOf(note) {
    return note.project_sync_id && liveProject(note.project_sync_id) ? note.project_sync_id : null;
  }
  function projectView(row) {
    return { sync_id: row.sync_id, name: row.name, parent_sync_id: row.parent_sync_id, position: row.position, updated_at: row.updated_at };
  }
  function noteView(row) {
    return {
      sync_id: row.sync_id, project_sync_id: projectOf(row), title: row.title, body: row.body,
      position: row.position, created_at: row.created_at, updated_at: row.updated_at,
    };
  }
  function uniqueTitle(base) {
    var taken = new Set(db.notes.filter(live).map(function (row) { return fold(row.title); }));
    if (!taken.has(fold(base))) return base;
    for (var n = 2; ; n++) {
      var suffix = ' ' + n;
      var candidate = Array.from(base).slice(0, MAX_TITLE - suffix.length).join('').trimEnd() + suffix;
      if (!taken.has(fold(candidate))) return candidate;
    }
  }
  function nextPosition(rows, scope, value) {
    return rows.reduce(function (max, row) {
      return !row.deleted && (row[scope] || null) === value ? Math.max(max, row.position) : max;
    }, -1) + 1;
  }
  // Puts `moved` at `position` among its live siblings and renumbers them.
  function place(rows, scope, value, moved, position) {
    var order = rows
      .filter(function (row) { return !row.deleted && (row[scope] || null) === value && row !== moved; })
      .sort(function (a, b) { return a.position - b.position || a.seq - b.seq; });
    order.splice(Math.min(Math.max(int(position), 0), order.length), 0, moved);
    order.forEach(function (row, index) { row.position = index; });
  }
  // Title part of each [[Title]], [[Title|alias]] and [[Title#Heading]].
  function linkSpans(body) {
    var spans = [];
    var pattern = /\[\[([^\[\]\n]*?)\]\]/g;
    var match;
    while ((match = pattern.exec(body))) {
      var inner = match[1];
      var cut = inner.search(/[|#]/);
      var length = cut === -1 ? inner.length : cut;
      if (inner.slice(0, length).trim()) spans.push([match.index + 2, match.index + 2 + length]);
    }
    return spans;
  }
  function linksTo(body, folded) {
    return linkSpans(body).some(function (span) { return fold(body.slice(span[0], span[1])) === folded; });
  }
  function rewriteLinks(body, oldFolded, newTitle) {
    var out = '';
    var last = 0;
    linkSpans(body).forEach(function (span) {
      if (fold(body.slice(span[0], span[1])) !== oldFolded) return;
      out += body.slice(last, span[0]) + newTitle;
      last = span[1];
    });
    out += body.slice(last);
    return out === body ? null : out;
  }
  // Markdown → the first `max` characters of plain text.
  function plainSnippet(markdown, max) {
    var parts = [];
    text(markdown).split('\n').some(function (line) {
      var trimmed = line.trim();
      if (!trimmed || trimmed.indexOf('```') === 0 || /^[-*_ ]+$/.test(trimmed)) return false;
      var plain = trimmed
        .replace(/^>+\s*/, '')
        .replace(/^#+\s+/, '')
        .replace(/^[-*+]\s+/, '')
        .replace(/^\d+[.)]\s+/, '')
        .replace(/^\[[ xX]\]\s+/, '')
        .replace(/!\[[^\]]*\]\([^)]*\)/g, '')
        .replace(/\[\[([^\]]*)\]\]/g, function (_, link) {
          var bar = link.indexOf('|');
          return (bar === -1 ? link.split('#')[0] : link.slice(bar + 1)).trim();
        })
        .replace(/\[([^\]]*)\]\([^)]*\)/g, '$1')
        .replace(/\*\*|__|~~|[*`]/g, '')
        .trim();
      if (plain) parts.push(plain);
      return parts.join(' ').length > max * 4;
    });
    var joined = collapse(parts.join(' '));
    var chars = Array.from(joined);
    return chars.length <= max ? joined : chars.slice(0, max).join('').trimEnd() + '…';
  }
  function plainFold(value) {
    return text(value).normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();
  }
  function words(value) {
    var out = [];
    var pattern = /[\p{L}\p{N}]+/gu;
    var match;
    while ((match = pattern.exec(text(value)))) out.push({ at: match.index, raw: match[0], folded: plainFold(match[0]) });
    return out;
  }
  // Every token must start a word of the title or the body. The snippet marks
  // the hit the way the app's palette expects (\u0002 … \u0003).
  function searchNotes(query, limit) {
    var tokens = text(query).split(/\s+/).filter(function (token) { return /[\p{L}\p{N}]/u.test(token); }).slice(0, 16)
      .map(function (token) { return words(token).map(function (w) { return w.folded; }); })
      .reduce(function (all, list) { return all.concat(list); }, []);
    if (!tokens.length) return [];
    var max = Math.min(Math.max(limit == null ? 30 : int(limit, 30), 1), 200);
    var hits = [];
    db.notes.filter(live).forEach(function (note) {
      var titleWords = words(note.title);
      var bodyWords = words(note.body);
      var starts = function (list, token) { return list.find(function (w) { return w.folded.indexOf(token) === 0; }); };
      if (!tokens.every(function (token) { return starts(titleWords, token) || starts(bodyWords, token); })) return;
      var inTitle = tokens.filter(function (token) { return starts(titleWords, token); }).length;
      var snippet = '';
      var hit = null;
      tokens.some(function (token) {
        var word = starts(bodyWords, token);
        if (word) hit = { at: word.at, length: Math.min(token.length, word.raw.length) };
        return !!word;
      });
      if (hit) {
        var from = Math.max(0, note.body.lastIndexOf('\n', hit.at) + 1, hit.at - 60);
        var lineEnd = note.body.indexOf('\n', hit.at);
        var to = Math.min(lineEnd === -1 ? note.body.length : lineEnd, hit.at + 90);
        snippet = (from > 0 && note.body[from - 1] !== '\n' ? '…' : '')
          + note.body.slice(from, hit.at) + '\u0002' + note.body.slice(hit.at, hit.at + hit.length) + '\u0003'
          + note.body.slice(hit.at + hit.length, to) + (to < note.body.length && note.body[to] !== '\n' ? '…' : '');
      } else {
        snippet = plainSnippet(note.body, 90);
      }
      hits.push({ note: note, inTitle: inTitle, snippet: snippet });
    });
    hits.sort(function (a, b) { return b.inTitle - a.inTitle || byText(b.note.updated_at, a.note.updated_at); });
    return hits.slice(0, max).map(function (item) {
      return { sync_id: item.note.sync_id, title: item.note.title, project_sync_id: projectOf(item.note), snippet: item.snippet };
    });
  }
  function tombstoneNote(note, stamp) {
    note.deleted = stamp;
    note.updated_at = stamp;
    db.noteImages.forEach(function (image) {
      if (!image.deleted && image.note_sync_id === note.sync_id) image.deleted = stamp;
    });
  }
  function imagePayload(dataBase64) {
    var raw = text(dataBase64).trim();
    var at = raw.indexOf(';base64,');
    var compact = (raw.indexOf('data:') === 0 && at !== -1 ? raw.slice(at + 8) : raw).replace(/\s+/g, '');
    if (!compact || compact.length > 5 * 1024 * 1024 / 3 * 4 + 8 || !/^[A-Za-z0-9+/]+=*$/.test(compact)) throw 'invalid';
    return compact;
  }

  // ── Countdowns ──

  function countdownView(row) {
    return { sync_id: row.sync_id, title: row.title, date: row.date, yearly: row.yearly, started_on: row.started_on, source: row.source };
  }
  function liveCountdown(syncId) {
    var row = db.countdowns.find(function (item) { return !item.deleted && item.sync_id === syncId; });
    if (!row) throw 'not_found';
    return row;
  }
  function countdownInput(args) {
    var title = Array.from(text(arg(args, 'title')).trim()).slice(0, 120).join('');
    var date = text(arg(args, 'date')).trim();
    if (!title || !parseDay(date)) throw 'invalid';
    return { title: title, date: date, yearly: !!arg(args, 'yearly') };
  }

  // ── Blocker lists (the lists can be edited; nothing is ever blocked) ──

  function cleanBlockerApps(entries) {
    var kept = [];
    var rejected = [];
    (Array.isArray(entries) ? entries : []).forEach(function (entry) {
      var name = text(entry).trim().toLowerCase().replace(/\.exe$/, '');
      if (name && name.length <= 64 && /^[a-z0-9][a-z0-9 ._+-]*$/.test(name)) {
        if (kept.indexOf(name) === -1) kept.push(name);
      } else {
        rejected.push(text(entry));
      }
    });
    return [kept, rejected];
  }
  function cleanBlockerSites(entries) {
    var kept = [];
    var rejected = [];
    (Array.isArray(entries) ? entries : []).forEach(function (entry) {
      var domain = text(entry).trim().toLowerCase().replace(/^www\./, '');
      if (domain.length <= 253 && /^([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,}$/.test(domain)) {
        if (kept.indexOf(domain) === -1) kept.push(domain);
      } else {
        rejected.push(text(entry));
      }
    });
    return [kept, rejected];
  }

  // ── Events (plugin:event) ──

  var callbacks = new Map();
  var callbackCount = 0;
  var eventListeners = new Map();
  var eventCount = 0;

  function transformCallback(callback, once) {
    var id = ++callbackCount;
    callbacks.set(id, function (payload) {
      if (once) callbacks.delete(id);
      if (typeof callback === 'function') return callback(payload);
      return undefined;
    });
    return id;
  }
  function runCallback(id, payload) {
    var callback = callbacks.get(id);
    if (callback) callback(payload);
  }
  function unlisten(event, eventId) {
    var handlers = eventListeners.get(event);
    if (handlers) handlers.delete(eventId);
  }
  function emitEvent(args) {
    var handlers = eventListeners.get(args.event);
    if (!handlers) return null;
    Array.from(handlers.entries()).forEach(function (entry) {
      try {
        runCallback(entry[1], { event: args.event, id: entry[0], payload: args.payload === undefined ? null : args.payload });
      } catch (error) {
        console.error(error);
      }
    });
    return null;
  }

  // ── Commands ──

  var nothing = function () { return null; };
  var emptyList = function () { return []; };

  var commands = {
    // Day counter and current focus
    get_current_focus: function () { return db.currentFocus; },
    set_current_focus: function (args) { db.currentFocus = text(arg(args, 'text')); },
    get_day_counter: function () { return { count: db.dayCounter.count, last_check_in: db.dayCounter.last_check_in }; },
    increment_day_counter: function (args) {
      db.dayCounter.count += 1;
      db.dayCounter.last_check_in = text(arg(args, 'date'));
      return db.dayCounter.count;
    },
    reset_day_counter: function () { db.dayCounter = { count: 0, last_check_in: null }; },
    set_day_counter: function (args) {
      db.dayCounter = { count: int(arg(args, 'count')), last_check_in: optional(arg(args, 'lastCheckIn')) };
    },
    reset_all_progress: function () {
      db.sessions.forEach(function (row) { row.deleted = true; });
      db.checks.forEach(function (row) { row.deleted = true; });
      db.history.clear();
      db.dayCounter = { count: 0, last_check_in: null };
    },
    wipe_user_data: function () {
      ['tasks', 'slots', 'overrides', 'checks', 'sessions', 'logs', 'coachMessages', 'quotes', 'noteImages', 'notes', 'noteProjects', 'countdowns']
        .forEach(function (table) { db[table] = []; });
      db.presets = db.presets.filter(function (row) { return !row.is_custom; });
      db.history.clear();
      db.currentFocus = '';
      db.dayCounter = { count: 0, last_check_in: null };
      Array.from(db.settings.keys()).forEach(function (key) {
        if (key !== 'last_signed_user_id' && key !== 'auto_sync') db.settings.delete(key);
      });
      db.coachProfile = emptyCoachProfile();
    },

    // Tasks
    get_tasks: function (args) { return tasksOn(text(arg(args, 'date'))).map(taskView); },
    get_all_tasks: function () {
      return db.tasks.filter(live)
        .sort(function (a, b) { return byText(a.date, b.date) || a.position - b.position || a.id - b.id; })
        .map(taskView);
    },
    add_task: function (args) {
      return taskView(insertTask(arg(args, 'title'), text(arg(args, 'priority')), arg(args, 'date'), arg(args, 'repeatDaily'), arg(args, 'trackTime')));
    },
    move_task_to_date: function (args) {
      var row = find(db.tasks, arg(args, 'id'));
      if (!row || row.deleted) return;
      var date = text(arg(args, 'date'));
      row.position = nextTaskPosition(date);
      row.date = date;
    },
    set_task_track_time: function (args) {
      var row = find(db.tasks, arg(args, 'id'));
      if (row) row.track_time = !!arg(args, 'trackTime');
    },
    toggle_task: function (args) {
      var row = find(db.tasks, arg(args, 'id'));
      if (!row) throw 'Query returned no rows';
      row.completed = !row.completed;
      return row.completed;
    },
    delete_task: function (args) {
      var row = find(db.tasks, arg(args, 'id'));
      if (row) row.deleted = true;
    },
    update_task: function (args) {
      var row = find(db.tasks, arg(args, 'id'));
      var priority = text(arg(args, 'priority'));
      if (PRIORITIES.indexOf(priority) === -1) throw 'CHECK constraint failed: priority';
      if (!row) return;
      row.title = text(arg(args, 'title'));
      row.priority = priority;
      var repeat = arg(args, 'repeatDaily');
      if (repeat != null) row.repeat_daily = !!repeat;
    },
    reorder_tasks: function (args) {
      var date = text(arg(args, 'date'));
      (arg(args, 'orderedIds') || []).forEach(function (id, index) {
        var row = find(db.tasks, id);
        if (row && row.date === date) row.position = index;
      });
    },
    // Copies each repeating task forward to `today`, once.
    materialize_recurring_tasks: function (args) {
      var day = text(arg(args, 'today'));
      var latest = new Map();
      db.tasks.forEach(function (row) {
        if (row.deleted || !row.repeat_daily) return;
        var key = row.title + '\u0000' + row.priority;
        var known = latest.get(key);
        if (!known || row.date > known.date) latest.set(key, { title: row.title, priority: row.priority, date: row.date, track: row.track_time });
        else if (row.date === known.date && row.track_time) known.track = true;
      });
      var inserted = 0;
      latest.forEach(function (template) {
        if (template.date >= day) return;
        // A deleted copy for that day counts too: it meant "not today".
        if (db.tasks.some(function (row) { return row.date === day && row.title === template.title; })) return;
        insertTask(template.title, template.priority, day, true, template.track);
        inserted += 1;
      });
      return inserted;
    },

    // Schedule: weekly slots, one-off entries, check-offs
    get_schedule: function () { return db.slots.filter(live).sort(slotOrder).map(slotView); },
    add_schedule_slot: function (args) {
      var row = {
        id: nextId('slots'), day_of_week: validDay(arg(args, 'day')), start_time: text(arg(args, 'start')),
        end_time: text(arg(args, 'end')), title: text(arg(args, 'title')), color: text(arg(args, 'color')),
        sync_id: uuid(), deleted: false,
      };
      db.slots.push(row);
      return Object.assign(slotView(row), { sync_id: '' });
    },
    update_schedule_slot: function (args) {
      var row = find(db.slots, arg(args, 'id'));
      var day = validDay(arg(args, 'day'));
      if (!row) return;
      row.day_of_week = day;
      row.start_time = text(arg(args, 'start'));
      row.end_time = text(arg(args, 'end'));
      row.title = text(arg(args, 'title'));
      row.color = text(arg(args, 'color'));
    },
    delete_schedule_slot: function (args) {
      var row = find(db.slots, arg(args, 'id'));
      if (row) row.deleted = true;
    },
    recolor_schedule_slots: function (args) {
      var updated = 0;
      (arg(args, 'rows') || []).forEach(function (item) {
        var row = find(db.slots, item && item.id);
        if (!row) return;
        row.color = text(item.color);
        updated += 1;
      });
      return updated;
    },
    get_schedule_overrides: function (args) {
      var week = text(arg(args, 'weekStart'));
      return db.overrides.filter(function (row) { return !row.deleted && row.week_start === week; }).sort(slotOrder).map(overrideView);
    },
    get_all_schedule_overrides: function () {
      return db.overrides.filter(live)
        .sort(function (a, b) { return byText(a.week_start, b.week_start) || slotOrder(a, b); })
        .map(overrideView);
    },
    add_schedule_override: function (args) {
      var row = {
        id: nextId('overrides'), week_start: text(arg(args, 'weekStart')), day_of_week: validDay(arg(args, 'day')),
        start_time: text(arg(args, 'start')), end_time: text(arg(args, 'end')), title: text(arg(args, 'title')),
        color: text(arg(args, 'color')), sync_id: uuid(), all_day: false, deleted: false,
      };
      db.overrides.push(row);
      return Object.assign(overrideView(row), { sync_id: '' });
    },
    update_schedule_override: function (args) {
      var row = find(db.overrides, arg(args, 'id'));
      var day = validDay(arg(args, 'day'));
      if (!row) return;
      row.day_of_week = day;
      row.start_time = text(arg(args, 'start'));
      row.end_time = text(arg(args, 'end'));
      row.title = text(arg(args, 'title'));
      row.color = text(arg(args, 'color'));
      if (!(row.start_time === '00:00' && row.end_time === '23:59')) row.all_day = false;
    },
    delete_schedule_override: function (args) {
      var row = find(db.overrides, arg(args, 'id'));
      if (row) row.deleted = true;
    },
    get_schedule_suppressions: emptyList,
    check_slot: function (args) {
      var id = int(arg(args, 'slotId'));
      var date = text(arg(args, 'date'));
      if (!insideWindow(slotWindow(find(db.slots, id), date, false))) {
        throw 'Slot is not checkable right now (too early, window closed, or wrong day).';
      }
      writeCheck(id, date, 'done');
    },
    uncheck_slot: function (args) {
      var id = int(arg(args, 'slotId'));
      var date = text(arg(args, 'date'));
      if (!insideWindow(slotWindow(find(db.slots, id), date, false))) throw 'Cannot uncheck outside the active window.';
      var row = liveCheck(id, date);
      if (row && row.status === 'done') row.deleted = true;
    },
    check_override: function (args) {
      var id = int(arg(args, 'overrideId'));
      var date = text(arg(args, 'date'));
      if (!insideWindow(slotWindow(find(db.overrides, id), date, true))) {
        throw 'Event is not checkable right now (too early, window closed, or wrong day).';
      }
      writeCheck(-id, date, 'done');
    },
    uncheck_override: function (args) {
      var id = int(arg(args, 'overrideId'));
      var date = text(arg(args, 'date'));
      if (!insideWindow(slotWindow(find(db.overrides, id), date, true))) throw 'Cannot uncheck outside the event window.';
      var row = liveCheck(-id, date);
      if (row && row.status === 'done') row.deleted = true;
    },
    get_today_schedule_status: function (args) {
      var date = text(arg(args, 'date'));
      var day = parseDay(date);
      if (!day) throw INVALID;
      var now = new Date();
      var out = [];
      var push = function (row, kind) {
        var win = slotWindow(row, date, kind === 'override');
        if (!win) return;
        var check = liveCheck(kind === 'override' ? -row.id : row.id, date);
        var inside = now >= win.start && now <= win.cutoff;
        var state;
        var checkable;
        if (check && check.status === 'done') {
          state = 'done';
          checkable = inside;
        } else if (kind === 'template' && check && check.status === 'missed') {
          state = 'missed';
          checkable = false;
        } else if (now < win.start) {
          state = 'upcoming';
          checkable = kind === 'override' ? inside : false;
        } else if (inside) {
          state = 'active';
          checkable = true;
        } else {
          state = kind === 'override' ? 'ended' : 'missed';
          checkable = false;
        }
        out.push({
          id: row.id, title: row.title, color: row.color, start_time: row.start_time, end_time: row.end_time,
          state: state, checkable_now: checkable, window_closes_at: localRfc3339(win.cutoff),
          starts_at: localRfc3339(win.start), kind: kind,
        });
      };
      db.slots.filter(live).sort(slotOrder).forEach(function (row) { push(row, 'template'); });
      db.overrides.filter(live).sort(slotOrder).forEach(function (row) { push(row, 'override'); });
      // A stable sort keeps weekly slots before one-off entries at the same time.
      return out.sort(function (a, b) { return byText(a.start_time, b.start_time); });
    },
    get_weekly_grace: function (args) {
      var start = mondayOf(text(arg(args, 'date')));
      if (!start) throw INVALID;
      var end = addDays(start, 6);
      var used = historyNewestFirst().filter(function (row) { return row.grace_used && row.date >= start && row.date <= end; }).length;
      return { week_start: start, week_end: end, used: used, remaining: Math.max(0, 2 - used) };
    },
    get_schedule_adherence: emptyList,
    get_all_schedule_checks: function () {
      return db.checks.filter(live).map(function (row) {
        return { id: row.id, slot_id: row.slot_id, date: row.date, checked_at: row.checked_at, status: row.status };
      });
    },
    resolve_day_misses: nothing,

    // Focus presets and sessions
    get_focus_presets: function () {
      return db.presets.filter(live)
        .sort(function (a, b) { return Number(a.is_custom) - Number(b.is_custom) || a.id - b.id; })
        .map(presetView);
    },
    add_focus_preset: function (args) {
      var row = {
        id: nextId('presets'), name: text(arg(args, 'name')), work_minutes: int(arg(args, 'workMinutes')),
        break_minutes: int(arg(args, 'breakMinutes')), rounds: int(arg(args, 'rounds')), is_custom: true, deleted: false,
      };
      db.presets.push(row);
      return presetView(row);
    },
    delete_focus_preset: function (args) {
      var row = find(db.presets, arg(args, 'id'));
      if (row && row.is_custom) row.deleted = true;
    },
    update_focus_preset: function (args) {
      var row = find(db.presets, arg(args, 'id'));
      if (!row || !row.is_custom) return;
      row.name = text(arg(args, 'name'));
      row.work_minutes = int(arg(args, 'workMinutes'));
      row.break_minutes = int(arg(args, 'breakMinutes'));
      row.rounds = int(arg(args, 'rounds'));
    },
    add_focus_session: function (args) {
      return insertSession(arg(args, 'duration'), arg(args, 'presetName'), arg(args, 'date'), arg(args, 'taskType'),
        arg(args, 'taskSyncId'), arg(args, 'distractions')).id;
    },
    rate_focus_session: function (args) {
      var quality = int(arg(args, 'quality'));
      if (quality < 1 || quality > 5) throw INVALID;
      var row = find(db.sessions, arg(args, 'id'));
      if (row) row.quality = quality;
    },
    get_all_focus_sessions: function () {
      return liveSessions().sort(function (a, b) { return byText(a.completed_at, b.completed_at); }).map(sessionView);
    },
    get_focus_today: function (args) { return focusMinutesOn(text(arg(args, 'date'))); },
    set_focus_today: function (args) {
      var date = text(arg(args, 'date'));
      var diff = int(arg(args, 'totalMinutes')) - focusMinutesOn(date);
      if (diff !== 0) insertSession(diff, 'Manual Adjustment', date, null, null, 0);
    },
    get_task_time: function (args) {
      var after = addDays(today(), -int(arg(args, 'days')));
      var totals = new Map();
      liveSessions().forEach(function (session) {
        if (!session.task_sync_id || sessionDay(session.completed_at) <= after) return;
        var task = db.tasks.find(function (row) { return row.sync_id === session.task_sync_id; });
        if (task && task.track_time) totals.set(task.title, (totals.get(task.title) || 0) + session.duration_minutes);
      });
      return Array.from(totals.entries())
        .filter(function (entry) { return entry[1] > 0; })
        .sort(function (a, b) { return b[1] - a[1] || byText(a[0], b[0]); })
        .slice(0, 8)
        .map(function (entry) { return { title: entry[0], minutes: entry[1] }; });
    },
    get_distractions_by_day: function (args) {
      var after = addDays(today(), -int(arg(args, 'days')));
      var days = new Map();
      liveSessions().forEach(function (session) {
        var day = sessionDay(session.completed_at);
        if (day <= after) return;
        var row = days.get(day) || { date: day, distractions: 0, sessions: 0 };
        row.distractions += session.distractions;
        row.sessions += 1;
        days.set(day, row);
      });
      return Array.from(days.values()).sort(function (a, b) { return byText(a.date, b.date); });
    },
    get_quality_scatter: function (args) {
      var from = addDays(today(), -int(arg(args, 'days')));
      return liveSessions()
        .filter(function (row) { return row.quality != null && sessionDay(row.completed_at) >= from; })
        .sort(function (a, b) { return byText(a.completed_at, b.completed_at); })
        .map(function (row) {
          return { completed_at: row.completed_at, duration_minutes: row.duration_minutes, quality: row.quality, task_type: row.task_type };
        });
    },
    get_quality_by_type: function (args) {
      var from = addDays(today(), -int(arg(args, 'days')));
      var types = new Map();
      liveSessions().forEach(function (row) {
        if (row.quality == null || sessionDay(row.completed_at) < from) return;
        var key = row.task_type || 'other';
        var entry = types.get(key) || { task_type: key, sum: 0, count: 0 };
        entry.sum += row.quality;
        entry.count += 1;
        types.set(key, entry);
      });
      return Array.from(types.values())
        .sort(function (a, b) { return b.count - a.count; })
        .map(function (entry) { return { task_type: entry.task_type, avg_quality: entry.sum / entry.count, count: entry.count }; });
    },
    get_sleep_focus: function (args) {
      var from = addDays(today(), -int(arg(args, 'days')));
      return historyNewestFirst().reverse()
        .filter(function (row) { return row.sleep_hours != null && row.date >= from; })
        .map(function (row) {
          var rated = liveSessions().filter(function (session) {
            return session.quality != null && sessionDay(session.completed_at) === row.date;
          });
          var sum = rated.reduce(function (total, session) { return total + session.quality; }, 0);
          return {
            date: row.date, sleep_hours: row.sleep_hours,
            avg_quality: rated.length ? sum / rated.length : null, focus_minutes: row.focus_minutes,
          };
        });
    },

    // Quotes
    get_custom_quotes: function () {
      return db.quotes.filter(live).map(function (row) { return { id: row.id, quote: row.quote, author: row.author }; });
    },
    add_custom_quote: function (args) {
      var row = { id: nextId('quotes'), quote: text(arg(args, 'quote')), author: text(arg(args, 'author')), deleted: false };
      db.quotes.push(row);
      return { id: row.id, quote: row.quote, author: row.author };
    },
    delete_custom_quote: function (args) {
      var row = find(db.quotes, arg(args, 'id'));
      if (row) row.deleted = true;
    },

    // Journal
    get_logs: function (args) {
      var date = text(arg(args, 'date'));
      return db.logs
        .filter(function (row) { return !row.deleted && row.date === date; })
        .sort(function (a, b) { return byText(b.created_at, a.created_at); })
        .map(logView);
    },
    get_all_logs: function (args) {
      return db.logs.filter(live)
        .sort(function (a, b) { return byText(b.date, a.date) || byText(b.created_at, a.created_at); })
        .slice(0, Math.max(0, int(arg(args, 'limit'), 50)))
        .map(logView);
    },
    add_log: function (args) {
      var row = {
        id: nextId('logs'), date: text(arg(args, 'date')), content: text(arg(args, 'content')),
        mood: text(arg(args, 'mood')), created_at: text(arg(args, 'createdAt')), deleted: false,
      };
      db.logs.push(row);
      return logView(row);
    },
    delete_log: function (args) {
      var row = find(db.logs, arg(args, 'id'));
      if (row) row.deleted = true;
    },
    update_log: function (args) {
      var row = find(db.logs, arg(args, 'id'));
      if (!row) return;
      row.content = text(arg(args, 'content'));
      row.mood = text(arg(args, 'mood'));
    },

    // History, streak, rest days, sleep
    save_daily_history: function (args) {
      var row = historyRow(text(arg(args, 'date')));
      row.day_counter_value = int(arg(args, 'counter'));
      row.tasks_total = int(arg(args, 'total'));
      row.tasks_completed = int(arg(args, 'completed'));
      row.focus_minutes = int(arg(args, 'focus'));
      row.all_tasks_done = !!arg(args, 'allDone');
    },
    get_history: function (args) {
      return historyNewestFirst().slice(0, Math.max(0, int(arg(args, 'days')))).map(function (row) { return Object.assign({}, row); });
    },
    get_current_streak: function () {
      var day = today();
      var streak = 0;
      historyNewestFirst().some(function (row) {
        if (row.is_day_off || (row.all_tasks_done && !row.schedule_broken)) streak += 1;
        else if (row.date < day) return true;
        return false;
      });
      return streak;
    },
    set_day_off: function (args) {
      var date = text(arg(args, 'date'));
      var hasSession = liveSessions().some(function (row) { return sessionDay(row.completed_at) === date; });
      if (hasSession || dayOffsBefore(date) >= 2) {
        throw "Cannot mark as day off: a focus session already exists today, or you've already used 2 day-offs in the last 7 days.";
      }
      var row = historyRow(date);
      row.is_day_off = true;
      row.all_tasks_done = true;
    },
    unset_day_off: function (args) {
      var row = db.history.get(text(arg(args, 'date')));
      if (!row) return;
      row.is_day_off = false;
      row.all_tasks_done = false;
    },
    is_day_off: function (args) {
      var row = db.history.get(text(arg(args, 'date')));
      return !!row && row.is_day_off;
    },
    get_day_off_quota: function (args) {
      var used = dayOffsBefore(text(arg(args, 'date')));
      return { used: used, limit: 2, remaining: Math.max(0, 2 - used) };
    },
    set_sleep_hours: function (args) {
      var hours = Number(arg(args, 'hours'));
      if (!(hours >= 4 && hours <= 12)) throw 'Sleep hours must be between 4 and 12.';
      historyRow(text(arg(args, 'date'))).sleep_hours = hours;
    },
    get_sleep_hours: function (args) {
      var row = db.history.get(text(arg(args, 'date')));
      return row ? row.sleep_hours : null;
    },

    // Settings
    get_setting: function (args) {
      var key = text(arg(args, 'key'));
      return db.settings.has(key) ? db.settings.get(key) : null;
    },
    set_setting: function (args) { db.settings.set(text(arg(args, 'key')), text(arg(args, 'value'))); },

    // Coach (Dona): the profile and the thread are kept, no model is reachable
    get_coach_profile: function () { return Object.assign({}, db.coachProfile); },
    set_coach_profile: function (args) {
      var profile = arg(args, 'profile') || {};
      db.coachProfile.north_star = optional(profile.northStar);
      db.coachProfile.target_90d = optional(profile.target90d);
      db.coachProfile.non_negotiables = optional(profile.nonNegotiables);
      db.coachProfile.blockers = optional(profile.blockers);
      db.coachProfile.stakes = optional(profile.stakes);
      db.coachProfile.updated_at = nowIso();
      return Object.assign({}, db.coachProfile);
    },
    list_coach_messages: function () {
      return db.coachMessages.slice()
        .sort(function (a, b) { return byText(a.created_at, b.created_at); })
        .map(function (row) { return Object.assign({}, row); });
    },
    save_coach_message: function (args) {
      var role = text(arg(args, 'role'));
      if (role !== 'user' && role !== 'assistant') throw 'coach message role must be user or assistant';
      db.coachMessages.push({
        sync_id: text(arg(args, 'syncId')), role: role, content: text(arg(args, 'content')), created_at: text(arg(args, 'createdAt')),
      });
    },
    clear_coach_messages: function () { db.coachMessages = []; },
    llm_chat: function () { throw 'request failed: this page runs without a network connection'; },

    // Notes
    list_note_projects: function () {
      return db.noteProjects.filter(live)
        .sort(function (a, b) { return a.position - b.position || byText(a.name.toLowerCase(), b.name.toLowerCase()) || a.seq - b.seq; })
        .map(projectView);
    },
    create_note_project: function (args) {
      var name = cleanName(arg(args, 'name'));
      if (!name) throw 'invalid';
      var parent = optionalId(arg(args, 'parentSyncId'));
      if (parent && !liveProject(parent)) throw 'not_found';
      var stamp = nowIso();
      var row = {
        seq: nextId('noteProjects'), sync_id: uuid(), name: name, parent_sync_id: parent,
        position: nextPosition(db.noteProjects, 'parent_sync_id', parent), created_at: stamp, updated_at: stamp, deleted: false,
      };
      db.noteProjects.push(row);
      return projectView(row);
    },
    rename_note_project: function (args) {
      var name = cleanName(arg(args, 'name'));
      if (!name) throw 'invalid';
      var row = liveProject(text(arg(args, 'syncId')));
      if (!row) throw 'not_found';
      if (row.name !== name) {
        row.name = name;
        row.updated_at = nowIso();
      }
      return projectView(row);
    },
    move_note_project: function (args) {
      var row = liveProject(text(arg(args, 'syncId')));
      if (!row) throw 'not_found';
      var parent = optionalId(arg(args, 'parentSyncId'));
      if (parent) {
        if (!liveProject(parent)) throw 'not_found';
        // A folder cannot move into itself or one of its descendants.
        var seen = new Set();
        for (var cursor = parent; cursor && !seen.has(cursor); cursor = (liveProject(cursor) || {}).parent_sync_id) {
          if (cursor === row.sync_id) throw 'invalid';
          seen.add(cursor);
        }
      }
      row.parent_sync_id = parent;
      place(db.noteProjects, 'parent_sync_id', parent, row, arg(args, 'position'));
    },
    delete_note_project: function (args) {
      var mode = text(arg(args, 'mode'));
      if (mode !== 'keep_notes' && mode !== 'delete_notes') throw 'invalid';
      var project = liveProject(text(arg(args, 'syncId')));
      if (!project) throw 'not_found';
      var stamp = nowIso();
      var children = function (rows, scope, parent) {
        return rows
          .filter(function (row) { return !row.deleted && row[scope] === parent; })
          .sort(function (a, b) { return a.position - b.position || a.seq - b.seq; });
      };
      if (mode === 'keep_notes') {
        var parent = project.parent_sync_id || null;
        var firstProject = nextPosition(db.noteProjects, 'parent_sync_id', parent);
        children(db.noteProjects, 'parent_sync_id', project.sync_id).forEach(function (row, offset) {
          row.parent_sync_id = parent;
          row.position = firstProject + offset;
        });
        var firstNote = nextPosition(db.notes, 'project_sync_id', parent);
        children(db.notes, 'project_sync_id', project.sync_id).forEach(function (row, offset) {
          row.project_sync_id = parent;
          row.position = firstNote + offset;
        });
        project.deleted = stamp;
        project.updated_at = stamp;
        return;
      }
      var queue = [project];
      while (queue.length) {
        var current = queue.pop();
        if (current.deleted) continue;
        queue.push.apply(queue, children(db.noteProjects, 'parent_sync_id', current.sync_id));
        children(db.notes, 'project_sync_id', current.sync_id).forEach(function (note) { tombstoneNote(note, stamp); });
        current.deleted = stamp;
        current.updated_at = stamp;
      }
    },
    list_notes: function () {
      return db.notes.filter(live)
        .sort(function (a, b) { return a.position - b.position || byText(a.title.toLowerCase(), b.title.toLowerCase()) || a.seq - b.seq; })
        .map(function (row) {
          return {
            sync_id: row.sync_id, project_sync_id: projectOf(row), title: row.title,
            snippet: plainSnippet(row.body.slice(0, 1200), SNIPPET), position: row.position,
            created_at: row.created_at, updated_at: row.updated_at,
          };
        });
    },
    get_note: function (args) {
      var row = liveNote(text(arg(args, 'syncId')));
      if (!row) throw 'not_found';
      return noteView(row);
    },
    get_note_by_title: function (args) {
      var wanted = fold(arg(args, 'title'));
      if (!wanted) return null;
      var found = db.notes.filter(live)
        .sort(function (a, b) { return byText(b.updated_at, a.updated_at) || b.seq - a.seq; })
        .find(function (row) { return fold(row.title) === wanted; });
      return found ? noteView(found) : null;
    },
    create_note: function (args) {
      var base = cleanTitle(arg(args, 'title'));
      var body = text(arg(args, 'body'));
      if (!base || body.length > 2 * 1024 * 1024) throw 'invalid';
      var project = optionalId(arg(args, 'projectSyncId'));
      if (project && !liveProject(project)) throw 'not_found';
      var stamp = nowIso();
      var row = {
        seq: nextId('notes'), sync_id: uuid(), project_sync_id: project, title: uniqueTitle(base), body: body,
        position: nextPosition(db.notes, 'project_sync_id', project), created_at: stamp, updated_at: stamp, deleted: false,
      };
      db.notes.push(row);
      return noteView(row);
    },
    update_note_body: function (args) {
      var body = text(arg(args, 'body'));
      if (body.length > 2 * 1024 * 1024) throw 'invalid';
      var row = liveNote(text(arg(args, 'syncId')));
      if (!row) throw 'not_found';
      if (row.body !== body) {
        row.body = body;
        row.updated_at = nowIso();
      }
      return { updated_at: row.updated_at };
    },
    rename_note: function (args) {
      var title = cleanTitle(arg(args, 'title'));
      if (!title) throw 'invalid';
      var row = liveNote(text(arg(args, 'syncId')));
      if (!row) throw 'not_found';
      var old = fold(row.title);
      if (fold(title) === old) {
        row.title = title;
        return { title: title, relinked: 0 };
      }
      var taken = db.notes.some(function (other) { return !other.deleted && other !== row && fold(other.title) === fold(title); });
      if (taken) throw 'note_title_taken';
      row.title = title;
      row.updated_at = nowIso();
      var relinked = 0;
      db.notes.filter(live).forEach(function (other) {
        if (other.body.indexOf('[[') === -1) return;
        var rewritten = rewriteLinks(other.body, old, title);
        if (rewritten == null) return;
        other.body = rewritten;
        other.updated_at = nowIso();
        if (other !== row) relinked += 1;
      });
      return { title: title, relinked: relinked };
    },
    move_note: function (args) {
      var row = liveNote(text(arg(args, 'syncId')));
      if (!row) throw 'not_found';
      var project = optionalId(arg(args, 'projectSyncId'));
      if (project && !liveProject(project)) throw 'not_found';
      row.project_sync_id = project;
      place(db.notes, 'project_sync_id', project, row, arg(args, 'position'));
    },
    delete_note: function (args) {
      var row = liveNote(text(arg(args, 'syncId')));
      if (!row) throw 'not_found';
      tombstoneNote(row, nowIso());
    },
    restore_note: function (args) {
      var syncId = text(arg(args, 'syncId'));
      var row = db.notes.find(function (item) { return item.sync_id === syncId; });
      if (!row) throw 'not_found';
      if (!row.deleted) return noteView(row);
      var deletedAt = row.deleted;
      row.title = uniqueTitle(cleanTitle(row.title) || 'Note');
      row.deleted = false;
      row.updated_at = nowIso();
      db.noteImages.forEach(function (image) {
        if (image.note_sync_id === syncId && image.deleted && image.deleted >= deletedAt) image.deleted = false;
      });
      return noteView(row);
    },
    search_notes: function (args) { return searchNotes(arg(args, 'query'), arg(args, 'limit')); },
    get_note_backlinks: function (args) {
      var note = liveNote(text(arg(args, 'syncId')));
      if (!note) throw 'not_found';
      var target = fold(note.title);
      return db.notes
        .filter(function (row) { return !row.deleted && row !== note && linksTo(row.body, target); })
        .sort(function (a, b) { return byText(b.updated_at, a.updated_at) || b.seq - a.seq; })
        .map(function (row) {
          var line = row.body.split('\n').find(function (candidate) { return linksTo(candidate, target); }) || row.body;
          return { sync_id: row.sync_id, title: row.title, snippet: plainSnippet(line, SNIPPET) };
        });
    },
    save_note_image: function (args) {
      var width = int(arg(args, 'width'), -1);
      var height = int(arg(args, 'height'), -1);
      var mime = text(arg(args, 'mime'));
      if (width < 0 || width > 100000 || height < 0 || height > 100000) throw 'invalid';
      if (mime !== 'image/webp' && mime !== 'image/png') throw 'invalid';
      var data = imagePayload(arg(args, 'dataBase64'));
      var noteId = text(arg(args, 'noteSyncId'));
      if (!liveNote(noteId)) throw 'not_found';
      var row = { sync_id: uuid(), note_sync_id: noteId, mime: mime, data_base64: data, deleted: false };
      db.noteImages.push(row);
      return { sync_id: row.sync_id };
    },
    get_note_image: function (args) {
      var syncId = text(arg(args, 'syncId'));
      var row = db.noteImages.find(function (item) { return item.sync_id === syncId; });
      return row ? { mime: row.mime, data_base64: row.data_base64 } : null;
    },
    list_note_images_to_upload: emptyList,
    list_note_images_to_download: emptyList,
    mark_note_image_uploaded: nothing,
    store_note_image_bytes: nothing,

    // Countdowns
    list_countdowns: function () {
      return db.countdowns.filter(live)
        .sort(function (a, b) { return byText(a.date, b.date) || a.seq - b.seq; })
        .map(countdownView);
    },
    add_countdown: function (args) {
      var input = countdownInput(args);
      var row = {
        seq: nextId('countdowns'), sync_id: uuid(), title: input.title, date: input.date, yearly: input.yearly,
        started_on: today(), source: 'manual', deleted: false,
      };
      db.countdowns.push(row);
      return countdownView(row);
    },
    update_countdown: function (args) {
      var input = countdownInput(args);
      var row = liveCountdown(text(arg(args, 'syncId')));
      if (row.source === 'google') throw 'read_only';
      row.title = input.title;
      row.date = input.date;
      row.yearly = input.yearly;
      return countdownView(row);
    },
    delete_countdown: function (args) {
      var row = liveCountdown(text(arg(args, 'syncId')));
      row.deleted = true;
      return countdownView(row);
    },
    restore_countdown: function (args) {
      var syncId = text(arg(args, 'syncId'));
      var row = db.countdowns.find(function (item) { return item.deleted && item.sync_id === syncId; });
      if (!row) throw 'not_found';
      row.deleted = false;
      return countdownView(row);
    },

    // Cloud sync: signed out, nothing to exchange
    get_sync_snapshot: emptyList,
    apply_sync_rows: function () { return { applied: 0, rejected: [] }; },
    rename_sync_ids: nothing,
    get_local_stats: function () {
      return {
        day_counter: db.dayCounter.count, tasks: db.tasks.filter(live).length, schedule_slots: db.slots.filter(live).length,
        focus_sessions: liveSessions().length, daily_logs: db.logs.filter(live).length, daily_history: db.history.size,
        custom_quotes: db.quotes.filter(live).length,
        custom_presets: db.presets.filter(function (row) { return !row.deleted && row.is_custom; }).length,
      };
    },
    bulk_replace_custom_presets: function (args) {
      db.presets.forEach(function (row) { if (row.is_custom) row.deleted = true; });
      (arg(args, 'presets') || []).forEach(function (item) {
        commands.add_focus_preset({ name: item.name, workMinutes: item.work_minutes, breakMinutes: item.break_minutes, rounds: item.rounds });
      });
    },
    bulk_replace_custom_quotes: function (args) {
      db.quotes.forEach(function (row) { row.deleted = true; });
      (arg(args, 'quotes') || []).forEach(function (item) { commands.add_custom_quote({ quote: item.quote, author: item.author }); });
    },
    bulk_replace_daily_logs: function (args) {
      db.logs.forEach(function (row) { row.deleted = true; });
      (arg(args, 'logs') || []).forEach(function (item) {
        commands.add_log({ date: item.date, content: item.content, mood: item.mood, createdAt: item.created_at });
      });
    },
    bulk_replace_focus_sessions: function (args) {
      db.sessions.forEach(function (row) { row.deleted = true; });
      (arg(args, 'sessions') || []).forEach(function (item) {
        var row = insertSession(item.duration_minutes, item.preset_name, item.completed_at, item.task_type, item.task_sync_id, item.distractions);
        row.quality = item.quality == null ? null : int(item.quality);
      });
    },

    // The machine: none of these reach it
    detect_install_source: function () { return { kind: 'unknown', managed: false, package: null }; },
    widget_layer_mode: function () { return false; },
    widget_set_hit_area: function () { return false; },
    widget_raise: nothing,
    widget_set_bounds: nothing,
    widget_layer_move: nothing,
    blocker_clean: function (args) {
      var apps = cleanBlockerApps(arg(args, 'apps'));
      var sites = cleanBlockerSites(arg(args, 'sites'));
      return { apps: apps[0], rejected_apps: apps[1], sites: sites[0], rejected_sites: sites[1] };
    },
    blocker_start_apps: nothing,
    blocker_stop_apps: nothing,
    // The app then says the sites were not blocked, which is true here.
    blocker_set_sites: function (args) {
      var sites = arg(args, 'sites') || [];
      return sites.length ? { sites: 'error', error: 'websites cannot be blocked from a browser page' } : { sites: 'none', error: null };
    },
    blocker_hosts_status: function () { return { present: false, hosts: [] }; },
    blocker_running_apps: emptyList,

    // Tauri's own plugins
    'plugin:event|listen': function (args) {
      var id = ++eventCount;
      if (!eventListeners.has(args.event)) eventListeners.set(args.event, new Map());
      eventListeners.get(args.event).set(id, args.handler);
      return id;
    },
    'plugin:event|unlisten': function (args) { unlisten(args.event, args.eventId); },
    'plugin:event|emit': emitEvent,
    'plugin:event|emit_to': emitEvent,
    'plugin:app|version': function () { return APP_VERSION; },
    'plugin:app|name': function () { return 'Manager'; },
    'plugin:app|identifier': function () { return 'com.manager.productivity'; },
    'plugin:app|tauri_version': function () { return '2'; },
    'plugin:window|get_all_windows': function () { return ['main']; },
    'plugin:webview|get_all_webviews': function () { return [{ label: 'main', windowLabel: 'main' }]; },
    'plugin:window|is_minimized': function () { return false; },
    'plugin:window|is_maximized': function () { return false; },
    'plugin:window|is_fullscreen': function () { return false; },
    'plugin:window|is_visible': function () { return true; },
    'plugin:window|is_focused': function () { return document.hasFocus(); },
    'plugin:window|is_decorated': function () { return true; },
    'plugin:window|is_resizable': function () { return true; },
    'plugin:window|scale_factor': function () { return window.devicePixelRatio || 1; },
    'plugin:window|title': function () { return document.title; },
    'plugin:window|inner_size': windowSize,
    'plugin:window|outer_size': windowSize,
    'plugin:window|inner_position': function () { return { x: 0, y: 0 }; },
    'plugin:window|outer_position': function () { return { x: 0, y: 0 }; },
    'plugin:window|available_monitors': emptyList,
    'plugin:autostart|is_enabled': function () { return db.autostart; },
    'plugin:autostart|enable': function () { db.autostart = true; },
    'plugin:autostart|disable': function () { db.autostart = false; },
    'plugin:updater|check': nothing,
    'plugin:notification|is_permission_granted': function () { return false; },
    'plugin:notification|request_permission': function () { return 'denied'; },
    'plugin:notification|get_pending': emptyList,
    'plugin:notification|get_active': emptyList,
    'plugin:notification|listChannels': emptyList,
    'plugin:manager-notifications|exact_alarm_permission': function () { return { required: false, granted: false }; },
    'plugin:manager-notifications|pending': emptyList,
    'plugin:manager-billing|products': function () { return { products: [] }; },
    'plugin:manager-billing|active': function () { return { purchases: [] }; },
    'plugin:manager-billing|purchase': function () { throw 'billing is unavailable in a browser page'; },
    'plugin:deep-link|get_current': nothing,
    'plugin:deep-link|is_registered': function () { return false; },
  };

  function logView(row) {
    return { id: row.id, date: row.date, content: row.content, mood: row.mood, created_at: row.created_at };
  }
  function windowSize() {
    var ratio = window.devicePixelRatio || 1;
    return { width: Math.round(window.innerWidth * ratio), height: Math.round(window.innerHeight * ratio) };
  }

  // Plugins whose remaining commands act on the machine (windows, external
  // links, the updater, notifications, purchases…): they do nothing here.
  var INERT_PLUGINS = [
    'window', 'webview', 'app', 'event', 'opener', 'updater', 'process', 'deep-link', 'autostart',
    'notification', 'manager-notifications', 'manager-billing', 'resources', 'menu', 'tray', 'image',
  ];
  var warned = new Set();

  function invoke(command, args) {
    return new Promise(function (resolve, reject) {
      var name = String(command);
      var handler = Object.prototype.hasOwnProperty.call(commands, name) ? commands[name] : null;
      if (!handler) {
        var plugin = /^plugin:([^|]+)\|/.exec(name);
        if (!(plugin && INERT_PLUGINS.indexOf(plugin[1]) !== -1) && !warned.has(name)) {
          warned.add(name);
          console.warn('[manager shim] unknown command: ' + name);
        }
        resolve(null);
        return;
      }
      var result;
      try {
        // Arguments and results cross a JSON boundary in the real app.
        result = handler(args && typeof args === 'object' ? JSON.parse(JSON.stringify(args)) : {});
      } catch (error) {
        if (typeof error === 'string') {
          reject(error);
        } else {
          console.error('[manager shim] ' + name, error);
          reject(String((error && error.message) || error));
        }
        return;
      }
      resolve(result === undefined || result === null ? null : JSON.parse(JSON.stringify(result)));
    });
  }

  window.__TAURI_INTERNALS__ = {
    invoke: invoke,
    transformCallback: transformCallback,
    runCallback: runCallback,
    unregisterCallback: function (id) { callbacks.delete(id); },
    callbacks: callbacks,
    convertFileSrc: function (filePath) { return String(filePath); },
    metadata: {
      currentWindow: { label: 'main' },
      currentWebview: { windowLabel: 'main', label: 'main' },
    },
    plugins: {},
  };
  window.__TAURI_EVENT_PLUGIN_INTERNALS__ = { unregisterListener: unlisten };
})();
