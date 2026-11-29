/*
 * Stands in for Balise's native side (Rust + WebView2) so that its interface,
 * unchanged, runs in a web page.
 *
 * The interface has one channel to the browser: it posts JSON commands to
 * `window.chrome.webview` and listens there for messages, the main one being
 * the whole state (see the end of Balise's ui/app.js). This file answers that
 * channel from memory.
 *
 * The channel has another name here, `window.baliseShell`; sync.mjs renames
 * it in the copied script. `window.chrome.webview` cannot be used: a WebView2
 * browser, Balise itself included, already gives one to every page, a page
 * cannot replace it, and with web messages off (Balise's setting for pages)
 * it throws when used. Under its own name the copy also can never talk to a
 * real shell, whatever happens to this file.
 *
 * What is true here and what is not:
 * - Tabs, pinning, moving, closing and reopening, back and forward, the two
 *   layouts, the sidebar width, favourites, history, suggestions, language,
 *   theme and full screen all work, for the length of the visit.
 * - A tab is a frame on this same site. An address outside it gets a page
 *   that says so and links to it: nothing is fetched from elsewhere.
 * - History starts empty and records what the visitor really opened.
 * - Blocking, the password vault, profiles, downloads and private windows
 *   need the real program; their controls are hidden by shim.css or answer
 *   with an empty state.
 */
