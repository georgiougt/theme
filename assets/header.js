/*
 * Gaia theme: header group behaviour.
 *   <gaia-announcement>  marquee fill, rotating announcements
 *   <gaia-header>        height variables, sticky modes, dropdown menus, search panel
 *   <gaia-search>        live search suggestions
 * Loaded with `defer` by the announcement bar and header sections (guarded against double loading).
 */
(function () {
  'use strict';

  if (!('customElements' in window) || window.customElements.get('gaia-header')) return;

  var root = document.documentElement;
  var reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)');
  var canHover = window.matchMedia('(hover: hover) and (pointer: fine)');
  var lastVars = {};

  function setRootVar(name, value) {
    if (lastVars[name] === value) return;
    lastVars[name] = value;
    root.style.setProperty(name, value);
  }

  /* Publishes --header-height, --announcement-height, --header-group-height, --header-offset-top. */
  function measure() {
    var group = document.getElementById('header-group');
    var header = document.querySelector('.header');
    var bar = document.querySelector('.announcement');
    var headerHeight = header ? header.offsetHeight : 0;

    setRootVar('--header-height', headerHeight + 'px');
    setRootVar('--announcement-height', (bar ? bar.offsetHeight : 0) + 'px');

    if (group) {
      setRootVar('--header-group-height', Math.max(group.offsetHeight - headerHeight, 0) + 'px');
      if (header) {
        var offset = Math.round(header.getBoundingClientRect().top - group.getBoundingClientRect().top);
        setRootVar('--header-offset-top', Math.max(offset, 0) + 'px');
      }
    }
  }

  var measureQueued = false;
  function queueMeasure() {
    if (measureQueued) return;
    measureQueued = true;
    window.requestAnimationFrame(function () {
      measureQueued = false;
      measure();
    });
  }

  function observeSize(element) {
    if (!('ResizeObserver' in window)) {
      window.addEventListener('resize', queueMeasure);
      return null;
    }
    var observer = new ResizeObserver(queueMeasure);
    observer.observe(element);
    return observer;
  }

  /* ------------------------------------------------------------------ */
  /* Announcement bar                                                    */
  /* ------------------------------------------------------------------ */

  class GaiaAnnouncement extends HTMLElement {
    connectedCallback() {
      this.mode = this.dataset.mode;
      this.sizeObserver = observeSize(this);

      if (this.mode === 'marquee') this.setupMarquee();
      if (this.mode === 'rotate') this.setupRotation();

      this.onBlockSelect = this.handleBlockSelect.bind(this);
      this.onBlockDeselect = this.handleBlockDeselect.bind(this);
      this.addEventListener('shopify:block:select', this.onBlockSelect);
      this.addEventListener('shopify:block:deselect', this.onBlockDeselect);

      queueMeasure();
    }

    disconnectedCallback() {
      if (this.sizeObserver) this.sizeObserver.disconnect();
      if (this.fillObserver) this.fillObserver.disconnect();
      this.stopRotation();
      this.removeEventListener('shopify:block:select', this.onBlockSelect);
      this.removeEventListener('shopify:block:deselect', this.onBlockDeselect);
      queueMeasure();
    }

    /* Marquee: make sure there are enough copies of the message group to cover the bar. */
    setupMarquee() {
      this.track = this.querySelector('[data-track]');
      if (!this.track) return;
      this.fillMarquee();
      if ('ResizeObserver' in window) {
        this.fillObserver = new ResizeObserver(this.fillMarquee.bind(this));
        this.fillObserver.observe(this);
      }
    }

    fillMarquee() {
      var group = this.track.querySelector('[data-group]');
      var template = this.track.querySelector('[data-clone]');
      if (!group || !template) return;

      var groupWidth = group.offsetWidth;
      if (!groupWidth) return;

      var needed = Math.min(Math.ceil(this.offsetWidth / groupWidth) + 1, 60);
      while (this.track.children.length < needed) {
        this.track.appendChild(template.cloneNode(true));
      }
      this.style.setProperty('--announcement-copies', String(this.track.children.length));
    }

    /* Rotation: one announcement at a time. */
    setupRotation() {
      this.slides = Array.prototype.slice.call(this.querySelectorAll('[data-slide]'));
      this.slidesWrapper = this.querySelector('[data-slides]');
      if (this.slides.length < 2) return;

      this.index = 0;
      this.interval = Math.max(parseInt(this.dataset.interval, 10) || 5, 2) * 1000;

      var previous = this.querySelector('[data-announcement-prev]');
      var next = this.querySelector('[data-announcement-next]');
      var self = this;

      if (previous) {
        previous.hidden = false;
        previous.addEventListener('click', function () {
          self.show(self.index - 1, true);
        });
      }
      if (next) {
        next.hidden = false;
        next.addEventListener('click', function () {
          self.show(self.index + 1, true);
        });
      }

      this.addEventListener('mouseenter', this.stopRotation.bind(this));
      this.addEventListener('mouseleave', this.startRotation.bind(this));
      this.addEventListener('focusin', this.stopRotation.bind(this));
      this.addEventListener('focusout', function (event) {
        if (!self.contains(event.relatedTarget)) self.startRotation();
      });

      this.show(0, false);
      this.startRotation();
    }

    show(index, announce) {
      if (!this.slides || !this.slides.length) return;
      this.index = (index + this.slides.length) % this.slides.length;
      if (this.slidesWrapper) this.slidesWrapper.setAttribute('aria-live', announce ? 'polite' : 'off');
      for (var i = 0; i < this.slides.length; i++) {
        this.slides[i].classList.toggle('is-active', i === this.index);
      }
    }

    startRotation() {
      this.stopRotation();
      if (this.mode !== 'rotate' || !this.slides || this.slides.length < 2) return;
      if (reducedMotion.matches || this.editing) return;
      var self = this;
      this.timer = window.setInterval(function () {
        self.show(self.index + 1, false);
      }, this.interval);
    }

    stopRotation() {
      if (this.timer) window.clearInterval(this.timer);
      this.timer = null;
    }

    /* Theme editor: bring the selected announcement into view and hold it there. */
    handleBlockSelect(event) {
      var target = event.target;
      this.editing = true;

      if (this.mode === 'rotate' && this.slides) {
        var slideIndex = this.slides.indexOf(target);
        this.stopRotation();
        if (slideIndex > -1) this.show(slideIndex, false);
        return;
      }

      if (this.mode === 'marquee' && this.track) {
        this.classList.add('is-editing');
        this.track.style.animation = 'none';
        this.track.style.transform = 'none';
        var shift = target.getBoundingClientRect().left - this.track.getBoundingClientRect().left - 16;
        this.track.style.transform = 'translateX(' + -Math.max(shift, 0) + 'px)';
      }
    }

    handleBlockDeselect() {
      this.editing = false;
      if (this.mode === 'rotate') this.startRotation();
      if (this.mode === 'marquee' && this.track) {
        this.classList.remove('is-editing');
        this.track.style.animation = '';
        this.track.style.transform = '';
      }
    }
  }

  /* ------------------------------------------------------------------ */
  /* Header                                                              */
  /* ------------------------------------------------------------------ */

  class GaiaHeader extends HTMLElement {
    connectedCallback() {
      this.group = document.getElementById('header-group');
      this.sizeObserver = observeSize(this);
      this.groupObserver = this.group ? observeSize(this.group) : null;
      this.lastScroll = window.scrollY || 0;
      this.closeTimers = new Map();

      this.applyStickyMode();
      this.setupMenus();
      this.setupSearch();

      this.onKeydown = this.handleKeydown.bind(this);
      this.onDocumentClick = this.handleDocumentClick.bind(this);
      this.onScroll = this.handleScroll.bind(this);
      this.addEventListener('keydown', this.onKeydown);
      document.addEventListener('click', this.onDocumentClick);
      if (this.stickyMode === 'scroll-up') window.addEventListener('scroll', this.onScroll, { passive: true });

      measure();
    }

    disconnectedCallback() {
      if (this.sizeObserver) this.sizeObserver.disconnect();
      if (this.groupObserver) this.groupObserver.disconnect();
      document.removeEventListener('click', this.onDocumentClick);
      window.removeEventListener('scroll', this.onScroll);
      if (this.backdrop && this.onBackdropClick) this.backdrop.removeEventListener('click', this.onBackdropClick);
      if (this.group) this.group.classList.remove('is-header-hidden');
    }

    /* Sticky ---------------------------------------------------------- */

    applyStickyMode() {
      var overlay = window.GaiaHeaderOverlay && window.GaiaHeaderOverlay.active;
      var mode = this.dataset.sticky;
      this.stickyMode = !overlay && (mode === 'always' || mode === 'scroll-up') ? mode : 'none';
      if (!this.group) return;
      if (this.stickyMode === 'none') {
        this.group.removeAttribute('data-header-sticky');
      } else {
        this.group.setAttribute('data-header-sticky', this.stickyMode);
      }
    }

    handleScroll() {
      if (!this.group) return;
      var position = window.scrollY || 0;
      var delta = position - this.lastScroll;
      if (Math.abs(delta) < 6) return;
      this.lastScroll = position;

      var busy =
        this.isSearchOpen() ||
        !!this.querySelector('[data-menu-item].is-open') ||
        root.classList.contains('scroll-locked') ||
        this.contains(document.activeElement);
      var hide = delta > 0 && position > this.group.offsetHeight + 80 && !busy;
      this.group.classList.toggle('is-header-hidden', hide);
    }

    /* Dropdown and mega menus ----------------------------------------- */

    setupMenus() {
      var self = this;
      this.menuItems = Array.prototype.slice.call(this.querySelectorAll('[data-menu-item]'));

      this.menuItems.forEach(function (item) {
        var toggle = item.querySelector('[data-menu-toggle]');
        if (!toggle) return;

        toggle.addEventListener('click', function (event) {
          event.preventDefault();
          if (item.classList.contains('is-open')) {
            self.closeMenu(item);
          } else {
            self.openMenu(item);
          }
        });

        item.addEventListener('mouseenter', function () {
          if (!canHover.matches) return;
          self.cancelClose(item);
          self.openMenu(item);
        });

        item.addEventListener('mouseleave', function () {
          if (!canHover.matches) return;
          self.scheduleClose(item);
        });

        item.addEventListener('focusout', function (event) {
          if (event.relatedTarget && !item.contains(event.relatedTarget)) self.closeMenu(item);
        });
      });
    }

    openMenu(item) {
      var self = this;
      this.menuItems.forEach(function (other) {
        if (other !== item) self.closeMenu(other);
      });
      if (item.classList.contains('is-open')) return;

      var toggle = item.querySelector('[data-menu-toggle]');
      var panel = item.querySelector('[data-menu-panel]');
      item.classList.add('is-open');
      if (toggle) toggle.setAttribute('aria-expanded', 'true');

      if (panel && !panel.classList.contains('header-menu__panel--mega')) {
        panel.classList.remove('is-flipped');
        if (panel.getBoundingClientRect().right > root.clientWidth - 8) panel.classList.add('is-flipped');
      }
    }

    closeMenu(item) {
      this.cancelClose(item);
      if (!item.classList.contains('is-open')) return;
      var toggle = item.querySelector('[data-menu-toggle]');
      item.classList.remove('is-open');
      if (toggle) toggle.setAttribute('aria-expanded', 'false');
    }

    scheduleClose(item) {
      var self = this;
      this.cancelClose(item);
      this.closeTimers.set(
        item,
        window.setTimeout(function () {
          self.closeMenu(item);
        }, 180)
      );
    }

    cancelClose(item) {
      var timer = this.closeTimers.get(item);
      if (timer) window.clearTimeout(timer);
      this.closeTimers.delete(item);
    }

    closeAllMenus() {
      var self = this;
      var closed = null;
      this.menuItems.forEach(function (item) {
        if (item.classList.contains('is-open')) closed = item;
        self.closeMenu(item);
      });
      return closed;
    }

    /* Search panel ---------------------------------------------------- */

    setupSearch() {
      var self = this;
      this.searchPanel = this.querySelector('[data-search-panel]');
      this.searchToggle = this.querySelector('[data-search-toggle]');
      if (!this.searchPanel || !this.searchToggle) return;

      this.backdrop = this.parentElement ? this.parentElement.querySelector('[data-search-backdrop]') : null;
      this.searchToggle.setAttribute('role', 'button');
      this.searchToggle.setAttribute('aria-expanded', 'false');

      this.searchToggle.addEventListener('click', function (event) {
        event.preventDefault();
        if (self.isSearchOpen()) {
          self.closeSearch(true);
        } else {
          self.openSearch();
        }
      });

      this.searchToggle.addEventListener('keydown', function (event) {
        if (event.key === ' ') {
          event.preventDefault();
          self.searchToggle.click();
        }
      });

      var closeButton = this.searchPanel.querySelector('[data-search-close]');
      if (closeButton) {
        closeButton.addEventListener('click', function () {
          self.closeSearch(true);
        });
      }

      if (this.backdrop) {
        this.onBackdropClick = function () {
          self.closeSearch(false);
        };
        this.backdrop.addEventListener('click', this.onBackdropClick);
      }

      this.searchPanel.addEventListener('focusout', function (event) {
        var next = event.relatedTarget;
        if (next && !self.searchPanel.contains(next) && next !== self.searchToggle) self.closeSearch(false);
      });
    }

    isSearchOpen() {
      return !!this.searchPanel && !this.searchPanel.hidden;
    }

    openSearch() {
      this.closeAllMenus();
      if (this.group) this.group.classList.remove('is-header-hidden');
      this.searchPanel.hidden = false;
      if (this.backdrop) this.backdrop.hidden = false;
      this.searchToggle.setAttribute('aria-expanded', 'true');
      this.classList.add('is-search-open');
      var input = this.searchPanel.querySelector('input[type="search"]');
      if (input) {
        input.focus();
        input.select();
      }
    }

    closeSearch(returnFocus) {
      if (!this.isSearchOpen()) return;
      this.searchPanel.hidden = true;
      if (this.backdrop) this.backdrop.hidden = true;
      this.searchToggle.setAttribute('aria-expanded', 'false');
      this.classList.remove('is-search-open');
      if (returnFocus) this.searchToggle.focus();
    }

    /* Shared ---------------------------------------------------------- */

    handleKeydown(event) {
      if (event.key !== 'Escape') return;

      if (this.isSearchOpen()) {
        event.preventDefault();
        this.closeSearch(true);
        return;
      }

      var closed = this.closeAllMenus();
      if (closed) {
        event.preventDefault();
        var toggle = closed.querySelector('[data-menu-toggle]');
        if (toggle) toggle.focus();
      }
    }

    handleDocumentClick(event) {
      var self = this;
      this.menuItems.forEach(function (item) {
        if (!item.contains(event.target)) self.closeMenu(item);
      });
    }
  }

  /* ------------------------------------------------------------------ */
  /* Live search                                                         */
  /* ------------------------------------------------------------------ */

  class GaiaSearch extends HTMLElement {
    connectedCallback() {
      this.input = this.querySelector('input[type="search"]');
      this.results = this.querySelector('[data-search-results]');
      this.status = this.querySelector('[data-search-status]');
      if (!this.input || !this.results || !this.hasAttribute('data-predictive') || !this.dataset.url) return;

      this.cache = {};
      this.controller = null;
      this.timer = null;
      this.activeIndex = -1;

      this.input.setAttribute('role', 'combobox');
      this.input.setAttribute('aria-autocomplete', 'list');
      this.input.setAttribute('aria-controls', this.results.id);
      this.input.setAttribute('aria-expanded', 'false');

      this.input.addEventListener('input', this.handleInput.bind(this));
      this.input.addEventListener('keydown', this.handleKeydown.bind(this));
      this.input.addEventListener('focus', this.handleFocus.bind(this));
    }

    disconnectedCallback() {
      window.clearTimeout(this.timer);
      if (this.controller) this.controller.abort();
    }

    query() {
      return this.input.value.trim();
    }

    handleFocus() {
      if (this.query() && !this.results.innerHTML.trim()) this.request(this.query());
    }

    handleInput() {
      var self = this;
      var terms = this.query();
      window.clearTimeout(this.timer);

      if (!terms) {
        if (this.controller) this.controller.abort();
        this.clear();
        return;
      }

      this.timer = window.setTimeout(function () {
        self.request(terms);
      }, 250);
    }

    request(terms) {
      var self = this;
      if (this.controller) this.controller.abort();

      if (this.cache[terms]) {
        this.render(this.cache[terms]);
        return;
      }

      this.controller = 'AbortController' in window ? new AbortController() : null;
      this.setLoading(true);

      var separator = this.dataset.url.indexOf('?') > -1 ? '&' : '?';
      var url =
        this.dataset.url +
        separator +
        'q=' +
        encodeURIComponent(terms) +
        '&section_id=predictive-search' +
        '&' +
        encodeURIComponent('resources[type]') +
        '=product,collection,page,article,query' +
        '&' +
        encodeURIComponent('resources[limit]') +
        '=6' +
        '&' +
        encodeURIComponent('resources[limit_scope]') +
        '=each';

      fetch(url, {
        signal: this.controller ? this.controller.signal : undefined,
        headers: { 'X-Requested-With': 'XMLHttpRequest' }
      })
        .then(function (response) {
          if (!response.ok) throw new Error('Search request failed: ' + response.status);
          return response.text();
        })
        .then(function (html) {
          var parsed = new DOMParser().parseFromString(html, 'text/html');
          var source = parsed.querySelector('[data-predictive-results]');
          var result = {
            markup: source ? source.innerHTML : '',
            status: source ? source.getAttribute('data-status') || '' : ''
          };
          self.cache[terms] = result;
          self.setLoading(false);
          if (self.query() === terms) self.render(result);
        })
        .catch(function (error) {
          if (error && error.name === 'AbortError') return;
          /* Live results are an enhancement: on failure the normal search form still works. */
          self.setLoading(false);
          self.clear();
        });
    }

    setLoading(loading) {
      this.classList.toggle('is-loading', loading);
      if (loading && this.status) this.status.textContent = this.dataset.loadingText || '';
    }

    render(result) {
      this.results.innerHTML = result.markup;
      this.results.hidden = !result.markup;
      this.input.setAttribute('aria-expanded', result.markup ? 'true' : 'false');
      this.setActive(-1);
      if (this.status) this.status.textContent = result.status;
    }

    clear() {
      this.setLoading(false);
      this.results.innerHTML = '';
      this.results.hidden = true;
      this.input.setAttribute('aria-expanded', 'false');
      this.input.removeAttribute('aria-activedescendant');
      this.activeIndex = -1;
      if (this.status) this.status.textContent = '';
    }

    options() {
      return Array.prototype.slice.call(this.results.querySelectorAll('[role="option"]'));
    }

    setActive(index) {
      var options = this.options();
      this.activeIndex = index;

      options.forEach(function (option, position) {
        var active = position === index;
        option.classList.toggle('is-active', active);
        option.setAttribute('aria-selected', active ? 'true' : 'false');
      });

      if (index > -1 && options[index]) {
        this.input.setAttribute('aria-activedescendant', options[index].id);
        options[index].scrollIntoView({ block: 'nearest' });
      } else {
        this.input.removeAttribute('aria-activedescendant');
      }
    }

    handleKeydown(event) {
      var options = this.options();
      if (!options.length || this.results.hidden) return;

      switch (event.key) {
        case 'ArrowDown':
          event.preventDefault();
          this.setActive(this.activeIndex + 1 >= options.length ? 0 : this.activeIndex + 1);
          break;
        case 'ArrowUp':
          event.preventDefault();
          this.setActive(this.activeIndex <= 0 ? options.length - 1 : this.activeIndex - 1);
          break;
        case 'Home':
          if (this.activeIndex > -1) {
            event.preventDefault();
            this.setActive(0);
          }
          break;
        case 'End':
          if (this.activeIndex > -1) {
            event.preventDefault();
            this.setActive(options.length - 1);
          }
          break;
        case 'Enter':
          if (this.activeIndex > -1 && options[this.activeIndex]) {
            var link = options[this.activeIndex].querySelector('a[href]');
            if (link) {
              event.preventDefault();
              link.click();
            }
          }
          break;
        default:
          break;
      }
    }
  }

  window.customElements.define('gaia-announcement', GaiaAnnouncement);
  window.customElements.define('gaia-header', GaiaHeader);
  window.customElements.define('gaia-search', GaiaSearch);

  window.addEventListener('load', measure);
  document.addEventListener('shopify:section:load', queueMeasure);
  document.addEventListener('shopify:section:unload', queueMeasure);
})();
