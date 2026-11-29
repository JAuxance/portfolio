// Stand-in for the Rust side of Inigmah's desktop GUI (Tauri 2), so its real
// front end can run in an ordinary browser page:
//
//   /embedded/inigmah/index.html?lang=fr|en&demo=<scenario>&theme=dark|light|<id>
//
// Inigmah's UI reaches Rust through two globals only, `__TAURI__.core.invoke`
// and `__TAURI__.event.listen` (its ui/js/api.js). This file defines both.
// sync.mjs copies it next to the UI and loads it with one <script> tag placed
// before main.js; nothing else in Inigmah's files is touched.
//
// What a visitor sees is Inigmah's own demo mode (its ui/js/demo.js): a scripted
// agent turn replayed without any model. The command `dev_demo` switches it on.
//
// Rules followed here:
//   - nothing leaves the page: no request, no file, no key, no login, no URL opened;
//   - no personal data is invented: lists that would hold the user's sessions,
//     usage, quota, skills or servers are empty; the providers are the ones a
//     fresh install lists, none of them installed, except the one the scripted
//     turn names (`claude`), shown as in use;
//   - settings can be changed, in memory only, so the screens respond;
//   - a command that would act on the machine is refused with one sentence
//     saying so (UNAVAILABLE below), which the UI shows where it shows errors;
//   - an unknown command logs one console.warn with its name and answers null.
//
// Inigmah's repository is private and this one is public: only the shapes of
// the answers are written here. Texts that belong to Inigmah (version,
// repository address, model descriptions) are read from its source by sync.mjs
// and arrive as data- attributes on the <script> tag, in the gitignored copy.