(() => {
  'use strict';

  // Dark Reader stays out of this page: it would repaint an interface that
  // already has its own themes. Its own source removes its work from a page
  // that carries this tag (darkreader/src/inject/dynamic-theme/index.ts).
  if (!document.querySelector('meta[name="darkreader-lock"]')) {
    const lock = document.createElement('meta');
    lock.name = 'darkreader-lock';
    document.head.appendChild(lock);
  }

  const params = new URLSearchParams(location.search);
  /** Path of the page that frames this one, e.g. "/ca-tourne": local tab addresses live under it. */
  const base = (params.get('base') ?? '').replace(/\/+$/, '');
  const site = location.origin + base;
  const here = new URL('.', location.href);
  const framed = window.parent !== window;

  // Framed, this interface may sit far down a page that scrolls. Its own
  // scrollIntoView() and focus() reach every scrolling ancestor, across
  // frames, and would pull that page to it: they are kept inside this window.
  if (framed) {
    Element.prototype.scrollIntoView = function () {
      for (let box = this.parentElement; box; box = box.parentElement) {
        if (box.scrollHeight <= box.clientHeight || !/auto|scroll/.test(getComputedStyle(box).overflowY)) continue;
        const item = this.getBoundingClientRect();
        const view = box.getBoundingClientRect();
        if (item.top < view.top) box.scrollTop -= view.top - item.top;
        else if (item.bottom > view.bottom) box.scrollTop += item.bottom - view.bottom;
        return;
      }
    };
    const focus = HTMLElement.prototype.focus;
    HTMLElement.prototype.focus = function (options) {
      focus.call(this, { ...options, preventScroll: true });
    };
  }

  // Kept in sync with Balise's ui/style.css (--topbar-height, --panel-width) and ui/app.js (SIDEBAR_*).
  const TOP_BAR = 88;
  const PANEL = 360;
  const SIDEBAR = { initial: 264, min: 220, max: 420 };
  const NARROW = 760;
  /** SEARCH_URL in Balise's nav-core/src/omnibox.rs. */
  const SEARCH = 'https://duckduckgo.com/?q=';

  /**
   * What this Balise can show. `url` is what the address bar says; `src` is
   * the page on this site that the frame loads. `shown` marks pages that are
   * really displayed, as opposed to the note standing in for a refused one.
   * `icon` is shown before the tab is first opened; after that the page's own
   * icon is used.
   */
  const sites = [
    // The one page this Balise opens on: the owner's GitHub (his request of 2026-11-29, "il faut
    // mettre mon github en main page et retire les autres": the tabs for this site, Manager,
    // getmanager.app and Inigmah are gone). github.com refuses to be framed, so the page is his
    // public profile as copied when the sync runs (pages/github.html). `program`: it takes
    // Balise's theme like the programs did.
    { key: 'github', url: 'https://github.com/JAuxance', src: 'pages/github.html', title: 'JAuxance', keepTitle: true, program: true, shown: true },
  ];

  const wantedLanguage = params.get('lang') ?? navigator.language ?? 'fr';
  const model = {
    tabs: [],
    active: 0,
    layout: innerWidth < NARROW ? 'top_tabs' : 'sidebar',
    sidebarWidth: SIDEBAR.initial,
    // Dark, as the owner keeps his own Balise and as the pages of this site are; the visitor can change it.
    // `?theme=light|dark`: the page that frames this one may ask for either.
    theme: params.get('theme') === 'light' ? 'light' : 'dark',
    language: wantedLanguage.toLowerCase().startsWith('en') ? 'en' : 'fr',
    panel: false,
    fullscreen: false,
    fullscreenHint: false,
    closed: [],
    history: [],
    // The owner's own links. Titles are the names of the places, nothing more.
    bookmarks: [
      { url: 'https://github.com/JAuxance', title: 'GitHub' },
      { url: 'https://x.com/Auxance_J', title: 'X' },
      { url: 'https://getmanager.app/', title: 'Manager' },
      { url: 'https://taskflow.auxance.dev/', title: 'TaskFlow' },
      { url: 'https://github.com/JAuxance/balise-releases/releases/latest', title: 'Balise' },
    ],
  };
  let nextTab = 1;
  let nextItem = 1;
  let nextIcon = 0;
  let pages = null;
  for (const item of model.bookmarks) Object.assign(item, { id: nextItem++, host: new URL(item.url).host, at: 0 });

  /* ── the channel ─────────────────────────────────────────────────────── */

  const listeners = new Set();
  const post = (data) => {
    for (const listener of [...listeners]) listener({ data });
  };

  const shell = {
    postMessage(json) {
      let message;
      try {
        message = JSON.parse(json);
      } catch {
        return;
      }
      // The real shell answers later, never inside the call.
      queueMicrotask(() => handle(message));
    },
    addEventListener(type, listener) {
      if (type === 'message') listeners.add(listener);
    },
    removeEventListener(type, listener) {
      if (type === 'message') listeners.delete(listener);
    },
  };
  Object.defineProperty(window, 'baliseShell', { value: shell });

  /* ── addresses ───────────────────────────────────────────────────────── */

  const fold = (text) => text.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase();
  const bare = (text) =>
    text
      .trim()
      .replace(/^[a-z][a-z0-9+.-]*:\/\//i, '')
      .replace(/^www\./i, '')
      .replace(/[/?#]+$/, '')
      .toLowerCase();

  const outside = (url, query) => ({
    key: null,
    url,
    src: `pages/outside.html?to=${encodeURIComponent(url)}${query ? `&q=${encodeURIComponent(query)}` : ''}`,
    title: '',
  });

  /** What Balise's address bar does with a text: an address is opened, anything else is searched. */
  function resolve(input) {
    const text = input.trim();
    const wanted = bare(text);
    const known =
      sites.find((entry) => bare(entry.url) === wanted || (entry.key && entry.key === wanted)) ??
      // This site's own address is no longer one of Balise's pages (it opens on the owner's
      // GitHub): like any other address, it gets the note that links to it.
      null;
    if (known) return { ...known };
    const hasScheme = /^[a-z][a-z0-9+.-]*:\/\//i.test(text);
    if (hasScheme || /^[^\s/]+\.[^\s]+$/.test(text)) {
      try {
        const url = new URL(hasScheme ? text : `https://${text}`);
        if (url.protocol === 'https:' || url.protocol === 'http:') return outside(url.href);
      } catch {
        // Not an address after all.
      }
    }
    return outside(SEARCH + encodeURIComponent(text).replace(/%20/g, '+'), text);
  }

  const blank = () => ({ key: null, url: '', src: '', title: '' });
  const current = (tab) => tab.entries[tab.at];

  function sourceOf(entry) {
    // Balise's own new-tab page, in its two languages.
    if (!entry.url) return new URL(model.language === 'fr' ? 'newtab-fr.html' : 'newtab.html', here).href;
    const url = new URL(entry.src, here);
    url.searchParams.set('lang', model.language);
    if (base && !entry.program) url.searchParams.set('base', base);
    // Programs that pick their theme in JavaScript (Manager, Inigmah) take Balise's when it is set,
    // and so does this site (its layout reads `?theme=`).
    if ((entry.program || entry.key === '') && model.theme !== 'system' && entry.key !== 'getmanager.app') url.searchParams.set('theme', model.theme);
    return url.href;
  }

  const isLocal = (url) => ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname) || url.hostname.endsWith('.localhost');
  const isSaved = (url) => model.bookmarks.some((item) => item.url === url);

  /* ── tabs ────────────────────────────────────────────────────────────── */

  function makeTab(entry, pinned = false) {
    const tab = { id: nextTab++, entries: [entry], at: 0, frame: null, load: 0, loading: false, title: entry.title, icon: 0, iconUrl: null, pinned, muted: false };
    setIcon(tab, entry.icon);
    return tab;
  }

  /** Balise redraws a tab's icon when its number changes; the address is kept for the observer in start(). */
  function setIcon(tab, address) {
    tab.iconUrl = address ? new URL(address, here).href : null;
    tab.icon = tab.iconUrl ? ++nextIcon : 0;
  }

  function describe(tab) {
    const entry = current(tab);
    const url = entry.url ? new URL(entry.url) : null;
    return {
      id: tab.id,
      title: tab.title,
      url: entry.url,
      host: url ? url.host : '',
      security: !url ? 'internal' : isLocal(url) ? 'local' : url.protocol === 'https:' ? 'secure' : 'insecure',
      loading: tab.loading,
      can_go_back: tab.at > 0,
      can_go_forward: tab.at < tab.entries.length - 1,
      pinned: tab.pinned,
      crashed: false,
      // A tab not opened yet has no frame: that is what Balise calls asleep.
      asleep: !tab.frame,
      blocked: 0,
      shield: 'none',
      bookmark: url ? isSaved(entry.url) : null,
      muted: tab.muted,
      audio_only: false,
      playing: false,
      icon: tab.icon,
      web: Boolean(url),
    };
  }

  function state() {
    return {
      type: 'state',
      tabs: model.tabs.map(describe),
      active: model.active,
      layout: model.layout,
      sidebar_width: model.sidebarWidth,
      custom_frame: false,
      maximized: false,
      hardware_acceleration: true,
      acceleration_setting: false,
      restart_needed: false,
      theme: model.theme,
      can_reopen: model.closed.length > 0,
      filters_ready: true,
      update: null,
      bookmark_count: model.bookmarks.length,
      private: false,
      extensions: false,
      profile: { id: 'default', name: 'Auxance', color: 0 },
      fill_origin: null,
      fullscreen: model.fullscreen,
      fullscreen_hint: model.fullscreenHint,
      language: model.language,
    };
  }

  const find = (id) => model.tabs.find((tab) => tab.id === id);
  const activeTab = () => find(model.active);

  /** Gives the tab a frame if it has none, and loads its current entry into it. */
  function wake(tab) {
    if (tab.frame || !pages) return;
    const frame = document.createElement('iframe');
    frame.setAttribute('allow', 'fullscreen; clipboard-write');
    frame.addEventListener('load', () => loaded(tab, frame));
    pages.append(frame);
    tab.frame = frame;
    load(tab);
  }

  function load(tab) {
    const entry = current(tab);
    const source = sourceOf(entry);
    const turn = ++tab.load;
    tab.loading = true;
    tab.title = entry.title;
    setIcon(tab, entry.icon);
    // `replace` keeps the visitor's own back button out of the frames.
    const go = (url) => {
      if (tab.frame && tab.load === turn) tab.frame.contentWindow.location.replace(url);
    };
    if (!entry.program) {
      go(source);
      return;
    }
    // A program's interface is copied here by web/embedded/sync.mjs; it may not have been.
    const missing = new URL(`pages/missing.html?lang=${model.language}&what=${encodeURIComponent(entry.key)}`, here).href;
    fetch(source, { method: 'HEAD' }).then(
      (response) => go(response.ok ? source : missing),
      () => go(missing),
    );
  }

  function loaded(tab, frame) {
    if (tab.frame !== frame) return;
    let page = null;
    try {
      page = frame.contentDocument;
    } catch {
      // Another origin; this file never loads one.
    }
    if (!page || page.location.href === 'about:blank') return;
    const entry = current(tab);
    tab.loading = false;
    if (entry.url && !entry.keepTitle) tab.title = page.title || entry.title;
    const icon = entry.url ? page.querySelector('link[rel~="icon"]') : null;
    if (icon?.href && icon.href !== tab.iconUrl) setIcon(tab, icon.href);
    page.addEventListener('click', (event) => follow(tab, event));
    tint(page);
    // A program renames its page as the visitor moves through it; the tab follows.
    const name = page.querySelector('title');
    if (name && entry.url && !entry.keepTitle) {
      new MutationObserver(() => {
        if (tab.frame !== frame || current(tab) !== entry || !page.title || page.title === tab.title) return;
        tab.title = page.title;
        push();
      }).observe(name, { childList: true, characterData: true, subtree: true });
    }
    silence(tab);
    if (entry.shown) remember(entry.url, tab.title || entry.key);
    push();
  }

  /** A link that leaves this site is opened by Balise, not by the frame. */
  function follow(tab, event) {
    if (event.defaultPrevented || event.button !== 0 || event.ctrlKey || event.metaKey || event.shiftKey) return;
    const link = event.target.closest?.('a[href]');
    if (!link || link.target === '_blank' || link.hasAttribute('download')) return;
    // A page of this site may ask for the other language: Balise changes with it.
    if (link.dataset.lang) {
      event.preventDefault();
      handle({ type: 'set_language', language: link.dataset.lang });
      return;
    }
    const url = new URL(link.href, link.baseURI);
    const named = link.dataset.open;
    if (named === undefined && (url.origin === location.origin || !/^https?:$/.test(url.protocol))) return;
    event.preventDefault();
    const entry = resolve(named ?? url.href);
    // A page already open in another tab is shown there.
    const open = model.tabs.find((other) => other !== tab && current(other).url === entry.url);
    if (open) activate(open.id);
    else navigate(tab, entry);
  }

  function silence(tab) {
    try {
      for (const media of tab.frame?.contentDocument?.querySelectorAll('audio, video') ?? []) media.muted = tab.muted;
    } catch {
      // Nothing to mute.
    }
  }

  function navigate(tab, entry) {
    tab.entries.length = tab.at + 1;
    tab.entries.push(entry);
    tab.at += 1;
    if (tab.frame) load(tab);
    else wake(tab);
    push();
  }

  function activate(id) {
    const tab = find(id);
    if (!tab) return;
    model.active = id;
    wake(tab);
    push();
  }

  function insert(tab, index = model.tabs.length) {
    const pinned = model.tabs.filter((other) => other.pinned).length;
    model.tabs.splice(tab.pinned ? Math.min(index, pinned) : Math.max(index, pinned), 0, tab);
  }

  function openTab(entry, index) {
    const tab = makeTab(entry);
    insert(tab, index);
    model.active = tab.id;
    wake(tab);
    push();
    return tab;
  }

  function close(ids) {
    for (const id of ids) {
      const index = model.tabs.findIndex((tab) => tab.id === id);
      if (index < 0) continue;
      const [tab] = model.tabs.splice(index, 1);
      tab.frame?.remove();
      model.closed.push({ entries: tab.entries, at: tab.at, pinned: tab.pinned, index });
      if (model.active === id && model.tabs.length) model.active = model.tabs[Math.min(index, model.tabs.length - 1)].id;
    }
    // The real Balise closes its window with its last tab. A page cannot, so it starts over.
    if (model.tabs.length === 0) {
      openTab(blank());
      return;
    }
    wake(activeTab());
    push();
  }

  /* ── favourites, history, suggestions ────────────────────────────────── */

  function remember(url, title) {
    const last = model.history[0];
    if (last?.url === url) {
      last.at = Date.now();
      last.title = title;
      return;
    }
    model.history.unshift({ id: nextItem++, url, title, host: new URL(url).host, at: Date.now() });
  }

  function setSaved(tab, saved) {
    const entry = current(tab);
    if (!entry.url) return;
    if (!saved) model.bookmarks = model.bookmarks.filter((item) => item.url !== entry.url);
    else if (!isSaved(entry.url)) {
      model.bookmarks.unshift({ id: nextItem++, url: entry.url, title: tab.title, host: new URL(entry.url).host, at: Date.now() });
    }
    push();
  }

  const matches = (item, query) => fold(`${item.title} ${item.url}`).includes(query);

  function suggestions(query) {
    const wanted = fold(query);
    const seen = new Set();
    const places = sites.map((entry) => ({ id: 0, url: entry.url, title: entry.title || entry.key, host: new URL(entry.url).host, at: 0 }));
    return [...model.history, ...model.bookmarks, ...places]
      .filter((item) => matches(item, wanted) && !seen.has(item.url) && seen.add(item.url))
      .slice(0, 6)
      .map((item, index) => ({ ...item, id: item.id || -1 - index, bookmarked: isSaved(item.url) }));
  }

  const PAGE = 60;
  function library(section, query, offset) {
    const all = section === 'bookmarks' ? model.bookmarks : model.history;
    const wanted = fold(query ?? '');
    const found = wanted ? all.filter((item) => matches(item, wanted)) : all;
    return {
      items: found.slice(offset, offset + PAGE).map((item) => ({ ...item, bookmarked: isSaved(item.url) })),
      more: offset + PAGE < found.length,
    };
  }

  const RANGES = { hour: 3_600_000, day: 86_400_000, week: 604_800_000 };

  /* ── theme ───────────────────────────────────────────────────────────── */

  // The real shell tells its web views which colour scheme to prefer. A page
  // cannot. The same result is reached from the other side: in every
  // stylesheet that can be read, a `prefers-color-scheme` condition is made
  // always true or always false, or put back as written for "system".
  const SCHEME = /\(\s*prefers-color-scheme\s*:\s*(dark|light)\s*\)/g;
  const written = new WeakMap();

  function tint(page) {
    const forced = model.theme === 'system' ? null : model.theme;
    const visit = (rules) => {
      for (const rule of rules) {
        if (rule.media && 'conditionText' in rule) {
          if (!written.has(rule)) written.set(rule, rule.media.mediaText);
          const original = written.get(rule);
          rule.media.mediaText = forced
            ? original.replace(SCHEME, (_, scheme) => (scheme === forced ? '(min-width: 0px)' : '(max-width: 0px)'))
            : original;
        }
        if (rule.cssRules) visit(rule.cssRules);
      }
    };
    for (const sheet of page.styleSheets) {
      try {
        visit(sheet.cssRules);
      } catch {
        // A stylesheet from another origin cannot be read; it keeps the visitor's scheme.
      }
    }
  }

  function tintAll() {
    tint(document);
    for (const tab of model.tabs) {
      try {
        if (tab.frame?.contentDocument) tint(tab.frame.contentDocument);
      } catch {
        // Not readable: left as it is.
      }
    }
  }

  /* ── the page area ───────────────────────────────────────────────────── */

  function place() {
    if (!pages) return;
    if (model.fullscreen) {
      pages.style.inset = '0';
      return;
    }
    const sidebar = model.layout === 'sidebar';
    const left = sidebar ? Math.min(model.sidebarWidth, innerWidth) : 0;
    const top = sidebar ? 0 : TOP_BAR;
    // A panel sits beside the page when there is room, over it when there is not.
    const right = model.panel && innerWidth - left - PANEL >= 320 ? PANEL : 0;
    pages.style.inset = `${top}px ${right}px 0 ${left}px`;
  }

  let queued = false;
  /** Sends the state once everything that changed it has run. */
  function push() {
    if (queued) return;
    queued = true;
    queueMicrotask(() => {
      queued = false;
      place();
      for (const tab of model.tabs) tab.frame?.toggleAttribute('data-shown', tab.id === model.active);
      post(state());
      tell();
    });
  }

  /** The page that frames this one keeps its address and its title on the open tab. */
  function tell() {
    if (!framed) return;
    const tab = activeTab();
    const entry = tab ? current(tab) : null;
    window.parent.postMessage({ from: 'balise', key: entry?.key ?? null, title: tab?.title ?? '' }, location.origin);
  }

  function start() {
    pages = document.createElement('div');
    pages.id = 'shim-pages';
    document.body.prepend(pages);

    // Balise asks its shell for a site's icon at /favicon/<tab>; here the icon is the page's own.
    new MutationObserver((records) => {
      for (const record of records) {
        for (const node of record.addedNodes) {
          if (!(node instanceof HTMLImageElement) || !node.classList.contains('tab-icon')) continue;
          const tab = find(Number(node.closest('.tab')?.dataset.id));
          if (tab?.iconUrl) node.src = tab.iconUrl;
        }
      }
    }).observe(document.getElementById('tabs'), { childList: true, subtree: true });

    addEventListener('resize', place);
    if (framed) {
      // The framing page asks where things stand once it is ready to listen.
      addEventListener('message', (event) => {
        if (event.origin === location.origin && event.source === window.parent && event.data?.to === 'balise') tell();
      });
      window.parent.document.addEventListener('fullscreenchange', () => {
        model.fullscreen = Boolean(window.parent.document.fullscreenElement);
        model.fullscreenHint = model.fullscreen;
        push();
      });
    }

    const wanted = params.get('open');
    model.tabs = sites.map((entry, index) => makeTab({ ...entry }, index === 0));
    let first = model.tabs.find((tab) => wanted && current(tab).key === wanted) ?? model.tabs[0];
    // Shown on a page of this site (`?nested`), Balise opens on its first tab like anywhere else:
    // this site, without its screens (`/?still`), so no Balise inside Balise. It used to open on
    // an empty new tab, which left nothing to see through the letters of its name.
    model.active = first.id;
    tintAll();
    wake(first);
    push();
  }

  /* ── commands ────────────────────────────────────────────────────────── */

  function handle(message) {
    const tab = message.id === undefined ? activeTab() : find(message.id);
    switch (message.type) {
      case 'ready':
        if (pages) push();
        else start();
        break;

      case 'activate_tab':
        activate(message.id);
        break;
      case 'new_tab':
        openTab(blank());
        queueMicrotask(() => post({ type: 'focus_address' }));
        break;
      case 'open_tab':
        openTab(resolve(message.input));
        break;
      case 'duplicate_tab':
        if (tab) openTab({ ...current(tab) }, model.tabs.indexOf(tab) + 1);
        break;
      case 'close_tab':
        if (tab) close([tab.id]);
        break;
      case 'close_other_tabs':
        close(model.tabs.filter((other) => other.id !== message.id && !other.pinned).map((other) => other.id));
        break;
      case 'close_tabs_after':
        close(model.tabs.slice(model.tabs.indexOf(tab) + 1).filter((other) => !other.pinned).map((other) => other.id));
        break;
      case 'reopen_closed_tab': {
        const last = model.closed.pop();
        if (!last) break;
        const again = makeTab(last.entries[last.at], last.pinned);
        Object.assign(again, { entries: last.entries, at: last.at });
        insert(again, last.index);
        model.active = again.id;
        wake(again);
        push();
        break;
      }
      case 'move_tab': {
        if (!tab) break;
        model.tabs.splice(model.tabs.indexOf(tab), 1);
        insert(tab, message.index);
        push();
        break;
      }
      case 'set_pinned': {
        if (!tab) break;
        model.tabs.splice(model.tabs.indexOf(tab), 1);
        tab.pinned = Boolean(message.pinned);
        insert(tab, model.tabs.filter((other) => other.pinned).length);
        push();
        break;
      }

      case 'navigate':
        if (tab) navigate(tab, resolve(message.input));
        break;
      case 'back':
      case 'forward': {
        const to = tab ? tab.at + (message.type === 'back' ? -1 : 1) : -1;
        if (!tab || to < 0 || to >= tab.entries.length) break;
        tab.at = to;
        load(tab);
        push();
        break;
      }
      case 'reload':
      case 'reload_tab':
        if (!tab) break;
        if (tab.frame) load(tab);
        else wake(tab);
        push();
        break;
      case 'stop':
        if (tab) tab.loading = false;
        push();
        break;

      case 'suggest':
        post({ type: 'suggestions', seq: message.seq, items: suggestions(message.query) });
        break;
      case 'library_list':
        post({ type: 'library', seq: message.seq, section: message.section, ...library(message.section, message.query, message.offset ?? 0) });
        break;
      case 'toggle_bookmark':
        if (tab) setSaved(tab, !isSaved(current(tab).url));
        break;
      case 'set_tab_bookmark':
        if (tab) setSaved(tab, Boolean(message.saved));
        break;
      case 'remove_bookmark':
        model.bookmarks = model.bookmarks.filter((item) => item.id !== message.id);
        push();
        break;
      case 'remove_history':
        model.history = model.history.filter((item) => item.id !== message.id);
        break;
      case 'clear_history': {
        const since = RANGES[message.range] ? Date.now() - RANGES[message.range] : 0;
        model.history = model.history.filter((item) => item.at < since);
        break;
      }

      case 'set_layout':
        model.layout = message.layout === 'top_tabs' ? 'top_tabs' : 'sidebar';
        push();
        break;
      case 'set_sidebar_width':
        model.sidebarWidth = Math.max(SIDEBAR.min, Math.min(SIDEBAR.max, Math.round(Number(message.width) || SIDEBAR.initial)));
        push();
        break;
      case 'set_panel':
        model.panel = Boolean(message.open);
        place();
        break;
      case 'set_theme':
        model.theme = ['system', 'light', 'dark'].includes(message.theme) ? message.theme : 'system';
        tintAll();
        push();
        break;
      case 'set_language': {
        const language = message.language === 'en' ? 'en' : 'fr';
        if (language === model.language) break;
        model.language = language;
        // Pages written for this site follow the language; a running program keeps its state.
        for (const other of model.tabs) if (other.frame && !current(other).program) load(other);
        push();
        break;
      }
      case 'list_profiles':
        post({ type: 'profiles', items: [{ id: 'default', name: 'Auxance', color: 0, current: true, open: true }] });
        break;

      case 'set_tab_muted':
        if (!tab) break;
        tab.muted = Boolean(message.muted);
        silence(tab);
        push();
        break;
      case 'copy_clean_link':
        if (tab && current(tab).url) navigator.clipboard?.writeText(current(tab).url).catch(() => {});
        break;
      case 'toggle_fullscreen': {
        if (!framed) break;
        const top = window.parent.document;
        if (top.fullscreenElement) top.exitFullscreen();
        else top.documentElement.requestFullscreen?.().catch(() => {});
        break;
      }
      case 'hide_fullscreen_hint':
        model.fullscreenHint = false;
        push();
        break;

      default:
        // Everything else belongs to the real program (vault, downloads, blocking, windows).
        break;
    }
  }
})();
