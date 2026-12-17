// In-page library. Injected on demand into each frame's isolated world (once per document) and
// called as window.__mcp[name](...args) from background.js. Refs live here for the document's lifetime.
if (!window.__mcp) {
  const SEL = 'a[href],button,input:not([type=hidden]),textarea,select,[role=button],[role=link],[role=checkbox],[role=radio],[role=switch],[role=tab],[role=menuitem],[role=option],[role=combobox],[role=textbox],[contenteditable=""],[contenteditable=true],[onclick],summary';
  const MAX = 400;
  const byRef = new Map();
  const refOf = new WeakMap();
  let n = 0, prevItems = null, prevLines = null;

  // Document order, descending into open shadow roots (querySelectorAll alone stops at them).
  function* walk(root) {
    for (const el of root.querySelectorAll('*')) {
      if (el.matches(SEL)) yield el;
      if (el.shadowRoot) yield* walk(el.shadowRoot);
    }
  }

  const visible = (el) => {
    const r = el.getBoundingClientRect();
    return r.width > 0 && r.height > 0 && el.checkVisibility({ visibilityProperty: true });
  };

  const clean = (s, max = 80) => (s || '').trim().replace(/\s+/g, ' ').slice(0, max);

  // Accessible-ish name: aria-label, aria-labelledby, <label>, then content.
  function name(el) {
    const by = el.getAttribute('aria-labelledby');
    return clean(
      el.getAttribute('aria-label') ||
      (by && by.split(/\s+/).map((id) => el.getRootNode().getElementById?.(id)?.innerText || '').join(' ')) ||
      (el.labels?.length && [...el.labels].map((l) => l.innerText).join(' ')) ||
      (el.tagName === 'INPUT' || el.tagName === 'TEXTAREA' || el.tagName === 'SELECT' ? el.placeholder || el.title || el.name : '') ||
      el.innerText || el.value || el.title || el.querySelector?.('img[alt]')?.alt || el.getAttribute('alt') || '',
    );
  }

  function ref(el) {
    let r = refOf.get(el);
    if (!r) { r = String(++n); refOf.set(el, r); byRef.set(r, el); }
    return r;
  }

  // Link target, kept short: same-site links lose the origin, same-page links keep only the #hash,
  // javascript: links are dropped and long URLs are cut. Full URLs were most of read_page's tokens.
  function shortHref(el) {
    const h = typeof el.href === 'string' ? el.href : ''; // SVG <a> has an object here
    if (!h || h.startsWith('javascript:')) return '';
    let s = h;
    try {
      const u = new URL(h);
      const q = u.search.length > 40 ? '?…' : u.search; // long queries are tracking tokens; the ref still clicks the full link
      if (u.origin !== location.origin) s = u.origin + u.pathname + q + u.hash;
      else s = u.pathname === location.pathname && u.search === location.search ? u.hash : u.pathname + q + u.hash;
    } catch {}
    return !s ? '' : ` -> ${s.length > 100 ? `${s.slice(0, 99)}…` : s}`;
  }

  let lastName = '';
  function line(el) {
    const tag = el.tagName.toLowerCase();
    const role = el.getAttribute('role');
    const kind = tag === 'input' ? `${tag}[${el.type}]` : role && tag !== role ? `${tag}(${role})` : tag;
    let value = '';
    if (tag === 'select') value = ` = "${clean(el.selectedOptions[0]?.text, 40)}"`;
    else if ((tag === 'input' || tag === 'textarea') && el.value && !['checkbox', 'radio', 'button', 'submit'].includes(el.type)) {
      value = el.type === 'password' ? ' = "••••"' : ` = "${clean(el.value, 40)}"`;
    }
    const state = (el.disabled || el.getAttribute('aria-disabled') === 'true' ? ' (disabled)' : '') +
      (el.checked || el.getAttribute('aria-checked') === 'true' ? ' (checked)' : '') +
      (el.getAttribute('aria-expanded') === 'true' ? ' (expanded)' : '');
    lastName = name(el);
    return `[${ref(el)}] ${kind} "${lastName}"${value}${state}${shortHref(el)}`;
  }

  // Always-on mutation clock, so pulse() knows whether the page already reacted to an action
  // (sync handlers mutate before we even start waiting). Style-only churn (JS animations) is ignored.
  let lastMut = 0, actionAt = 0;
  const born = performance.now();
  new MutationObserver((recs) => {
    if (recs.some((r) => r.type !== 'attributes' || r.attributeName !== 'style')) lastMut = performance.now();
  }).observe(document, { subtree: true, childList: true, attributes: true, characterData: true });
  const mark = () => { actionAt = performance.now(); };


  // "label=Archive": the visible element with that name (as quoted in read_page), exact match first.
  function byLabel(label) {
    const want = clean(label).toLowerCase();
    let partial = null;
    for (const el of walk(document)) {
      if (!visible(el)) continue;
      const n = name(el).toLowerCase();
      if (n === want) return el;
      if (!partial && want && n.includes(want)) partial = el;
    }
    return partial;
  }

  function find(r, selector) {
    let el = r != null ? byRef.get(String(r)) : selector.startsWith('label=') ? byLabel(selector.slice(6)) : document.querySelector(selector);
    if (el && !el.isConnected) el = null;
    if (!el) throw new Error(`Element not found (${r != null ? `ref ${r}; call read_page again` : selector})`);
    return el;
  }

  function describe(el) {
    return `${el.tagName.toLowerCase()}${el.id ? `#${el.id}` : ''} "${clean(el.innerText || el.value, 40)}"`;
  }

  const lib = {
    mark, // called before trusted key presses, which run no other page code
    // The two checks below are polled from the service worker instead of waiting here: Chrome runs a
    // hidden page's timers once a second (once a minute after 5 min), e.g. when the window is minimised.
    // Load wait: null for the page being left (created before `since`), else how long this one has been quiet.
    ready(since) {
      if (performance.timeOrigin < since || location.href === 'about:blank') return null;
      // An app shell that is quiet but still empty is not ready; the caller keeps waiting for the load event.
      return { quiet: performance.now() - Math.max(lastMut, born), empty: (document.body?.innerText || '').trim().length < 100 };
    },
    // True once this frame has settled: DOM quiet for 150ms. After an action the page has not reacted to
    // yet, it gets 600ms to start (async handlers, fetch), or 1200ms when hidden (its own timers are slow too).
    pulse(diff, elapsed) {
      if (window !== top && innerWidth * innerHeight < 20000) return true;
      const now = performance.now(), actedHere = now - actionAt < 10000;
      if (window !== top && !actedHere) return true; // frames nobody acted in don't hold things up
      const afterAction = diff && actedHere, reacted = lastMut > actionAt;
      return reacted || !afterAction ? now - lastMut >= 150 : elapsed >= (document.hidden ? 1200 : 600);
    },
    // 'read': elements + text. 'diff': only changes since the last observe; null when nothing changed.
    // opts.filter: only lines containing that text. opts.text === false: no text section.
    async observe(mode, opts = {}) {
      if (window !== top && innerWidth * innerHeight < 20000) return null; // tracking pixels, tiny ad frames
      // Identical entries (an image link and a title link to the same page) are listed once, and text
      // lines that only repeat an element's label are left out of the text section.
      const items = [], seen = new Set(), names = new Set();
      for (const el of walk(document)) {
        if (!visible(el)) continue;
        const l = line(el), key = l.replace(/^\[\d+\] /, '');
        names.add(lastName);
        if (!seen.has(key)) { seen.add(key); items.push(l); }
      }
      const lines = (document.body?.innerText || '').split('\n').map((s) => s.trim()).filter((s) => s && !(s.length <= 80 && names.has(clean(s)))); // names are cut at 80, so longer lines stay
      const pi = prevItems, pl = prevLines;
      prevItems = items; prevLines = lines;

      if (mode === 'diff' && pi) {
        const piSet = new Set(pi), ciSet = new Set(items), plSet = new Set(pl);
        const added = items.filter((x) => !piSet.has(x)), removed = pi.filter((x) => !ciSet.has(x));
        const newText = lines.filter((x) => !plSet.has(x)).slice(0, 30);
        if (!added.length && !removed.length && !newText.length) return null;
        const more = (n, max) => (n > max ? [`(${n - max} more not shown; call read_page for the full page)`] : []);
        return [
          ...added.slice(0, 60).map((x) => `+ ${x}`), ...more(added.length, 60),
          ...removed.slice(0, 10).map((x) => `- ${x}`), ...(removed.length > 10 ? [`(${removed.length - 10} more removed)`] : []),
          ...(newText.length ? ['New text:', ...newText] : []),
        ].join('\n');
      }
      const f = opts.filter ? String(opts.filter).toLowerCase() : '';
      const keep = (x) => x.toLowerCase().includes(f);
      const its = f ? items.filter(keep) : items;
      const text = opts.text === false ? '' : (f ? lines.filter(keep) : lines).join('\n');
      if (window !== top && !its.length && !text) return null;
      const note = f ? ` matching "${opts.filter}" (${its.length} of ${items.length})` : '';
      return [
        `--- Interactive elements${note}${its.length > MAX ? ` (first ${MAX} of ${its.length})` : ''} ---`,
        ...its.slice(0, MAX),
        ...(opts.text === false ? [] : [`--- Text${text.length > 20000 ? ' (truncated)' : ''} ---`, text.slice(0, 20000)]),
      ].join('\n');
    },

    // Viewport point for trusted (CDP) input, in top-frame coordinates.
    point(r, selector) {
      mark();
      const el = find(r, selector);
      el.scrollIntoView({ block: 'center', inline: 'center' });
      const b = el.getBoundingClientRect();
      const cx = b.left + b.width / 2, cy = b.top + b.height / 2;
      const hit = document.elementFromPoint(cx, cy);
      const covered = hit && hit !== el && !el.contains(hit) && !hit.contains(el) ? describe(hit) : null;
      let x = cx, y = cy, w = window;
      try {
        while (w !== w.top) {
          const f = w.frameElement.getBoundingClientRect();
          x += f.left + w.frameElement.clientLeft; y += f.top + w.frameElement.clientTop;
          w = w.parent;
        }
      } catch { return { crossOrigin: true }; } // can't see the parent's layout from a cross-origin frame
      return { x, y, covered, desc: describe(el) };
    },

    // Focus (and optionally select the content of) an element before trusted typing.
    focus(r, selector, clear) {
      mark();
      const el = find(r, selector);
      el.scrollIntoView({ block: 'center' });
      el.focus();
      if (el.tagName === 'SELECT') return { select: true };
      if (clear) {
        if (el.select) el.select();
        else if (el.isContentEditable) getSelection().selectAllChildren(el);
      }
      return { desc: describe(el) };
    },

    click(r, selector) {
      mark();
      const el = find(r, selector);
      el.scrollIntoView({ block: 'center' });
      const b = el.getBoundingClientRect();
      const o = { bubbles: true, cancelable: true, composed: true, view: window, clientX: b.x + b.width / 2, clientY: b.y + b.height / 2 };
      el.dispatchEvent(new PointerEvent('pointerdown', o));
      el.dispatchEvent(new MouseEvent('mousedown', o));
      el.focus?.();
      el.dispatchEvent(new PointerEvent('pointerup', o));
      el.dispatchEvent(new MouseEvent('mouseup', o));
      el.click();
      return `Clicked ${describe(el)}`;
    },

    hover(r, selector) {
      mark();
      const el = find(r, selector);
      el.scrollIntoView({ block: 'center' });
      const b = el.getBoundingClientRect();
      const o = { bubbles: true, composed: true, view: window, clientX: b.x + b.width / 2, clientY: b.y + b.height / 2 };
      for (const t of ['pointerover', 'pointerenter', 'mouseover', 'mouseenter', 'pointermove', 'mousemove']) {
        el.dispatchEvent(new (t.startsWith('pointer') ? PointerEvent : MouseEvent)(t, o));
      }
      return `Hovered ${describe(el)}`;
    },

    type(r, selector, text, clear, submit) {
      mark();
      const el = find(r, selector);
      el.scrollIntoView({ block: 'center' });
      el.focus();
      if (el.tagName === 'SELECT') {
        const opt = [...el.options].find((o) => o.value === text || o.text.trim() === text);
        if (!opt) throw new Error(`No option "${text}". Options: ${[...el.options].map((o) => o.text.trim()).join(', ').slice(0, 300)}`);
        el.value = opt.value;
      } else if (el.isContentEditable) {
        if (clear) document.execCommand('selectAll');
        document.execCommand('insertText', false, text);
      } else {
        // Native setter so React/Vue controlled inputs see the change.
        const set = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(el), 'value')?.set;
        if (!set) throw new Error(`${describe(el)} is not typeable`);
        set.call(el, clear ? text : el.value + text);
      }
      el.dispatchEvent(new Event('input', { bubbles: true, composed: true }));
      el.dispatchEvent(new Event('change', { bubbles: true }));
      if (submit) lib.press({ key: 'Enter' }, true);
      return `Typed into ${describe(el)}${submit ? ' and submitted' : ''}`;
    },

    // Runs in every frame; only the frame that holds focus acts (force: the caller found none focused).
    press({ key, ctrl = false, shift = false, alt = false, meta = false }, force = false) {
      if (!force && (!document.hasFocus() || /^I?FRAME$/.test(document.activeElement?.tagName))) return null;
      mark();
      let el = document.activeElement || document.body;
      while (el.shadowRoot?.activeElement) el = el.shadowRoot.activeElement;
      const k = { key, code: key.length === 1 ? `Key${key.toUpperCase()}` : key, bubbles: true, cancelable: true, composed: true, ctrlKey: ctrl, shiftKey: shift, altKey: alt, metaKey: meta };
      const notHandled = el.dispatchEvent(new KeyboardEvent('keydown', k));
      el.dispatchEvent(new KeyboardEvent('keyup', k));
      if (key === 'Enter' && notHandled && el.form) el.form.requestSubmit();
      return `Pressed ${key} on ${describe(el)}`;
    },

    // Tags the file input to upload into, so background.js can find its DOM node over CDP.
    // Accepts the input itself, a button/label/area near it, or nothing (the page's first file input).
    markUpload(r, selector, token) {
      const isFile = (el) => el?.tagName === 'INPUT' && el.type === 'file';
      let input;
      if (r != null || selector) {
        const el = find(r, selector);
        input = isFile(el) ? el : el.control && isFile(el.control) ? el.control
          : el.querySelector('input[type=file]') || el.closest('form')?.querySelector('input[type=file]');
      }
      if (!input) for (const el of walk(document)) if (isFile(el)) { input = el; break; }
      if (!input) throw new Error('No file input found on this page');
      mark();
      input.setAttribute('data-mcp-upload', token);
      return { multiple: input.multiple, accept: input.accept, desc: `${describe(input)}${input.labels?.[0] ? ` "${clean(input.labels[0].innerText, 40)}"` : ''}` };
    },

    // One-line description of an element, for confirmation prompts.
    label(r, selector) {
      return line(find(r, selector));
    },

    // A selector that finds this element again on a later visit, so helpers can be saved from refs.
    selectorFor(r) {
      const el = find(r), n = name(el);
      if (n && byLabel(n) === el) return `label=${n}`;
      if (el.id && document.querySelector(`#${CSS.escape(el.id)}`) === el) return `#${CSS.escape(el.id)}`;
      throw new Error(`ref ${r} has no unique name or id; give a CSS selector for that step`);
    },

    href(r, selector) {
      const el = find(r, selector);
      const url = el.href || el.src || el.closest('a')?.href || el.currentSrc;
      if (!url) throw new Error(`${describe(el)} has no link or source URL`);
      return url;
    },

    scroll(r, selector, dy) {
      if (r == null && !selector) { scrollBy(0, dy); return `Scrolled to y=${Math.round(scrollY)} of ${document.documentElement.scrollHeight}`; }
      find(r, selector).scrollIntoView({ block: 'center' });
      return 'Scrolled element into view';
    },
  };

  window.__mcp = lib;
}
