/**
 * Gaia theme: global JavaScript.
 *
 * Classic script, loaded with `defer` in the <head>. The layout defines `window.Gaia`
 * (routes, moneyFormat, strings, settings) before this file runs. This file adds:
 *
 *   Gaia.emit / Gaia.on                     document-level custom events
 *   Gaia.fetchJSON / Gaia.fetchHTML         network helpers
 *   Gaia.debounce / Gaia.formatMoney        small utilities
 *   Gaia.trapFocus / Gaia.releaseFocus      keyboard focus containment
 *   Gaia.lockScroll / Gaia.unlockScroll     page scroll lock (class "scroll-locked" on <html>)
 *   Gaia.renderSections / Gaia.replaceRegion  Section Rendering API helpers
 *   <gaia-drawer>, <gaia-modal>             overlay custom elements
 *   quantity steppers (.quantity)           delegated +/- buttons
 *   reveal on scroll (.reveal)              gated by the "Animations" theme setting
 *
 * The cart API lives in cart.js, product behaviour in product.js.
 */
(function () {
  'use strict';

  var root = document.documentElement;
  root.classList.remove('no-js');
  root.classList.add('js');

  var Gaia = (window.Gaia = window.Gaia || {});

  // Safe if the file is evaluated twice.
  if (Gaia.__coreLoaded) return;
  Gaia.__coreLoaded = true;

  Gaia.routes = Gaia.routes || {};
  Gaia.strings = Gaia.strings || {};
  Gaia.settings = Gaia.settings || {};

  /* ------------------------------------------------------------------------
     Events
     ------------------------------------------------------------------------ */

  /**
   * Dispatches a bubbling custom event on `document`.
   * @param {string} name
   * @param {*} [detail]
   */
  Gaia.emit = function (name, detail) {
    document.dispatchEvent(new CustomEvent(name, { detail: detail, bubbles: true }));
  };

  /**
   * Listens to a custom event on `document`. Returns a function that removes the listener.
   * @param {string} name
   * @param {(event: CustomEvent) => void} fn
   * @returns {() => void}
   */
  Gaia.on = function (name, fn) {
    document.addEventListener(name, fn);
    return function () {
      document.removeEventListener(name, fn);
    };
  };

  /* ------------------------------------------------------------------------
     Utilities
     ------------------------------------------------------------------------ */

  /**
   * Delays calls to `fn` until `ms` milliseconds passed without a new call.
   */
  Gaia.debounce = function (fn, ms) {
    var timer;
    function debounced() {
      var context = this;
      var args = arguments;
      clearTimeout(timer);
      timer = setTimeout(function () {
        fn.apply(context, args);
      }, ms == null ? 200 : ms);
    }
    debounced.cancel = function () {
      clearTimeout(timer);
    };
    return debounced;
  };

  function isPlainObject(value) {
    return Object.prototype.toString.call(value) === '[object Object]';
  }

  /**
   * Fetches JSON. A plain object or array passed as `options.body` is sent as JSON.
   * Resolves with the parsed body. On an HTTP error it rejects with an Error that carries
   * `status`, `data` (parsed body, if any) and Shopify's `message` / `description`.
   */
  Gaia.fetchJSON = function (url, options) {
    var config = Object.assign({ credentials: 'same-origin' }, options || {});
    var headers = Object.assign(
      { Accept: 'application/json', 'X-Requested-With': 'XMLHttpRequest' },
      config.headers || {}
    );

    if (isPlainObject(config.body) || Array.isArray(config.body)) {
      config.body = JSON.stringify(config.body);
      if (!headers['Content-Type']) headers['Content-Type'] = 'application/json';
      if (!config.method) config.method = 'POST';
    }
    config.headers = headers;

    return fetch(url, config).then(function (response) {
      return response.text().then(function (text) {
        var data = null;
        if (text) {
          try {
            data = JSON.parse(text);
          } catch (parseError) {
            data = null;
          }
        }

        if (!response.ok) {
          var fallback = Gaia.strings.error || 'Something went wrong. Please try again.';
          var message = fallback;
          var description = '';
          if (data) {
            if (typeof data.description === 'string') description = data.description;
            if (typeof data.message === 'string') message = data.message;
            else if (description) message = description;
          }
          var error = new Error(message);
          error.status = response.status;
          error.description = description || message;
          error.data = data;
          throw error;
        }

        return data;
      });
    });
  };

  /**
   * Fetches a page (or section) and resolves with a parsed Document.
   */
  Gaia.fetchHTML = function (url) {
    return fetch(url, {
      credentials: 'same-origin',
      headers: { 'X-Requested-With': 'XMLHttpRequest' }
    })
      .then(function (response) {
        if (!response.ok) {
          var error = new Error(Gaia.strings.error || 'Request failed');
          error.status = response.status;
          throw error;
        }
        return response.text();
      })
      .then(function (html) {
        return new DOMParser().parseFromString(html, 'text/html');
      });
  };

  function groupDigits(digits, separator) {
    return digits.replace(/\B(?=(\d{3})+(?!\d))/g, separator);
  }

  function formatAmount(cents, decimals, thousands, decimalMark) {
    var negative = cents < 0;
    var fixed = (Math.abs(cents) / 100).toFixed(decimals);
    var parts = fixed.split('.');
    var result = groupDigits(parts[0], thousands);
    if (parts[1]) result += decimalMark + parts[1];
    return (negative ? '-' : '') + result;
  }

  /**
   * Formats an amount in cents with the shop's money format (for example "${{amount}}").
   * @param {number|string} cents
   * @param {string} [format] defaults to Gaia.moneyFormat
   */
  Gaia.formatMoney = function (cents, format) {
    var value = typeof cents === 'string' ? parseFloat(cents.replace(/[^\d.-]/g, '')) : Number(cents);
    if (!isFinite(value)) value = 0;
    var template = format || Gaia.moneyFormat || '{{amount}}';

    return template.replace(/\{\{\s*(\w+)\s*\}\}/, function (match, key) {
      switch (key) {
        case 'amount':
          return formatAmount(value, 2, ',', '.');
        case 'amount_no_decimals':
          return formatAmount(value, 0, ',', '.');
        case 'amount_with_comma_separator':
          return formatAmount(value, 2, '.', ',');
        case 'amount_no_decimals_with_comma_separator':
          return formatAmount(value, 0, '.', ',');
        case 'amount_with_apostrophe_separator':
          return formatAmount(value, 2, "'", '.');
        case 'amount_no_decimals_with_space_separator':
          return formatAmount(value, 0, ' ', ',');
        case 'amount_with_space_separator':
          return formatAmount(value, 2, ' ', ',');
        case 'amount_with_period_and_space_separator':
          return formatAmount(value, 2, ' ', '.');
        default:
          return formatAmount(value, 2, ',', '.');
      }
    });
  };

  /* ------------------------------------------------------------------------
     Focus trap
     ------------------------------------------------------------------------ */

  var FOCUSABLE =
    'a[href], area[href], button:not([disabled]), input:not([disabled]):not([type="hidden"]), ' +
    'select:not([disabled]), textarea:not([disabled]), summary, iframe, audio[controls], video[controls], ' +
    '[contenteditable]:not([contenteditable="false"]), [tabindex]:not([tabindex^="-"])';

  function isVisible(element) {
    if (element.closest('[hidden], [inert]')) return false;
    if (!element.getClientRects().length) return false;
    return getComputedStyle(element).visibility !== 'hidden';
  }

  function getFocusable(container) {
    return Array.prototype.filter.call(container.querySelectorAll(FOCUSABLE), isVisible);
  }

  var focusTraps = [];

  function onTrapKeydown(event) {
    if (event.key !== 'Tab' || !focusTraps.length) return;
    var container = focusTraps[focusTraps.length - 1];
    var items = getFocusable(container);

    if (!items.length) {
      event.preventDefault();
      container.focus({ preventScroll: true });
      return;
    }

    var first = items[0];
    var last = items[items.length - 1];
    var active = document.activeElement;

    if (!container.contains(active)) {
      event.preventDefault();
      first.focus();
    } else if (event.shiftKey && (active === first || active === container)) {
      event.preventDefault();
      last.focus();
    } else if (!event.shiftKey && active === last) {
      event.preventDefault();
      first.focus();
    }
  }

  /**
   * Keeps keyboard focus inside `element` until Gaia.releaseFocus() is called.
   * Traps stack: the most recent one is active.
   * @param {HTMLElement} element
   * @param {HTMLElement} [initialFocus] element to focus first (default: the container itself)
   */
  Gaia.trapFocus = function (element, initialFocus) {
    if (!element) return;
    var existing = focusTraps.indexOf(element);
    if (existing > -1) focusTraps.splice(existing, 1);
    focusTraps.push(element);

    if (focusTraps.length === 1) {
      document.addEventListener('keydown', onTrapKeydown);
    }

    if (!element.hasAttribute('tabindex')) element.setAttribute('tabindex', '-1');
    var target = initialFocus && element.contains(initialFocus) ? initialFocus : element;
    target.focus({ preventScroll: true });
  };

  /**
   * Releases the active focus trap, or the trap of `element` when given.
   * @param {HTMLElement} [element]
   */
  Gaia.releaseFocus = function (element) {
    if (element) {
      var index = focusTraps.indexOf(element);
      if (index > -1) focusTraps.splice(index, 1);
    } else {
      focusTraps.pop();
    }

    if (!focusTraps.length) {
      document.removeEventListener('keydown', onTrapKeydown);
    }
  };

  /* ------------------------------------------------------------------------
     Scroll lock
     ------------------------------------------------------------------------ */

  var scrollLocks = 0;

  /** Stops the page from scrolling. Calls are counted; each needs a matching unlockScroll(). */
  Gaia.lockScroll = function () {
    scrollLocks += 1;
    if (scrollLocks > 1) return;
    var gap = window.innerWidth - root.clientWidth;
    root.style.setProperty('--scrollbar-gap', (gap > 0 ? gap : 0) + 'px');
    root.classList.add('scroll-locked');
  };

  /** Releases one scroll lock. Pass `true` to release all of them. */
  Gaia.unlockScroll = function (force) {
    scrollLocks = force ? 0 : Math.max(0, scrollLocks - 1);
    if (scrollLocks > 0) return;
    root.classList.remove('scroll-locked');
    root.style.removeProperty('--scrollbar-gap');
  };

  /* ------------------------------------------------------------------------
     Section Rendering API
     ------------------------------------------------------------------------ */

  /**
   * Renders sections on the server and resolves with `{ sectionId: htmlString }`.
   * @param {string|string[]} ids
   * @param {string} [url] defaults to the current path
   */
  Gaia.renderSections = function (ids, url) {
    var list = (Array.isArray(ids) ? ids : [ids]).filter(Boolean);
    if (!list.length) return Promise.resolve({});

    var base = url || window.location.pathname;
    var hashIndex = base.indexOf('#');
    if (hashIndex > -1) base = base.slice(0, hashIndex);
    var joiner = base.indexOf('?') > -1 ? '&' : '?';

    // The API accepts at most five sections per request.
    var requests = [];
    for (var i = 0; i < list.length; i += 5) {
      var chunk = list.slice(i, i + 5).map(encodeURIComponent).join(',');
      requests.push(Gaia.fetchJSON(base + joiner + 'sections=' + chunk));
    }

    return Promise.all(requests).then(function (results) {
      return results.reduce(function (all, part) {
        return Object.assign(all, part || {});
      }, {});
    });
  };

  /**
   * Copies the inner HTML of every element matching `selector` from `newDoc` into the element
   * at the same position in `scope`. `newDoc` may be a Document, an element or an HTML string.
   * @returns {number} how many regions were replaced
   */
  Gaia.replaceRegion = function (newDoc, selector, scope) {
    var source = typeof newDoc === 'string' ? new DOMParser().parseFromString(newDoc, 'text/html') : newDoc;
    var target = scope || document;
    if (!source || !selector) return 0;

    var fresh = source.querySelectorAll(selector);
    var current = target.querySelectorAll(selector);
    var count = 0;

    for (var i = 0; i < current.length; i += 1) {
      if (!fresh[i]) continue;
      current[i].innerHTML = fresh[i].innerHTML;
      count += 1;
    }

    if (count) scanReveal(target);
    return count;
  };

  /* ------------------------------------------------------------------------
     <gaia-drawer> and <gaia-modal>
     ------------------------------------------------------------------------
     Markup:
       <gaia-drawer id="x" class="drawer" data-side="right">
         <div class="drawer__overlay" data-drawer-close></div>
         <div class="drawer__panel" role="dialog" aria-modal="true" aria-label="...">...</div>
       </gaia-drawer>
     The `open` attribute is the single source of truth: open() adds it, close() removes it.
     ------------------------------------------------------------------------ */

  var openOverlays = [];

  class GaiaOverlay extends HTMLElement {
    static get observedAttributes() {
      return ['open'];
    }

    constructor() {
      super();
      this._active = false;
      this._trigger = null;
      this._onClick = this._onClick.bind(this);
    }

    /** Class names of the inner parts; overridden per element type. */
    get kind() {
      return 'drawer';
    }

    get panel() {
      return (
        this.querySelector(':scope > .' + this.kind + '__panel') ||
        this.querySelector('[role="dialog"]') ||
        this
      );
    }

    get isOpen() {
      return this.hasAttribute('open');
    }

    connectedCallback() {
      this.addEventListener('click', this._onClick);
      if (this.isOpen) this._activate();
    }

    disconnectedCallback() {
      this.removeEventListener('click', this._onClick);
      // Removed while open (for example a section re-render in the theme editor): clean up.
      this._deactivate(false);
    }

    attributeChangedCallback(name, oldValue, newValue) {
      if (name !== 'open' || !this.isConnected) return;
      if (newValue !== null && oldValue === null) this._activate();
      else if (newValue === null && oldValue !== null) this._deactivate(true);
    }

    /**
     * Opens the overlay. `trigger` is the element that gets focus back after closing.
     * @param {HTMLElement} [trigger]
     */
    open(trigger) {
      if (trigger instanceof HTMLElement) this._trigger = trigger;
      else if (!this.isOpen) this._trigger = document.activeElement;
      this.setAttribute('open', '');
    }

    close() {
      this.removeAttribute('open');
    }

    toggle(trigger) {
      if (this.isOpen) this.close();
      else this.open(trigger);
    }

    _onClick(event) {
      var target = event.target;
      if (!(target instanceof Element)) return;
      var closer = target.closest('[data-drawer-close], [data-modal-close]');
      var clickedBackdrop = target === this;
      if (!clickedBackdrop && (!closer || !this.contains(closer))) return;
      // A close control inside a nested overlay belongs to that overlay.
      if (closer && closer.closest('gaia-drawer, gaia-modal') !== this) return;
      if (closer && closer.tagName === 'A') event.preventDefault();
      this.close();
    }

    _activate() {
      if (this._active) return;
      this._active = true;
      openOverlays.push(this);

      Gaia.lockScroll();
      this._setExpanded(true);

      var panel = this.panel;
      var preferred = this.querySelector('[autofocus], [data-autofocus]');
      Gaia.trapFocus(panel, preferred && isVisible(preferred) ? preferred : null);

      this.dispatchEvent(new CustomEvent(this.kind + ':open', { bubbles: true, detail: { id: this.id } }));
    }

    _deactivate(restoreFocus) {
      if (!this._active) return;
      this._active = false;

      var index = openOverlays.indexOf(this);
      if (index > -1) openOverlays.splice(index, 1);

      Gaia.releaseFocus(this.panel);
      Gaia.unlockScroll();
      this._setExpanded(false);

      var trigger = this._trigger;
      this._trigger = null;
      if (restoreFocus && trigger && trigger.isConnected && typeof trigger.focus === 'function') {
        trigger.focus({ preventScroll: true });
      }

      this.dispatchEvent(new CustomEvent(this.kind + ':close', { bubbles: true, detail: { id: this.id } }));
    }

    /** Mirrors the state on every trigger that declares aria-expanded. */
    _setExpanded(state) {
      if (!this.id) return;
      var selector =
        '[data-' + this.kind + '-open="' + this.id + '"][aria-expanded], ' +
        '[aria-controls="' + this.id + '"][aria-expanded]';
      try {
        document.querySelectorAll(selector).forEach(function (el) {
          el.setAttribute('aria-expanded', state ? 'true' : 'false');
        });
      } catch (selectorError) {
        /* unusual id: nothing to mirror */
      }
    }
  }

  class GaiaDrawer extends GaiaOverlay {
    get kind() {
      return 'drawer';
    }
  }

  class GaiaModal extends GaiaOverlay {
    get kind() {
      return 'modal';
    }
  }

  if (!customElements.get('gaia-drawer')) customElements.define('gaia-drawer', GaiaDrawer);
  if (!customElements.get('gaia-modal')) customElements.define('gaia-modal', GaiaModal);

  // Triggers: any element with data-drawer-open="<id>" or data-modal-open="<id>".
  // When the target does not exist (for example the cart drawer on the cart page) the click
  // is left alone, so a link trigger simply navigates.
  document.addEventListener('click', function (event) {
    if (event.defaultPrevented || !(event.target instanceof Element)) return;
    if (event.button || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;

    var trigger = event.target.closest('[data-drawer-open], [data-modal-open]');
    if (!trigger) return;

    var id = trigger.getAttribute('data-drawer-open') || trigger.getAttribute('data-modal-open');
    if (!id) id = trigger.getAttribute('aria-controls');
    var overlay = id ? document.getElementById(id) : null;
    if (!overlay || typeof overlay.open !== 'function') return;

    event.preventDefault();
    overlay.open(trigger);
  });

  // Escape closes the overlay that was opened last.
  document.addEventListener('keydown', function (event) {
    if (event.key !== 'Escape' || !openOverlays.length) return;
    event.preventDefault();
    openOverlays[openOverlays.length - 1].close();
  });

  /* ------------------------------------------------------------------------
     Quantity steppers
     ------------------------------------------------------------------------ */

  function decimalsOf(number) {
    var text = String(number);
    var dot = text.indexOf('.');
    return dot === -1 ? 0 : text.length - dot - 1;
  }

  document.addEventListener('click', function (event) {
    if (!(event.target instanceof Element)) return;
    var button = event.target.closest('[data-quantity-minus], [data-quantity-plus]');
    if (!button || button.disabled) return;

    var wrapper = button.closest('.quantity');
    if (!wrapper) return;
    var input = wrapper.querySelector('.quantity__input, input[type="number"]');
    if (!input || input.disabled || input.readOnly) return;

    event.preventDefault();

    var step = parseFloat(input.step);
    if (!isFinite(step) || step <= 0) step = 1;
    // Without a min attribute the quantity never drops below zero.
    var min = input.min === '' ? 0 : parseFloat(input.min);
    var max = input.max === '' ? Infinity : parseFloat(input.max);
    if (isNaN(min)) min = 0;
    if (isNaN(max)) max = Infinity;

    var current = parseFloat(input.value);
    if (!isFinite(current)) current = isFinite(min) ? min : 0;

    var direction = button.hasAttribute('data-quantity-plus') ? 1 : -1;
    var next = current + direction * step;
    next = Math.min(max, Math.max(min, next));
    next = Number(next.toFixed(Math.max(decimalsOf(step), decimalsOf(current))));

    if (String(next) === input.value) return;

    input.value = String(next);
    input.dispatchEvent(new Event('input', { bubbles: true }));
    input.dispatchEvent(new Event('change', { bubbles: true }));
  });

  /* ------------------------------------------------------------------------
     Reveal on scroll
     ------------------------------------------------------------------------
     Elements with the class "reveal" fade in when they enter the viewport. Content blocks of
     standard sections below the first screen are tagged automatically. Nothing is hidden when
     animations are off, when the visitor prefers reduced motion or inside the theme editor.
     ------------------------------------------------------------------------ */

  var revealObserver = null;

  function revealEnabled() {
    if (!document.body || !document.body.classList.contains('animations-enabled')) return false;
    // In the theme editor everything stays visible while the merchant rearranges sections.
    if (Gaia.settings.designMode || (window.Shopify && window.Shopify.designMode)) return false;
    if (!('IntersectionObserver' in window)) return false;
    return !window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  }

  function showAll(scope) {
    scope.querySelectorAll('.reveal:not(.is-visible)').forEach(function (el) {
      el.classList.add('is-visible');
    });
  }

  function autoTag(scope) {
    var main = document.getElementById('MainContent');
    if (!main) return;
    var viewport = window.innerHeight || root.clientHeight;
    var sections = scope.querySelectorAll ? scope.querySelectorAll('.section') : [];

    sections.forEach(function (section) {
      if (!main.contains(section)) return;
      if (section.matches('[data-hero], [data-no-reveal]') || section.closest('[data-no-reveal]')) return;
      // Only content that starts below the first screen, so nothing visible ever flashes.
      if (section.getBoundingClientRect().top < viewport) return;

      Array.prototype.forEach.call(section.children, function (child) {
        if (child.classList.contains('reveal')) return;
        if (/^(SCRIPT|STYLE|TEMPLATE|LINK)$/.test(child.tagName)) return;
        if (child.matches('gaia-drawer, gaia-modal, [hidden]')) return;
        // Leave out-of-flow children (fixed bars, absolute backgrounds) alone.
        var position = getComputedStyle(child).position;
        if (position === 'fixed' || position === 'absolute' || position === 'sticky') return;
        child.classList.add('reveal');
      });
    });
  }

  function scanReveal(scope) {
    var target = scope && scope.querySelectorAll ? scope : document;

    if (!revealEnabled()) {
      showAll(target);
      return;
    }

    if (!revealObserver) {
      revealObserver = new IntersectionObserver(
        function (entries) {
          entries.forEach(function (entry) {
            if (!entry.isIntersecting) return;
            entry.target.classList.add('is-visible');
            revealObserver.unobserve(entry.target);
          });
        },
        { rootMargin: '0px 0px -8% 0px', threshold: 0 }
      );
    }

    autoTag(target);
    target.querySelectorAll('.reveal:not(.is-visible)').forEach(function (el) {
      revealObserver.observe(el);
    });
  }

  /** Looks for new `.reveal` elements inside `scope` (default: the whole document). */
  Gaia.scanReveal = scanReveal;

  /* ------------------------------------------------------------------------
     Start-up and theme editor support
     ------------------------------------------------------------------------ */

  function onReady() {
    scanReveal(document);
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', onReady);
  } else {
    onReady();
  }

  // The overlay a section consists of (for example the cart drawer) opens while that section
  // is selected in the theme editor, and closes again when the merchant moves on.
  function editorOverlay(sectionElement) {
    var first = sectionElement && sectionElement.firstElementChild;
    return first && first.matches('gaia-drawer, gaia-modal') ? first : null;
  }

  document.addEventListener('shopify:section:load', function (event) {
    // Custom elements upgrade on insertion; only the reveal targets need a fresh scan.
    // New content in the editor is shown at once so the merchant never looks at a blank block.
    showAll(event.target);
  });

  document.addEventListener('shopify:section:select', function (event) {
    var overlay = editorOverlay(event.target);
    if (overlay && typeof overlay.open === 'function') overlay.open();
  });

  document.addEventListener('shopify:section:deselect', function (event) {
    var overlay = editorOverlay(event.target);
    if (overlay && typeof overlay.close === 'function') overlay.close();
  });
})();