(function () {
  'use strict';

  // Stopgap for a fault in Inigmah's own stylesheet, to be removed once the copy is made from a
  // commit that has the owner's fix (he says it is fixed in his working copy; `main` on GitHub,
  // be26aa8 of 2026-11-14, which this copy comes from, still has it). Above the input, in a
  // conversation, `#dock::before` fades the messages into `var(--bg)`, one flat colour, while
  // themes such as Pink paint the window with a gradient and a figure: the fade shows as a
  // lighter strip across the whole window. Without it the messages simply end at the input.
  var strip = document.createElement('style');
  strip.textContent = 'body:not(.home) #dock::before { background: none !important; }';
  document.documentElement.appendChild(strip);

  // Dark Reader stays out of this page: it would repaint an interface that
  // already has its own themes. Its own source removes its work from a page
  // that carries this tag (darkreader/src/inject/dynamic-theme/index.ts).
  if (!document.querySelector('meta[name="darkreader-lock"]')) {
    var lock = document.createElement('meta');
    lock.name = 'darkreader-lock';
    document.head.appendChild(lock);
  }

  if (window.__TAURI__) return; // inside the real application: nothing to stand in for

  // ------------------------------------------------------------------ storage

  // Inigmah remembers a few interface choices (zoom, density, sidebar, aurora)
  // in localStorage. Here that would be the visitor's browser, under this
  // site's name: they are kept in memory instead, so nothing outlives the visit.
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
      console.warn('[inigmah shim] ' + name + ' could not be replaced', error);
    }
  });

  // ------------------------------------------------------------ page options

  var script = document.currentScript;
  var injected = (script && script.dataset) || {};
  var params = new URLSearchParams(window.location.search);

  /** `[ui] lang` as the settings screen shows it: `fr`, `en` or `auto`. */
  var langSetting = params.get('lang') === 'en' ? 'en' : 'fr';
  function resolveLang(setting) {
    if (setting === 'auto') return /^fr\b/i.test(navigator.language || '') ? 'fr' : 'en';
    return setting === 'en' ? 'en' : 'fr';
  }
  var lang = resolveLang(langSetting);
  function tr(en, fr) {
    return lang === 'fr' ? fr : en;
  }

  /**
   * What `dev_demo` answers: the value Inigmah reads from INIGMAH_GUI_DEMO in a
   * debug build. `1` replays the scripted turn; the other values are the fixed
   * screens listed in Inigmah's ui/js/demo.js. `?demo=off` leaves the plain
   * welcome screen. A `+` in a URL arrives as a space: put it back.
   */
  var demoParam = (params.get('demo') || '1').trim().replace(/ /g, '+');
  var demo = /^(0|off|none|false)$/i.test(demoParam) ? null : demoParam;

  /** `?theme=dark|light` pins the mode; any other value is a theme id of Inigmah's own collection. */
  var themeParam = (params.get('theme') || '').trim();
  var forcedDark = themeParam === 'dark' ? true : themeParam === 'light' ? false : null;

  var UNAVAILABLE = function () {
    return tr(
      'Not available in the web demo: nothing is read from or written to this computer.',
      "Indisponible dans la démo web : rien n'est lu ni écrit sur cet ordinateur.",
    );
  };

  // ------------------------------------------------------- inside an <iframe>

  // A native window owns its focus and its scrolling; a frame shares both with
  // the page around it. Until the visitor clicks or types in the frame, the app
  // must not pull the keyboard focus to itself, and it must never scroll the
  // host page. Losing focus to the host page is not "the window went to the
  // background" either: the app pauses its animations on `blur`, so that event
  // stops here.
  var framed = true;
  try {
    framed = window.self !== window.top;
  } catch (e) {
    framed = true;
  }
  if (framed) {
    // View Transitions are switched off in a frame: Chromium 159 kills the
    // renderer ("Page crashed", nothing in the console) when a document inside
    // an <iframe> starts one while a composited animation is running, which is
    // the case each time this app does it (pulsing activity mark, glow around
    // the composer, hover on a button). Seen headless and in a visible window;
    // the same page opened on its own is fine, and so is Chromium 156. A few
    // lines reproduce it without Inigmah: an element with a running `transform`
    // animation and one call to `document.startViewTransition()`, loaded in an
    // <iframe>.
    // The app tests `typeof document.startViewTransition` before each morph
    // (its ui/js/motion.js) and otherwise plays its plain entrance animations,
    // as it already does under WebKitGTK on Linux.
    document.startViewTransition = undefined;

    var engaged = false;
    ['pointerdown', 'keydown', 'touchstart'].forEach(function (type) {
      window.addEventListener(type, function () { engaged = true; }, { capture: true, passive: true });
    });
    window.addEventListener('blur', function (event) {
      if (event.target !== window) return;
      engaged = false;
      event.stopImmediatePropagation();
    }, true);
    document.hasFocus = function () { return !document.hidden; };

    // Focus. Three ways lead into the frame without the visitor: a script
    // calling focus(), the `autofocus` attribute (the composer has it, and the
    // browser then scrolls the host page down to the frame), and a dialog
    // opened by a demo screen, which focuses its first control.
    var nativeFocus = HTMLElement.prototype.focus;
    HTMLElement.prototype.focus = function (options) {
      if (engaged) nativeFocus.call(this, options);
    };

    // The browser's autofocus pass skips an inert element: hold each one until
    // that pass is over (two frames after the page has loaded), then release it.
    var held = new WeakSet();
    new MutationObserver(function () {
      if (engaged) return;
      Array.prototype.forEach.call(document.querySelectorAll('[autofocus]'), function (element) {
        if (held.has(element)) return;
        held.add(element);
        element.inert = true;
        var release = function () {
          requestAnimationFrame(function () {
            requestAnimationFrame(function () { element.inert = false; });
          });
        };
        if (document.readyState === 'complete') release();
        else window.addEventListener('load', release, { once: true });
      });
    }).observe(document, { childList: true, subtree: true });

    // Opening a dialog focuses a control in it and scrolls every page above to
    // show it: the pages above go back where they were, before anything is drawn.
    ['show', 'showModal'].forEach(function (method) {
      var open = HTMLDialogElement.prototype[method];
      HTMLDialogElement.prototype[method] = function () {
        if (engaged) return open.apply(this, arguments);
        var above = [];
        try {
          for (var host = window; host !== host.top;) {
            host = host.parent;
            above.push([host, host.scrollX, host.scrollY]);
          }
        } catch (e) { /* a host from another origin cannot be read */ }
        var result = open.apply(this, arguments);
        above.forEach(function (entry) {
          try {
            entry[0].scrollTo({ left: entry[1], top: entry[2], behavior: 'instant' });
          } catch (e) { /* same */ }
        });
        return result;
      };
    });

    // Whatever focus still lands here before the visitor does is handed back.
    document.addEventListener('focusin', function (event) {
      if (engaged || (navigator.userActivation && navigator.userActivation.isActive)) return;
      if (event.target && event.target.blur) event.target.blur();
      try {
        if (window.frameElement) window.frameElement.blur();
      } catch (e) { /* a host from another origin: nothing more to do */ }
    }, true);

    // scrollIntoView() also scrolls every page above (the app calls it when an
    // approval is asked, in the middle of the scripted turn): same effect on the
    // scrolling boxes of this document only.
    Element.prototype.scrollIntoView = function (arg) {
      var options = arg && typeof arg === 'object' ? arg : {};
      var block = options.block || (arg === false ? 'end' : 'start');
      var behavior = options.behavior === 'smooth' ? 'smooth' : 'auto';
      for (var box = this.parentElement; box; box = box.parentElement) {
        if (box.scrollHeight <= box.clientHeight + 1) continue;
        var overflow = getComputedStyle(box).overflowY;
        if (overflow !== 'auto' && overflow !== 'scroll') continue;
        var mine = this.getBoundingClientRect();
        var theirs = box.getBoundingClientRect();
        var above = mine.top - theirs.top - box.clientTop;
        var below = mine.bottom - theirs.top - box.clientTop - box.clientHeight;
        var delta = 0;
        if (block === 'start') delta = above;
        else if (block === 'end') delta = below;
        else if (block === 'center') delta = above - (box.clientHeight - mine.height) / 2;
        else if (above < 0) delta = above;
        else if (below > 0) delta = Math.min(below, above);
        if (delta) box.scrollBy({ top: delta, behavior: behavior });
      }
    };
  }

  // ---------------------------------------------------------------- markdown

  // `render_markdown` is Rust (pulldown-cmark with tables, strikethrough and
  // task lists; raw HTML shown as text; links limited to http, https, mailto
  // and anchors). Same output for what an agent writes: paragraphs, headings,
  // lists, fenced code, quotes, tables, emphasis, code spans, links.

  function esc(text) {
    return text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
  }

  /** `url` is already HTML-escaped. */
  function safeUrl(url) {
    return /^\s*(https?:\/\/|mailto:|#)/i.test(url) ? url : '';
  }

  function inline(source) {
    var stash = [];
    function keep(html) {
      stash.push(html);
      return '\u0000' + (stash.length - 1) + '\u0000';
    }
    var s = source;
    s = s.replace(/(`+)([\s\S]*?[^`])\1(?!`)/g, function (all, ticks, code) {
      var body = code.replace(/\n/g, ' ');
      if (/^ .* $/.test(body) && body.trim()) body = body.slice(1, -1);
      return keep('<code>' + esc(body) + '</code>');
    });
    s = s.replace(/\\\n/g, function () { return keep('<br />\n'); });
    s = s.replace(/\\([!-\/:-@\[-`{-~])/g, function (all, ch) { return keep(esc(ch)); });
    s = s.replace(/<((?:https?:\/\/|mailto:)[^\s<>]+)>/g, function (all, url) {
      return keep('<a href="' + esc(url) + '">' + esc(url) + '</a>');
    });
    s = esc(s);
    s = s.replace(/!\[([^\]]*)\]\(\s*([^\s()]*)(?:\s+&quot;([\s\S]*?)&quot;)?\s*\)/g, function (all, alt, url, title) {
      return keep('<img src="' + safeUrl(url) + '" alt="' + alt + '"' + (title ? ' title="' + title + '"' : '') + ' />');
    });
    s = s.replace(
      /\[((?:[^\[\]]|\[[^\[\]]*\])*)\]\(\s*([^\s()]*(?:\([^\s()]*\)[^\s()]*)*)(?:\s+&quot;([\s\S]*?)&quot;)?\s*\)/g,
      function (all, text, url, title) {
        return keep('<a href="' + safeUrl(url) + '"' + (title ? ' title="' + title + '"' : '') + '>') + text + keep('</a>');
      },
    );
    s = s.replace(/\*\*(?=\S)([\s\S]*?\S)\*\*/g, '<strong>$1</strong>');
    s = s.replace(/(^|[^\p{L}\p{N}_])__(?=\S)([\s\S]*?\S)__(?![\p{L}\p{N}_])/gu, '$1<strong>$2</strong>');
    s = s.replace(/\*(?=[^\s*])([^*]*?[^\s*])\*/g, '<em>$1</em>');
    s = s.replace(/(^|[^\p{L}\p{N}_])_(?=[^\s_])([^_]*?[^\s_])_(?![\p{L}\p{N}_])/gu, '$1<em>$2</em>');
    s = s.replace(/~~(?=\S)([\s\S]*?\S)~~/g, '<del>$1</del>');
    s = s.replace(/ {2,}\n/g, '<br />\n').replace(/[ \t]+\n/g, '\n').replace(/\n[ \t]+/g, '\n');
    for (var pass = 0; pass < 3 && s.indexOf('\u0000') !== -1; pass++) {
      s = s.replace(/\u0000(\d+)\u0000/g, function (all, index) { return stash[Number(index)]; });
    }
    return s;
  }

  var FENCE = /^ {0,3}(`{3,}|~{3,})[ \t]*([^\s`]*)[^`]*$/;
  var HEADING = /^ {0,3}(#{1,6})(?:[ \t]+(.*?))?(?:[ \t]+#+)?[ \t]*$/;
  var RULE = /^ {0,3}([-*_])(?:[ \t]*\1){2,}[ \t]*$/;
  var QUOTE = /^ {0,3}>/;
  var ITEM = /^( {0,3})([-*+]|\d{1,9}[.)])(?:( +)(.*)|$)/;
  var TABLE_RULE = /^ {0,3}\|?[ \t]*:?-+:?[ \t]*(\|[ \t]*:?-+:?[ \t]*)*\|?[ \t]*$/;

  function startsBlock(line) {
    return FENCE.test(line) || HEADING.test(line) || RULE.test(line) || QUOTE.test(line) || ITEM.test(line);
  }

  function tableCells(row) {
    return row.replace(/\\\|/g, '\u0001').trim().replace(/^\|/, '').replace(/\|$/, '').split('|')
      .map(function (cell) { return cell.replace(/\u0001/g, '|').trim(); });
  }

  /** One list starting at `lines[start]`; returns [html, index of the first line after it]. */
  function list(lines, start) {
    var first = ITEM.exec(lines[start]);
    var ordered = /\d/.test(first[2]);
    var mark = first[2].slice(-1);
    var items = [];
    var i = start;
    while (i < lines.length) {
      var m = ITEM.exec(lines[i]);
      if (!m || RULE.test(lines[i]) || /\d/.test(m[2]) !== ordered || m[2].slice(-1) !== mark) break;
      var gap = m[3] ? (m[3].length > 4 ? 1 : m[3].length) : 1;
      var offset = m[1].length + m[2].length + gap;
      var body = [m[4] === undefined ? '' : (m[3].length > 4 ? m[3].slice(1) : '') + m[4]];
      var blanks = 0;
      i++;
      while (i < lines.length) {
        var line = lines[i];
        if (!line.trim()) {
          blanks++;
          body.push('');
          i++;
          continue;
        }
        var indent = /^ */.exec(line)[0].length;
        if (indent >= offset) body.push(line.slice(offset));
        else if (blanks === 0 && !startsBlock(line)) body.push(line.trim());
        else break;
        blanks = 0;
        i++;
      }
      var trailing = 0;
      while (body.length > 1 && body[body.length - 1] === '') {
        body.pop();
        trailing++;
      }
      var spaced = body.some(function (text, k) { return text === '' && k + 1 < body.length && /^\S/.test(body[k + 1]); });
      items.push({ body: body, trailing: trailing, spaced: spaced });
    }
    var loose = items.some(function (item, k) { return item.spaced || (item.trailing > 0 && k < items.length - 1); });
    var html = items.map(function (item) {
      var box = '';
      var task = /^\[([ xX])\][ \t]+/.exec(item.body[0]);
      if (task) {
        item.body[0] = item.body[0].slice(task[0].length);
        box = '<input disabled="" type="checkbox"' + (task[1] === ' ' ? '' : ' checked=""') + '/>\n';
      }
      var content = blocks(item.body, !loose);
      return loose ? '<li>\n' + box + content + '</li>\n' : '<li>' + box + content + '</li>\n';
    }).join('');
    var number = ordered ? parseInt(first[2], 10) : 1;
    var open = ordered ? (number === 1 ? '<ol>' : '<ol start="' + number + '">') : '<ul>';
    return [open + '\n' + html + (ordered ? '</ol>' : '</ul>') + '\n', i];
  }

  /** `tight`: inside a tight list item, where a paragraph has no <p>. */
  function blocks(lines, tight) {
    var out = '';
    var para = [];
    function block(html) {
      if (out && out.charAt(out.length - 1) !== '\n') out += '\n';
      out += html;
    }
    function flush() {
      if (!para.length) return;
      var body = inline(para.join('\n').trim());
      para = [];
      if (tight) block(body);
      else block('<p>' + body + '</p>\n');
    }
    var i = 0;
    while (i < lines.length) {
      var line = lines[i];
      var m;
      if (!line.trim()) {
        flush();
        i++;
        continue;
      }
      if ((m = FENCE.exec(line))) {
        flush();
        var close = new RegExp('^ {0,3}' + m[1].charAt(0) + '{' + m[1].length + ',}[ \\t]*$');
        var code = [];
        i++;
        while (i < lines.length && !close.test(lines[i])) code.push(lines[i++]);
        i++; // the closing fence, or the end of a text still being streamed
        block('<pre><code' + (m[2] ? ' class="language-' + esc(m[2]) + '"' : '') + '>' + esc(code.join('\n')) + (code.length ? '\n' : '') + '</code></pre>\n');
        continue;
      }
      if ((m = HEADING.exec(line))) {
        flush();
        block('<h' + m[1].length + '>' + inline((m[2] || '').trim()) + '</h' + m[1].length + '>\n');
        i++;
        continue;
      }
      if (para.length && /^ {0,3}(=+|-+)[ \t]*$/.test(line)) {
        var level = line.trim().charAt(0) === '=' ? 1 : 2;
        var title = inline(para.join('\n').trim());
        para = [];
        block('<h' + level + '>' + title + '</h' + level + '>\n');
        i++;
        continue;
      }
      if (RULE.test(line)) {
        flush();
        block('<hr />\n');
        i++;
        continue;
      }
      if (QUOTE.test(line)) {
        flush();
        var quoted = [];
        while (i < lines.length && (QUOTE.test(lines[i]) || (lines[i].trim() && quoted.length && !startsBlock(lines[i])))) {
          quoted.push(lines[i].replace(/^ {0,3}> ?/, ''));
          i++;
        }
        block('<blockquote>\n' + blocks(quoted, false) + '</blockquote>\n');
        continue;
      }
      if ((m = ITEM.exec(line)) && (!para.length || (m[4] && (!/\d/.test(m[2]) || parseInt(m[2], 10) === 1)))) {
        flush();
        var made = list(lines, i);
        block(made[0]);
        i = made[1];
        continue;
      }
      if (!para.length && line.indexOf('|') !== -1 && i + 1 < lines.length && TABLE_RULE.test(lines[i + 1]) && lines[i + 1].indexOf('-') !== -1) {
        var head = tableCells(line);
        var rule = tableCells(lines[i + 1]);
        if (head.length === rule.length) {
          var align = rule.map(function (cell) {
            var left = cell.charAt(0) === ':';
            var right = cell.charAt(cell.length - 1) === ':';
            var side = left && right ? 'center' : right ? 'right' : left ? 'left' : '';
            return side ? ' style="text-align: ' + side + '"' : '';
          });
          var table = '<table><thead><tr>' + head.map(function (cell, k) { return '<th' + align[k] + '>' + inline(cell) + '</th>'; }).join('') + '</tr></thead><tbody>\n';
          i += 2;
          while (i < lines.length && lines[i].trim() && lines[i].indexOf('|') !== -1) {
            var row = tableCells(lines[i]);
            table += '<tr>' + head.map(function (unused, k) { return '<td' + align[k] + '>' + inline(row[k] || '') + '</td>'; }).join('') + '</tr>\n';
            i++;
          }
          block(table + '</tbody></table>\n');
          continue;
        }
      }
      para.push(line.replace(/^ +/, ''));
      i++;
    }
    flush();
    return out;
  }

  function renderMarkdown(text) {
    return blocks(String(text == null ? '' : text).replace(/\r\n?/g, '\n').replace(/\u0000/g, '').split('\n'), false);
  }

  // ------------------------------------------------------------ fixed shapes

  // A machine with nothing on it, and the folder name Inigmah's own demo data
  // uses for a project (`/home/demo/inigmah`).
  var HOME = '/home/demo';
  var CONFIG_DIR = HOME + '/.config/inigmah';
  var CONFIG_FILE = CONFIG_DIR + '/config.toml';
  var DATA_DIR = HOME + '/.local/share/inigmah';
  var WORK_DIR = HOME + '/inigmah';
  var DEMO_PROVIDER = 'claude';

  var KEY_ENV = { openai: 'OPENAI_API_KEY', gemini: 'GEMINI_API_KEY', openrouter: 'OPENROUTER_API_KEY' };
  // Official command-line agents: display name, and the install command the UI shows when one is missing.
  var CLI = {
    claude_cli: ['Claude Code', 'claude', 'npm install -g @anthropic-ai/claude-code'],
    codex_cli: ['Codex', 'codex', 'npm install -g @openai/codex'],
    copilot_cli: ['GitHub Copilot', 'copilot', 'npm install -g @github/copilot'],
    gemini_cli: ['Gemini CLI', 'gemini', 'npm install -g @google/gemini-cli'],
    qwen_cli: ['Qwen Code', 'qwen', 'npm install -g @qwen-code/qwen-code'],
  };
  var CLAUDE_MODELS = ['haiku', 'sonnet', 'opus'];

  function providerRow(name, kind, model, baseUrl, inFile) {
    var needsKey = Object.prototype.hasOwnProperty.call(KEY_ENV, kind);
    return {
      name: name,
      kind: kind,
      model: model,
      base_url: baseUrl,
      in_file: inFile,
      needs_key: needsKey,
      key_env: needsKey ? KEY_ENV[kind] : null,
      key: needsKey ? { present: false, source: null, in_keyring: false } : null,
      remote: kind !== 'ollama',
      context_window: kind === 'ollama' ? 16384 : 128000,
    };
  }

  /** `get_settings`: the default configuration, no config file yet. */
  var settings = {
    config_file: CONFIG_FILE,
    config_exists: false,
    default_provider: 'auto',
    providers: [
      providerRow('claude', 'claude_cli', null, null, true),
      providerRow('ollama', 'ollama', 'qwen3', 'http://127.0.0.1:11434', true),
      providerRow('openai', 'openai', null, null, false),
      providerRow('gemini', 'gemini', null, null, false),
      providerRow('openrouter', 'openrouter', null, null, false),
      providerRow('codex', 'codex_cli', null, null, false),
      providerRow('copilot', 'copilot_cli', null, null, false),
      providerRow('gemini-cli', 'gemini_cli', null, null, false),
      providerRow('qwen', 'qwen_cli', null, null, false),
    ],
    permissions: { approval: 'auto', sandbox: 'workspace-write', network: false, writable_roots: [], allow: [], deny: [], web_private_networks: false },
    subagents: { summarize: 'auto', delegate: 'auto', distill: 'auto', distill_threshold: 4000, memory: 'auto', small_model: 'auto', auto_order: ['local', 'subscription'] },
    notifications: { enabled: true, min_seconds: 20, only_unfocused: true },
    privacy: { mask_secrets: true, read_cli_defaults: true, read_claude_skills: true },
    budget: { daily_usd: null, session_usd: null, window_warn_pct: 80, window_pause_pct: 95 },
    skills: { disabled: [] },
    ui_theme: forcedDark === null && themeParam ? themeParam : 'auto',
  };
  var webSearch = { provider: 'auto', base_url: null };
  var EDITABLE = ['permissions', 'subagents', 'notifications', 'privacy', 'budget', 'skills'];

  function clone(value) {
    return JSON.parse(JSON.stringify(value));
  }

  function provider(name) {
    for (var k = 0; k < settings.providers.length; k++) if (settings.providers[k].name === name) return settings.providers[k];
    return null;
  }

  /** `set_setting`: same dotted keys as the config file, kept in memory. */
  function setSetting(key, value) {
    var path = String(key).split('.');
    if (path.some(function (part) { return part === '__proto__' || part === 'constructor' || part === 'prototype'; })) return clone(settings);
    if (key === 'default_provider') settings.default_provider = value == null ? 'auto' : String(value);
    else if (key === 'ui.theme') settings.ui_theme = value == null ? 'auto' : String(value);
    else if (path[0] === 'providers' && path.length === 3 && path[2] === 'model') {
      var row = provider(path[1]);
      if (row) row.model = value == null || value === '' ? null : String(value);
    } else if (EDITABLE.indexOf(path[0]) !== -1 && path.length === 2) {
      if (value == null && path[0] === 'subagents') delete settings[path[0]][path[1]];
      else settings[path[0]][path[1]] = value;
    }
    return clone(settings);
  }

  function modelsOf(row) {
    return row.kind === 'claude_cli' ? CLAUDE_MODELS.slice() : row.model ? [row.model] : [];
  }

  /** Model descriptions come from Inigmah's own locale files, through sync.mjs; without them, names only. */
  function modelDetails(row) {
    var texts = {};
    try {
      texts = (JSON.parse(injected.claudeModels || '{}') || {})[lang] || {};
    } catch (e) {
      texts = {};
    }
    if (row.kind !== 'claude_cli') return [];
    return CLAUDE_MODELS.map(function (name) {
      return { name: name, detail: typeof texts[name] === 'string' ? texts[name] : null, local: false };
    });
  }

  /** One card of "models and agents": nothing is installed in a browser. */
  function overviewEntry(row, active) {
    var cli = CLI[row.kind];
    var agent = cli && row.kind !== 'claude_cli';
    var entry = {
      id: row.name,
      group: agent ? 'agent' : 'provider',
      name: agent ? cli[0] : row.name,
      kind: row.kind,
      version: null,
      model: row.model,
      model_source: null,
      detail: null,
      state: 'absent',
      missing: row.needs_key ? 'no_api_key' : 'not_installed',
      action: row.needs_key ? 'key' : 'install',
      loaded: null,
      setting: null,
      remote: row.remote,
      local_only: false,
      candidates: [],
    };
    if (row.name === DEMO_PROVIDER) {
      entry.state = active === row.name ? 'active' : 'available';
      entry.missing = null;
      entry.action = null;
    }
    return entry;
  }

  function subagentEntry(key, localOnly) {
    var setting = settings.subagents[key] || 'auto';
    var off = setting === 'off' || setting === 'none';
    // No `candidates`: the UI then lists the providers itself.
    return {
      id: 'sub:' + key,
      group: 'subagent',
      name: key,
      kind: 'subagent',
      version: null,
      model: null,
      model_source: null,
      detail: null,
      state: off ? 'off' : 'absent',
      missing: off ? null : 'not_installed',
      action: off ? null : 'setup',
      loaded: null,
      setting: setting,
      remote: false,
      local_only: localOnly,
    };
  }

  function modelsOverview(args) {
    var active = (args && args.active) || null;
    return settings.providers
      .map(function (row) { return overviewEntry(row, active); })
      .concat([
        subagentEntry('delegate', false),
        subagentEntry('summarize', false),
        subagentEntry('distill', true),
        subagentEntry('memory', true),
        subagentEntry('small_model', false),
      ]);
  }

  function totals() {
    return {
      usage: { input_tokens: 0, output_tokens: 0, cache_read_tokens: 0, cache_write_tokens: 0 },
      calls: 0,
      cost_usd: 0,
      local_processed: 0,
      local_saved: 0,
      distilled: 0,
      distilled_saved: 0,
      thinking_tokens: 0,
      model_turns: 0,
      cache_write_1h_tokens: 0,
      cache_hit_rate: null,
    };
  }

  function webSearchView() {
    return {
      provider: webSearch.provider,
      base_url: webSearch.base_url,
      engine: null,
      notes: [],
      key_present: false,
      providers: ['auto', 'off', 'brave', 'tavily', 'searxng', 'duckduckgo-html'],
    };
  }

  function mcpOverview() {
    return { servers: [], project_file: null, config_file: CONFIG_FILE };
  }

  // ------------------------------------------------------------------ events

  var listeners = new Map();

  function listen(event, handler) {
    if (!listeners.has(event)) listeners.set(event, new Set());
    listeners.get(event).add(handler);
    return Promise.resolve(function unlisten() {
      var set = listeners.get(event);
      if (set) set.delete(handler);
    });
  }

  function emit(event, payload) {
    var set = listeners.get(event);
    if (!set) return;
    Array.from(set).forEach(function (handler) {
      try {
        handler({ event: event, id: 0, payload: payload });
      } catch (error) {
        console.error(error);
      }
    });
  }

  /** An event of the agent core, on the stream the window listens to. */
  function core(event) {
    emit('inigmah://event', event);
  }

  // ----------------------------------------------------------------- session

  var session = null;
  var replyTimers = [];

  function cancelReply() {
    replyTimers.forEach(clearTimeout);
    replyTimers = [];
  }

  function sessionId() {
    var bytes = new Uint8Array(8);
    (window.crypto || window.msCrypto).getRandomValues(bytes);
    return 'demo-' + Array.from(bytes).map(function (b) { return ('0' + b.toString(16)).slice(-2); }).join('');
  }

  function openSession(args) {
    cancelReply();
    var wanted = args && args.provider ? provider(args.provider) : null;
    var row = wanted || provider(DEMO_PROVIDER);
    var models = modelsOf(row);
    session = {
      session_id: sessionId(),
      provider: row.name,
      provider_kind: row.kind,
      model: (args && args.model) || row.model || (row.kind === 'claude_cli' ? 'sonnet' : models[0] || ''),
      cwd: (args && args.cwd) || WORK_DIR,
      context_window: row.context_window,
      history: [],
      notes: [],
      remote: row.remote,
      models: models,
      title: null,
    };
    return clone(session);
  }

  /**
   * `send_op`. A message typed by the visitor cannot be answered: the turn opens,
   * then ends on the error a real session shows when no model can be reached.
   * The scripted turn itself never comes through here (demo.js feeds the window
   * directly), so Stop and the approval buttons have nothing to act on.
   */
  function sendOp(args) {
    var op = (args && args.op) || {};
    if (op.type === 'user_message') {
      cancelReply();
      replyTimers.push(setTimeout(function () { core({ type: 'turn_started' }); }, 250));
      replyTimers.push(setTimeout(function () {
        replyTimers = [];
        core({
          type: 'error',
          message: tr(
            'Web demo: no model is connected, this message was not sent anywhere.',
            "Démo web : aucun modèle n'est connecté, ce message n'a été envoyé nulle part.",
          ),
        });
        core({ type: 'turn_completed', stop_reason: 'error' });
      }, 1300));
    } else if (op.type === 'interrupt') {
      if (replyTimers.length) {
        cancelReply();
        core({ type: 'turn_completed', stop_reason: 'interrupted' });
      }
    } else if (op.type === 'set_model') {
      if (session) session.model = String(op.model);
      core({ type: 'model_changed', model: String(op.model) });
    } else if (op.type === 'set_mode') {
      core({ type: 'mode_changed', plan: !!op.plan });
    }
    return null;
  }

  // ---------------------------------------------------------------- commands

  function refuse() {
    return Promise.reject(UNAVAILABLE());
  }
  function nothing() {
    return null;
  }
  function empty() {
    return [];
  }

  var commands = {
    // session
    open_session: openSession,
    send_op: sendOp,
    check_secrets: nothing,
    undo: function () {
      return tr('Web demo: no file was changed, nothing to undo.', "Démo web : aucun fichier n'a été modifié, rien à annuler.");
    },
    dev_demo: function () { return demo; },
    mode_support: function () { return true; },
    render_markdown: function (args) { return renderMarkdown(args.text); },

    // window
    theme: function () { return { choice: settings.ui_theme, name: 'default', dark: forcedDark, vars: {} }; },
    ui_lang: function () { return lang; },
    ui_lang_setting: function () { return langSetting; },
    set_ui_lang: function (args) {
      if (['auto', 'en', 'fr'].indexOf(args.lang) === -1) return Promise.reject(tr('unknown language', 'langue inconnue'));
      langSetting = args.lang;
      lang = resolveLang(langSetting);
      return lang;
    },
    // Refused on purpose: the window then falls back on its own CSS zoom.
    set_zoom: function () { return Promise.reject('no native zoom in a browser page'); },

    // sessions on disk
    list_sessions: empty,
    rename_session: nothing,
    delete_session: nothing,
    export_session: nothing,
    pick_folder: nothing,
    check_folder: refuse,

    // settings
    get_settings: function () { return clone(settings); },
    set_setting: function (args) { return setSetting(args.key, args.value); },
    set_api_key: refuse,
    delete_api_key: function () { return { present: false, source: null, in_keyring: false }; },
    test_api_key: refuse,
    provider_status: function (args) {
      return {
        status: args.provider === DEMO_PROVIDER ? 'ok' : 'unknown',
        detail: tr('web demo, no model connected', 'démo web, aucun modèle connecté'),
      };
    },
    provider_models: function (args) {
      var row = provider(args.provider);
      return row ? modelsOf(row) : [];
    },
    provider_model_details: function (args) {
      var row = provider(args.provider);
      return row ? modelDetails(row) : [];
    },
    models_overview: modelsOverview,
    list_roles: function () {
      return { roles: [], warnings: [], global_dir: CONFIG_DIR + '/agents', project_dir: ((session && session.cwd) || WORK_DIR) + '/.inigmah/agents' };
    },
    notify_test: refuse,
    // The real answer is a list of checks run on the machine; one neutral line says why there is none.
    diagnostics: function () {
      return [{ title: tr('Web demo', 'Démo web'), items: [{ status: null, text: UNAVAILABLE() }] }];
    },
    about: function () {
      return {
        version: injected.appVersion || '?',
        os: 'web',
        arch: 'js',
        repository: injected.appRepository || '',
        config_file: CONFIG_FILE,
        data_dir: DATA_DIR,
      };
    },

    // usage and quota
    usage_summary: totals,
    economy: function () { return { session: totals(), total: totals() }; },
    usage_report: function (args) {
      return { period_days: Number(args.days) || 0, days: [], projects: [], providers: [], roles: [], sessions: [], quota: [] };
    },
    latest_quota: empty,
    bench_results: function (args) {
      var dir = args.dir && String(args.dir).trim();
      return { dir: dir || ((session && session.cwd) || WORK_DIR) + '/target/bench', files: [] };
    },

    // changes and snapshots
    session_changes: function () { return { base: null, files: [], git: false, branch: null, message: '', note: null }; },
    commit_changes: refuse,
    propose_commit_message: nothing,
    list_snapshots: empty,
    restore_snapshot: refuse,

    // composer
    list_files: empty,
    expand_mentions: function (args) { return { text: args.text, files: [], notes: [] }; },
    list_commands: empty,
    render_command: nothing,
    list_skills: function () { return { skills: [], warnings: [], config_dir: CONFIG_DIR + '/skills' }; },
    render_skill: nothing,
    trust_skill: nothing,
    create_skill: refuse,
    open_skill_file: nothing,
    read_image: refuse,
    capture_screen: refuse,
    image_support: function () { return true; },
    can_capture: function () { return false; },

    // local agents wizard
    setup_overview: function () {
      return {
        claude: { installed: true, ready: true, detail: '' },
        ollama: { installed: false, ready: false, detail: '' },
        claude_provider: 'claude',
        ollama_provider: 'ollama',
        proposal: null,
        can_setup: false,
      };
    },
    setup_scan: refuse,
    setup_run: refuse,
    setup_answer: nothing,
    setup_cancel: nothing,
    setup_marker: nothing,

    // memory
    memory_read: function (args) {
      if (args.scope !== 'user' && args.scope !== 'project') return Promise.reject(tr('unknown memory', 'mémoire inconnue'));
      var path = args.scope === 'user' ? CONFIG_DIR + '/INIGMAH.md' : ((session && session.cwd) || WORK_DIR) + '/.inigmah/memory.md';
      return { path: path, exists: false, content: '', max_tokens: 1500 };
    },
    memory_template: function () { return ''; },
    memory_write: refuse,

    // import
    import_scan: empty,
    import_run: refuse,

    // web search
    web_search_get: webSearchView,
    web_search_set: function (args) {
      webSearch.provider = String(args.provider);
      webSearch.base_url = args.baseUrl ? String(args.baseUrl) : null;
      return webSearchView();
    },
    web_search_key: refuse,

    // MCP servers
    mcp_overview: mcpOverview,
    mcp_add: refuse,
    mcp_test: refuse,
    mcp_trust: mcpOverview,
    mcp_suggestions: empty,

    // subscription command-line agents, Ollama
    cli_state: function (args) {
      var row = provider(args.provider);
      var cli = row && CLI[row.kind];
      if (!cli) return Promise.reject(tr('not a subscription provider', "ce n'est pas un fournisseur par abonnement"));
      return {
        state: row.name === DEMO_PROVIDER ? 'ok' : 'missing',
        detail: '',
        display: cli[0],
        binary: cli[1],
        can_logout: false,
        device_code: false,
        install_url: '',
        install_cmd: cli[2],
        login_cmd: '',
      };
    },
    cli_login: refuse,
    cli_logout: refuse,
    login_device: function () { return { url: null, code: null }; },
    login_cleanup: nothing,
    open_url: nothing,
    ollama_state: function () { return { installed: false, running: false }; },
    ollama_start: refuse,
  };

  var warned = new Set();

  function invoke(command, args) {
    return Promise.resolve().then(function () {
      if (!Object.prototype.hasOwnProperty.call(commands, command)) {
        if (!warned.has(command)) {
          warned.add(command);
          console.warn('[inigmah shim] unknown command: ' + command);
        }
        return null;
      }
      return commands[command](args || {});
    });
  }

  window.__TAURI__ = {
    core: { invoke: invoke },
    event: {
      listen: listen,
      once: function (event, handler) {
        var stop = null;
        return listen(event, function (message) {
          if (stop) stop();
          handler(message);
        }).then(function (unlisten) {
          stop = unlisten;
          return unlisten;
        });
      },
      emit: function (event, payload) {
        emit(event, payload);
        return Promise.resolve();
      },
    },
  };
})();
