/**
 * Gaia theme: cart.
 *
 * Public API (window.Gaia.cart):
 *   add(itemsOrFormData, { open = true, trigger })  -> Promise<add response>
 *   change({ id | line, quantity, ... })            -> Promise<cart>
 *   update({ note, attributes, discount, ... })     -> Promise<cart>
 *   get()                                           -> Promise<cart>
 *   refresh(cart?)                                  -> Promise<cart>
 *   open(trigger?) / close()
 *
 * Every add / change / update ends with a refresh: the cart drawer body
 * ([data-cart-drawer-inner]) and the cart page region ([data-cart-page]) are
 * re-rendered through the Section Rendering API, every [data-cart-count] is
 * updated and 'cart:updated' is emitted with { cart }.
 *
 * Requests run one after the other, so quick clicks never race. All DOM
 * handling is delegated from document, so re-rendered markup keeps working.
 */
(function () {
  'use strict';

  var Gaia = (window.Gaia = window.Gaia || {});
  if (Gaia.cart && Gaia.cart.initialised) return;

  var DRAWER_ID = 'cart-drawer';
  var DRAWER_INNER = '[data-cart-drawer-inner]';
  var PAGE_REGION = '[data-cart-page]';
  var REGIONS = DRAWER_INNER + ', ' + PAGE_REGION;
  var QUANTITY_DELAY = 350;
  var NOTE_DELAY = 600;

  var DEFAULT_STRINGS = {
    itemAdded: 'Item added to your cart',
    itemRemoved: 'Item removed from your cart',
    cartUpdated: 'Your cart was updated',
    error: 'Something went wrong. Please try again.',
    discountApplied: 'Discount code applied',
    discountRemoved: 'Discount code removed',
    discountNotApplicable: 'This discount code cannot be used for your cart.'
  };

  var state = { cart: null };
  var cachedStrings = null;

  /* Request queue state */
  var chain = Promise.resolve();
  var pending = 0;
  var waiters = [];
  var refreshSeq = 0;
  var needsRender = false;

  /* Debounced work */
  var lineTimers = {};
  var noteTimer = null;
  var lastSavedNote = null;

  /* ------------------------------------------------------------------ */
  /* Small helpers                                                      */
  /* ------------------------------------------------------------------ */

  function noop() {}

  function route(name, fallback) {
    var routes = Gaia.routes || {};
    var value = typeof routes[name] === 'string' && routes[name] ? routes[name] : fallback;
    return value.length > 1 ? value.replace(/\/+$/, '') : value;
  }

  function strings() {
    if (cachedStrings) return cachedStrings;
    var result = {};
    var key;
    for (key in DEFAULT_STRINGS) result[key] = DEFAULT_STRINGS[key];
    var node = document.querySelector('script[data-cart-strings]');
    if (!node) return result;
    try {
      var parsed = JSON.parse(node.textContent);
      for (key in parsed) {
        if (typeof parsed[key] === 'string' && parsed[key]) result[key] = parsed[key];
      }
      cachedStrings = result;
    } catch (error) {
      /* keep the defaults */
    }
    return result;
  }

  function emit(name, detail) {
    if (typeof Gaia.emit === 'function') {
      Gaia.emit(name, detail);
    } else {
      document.dispatchEvent(new CustomEvent(name, { detail: detail, bubbles: true }));
    }
  }

  function isCart(value) {
    return !!value && typeof value === 'object' && Array.isArray(value.items) && typeof value.item_count === 'number';
  }

  function errorText(error) {
    if (error && typeof error.description === 'string' && error.description) return error.description;
    if (error && typeof error.message === 'string' && error.message) return error.message;
    return strings().error;
  }

  function flattenMessages(value) {
    if (!value) return '';
    if (typeof value === 'string') return value;
    if (Array.isArray(value)) return value.map(flattenMessages).filter(Boolean).join(' ');
    if (typeof value === 'object') {
      return Object.keys(value)
        .map(function (key) {
          return flattenMessages(value[key]);
        })
        .filter(Boolean)
        .join(' ');
    }
    return String(value);
  }

  function toError(data, httpStatus) {
    var fallback = strings().error;
    var message = (data && typeof data.message === 'string' && data.message) || fallback;
    var description = flattenMessages(data && (data.description || data.errors)) || message;
    var error = new Error(message);
    error.description = description;
    error.status = (data && data.status) || httpStatus || 0;
    return error;
  }

  /* ------------------------------------------------------------------ */
  /* Network                                                            */
  /* ------------------------------------------------------------------ */

  function request(url, options) {
    options = options || {};
    var init = {
      method: options.method || 'GET',
      credentials: 'same-origin',
      headers: { Accept: 'application/json', 'X-Requested-With': 'XMLHttpRequest' }
    };

    if (typeof FormData !== 'undefined' && options.body instanceof FormData) {
      init.body = options.body;
    } else if (options.body !== undefined) {
      init.headers['Content-Type'] = 'application/json';
      init.body = JSON.stringify(options.body);
    }

    return fetch(url, init).then(
      function (response) {
        return response.text().then(function (text) {
          var data = null;
          try {
            data = text ? JSON.parse(text) : null;
          } catch (error) {
            data = null;
          }
          var shopifyError = data && data.status && (data.message || data.description);
          if (!response.ok || shopifyError) throw toError(data, response.status);
          return data || {};
        });
      },
      function () {
        throw toError(null, 0);
      }
    );
  }

  /** Regions that are re-rendered after a cart change. */
  function targets() {
    var list = [];
    var inner = document.querySelector(DRAWER_INNER);
    if (inner) {
      list.push({
        id: inner.getAttribute('data-section-id') || DRAWER_ID,
        el: inner,
        selector: DRAWER_INNER,
        type: 'drawer'
      });
    }
    Array.prototype.forEach.call(document.querySelectorAll(PAGE_REGION), function (el) {
      var id = el.getAttribute('data-section-id');
      if (id) list.push({ id: id, el: el, selector: PAGE_REGION, type: 'page' });
    });
    return list;
  }

  function sectionIds(list) {
    var ids = [];
    list.forEach(function (target) {
      if (ids.indexOf(target.id) === -1) ids.push(target.id);
    });
    return ids;
  }

  /** Ask Shopify to return the cart sections together with the cart request. */
  function withSections(body) {
    var ids = sectionIds(targets());
    if (!ids.length) return body;
    if (typeof FormData !== 'undefined' && body instanceof FormData) {
      body.set('sections', ids.join(','));
      body.set('sections_url', window.location.pathname);
    } else {
      body.sections = ids.join(',');
      body.sections_url = window.location.pathname;
    }
    return body;
  }

  function fetchSections(ids) {
    var url = window.location.pathname + '?sections=' + ids.map(encodeURIComponent).join(',');
    return request(url);
  }

  function hasAllSections(sections, ids) {
    if (!sections || typeof sections !== 'object') return false;
    return ids.every(function (id) {
      return typeof sections[id] === 'string';
    });
  }

  function takeSections(data) {
    var sections = data && data.sections;
    if (data && 'sections' in data) delete data.sections;
    return sections && typeof sections === 'object' ? sections : null;
  }

  function fetchCart() {
    return request(route('cart', '/cart') + '.js');
  }

  function addRequest(input) {
    var body;
    if (typeof FormData !== 'undefined' && input instanceof FormData) {
      body = input;
    } else if (typeof HTMLFormElement !== 'undefined' && input instanceof HTMLFormElement) {
      body = new FormData(input);
    } else if (Array.isArray(input)) {
      body = { items: input };
    } else if (input && typeof input === 'object' && Array.isArray(input.items)) {
      body = {};
      Object.keys(input).forEach(function (key) {
        body[key] = input[key];
      });
    } else if (input && typeof input === 'object') {
      body = { items: [input] };
    } else {
      return Promise.reject(toError(null, 0));
    }

    return request(route('cartAdd', '/cart/add') + '.js', { method: 'POST', body: withSections(body) }).then(function (data) {
      var sections = takeSections(data);
      return { value: data, sections: sections };
    });
  }

  function cartRequest(url, payload, skipSections) {
    var body = {};
    Object.keys(payload || {}).forEach(function (key) {
      body[key] = payload[key];
    });
    if (!skipSections) withSections(body);
    return request(url, { method: 'POST', body: body }).then(function (data) {
      var sections = takeSections(data);
      return { cart: isCart(data) ? data : null, sections: sections };
    });
  }

  function changeRequest(payload) {
    return cartRequest(route('cartChange', '/cart/change') + '.js', payload, false);
  }

  function updateRequest(payload, skipSections) {
    return cartRequest(route('cartUpdate', '/cart/update') + '.js', payload, skipSections);
  }

  /* ------------------------------------------------------------------ */
  /* Rendering                                                          */
  /* ------------------------------------------------------------------ */

  function announce(message) {
    if (!message || !document.body) return;
    var region = document.getElementById('gaia-cart-live');
    if (!region) {
      region = document.createElement('div');
      region.id = 'gaia-cart-live';
      region.className = 'visually-hidden';
      region.setAttribute('role', 'status');
      region.setAttribute('aria-live', 'polite');
      region.setAttribute('aria-atomic', 'true');
      document.body.appendChild(region);
    }
    region.textContent = '';
    window.setTimeout(function () {
      region.textContent = message;
    }, 60);
  }

  function updateCounts(count) {
    Array.prototype.forEach.call(document.querySelectorAll('[data-cart-count]'), function (el) {
      el.textContent = String(count);
      el.hidden = count === 0;
    });
  }

  function findLine(root, key) {
    var lines = root.querySelectorAll('[data-cart-line]');
    for (var i = 0; i < lines.length; i++) {
      if (lines[i].getAttribute('data-line-key') === key) return lines[i];
    }
    return null;
  }

  function captureFocus(list) {
    var active = document.activeElement;
    if (!active || active === document.body) return null;
    var region = null;
    list.forEach(function (target) {
      if (!region && target.el.contains(active)) region = target.el;
    });
    if (!region) return null;

    var info = { region: region, id: active.id || null, role: null, key: null, start: null, end: null };
    var role = active.getAttribute('data-focus');
    if (role && /^[a-z-]+$/.test(role)) info.role = role;
    var line = active.closest('[data-cart-line]');
    if (line) info.key = line.getAttribute('data-line-key');
    try {
      if (typeof active.selectionStart === 'number') {
        info.start = active.selectionStart;
        info.end = active.selectionEnd;
      }
    } catch (error) {
      /* number inputs do not expose a selection */
    }
    return info;
  }

  function restoreFocus(info) {
    if (!info || !info.region.isConnected) return;
    var active = document.activeElement;
    if (active && active !== document.body && document.documentElement.contains(active)) return;

    var el = null;
    if (info.key && info.role) {
      var line = findLine(info.region, info.key);
      if (line) el = line.querySelector('[data-focus="' + info.role + '"]');
    }
    if (!el && info.id) {
      var candidate = document.getElementById(info.id);
      if (candidate && info.region.contains(candidate)) el = candidate;
    }
    if (!el) el = info.region.querySelector('[data-cart-focus-fallback]');
    if (!el) return;

    try {
      el.focus({ preventScroll: true });
    } catch (error) {
      el.focus();
    }
    if (info.start !== null && el.id && el.id === info.id) {
      try {
        el.setSelectionRange(info.start, info.end);
      } catch (error) {
        /* not a text field */
      }
    }
  }

  function capturePreserved(root) {
    var map = {};
    Array.prototype.forEach.call(root.querySelectorAll('[data-cart-preserve][id]'), function (el) {
      if (el.tagName === 'DETAILS') map[el.id] = { open: el.open };
      else if (el.type === 'checkbox' || el.type === 'radio') map[el.id] = { checked: el.checked };
      else map[el.id] = { value: el.value };
    });
    return map;
  }

  function applyPreserved(root, map) {
    Array.prototype.forEach.call(root.querySelectorAll('[data-cart-preserve][id]'), function (el) {
      var saved = map[el.id];
      if (!saved) return;
      if ('open' in saved) el.open = saved.open;
      else if ('checked' in saved) el.checked = saved.checked;
      else if (typeof saved.value === 'string') el.value = saved.value;
    });
  }

  function captureScroll(root) {
    var list = [];
    Array.prototype.forEach.call(root.querySelectorAll('[data-cart-scroll]'), function (el, index) {
      list[index] = el.scrollTop;
    });
    return list;
  }

  function applyScroll(root, list) {
    Array.prototype.forEach.call(root.querySelectorAll('[data-cart-scroll]'), function (el, index) {
      if (typeof list[index] === 'number') el.scrollTop = list[index];
    });
  }

  function renderTarget(target, html) {
    var region = target.el;
    if (typeof html !== 'string' || !region.isConnected) return;

    var doc = new DOMParser().parseFromString(html, 'text/html');
    var fresh = doc.querySelector(target.selector);
    if (!fresh) return;

    /* Express checkout buttons are set up by Shopify on page load. When a cart
       page goes from empty to filled they have never been set up: reload. */
    var wasEmpty = region.getAttribute('data-cart-empty') === 'true';
    if (target.type === 'page' && wasEmpty && fresh.querySelector('[data-cart-static]')) {
      window.location.reload();
      return;
    }

    var preserved = capturePreserved(region);
    var scroll = captureScroll(region);
    var statics = {};
    Array.prototype.forEach.call(region.querySelectorAll('[data-cart-static][id]'), function (el) {
      statics[el.id] = el;
    });

    region.innerHTML = fresh.innerHTML;
    region.className = fresh.className;
    region.setAttribute('data-cart-empty', fresh.getAttribute('data-cart-empty') || 'false');

    Array.prototype.forEach.call(region.querySelectorAll('[data-cart-static][id]'), function (el) {
      var live = statics[el.id];
      if (live && el.parentNode) el.parentNode.replaceChild(live, el);
    });

    applyPreserved(region, preserved);
    applyScroll(region, scroll);
  }

  function render(list, sections) {
    if (!list.length || !sections) return;
    var focus = captureFocus(list);
    list.forEach(function (target) {
      renderTarget(target, sections[target.id]);
    });
    restoreFocus(focus);
  }

  function clearBusy() {
    Array.prototype.forEach.call(document.querySelectorAll('[data-cart-line].is-loading, [data-cart-line].is-updating'), function (el) {
      el.classList.remove('is-loading', 'is-updating');
    });
    Array.prototype.forEach.call(document.querySelectorAll('[data-discount-apply].is-loading'), function (el) {
      el.classList.remove('is-loading');
      el.removeAttribute('aria-busy');
    });
  }

  /**
   * Bring the page in line with the cart: re-render the cart regions (unless
   * silent), update the counters and emit 'cart:updated'.
   */
  function sync(cart, sections, silent) {
    var seq = ++refreshSeq;
    var list = silent ? [] : targets();
    var ids = sectionIds(list);

    var cartPromise = isCart(cart) ? Promise.resolve(cart) : fetchCart();
    var sectionsPromise;
    if (!ids.length) sectionsPromise = Promise.resolve(null);
    else if (hasAllSections(sections, ids)) sectionsPromise = Promise.resolve(sections);
    else {
      sectionsPromise = fetchSections(ids).catch(function () {
        return null;
      });
    }

    return Promise.all([cartPromise, sectionsPromise]).then(function (results) {
      var freshCart = results[0];
      takeSections(freshCart);
      state.cart = freshCart;

      if (!silent) {
        if (seq === refreshSeq && pending === 0) {
          render(list, results[1]);
          needsRender = false;
        } else {
          needsRender = true;
        }
      }

      updateCounts(freshCart.item_count);
      emit('cart:updated', { cart: freshCart });
      return freshCart;
    });
  }

  /* ------------------------------------------------------------------ */
  /* Request queue                                                      */
  /* ------------------------------------------------------------------ */

  function flushWaiters() {
    var list = waiters;
    waiters = [];
    list.forEach(function (resolve) {
      resolve();
    });
  }

  function settle(result, error) {
    pending = Math.max(0, pending - 1);
    result = result || {};
    var done;

    if (pending > 0) {
      /* More cart work is queued: the last operation renders for everyone. */
      if (error || !result.silent) needsRender = true;
      done = new Promise(function (resolve) {
        waiters.push(resolve);
      });
    } else {
      var silent = !error && result.silent === true && !needsRender;
      done = sync(error ? null : result.cart, error ? null : result.sections, silent)
        .catch(function (syncError) {
          if (!error) error = syncError;
        })
        .then(function () {
          if (pending === 0) {
            clearBusy();
            flushWaiters();
          }
        });
    }

    return done.then(function () {
      if (error) throw error;
      return result.value !== undefined ? result.value : state.cart;
    });
  }

  /**
   * Queue a cart task. `task` returns a promise of
   * { cart?, sections?, value?, silent? }. `held` is true when the caller
   * already counted this task as pending (debounced quantity changes).
   */
  function run(task, held) {
    if (!held) pending++;
    var job = chain.then(task);
    chain = job.then(noop, noop);
    return job.then(
      function (result) {
        return settle(result, null);
      },
      function (error) {
        return settle(null, error);
      }
    );
  }

  /* ------------------------------------------------------------------ */
  /* Drawer                                                             */
  /* ------------------------------------------------------------------ */

  function getDrawer() {
    return document.getElementById(DRAWER_ID);
  }

  function cartType() {
    return (Gaia.settings && Gaia.settings.cartType) || 'drawer';
  }

  function goToCart() {
    window.location.assign(route('cart', '/cart'));
  }

  function closeModals() {
    Array.prototype.forEach.call(document.querySelectorAll('gaia-modal[open]'), function (modal) {
      if (typeof modal.close === 'function') modal.close();
    });
  }

  function openCart(trigger) {
    var drawer = getDrawer();
    if (drawer && typeof drawer.open === 'function' && cartType() !== 'page') {
      closeModals();
      drawer.open(trigger instanceof Element ? trigger : undefined);
      return;
    }
    var page = document.querySelector(PAGE_REGION);
    if (page) {
      closeModals();
      var reduce = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
      page.scrollIntoView({ behavior: reduce ? 'auto' : 'smooth', block: 'start' });
      return;
    }
    goToCart();
  }

  function closeCart() {
    var drawer = getDrawer();
    if (drawer && typeof drawer.close === 'function') drawer.close();
  }

  /* ------------------------------------------------------------------ */
  /* Public API                                                         */
  /* ------------------------------------------------------------------ */

  var api = {
    initialised: true,

    add: function (input, options) {
      options = options || {};
      return run(function () {
        return addRequest(input);
      }).then(function (data) {
        announce(strings().itemAdded);
        emit('cart:added', { response: data, cart: state.cart });
        if (options.open !== false) openCart(options.trigger);
        return data;
      });
    },

    change: function (payload) {
      return run(function () {
        return changeRequest(payload);
      });
    },

    update: function (payload) {
      return run(function () {
        return updateRequest(payload, false);
      });
    },

    get: function () {
      return fetchCart().then(function (cart) {
        state.cart = cart;
        return cart;
      });
    },

    refresh: function (cart) {
      return run(function () {
        return Promise.resolve({ cart: isCart(cart) ? cart : null });
      });
    },

    open: openCart,
    close: closeCart
  };

  Gaia.cart = api;

  /* ------------------------------------------------------------------ */
  /* Add to cart forms                                                  */
  /* ------------------------------------------------------------------ */

  function findErrorElement(form) {
    var el = form.querySelector('[data-cart-error]');
    if (!el && form.id) {
      var outside = document.querySelectorAll('[data-cart-error][data-form]');
      for (var i = 0; i < outside.length; i++) {
        if (outside[i].getAttribute('data-form') === form.id) return outside[i];
      }
    }
    return el;
  }

  function findSubmitButton(form, submitter) {
    if (submitter) return submitter;
    var button = form.querySelector('[type="submit"]');
    if (button || !form.id) return button;
    var outside = document.querySelectorAll('[type="submit"][form]');
    for (var i = 0; i < outside.length; i++) {
      if (outside[i].getAttribute('form') === form.id) return outside[i];
    }
    return null;
  }

  function onSubmit(event) {
    var form = event.target;
    if (!form || !form.getAttribute) return;

    if (form.hasAttribute('data-cart-discount-form')) {
      if (form.closest(REGIONS)) {
        event.preventDefault();
        applyDiscount(form);
      }
      return;
    }

    if (form.getAttribute('data-type') !== 'add-to-cart-form' || event.defaultPrevented) return;
    event.preventDefault();
    if (form.hasAttribute('data-cart-adding')) return;

    var button = findSubmitButton(form, event.submitter);
    if (button && (button.disabled || button.getAttribute('aria-disabled') === 'true')) return;

    var errorEl = findErrorElement(form);
    if (errorEl) {
      errorEl.textContent = '';
      errorEl.hidden = true;
    }

    form.setAttribute('data-cart-adding', '');
    if (button) {
      button.classList.add('is-loading');
      button.setAttribute('aria-busy', 'true');
    }

    api
      .add(new FormData(form), { open: true, trigger: button })
      .catch(function (error) {
        var message = errorText(error);
        if (errorEl) {
          if (!errorEl.hasAttribute('role')) errorEl.setAttribute('role', 'alert');
          errorEl.textContent = message;
          errorEl.hidden = false;
        } else {
          announce(message);
        }
      })
      .then(function () {
        form.removeAttribute('data-cart-adding');
        if (button) {
          button.classList.remove('is-loading');
          button.removeAttribute('aria-busy');
        }
      });
  }

  /* ------------------------------------------------------------------ */
  /* Line items                                                         */
  /* ------------------------------------------------------------------ */

  function showLineError(key, message) {
    var shown = false;
    targets().forEach(function (target) {
      var line = findLine(target.el, key);
      var el = (line && line.querySelector('[data-cart-line-error]')) || target.el.querySelector('[data-cart-message]');
      if (!el) return;
      el.textContent = message;
      el.hidden = false;
      shown = true;
    });
    if (!shown) announce(message);
  }

  function scheduleLine(key, quantity, delay) {
    var entry = lineTimers[key];
    if (entry) {
      window.clearTimeout(entry.timer);
    } else {
      entry = lineTimers[key] = {};
      pending++; /* hold: nothing re-renders while the customer is still clicking */
    }
    entry.quantity = quantity;
    entry.timer = window.setTimeout(function () {
      var finalQuantity = entry.quantity;
      delete lineTimers[key];
      run(function () {
        return changeRequest({ id: key, quantity: finalQuantity });
      }, true).then(
        function () {
          announce(finalQuantity === 0 ? strings().itemRemoved : strings().cartUpdated);
        },
        function (error) {
          showLineError(key, errorText(error));
        }
      );
    }, delay);
  }

  function lineOf(el) {
    var line = el.closest('[data-cart-line]');
    if (!line || !line.closest(REGIONS)) return null;
    var key = line.getAttribute('data-line-key');
    return key ? { el: line, key: key } : null;
  }

  function onQuantityChange(input) {
    var line = lineOf(input);
    if (!line) return;
    var quantity = parseInt(input.value, 10);
    if (isNaN(quantity) || quantity < 0) {
      input.value = input.defaultValue;
      return;
    }
    if (String(quantity) !== input.value) input.value = String(quantity);
    if (String(quantity) === input.defaultValue && !lineTimers[line.key]) return;
    line.el.classList.add(quantity === 0 ? 'is-loading' : 'is-updating');
    scheduleLine(line.key, quantity, QUANTITY_DELAY);
  }

  /* Safety net: change the number ourselves when no other script reacted to a
     click on a stepper button inside the cart. */
  function stepperFallback(button, event) {
    var wrapper = button.closest('.quantity');
    var input = wrapper && wrapper.querySelector('[data-cart-quantity]');
    if (!input || !input.closest(REGIONS)) return;
    window.setTimeout(function () {
      /* The shared stepper marks the click as handled, whichever script ran first. */
      if (!input.isConnected || event.defaultPrevented) return;
      var step = parseInt(input.step, 10) || 1;
      var min = input.min !== '' ? parseInt(input.min, 10) : 0;
      var max = input.max !== '' ? parseInt(input.max, 10) : Infinity;
      var current = parseInt(input.value, 10) || 0;
      var next = button.hasAttribute('data-quantity-minus') ? Math.max(min, current - step) : Math.min(max, current + step);
      if (next === current) return;
      input.value = String(next);
      input.dispatchEvent(new Event('change', { bubbles: true }));
    }, 0);
  }

  /* ------------------------------------------------------------------ */
  /* Order note                                                         */
  /* ------------------------------------------------------------------ */

  function saveNote(value) {
    if (value === lastSavedNote) return;
    lastSavedNote = value;
    run(function () {
      return updateRequest({ note: value }, true).then(function (result) {
        result.silent = true;
        return result;
      });
    }).catch(function () {
      lastSavedNote = null;
    });
  }

  function onNoteInput(textarea, immediate) {
    window.clearTimeout(noteTimer);
    var value = textarea.value;
    if (immediate) {
      saveNote(value);
      return;
    }
    noteTimer = window.setTimeout(function () {
      saveNote(value);
    }, NOTE_DELAY);
  }

  /* ------------------------------------------------------------------ */
  /* Discount codes                                                     */
  /* ------------------------------------------------------------------ */

  function sameCode(a, b) {
    return String(a).toLowerCase() === String(b).toLowerCase();
  }

  function domCodes() {
    var codes = [];
    Array.prototype.forEach.call(document.querySelectorAll('[data-discount-remove][data-code]'), function (el) {
      var code = el.getAttribute('data-code');
      if (code && !codes.some(function (existing) { return sameCode(existing, code); })) codes.push(code);
    });
    return codes;
  }

  function codesOf(cart) {
    if (cart && Array.isArray(cart.discount_codes)) {
      return cart.discount_codes
        .filter(function (entry) {
          return entry && entry.code && entry.applicable !== false;
        })
        .map(function (entry) {
          return entry.code;
        });
    }
    return domCodes();
  }

  function currentCart() {
    return state.cart ? Promise.resolve(state.cart) : api.get();
  }

  function setDiscountError(region, message) {
    var el = region && region.querySelector('[data-discount-error]');
    if (!el) {
      if (message) announce(message);
      return;
    }
    el.textContent = message || '';
    el.hidden = !message;
  }

  function applyDiscount(form) {
    var region = form.closest(REGIONS);
    var input = form.querySelector('[data-discount-input]');
    var button = form.querySelector('[data-discount-apply]');
    if (!input || (button && button.classList.contains('is-loading'))) return;

    var code = (input.value || '').trim();
    setDiscountError(region, '');
    if (!code) {
      input.focus();
      return;
    }

    var outcome = { rejected: false };
    if (button) {
      button.classList.add('is-loading');
      button.setAttribute('aria-busy', 'true');
    }

    run(function () {
      return currentCart().then(function (cart) {
        var existing = codesOf(cart);
        if (existing.some(function (entry) { return sameCode(entry, code); })) return { cart: null };

        return updateRequest({ discount: existing.concat(code).join(',') }, false).then(
          function (result) {
            var list = result.cart && result.cart.discount_codes;
            if (!Array.isArray(list)) return result;
            var match = list.filter(function (entry) {
              return entry && sameCode(entry.code, code);
            })[0];
            if (match && match.applicable !== false) return result;

            /* Shopify did not accept the code: take it off the cart again. */
            outcome.rejected = true;
            return updateRequest({ discount: existing.join(',') }, false);
          },
          function (error) {
            if (error && error.status === 422) {
              outcome.rejected = true;
              return {};
            }
            throw error;
          }
        );
      });
    }).then(
      function () {
        var liveInput = region && region.querySelector('[data-discount-input]');
        if (outcome.rejected) {
          setDiscountError(region, strings().discountNotApplicable);
          if (liveInput) liveInput.focus();
        } else {
          if (liveInput) liveInput.value = '';
          announce(strings().discountApplied);
        }
      },
      function (error) {
        setDiscountError(region, errorText(error));
      }
    );
  }

  function removeDiscount(button) {
    var code = button.getAttribute('data-code');
    var region = button.closest(REGIONS);
    if (!code || button.disabled) return;
    button.disabled = true;
    setDiscountError(region, '');

    run(function () {
      return currentCart().then(function (cart) {
        var remaining = codesOf(cart).filter(function (entry) {
          return !sameCode(entry, code);
        });
        return updateRequest({ discount: remaining.join(',') }, false);
      });
    }).then(
      function () {
        announce(strings().discountRemoved);
      },
      function (error) {
        button.disabled = false;
        setDiscountError(region, errorText(error));
      }
    );
  }

  /* ------------------------------------------------------------------ */
  /* Delegated events                                                   */
  /* ------------------------------------------------------------------ */

  document.addEventListener('submit', onSubmit);

  document.addEventListener('change', function (event) {
    var target = event.target;
    if (!target || !target.matches) return;
    if (target.matches('[data-cart-quantity]')) onQuantityChange(target);
    else if (target.matches('[data-cart-note]')) onNoteInput(target, true);
  });

  document.addEventListener('input', function (event) {
    var target = event.target;
    if (target && target.matches && target.matches('[data-cart-note]')) onNoteInput(target, false);
  });

  document.addEventListener('keydown', function (event) {
    var target = event.target;
    if (event.key !== 'Enter' || !target || !target.matches || !target.matches('[data-cart-quantity]')) return;
    if (!target.closest(REGIONS)) return;
    /* Enter in a quantity field updates the line instead of starting checkout. */
    event.preventDefault();
    onQuantityChange(target);
  });

  document.addEventListener('click', function (event) {
    var target = event.target;
    if (!target || !target.closest) return;

    var stepper = target.closest('[data-quantity-minus], [data-quantity-plus]');
    if (stepper) {
      stepperFallback(stepper, event);
      return;
    }

    var remove = target.closest('[data-cart-remove]');
    if (remove) {
      var line = lineOf(remove);
      if (!line) return;
      event.preventDefault();
      line.el.classList.add('is-loading');
      scheduleLine(line.key, 0, 0);
      return;
    }

    var discountRemove = target.closest('[data-discount-remove]');
    if (discountRemove && discountRemove.closest(REGIONS)) {
      event.preventDefault();
      removeDiscount(discountRemove);
    }
  });

  /* Coming back with the browser's back button: the cached page may be out of date. */
  window.addEventListener('pageshow', function (event) {
    if (event.persisted) api.refresh().catch(noop);
  });

  /* Theme editor: show the drawer while its section is selected. */
  document.addEventListener('shopify:section:select', function (event) {
    var drawer = getDrawer();
    if (drawer && event.target && event.target.contains && event.target.contains(drawer) && typeof drawer.open === 'function') {
      drawer.open();
    }
  });

  document.addEventListener('shopify:section:deselect', function (event) {
    var drawer = getDrawer();
    if (drawer && event.target && event.target.contains && event.target.contains(drawer)) closeCart();
  });
})();
