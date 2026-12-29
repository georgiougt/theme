/*
 * Gaia theme: filtering, sorting and paging of collection and search results.
 *
 * <gaia-facets data-section-id="…" data-pagination-mode="numbered|load_more|infinite">
 *
 * Everything inside the element already works as plain links and a GET form.
 * This script fetches the same URL with `section_id`, swaps every
 * [data-facets-region] with its fresh copy and keeps the address bar,
 * the browser history and the keyboard focus in step.
 *
 * Grid density (optional, when a [data-grid-toggle] group is present): the
 * shopper's choice is kept in localStorage per viewport class and written to
 * this element as data-grid-mobile / data-grid-desktop ("roomy" | "dense").
 * The grid is styled from those attributes, so a re-rendered grid keeps it.
 */
(function () {
  'use strict';

  if (!('customElements' in window) || customElements.get('gaia-facets')) return;

  var PRICE_DELAY = 650;
  var DENSITY_KEY = 'gaia:grid-density:';
  var wideViewport = window.matchMedia('(min-width: 750px)');

  function validDensity(value) {
    return value === 'roomy' || value === 'dense';
  }

  function pathOf(url) {
    return url.pathname + url.search;
  }

  function prefersReducedMotion() {
    return window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  }

  class GaiaFacets extends HTMLElement {
    connectedCallback() {
      this.sectionId = this.dataset.sectionId;
      this.currentPath = pathOf(window.location);
      this.request = null;
      this.priceTimer = null;
      this.loadingMore = false;
      this.observer = null;

      this.onChange = this.onChange.bind(this);
      this.onInput = this.onInput.bind(this);
      this.onSubmit = this.onSubmit.bind(this);
      this.onClick = this.onClick.bind(this);
      this.onKeydown = this.onKeydown.bind(this);
      this.onDocumentClick = this.onDocumentClick.bind(this);
      this.onPopState = this.onPopState.bind(this);
      this.syncDensity = this.syncDensity.bind(this);

      this.addEventListener('change', this.onChange);
      this.addEventListener('input', this.onInput);
      this.addEventListener('submit', this.onSubmit);
      this.addEventListener('click', this.onClick);
      this.addEventListener('keydown', this.onKeydown);
      document.addEventListener('click', this.onDocumentClick);
      window.addEventListener('popstate', this.onPopState);

      this.watchInfinite();
      this.setupDensity();
    }

    disconnectedCallback() {
      if (wideViewport.removeEventListener) wideViewport.removeEventListener('change', this.syncDensity);
      else if (wideViewport.removeListener) wideViewport.removeListener(this.syncDensity);
      this.removeEventListener('change', this.onChange);
      this.removeEventListener('input', this.onInput);
      this.removeEventListener('submit', this.onSubmit);
      this.removeEventListener('click', this.onClick);
      this.removeEventListener('keydown', this.onKeydown);
      document.removeEventListener('click', this.onDocumentClick);
      window.removeEventListener('popstate', this.onPopState);
      window.clearTimeout(this.priceTimer);
      if (this.request) this.request.abort();
      if (this.observer) this.observer.disconnect();
    }

    /* ---------- events ---------- */

    formOf(control) {
      // `control.form` also resolves selects linked with the form="" attribute.
      var form = control.form || control.closest('form');
      return form && form.hasAttribute('data-facets-form') ? form : null;
    }

    onChange(event) {
      var control = event.target;
      if (!control || !control.name) return;
      var form = this.formOf(control);
      if (!form) return;
      window.clearTimeout(this.priceTimer);
      this.load(this.urlFromForm(form));
    }

    onInput(event) {
      var control = event.target;
      if (!control || !control.hasAttribute || !control.hasAttribute('data-facets-price')) return;
      var form = this.formOf(control);
      if (!form) return;
      var self = this;
      window.clearTimeout(this.priceTimer);
      this.priceTimer = window.setTimeout(function () {
        self.load(self.urlFromForm(form));
      }, PRICE_DELAY);
    }

    onSubmit(event) {
      var form = event.target;
      if (!form || !form.hasAttribute || !form.hasAttribute('data-facets-form')) return;
      event.preventDefault();
      window.clearTimeout(this.priceTimer);
      this.load(this.urlFromForm(form));
      var drawer = form.closest('gaia-drawer');
      if (drawer && typeof drawer.close === 'function') drawer.close();
    }

    onClick(event) {
      if (event.defaultPrevented || event.button !== 0) return;
      var target = event.target;
      if (!target || !target.closest) return;

      var density = target.closest('[data-grid-density]');
      if (density && this.contains(density)) {
        this.setDensity(density.getAttribute('data-grid-density'));
        return;
      }

      if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;

      var more = target.closest('[data-load-more-link]');
      if (more && this.contains(more)) {
        event.preventDefault();
        this.loadMore(more, 'next', true);
        return;
      }

      var previous = target.closest('[data-load-previous-link]');
      if (previous && this.contains(previous)) {
        event.preventDefault();
        this.loadMore(previous, 'previous', true);
        return;
      }

      var link = target.closest('a[data-facets-link], .pagination a[href]');
      if (link && this.contains(link)) {
        event.preventDefault();
        this.load(link.href, { scroll: Boolean(link.closest('.pagination')) });
      }
    }

    onKeydown(event) {
      if (event.key !== 'Escape' || !event.target.closest) return;
      var group = event.target.closest('.facets--bar details[open]');
      if (!group) return;
      group.open = false;
      var summary = group.querySelector('summary');
      if (summary) summary.focus();
    }

    onDocumentClick(event) {
      var groups = this.querySelectorAll('.facets--bar details[open]');
      for (var i = 0; i < groups.length; i++) {
        // A click target that was swapped out while the request ran is not "outside".
        if (event.target.isConnected && !groups[i].contains(event.target)) groups[i].open = false;
      }
    }

    onPopState() {
      var path = pathOf(window.location);
      if (path === this.currentPath) return;
      this.load(path, { history: false });
    }

    /* ---------- filtering ---------- */

    urlFromForm(form) {
      var params = new URLSearchParams();
      new FormData(form).forEach(function (value, key) {
        if (typeof value !== 'string' || value === '') return;
        params.append(key, value);
      });
      var action = form.getAttribute('action') || window.location.pathname;
      var query = params.toString();
      return query ? action + '?' + query : action;
    }

    sectionUrl(target) {
      var url = new URL(target.href);
      url.searchParams.set('section_id', this.sectionId);
      return url.toString();
    }

    load(url, options) {
      options = options || {};
      var self = this;
      var target = new URL(url, window.location.href);
      var path = pathOf(target);

      if (target.origin !== window.location.origin) {
        window.location.href = target.href;
        return Promise.resolve();
      }
      if (options.history !== false && path === this.currentPath) return Promise.resolve();

      if (this.request) this.request.abort();
      var request = 'AbortController' in window ? new AbortController() : null;
      this.request = request;
      this.setBusy(true);

      return fetch(this.sectionUrl(target), { signal: request ? request.signal : undefined, credentials: 'same-origin' })
        .then(function (response) {
          if (!response.ok) throw new Error('Request failed: ' + response.status);
          return response.text();
        })
        .then(function (html) {
          var fresh = new DOMParser().parseFromString(html, 'text/html');
          if (!fresh.querySelector('[data-facets-region]')) throw new Error('Unexpected response');

          var state = self.captureState();
          self.swapRegions(fresh);
          if (options.history !== false) window.history.pushState({ gaiaFacets: true }, '', path);
          self.currentPath = path;
          self.restoreState(state);
          self.syncImageSizes();
          self.request = null;
          self.setBusy(false);
          self.watchInfinite();
          if (options.scroll) self.scrollToTop();
          self.announce();
        })
        .catch(function (error) {
          if (error && error.name === 'AbortError') return;
          // Anything unexpected: fall back to a normal page load.
          window.location.href = target.href;
        });
    }

    swapRegions(fresh) {
      var regions = this.querySelectorAll('[data-facets-region]');
      for (var i = 0; i < regions.length; i++) {
        var name = regions[i].getAttribute('data-facets-region');
        var replacement = fresh.querySelector('[data-facets-region="' + name + '"]');
        if (replacement) regions[i].innerHTML = replacement.innerHTML;
      }
    }

    captureState() {
      var open = {};
      var forms = this.querySelectorAll('form[data-facets-form]');
      for (var i = 0; i < forms.length; i++) {
        var groups = forms[i].querySelectorAll('details[data-facet-key]');
        for (var j = 0; j < groups.length; j++) {
          open[forms[i].id + '|' + groups[j].getAttribute('data-facet-key')] = groups[j].open;
        }
      }

      var scroller = this.querySelector('.facets__scroll');
      var active = document.activeElement;
      var inside = Boolean(active && active !== document.body && this.contains(active));
      return {
        open: open,
        scrollTop: scroller ? scroller.scrollTop : 0,
        hadFocus: inside,
        focusId: inside ? active.id : '',
        typedValue: inside && active.hasAttribute('data-facets-price') ? active.value : null
      };
    }

    restoreState(state) {
      var forms = this.querySelectorAll('form[data-facets-form]');
      for (var i = 0; i < forms.length; i++) {
        var groups = forms[i].querySelectorAll('details[data-facet-key]');
        for (var j = 0; j < groups.length; j++) {
          var key = forms[i].id + '|' + groups[j].getAttribute('data-facet-key');
          if (Object.prototype.hasOwnProperty.call(state.open, key)) groups[j].open = state.open[key];
        }
      }

      // The drawer's scrolling body is re-rendered: put it back where it was.
      var scroller = this.querySelector('.facets__scroll');
      if (scroller && state.scrollTop) scroller.scrollTop = state.scrollTop;

      if (!state.hadFocus) return;
      if (this.contains(document.activeElement) && document.activeElement !== document.body) return;

      var next = state.focusId ? document.getElementById(state.focusId) : null;
      if (next && this.contains(next) && !next.disabled) {
        // Keep what the shopper typed while the request was on its way.
        if (state.typedValue !== null && next.hasAttribute('data-facets-price')) next.value = state.typedValue;
        next.focus({ preventScroll: true });
        return;
      }

      var fallback = this.querySelector('[data-facets-region="count"]');
      if (fallback) {
        if (!fallback.hasAttribute('tabindex')) fallback.setAttribute('tabindex', '-1');
        fallback.focus({ preventScroll: true });
      }
    }

    setBusy(busy) {
      this.classList.toggle('is-loading', busy);
      var results = this.querySelector('[data-facets-region="results"]');
      if (results) results.setAttribute('aria-busy', busy ? 'true' : 'false');
    }

    announce() {
      if (window.Gaia && typeof window.Gaia.emit === 'function') {
        window.Gaia.emit('facets:updated', { sectionId: this.sectionId, url: this.currentPath });
      }
    }

    scrollToTop() {
      var rect = this.getBoundingClientRect();
      if (rect.top >= 0) return;
      var offset = parseFloat(getComputedStyle(document.documentElement).getPropertyValue('--header-height')) || 0;
      window.scrollTo({
        top: rect.top + window.scrollY - offset - 16,
        behavior: prefersReducedMotion() ? 'auto' : 'smooth'
      });
    }

    /* ---------- grid density ---------- */

    setupDensity() {
      this.densityToggle = this.querySelector('[data-grid-toggle]');
      if (!this.densityToggle) return;

      // The inline script next to the toolbar already did this on first paint;
      // repeating it covers sections that the theme editor inserts later.
      var scopes = ['mobile', 'desktop'];
      for (var i = 0; i < scopes.length; i++) {
        var saved = null;
        try {
          saved = window.localStorage.getItem(DENSITY_KEY + scopes[i]);
        } catch (error) {
          saved = null;
        }
        if (validDensity(saved)) this.setAttribute('data-grid-' + scopes[i], saved);
      }

      if (wideViewport.addEventListener) wideViewport.addEventListener('change', this.syncDensity);
      else if (wideViewport.addListener) wideViewport.addListener(this.syncDensity);
      this.syncDensity();
    }

    densityScope() {
      return wideViewport.matches ? 'desktop' : 'mobile';
    }

    currentDensity() {
      var scope = this.densityScope();
      var chosen = this.getAttribute('data-grid-' + scope);
      if (validDensity(chosen)) return chosen;
      if (scope === 'desktop') return 'roomy';
      return this.getAttribute('data-grid-mobile-default') === 'roomy' ? 'roomy' : 'dense';
    }

    setDensity(value) {
      if (!this.densityToggle || !validDensity(value)) return;
      var scope = this.densityScope();
      this.setAttribute('data-grid-' + scope, value);
      try {
        window.localStorage.setItem(DENSITY_KEY + scope, value);
      } catch (error) {
        // Private browsing or blocked storage: the choice still holds for this page.
      }
      this.syncDensity();
    }

    syncDensity() {
      if (!this.densityToggle) return;
      var current = this.currentDensity();
      var buttons = this.densityToggle.querySelectorAll('[data-grid-density]');
      for (var i = 0; i < buttons.length; i++) {
        buttons[i].setAttribute(
          'aria-pressed',
          buttons[i].getAttribute('data-grid-density') === current ? 'true' : 'false'
        );
      }
      this.syncImageSizes();
    }

    // Cards are rendered for the merchant's own mobile column count. When the
    // shopper picks one per row instead of two, ask for the wider image.
    syncImageSizes() {
      if (!this.densityToggle || this.getAttribute('data-grid-mobile') !== 'roomy') return;
      var images = this.querySelectorAll('[data-product-grid] img[sizes]');
      for (var i = 0; i < images.length; i++) {
        var sizes = images[i].getAttribute('sizes');
        if (/,\s*50vw\s*$/.test(sizes)) images[i].setAttribute('sizes', sizes.replace(/,\s*50vw\s*$/, ', 100vw'));
      }
    }

    /* ---------- load more / infinite scroll ---------- */

    watchInfinite() {
      if (this.observer) {
        this.observer.disconnect();
        this.observer = null;
      }
      if (this.dataset.paginationMode !== 'infinite' || !('IntersectionObserver' in window)) return;

      var sentinel = this.querySelector('[data-load-more]');
      if (!sentinel) return;

      var self = this;
      this.observer = new IntersectionObserver(
        function (entries) {
          for (var i = 0; i < entries.length; i++) {
            if (!entries[i].isIntersecting) continue;
            var link = sentinel.querySelector('[data-load-more-link]');
            if (link) self.loadMore(link, 'next', false);
          }
        },
        { rootMargin: '0px 0px 600px 0px' }
      );
      this.observer.observe(sentinel);
    }

    loadMore(link, direction, moveFocus) {
      if (this.loadingMore) return Promise.resolve();
      var self = this;
      var target = new URL(link.href, window.location.href);

      this.loadingMore = true;
      link.classList.add('is-loading');
      link.setAttribute('aria-disabled', 'true');

      return fetch(this.sectionUrl(target), { credentials: 'same-origin' })
        .then(function (response) {
          if (!response.ok) throw new Error('Request failed: ' + response.status);
          return response.text();
        })
        .then(function (html) {
          var fresh = new DOMParser().parseFromString(html, 'text/html');
          var grid = self.querySelector('[data-product-grid]');
          var freshGrid = fresh.querySelector('[data-product-grid]');
          if (!grid || !freshGrid) throw new Error('Unexpected response');

          var fragment = document.createDocumentFragment();
          var items = freshGrid.children;
          for (var i = 0; i < items.length; i++) fragment.appendChild(document.importNode(items[i], true));
          var firstNew = fragment.firstElementChild;

          if (direction === 'previous') {
            var heightBefore = document.documentElement.scrollHeight;
            grid.insertBefore(fragment, grid.firstChild);
            self.replaceBlock('[data-load-previous]', fresh);
            // Keep the products the shopper was looking at in the same place.
            window.scrollBy(0, document.documentElement.scrollHeight - heightBefore);
          } else {
            grid.appendChild(fragment);
            self.replaceBlock('[data-load-more]', fresh);
            var path = pathOf(target);
            window.history.replaceState(window.history.state, '', path);
            self.currentPath = path;
          }

          if (moveFocus && firstNew) {
            var focusable = firstNew.querySelector('a[href], button:not([disabled])');
            if (focusable) focusable.focus({ preventScroll: true });
          }

          self.syncImageSizes();
          self.loadingMore = false;
          // Observe again so a still-visible sentinel keeps loading.
          self.watchInfinite();
          self.announce();
        })
        .catch(function () {
          self.loadingMore = false;
          window.location.href = target.href;
        });
    }

    replaceBlock(selector, fresh) {
      var current = this.querySelector(selector);
      var replacement = fresh.querySelector(selector);
      if (current) current.innerHTML = replacement ? replacement.innerHTML : '';
    }
  }

  customElements.define('gaia-facets', GaiaFacets);
})();
