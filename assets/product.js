/**
 * Gaia theme: product page, quick add and product recommendations.
 *
 * Custom elements
 *   <product-info>             variant changes, selling plan choice, quantity syncing, share button,
 *                              gift card fields
 *   <media-gallery>            slider / thumbnails / dots, videos and 3D models on demand, image viewer
 *   <product-recommendations>  loads recommended products when scrolled near
 *
 * Also provides Gaia.quickAdd.open(productUrl, trigger) for product cards.
 *
 * Event (see the theme contract): after every variant change
 *   Gaia.emit('variant:change', { sectionId, productId, variant, html })
 * where `variant` is the variant JSON (null when the option combination does not exist) and
 * `html` is the parsed Document of the freshly rendered product section.
 */
(function () {
  'use strict';

  if (window.__gaiaProductScript) return;
  window.__gaiaProductScript = true;

  var Gaia = (window.Gaia = window.Gaia || {});

  var QUICK_ADD_PREFIX = 'qa-';
  var QUICK_ADD_REMOVE =
    '[data-quick-add-remove], script:not([type="application/json"]), .cro-review-avatars, .cro-urgency-badges, ' +
    '.cro-size-chart-trigger, .cro-size-modal, [data-cro-size-modal], .cro-quantity-breaks, .cro-clickable-discount, ' +
    '.cro-shipping-checkpoints, .cro-product-benefits, .cro-trust-badges';

  function emit(name, detail) {
    if (typeof Gaia.emit === 'function') {
      Gaia.emit(name, detail);
    } else {
      document.dispatchEvent(new CustomEvent(name, { detail: detail, bubbles: true }));
    }
  }

  function parseHTML(text) {
    return new DOMParser().parseFromString(text, 'text/html');
  }

  function fetchText(url, signal) {
    return fetch(url, { signal: signal, credentials: 'same-origin' }).then(function (response) {
      if (!response.ok) throw new Error('Request failed: ' + response.status);
      return response.text();
    });
  }

  function prefersReducedMotion() {
    return window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  }

  function indexInParent(node) {
    return Array.prototype.indexOf.call(node.parentElement.children, node);
  }

  /* ------------------------------------------------------------------------
     <product-info>
     ------------------------------------------------------------------------ */

  class ProductInfo extends HTMLElement {
    connectedCallback() {
      this.sectionId = this.dataset.sectionId || '';
      this.productId = this.dataset.productId || '';
      this.url = this.dataset.url || window.location.pathname;
      this.idPrefix = this.dataset.idPrefix || '';
      this.isQuickAdd = this.dataset.quickAdd === 'true';

      if (!this._bound) {
        this._bound = true;
        this.addEventListener('change', this.onChange.bind(this));
        this.addEventListener('input', this.onInput.bind(this));
        this.addEventListener('click', this.onClick.bind(this));
      }

      this.syncQuantityFields();
    }

    disconnectedCallback() {
      if (this.request) this.request.abort();
    }

    /* ----- Events ----- */

    onChange(event) {
      var target = event.target;
      if (!(target instanceof Element)) return;

      if (target.matches('[data-option-input]')) {
        this.onOptionChange(target);
      } else if (target.matches('input[name="quantity"]')) {
        this.copyQuantity(target);
      } else if (target.matches('[data-gift-toggle]')) {
        this.onGiftToggle(target);
      } else if (target.matches('[data-selling-plan-input]')) {
        this.onSellingPlanChange(target);
      }
    }

    onInput(event) {
      var target = event.target;
      if (target instanceof Element && target.matches('input[name="quantity"]')) this.copyQuantity(target);
    }

    onClick(event) {
      var target = event.target;
      if (!(target instanceof Element)) return;
      var share = target.closest('[data-share-button]');
      if (share && this.contains(share)) this.share(share);
    }

    /* ----- Quantity -----
       The buy form always holds its own input[name="quantity"]. When a separate, visible quantity
       selector exists, that hidden field mirrors it so the form carries exactly one quantity. */

    syncQuantityFields() {
      var mirror = this.querySelector('[data-quantity-mirror]');
      if (!mirror) return;
      var visible = this.querySelector('.quantity input[name="quantity"]');
      if (!visible || visible === mirror) return;
      visible.removeAttribute('form');
      mirror.disabled = false;
      mirror.value = visible.value;
    }

    copyQuantity(source) {
      this.querySelectorAll('input[name="quantity"]').forEach(function (input) {
        if (input !== source && input.value !== source.value) input.value = source.value;
      });
    }

    /* ----- Variant picker ----- */

    /** The chosen <input type="radio"> / <option> of every option group, in option order. */
    getChosenOptions() {
      var chosen = [];
      this.querySelectorAll('[data-product-region="picker"] [data-option-group]').forEach(function (group) {
        var select = group.querySelector('select[data-option-input]');
        var item = select ? select.selectedOptions[0] : group.querySelector('input[data-option-input]:checked');
        if (item) chosen.push(item);
      });
      return chosen;
    }

    onOptionChange(control) {
      var chosen = this.getChosenOptions();
      if (!chosen.length) return;

      // An option value that belongs to another product (combined listings): go to that product.
      var changedItem = control.tagName === 'SELECT' ? control.selectedOptions[0] : control;
      var productUrl = changedItem && changedItem.dataset.productUrl;
      if (productUrl && productUrl !== this.url) {
        window.location.href = productUrl;
        return;
      }

      // Show the new choice next to the option name straight away.
      chosen.forEach(function (item) {
        var group = item.closest('[data-option-group]');
        var label = group && group.querySelector('[data-selected-value]');
        if (label) label.textContent = item.value;
      });

      // Which groups differ from what the server rendered? With exactly one difference the server
      // already told us the resulting variant (data-variant-id). Otherwise (several options changed
      // at once, e.g. by the sticky bar, or a combination that does not exist) ask by option values.
      var changed = chosen.filter(function (item) {
        return item.tagName === 'OPTION' ? !item.defaultSelected : !item.defaultChecked;
      });
      if (!changed.length) return;

      var query;
      var knownVariantId = changed.length === 1 ? changed[0].dataset.variantId : '';
      if (knownVariantId) {
        query = 'variant=' + encodeURIComponent(knownVariantId);
        this.setVariantId(knownVariantId);
      } else {
        var ids = chosen.map(function (item) {
          return item.dataset.optionValueId;
        });
        query = 'option_values=' + encodeURIComponent(ids.join(','));
      }

      this.loadVariant(query);
    }

    /* ----- Selling plans (subscriptions) -----
       The picker (snippets/selling-plan-picker.liquid) only holds the controls. The value sent to
       the cart is the hidden input[name="selling_plan"] in the buy form. After a choice the section
       is rendered again with ?selling_plan=<id>, so the server prints the matching price. */

    getIdField() {
      return this.querySelector('form[data-type="add-to-cart-form"] input[type="hidden"][name="id"]');
    }

    getSellingPlanField() {
      return this.querySelector('form[data-type="add-to-cart-form"] input[type="hidden"][name="selling_plan"]');
    }

    /** The chosen selling plan id ('' = one-time purchase). Remembered while the form is not there. */
    getSellingPlan() {
      var field = this.getSellingPlanField();
      if (field) this.sellingPlan = field.value;
      return this.sellingPlan || '';
    }

    onSellingPlanChange(control) {
      var option = control.closest('[data-selling-plan-option]');
      var field = this.getSellingPlanField();
      if (!option || !field) return;

      var radio = option.querySelector('input[type="radio"][data-selling-plan-input]');
      var select = option.querySelector('select[data-selling-plan-input]');
      if (radio && !radio.checked) radio.checked = true;
      field.value = select ? select.value : radio ? radio.value : '';
      this.sellingPlan = field.value;

      var idField = this.getIdField();
      if (idField && idField.value) this.loadVariant('variant=' + encodeURIComponent(idField.value));
    }

    setVariantId(id) {
      this.querySelectorAll('form[data-type="add-to-cart-form"] input[name="id"]').forEach(function (input) {
        input.value = id == null ? '' : String(id);
      });
    }

    loadVariant(query) {
      var self = this;
      if (this.request) this.request.abort();
      var request = (this.request = new AbortController());

      var separator = this.url.indexOf('?') === -1 ? '?' : '&';
      var requestUrl = this.url + separator + query + '&section_id=' + encodeURIComponent(this.sectionId);
      var sellingPlan = this.getSellingPlan();
      if (sellingPlan) requestUrl += '&selling_plan=' + encodeURIComponent(sellingPlan);

      this.classList.add('is-updating');
      this.setAttribute('aria-busy', 'true');

      fetchText(requestUrl, request.signal)
        .then(function (text) {
          var html = parseHTML(text);
          // Inside the quick add window every id is prefixed, so it can never clash with the page.
          var source = self.idPrefix
            ? parseHTML(text.split(self.sectionId).join(self.idPrefix + self.sectionId))
            : html;
          var fresh = source.querySelector('product-info');
          if (!fresh) return;

          self.renderRegions(fresh);

          var variant = null;
          var json = fresh.querySelector('[data-product-variant-json]');
          if (json) {
            try {
              variant = JSON.parse(json.textContent);
            } catch (error) {
              variant = null;
            }
          }

          self.setVariantId(variant ? variant.id : '');
          self.updateUrl(variant);

          // Shopify's installments message (payment terms) follows "change" on the variant id field.
          var idField = self.getIdField();
          if (idField && variant) idField.dispatchEvent(new Event('change', { bubbles: true }));

          emit('variant:change', {
            sectionId: self.sectionId,
            productId: Number(self.productId) || self.productId,
            variant: variant,
            html: html
          });
        })
        .catch(function (error) {
          if (error && error.name === 'AbortError') return;
          console.error(error);
        })
        .then(function () {
          if (self.request !== request) return;
          self.request = null;
          self.classList.remove('is-updating');
          self.removeAttribute('aria-busy');
        });
    }

    /** Copies every [data-product-region] from the fresh render into the page. */
    renderRegions(fresh) {
      var self = this;
      var active = document.activeElement;
      var focusId = active && this.contains(active) ? active.id : '';
      var seen = {};

      Array.prototype.slice.call(this.querySelectorAll('[data-product-region]')).forEach(function (region) {
        if (!self.contains(region)) return;
        var name = region.dataset.productRegion;
        var index = (seen[name] = name in seen ? seen[name] + 1 : 0);
        var next = fresh.querySelectorAll('[data-product-region="' + name + '"]')[index];
        if (!next) return;

        if (name === 'media') {
          self.renderMedia(region, next);
          return;
        }

        var kept = self.keepFields(region);
        region.innerHTML = next.innerHTML;
        region.hidden = next.hidden;
        self.restoreFields(region, kept);
      });

      if (this.isQuickAdd) cleanQuickAdd(this);
      this.syncQuantityFields();

      // Dynamic checkout buttons need to be initialised again after their markup was replaced.
      if (window.Shopify && window.Shopify.PaymentButton && typeof window.Shopify.PaymentButton.init === 'function') {
        window.Shopify.PaymentButton.init();
      }

      if (focusId) {
        var again = document.getElementById(focusId);
        if (again && again !== document.activeElement && this.contains(again)) {
          again.focus({ preventScroll: true });
        }
      }
    }

    renderMedia(region, next) {
      var gallery = region.querySelector('media-gallery');
      var nextGallery = next.querySelector('media-gallery');
      if (gallery && nextGallery && typeof gallery.reorderFrom === 'function' && gallery.reorderFrom(nextGallery)) {
        return;
      }
      region.innerHTML = next.innerHTML;
    }

    /** Text the shopper typed into line item property fields survives a re-render. */
    keepFields(region) {
      var kept = [];
      region.querySelectorAll('[name^="properties["]:not([type="hidden"])').forEach(function (field) {
        kept.push({ name: field.name, value: field.value, checked: field.checked });
      });
      return kept;
    }

    restoreFields(region, kept) {
      kept.forEach(function (entry) {
        var field = Array.prototype.find.call(region.querySelectorAll('[name^="properties["]'), function (item) {
          return item.name === entry.name;
        });
        if (!field) return;
        if (field.type === 'checkbox' || field.type === 'radio') field.checked = entry.checked;
        else field.value = entry.value;
      });
      var offset = region.querySelector('[data-gift-offset]');
      var toggle = region.querySelector('[data-gift-toggle]');
      if (offset && toggle && toggle.checked) offset.value = String(new Date().getTimezoneOffset());
    }

    updateUrl(variant) {
      if (this.dataset.updateUrl !== 'true' || this.isQuickAdd || !variant || !window.history.replaceState) return;
      var url = new URL(window.location.href);
      url.searchParams.set('variant', variant.id);
      var planField = this.getSellingPlanField();
      if (planField) {
        if (planField.value) url.searchParams.set('selling_plan', planField.value);
        else url.searchParams.delete('selling_plan');
      }
      window.history.replaceState(window.history.state, '', url.toString());
    }

    /* ----- Gift card recipient ----- */

    onGiftToggle(toggle) {
      var wrapper = toggle.closest('[data-gift-recipient]');
      if (!wrapper) return;
      wrapper.classList.toggle('is-open', toggle.checked);
      var offset = wrapper.querySelector('[data-gift-offset]');
      if (offset) offset.value = toggle.checked ? String(new Date().getTimezoneOffset()) : '';
      if (!toggle.checked) {
        wrapper.querySelectorAll('.gift-recipient__fields input:not([type="hidden"]), .gift-recipient__fields textarea').forEach(function (field) {
          field.value = '';
        });
      }
    }

    /* ----- Share ----- */

    share(button) {
      var url = button.dataset.url || window.location.href;
      var title = button.dataset.title || document.title;
      var message = this.querySelector('[data-share-message]');

      var copied = function () {
        if (!message) return;
        message.textContent = message.dataset.copied || '';
        window.setTimeout(function () {
          message.textContent = '';
        }, 3000);
      };

      if (navigator.share) {
        navigator.share({ title: title, url: url }).catch(function () {});
      } else if (navigator.clipboard && navigator.clipboard.writeText) {
        navigator.clipboard.writeText(url).then(copied).catch(function () {});
      } else {
        window.prompt(title, url);
      }
    }
  }

  /* ------------------------------------------------------------------------
     <media-gallery>
     ------------------------------------------------------------------------ */

  class MediaGallery extends HTMLElement {
    connectedCallback() {
      if (this._ready) return;
      this.list = this.querySelector('[data-gallery-list]');
      if (!this.list) return;
      this._ready = true;

      this.index = 0;
      this.lightbox = this.querySelector('[data-gallery-lightbox]');
      this.zoomIndex = 0;

      var self = this;
      var ticking = false;
      this.list.addEventListener(
        'scroll',
        function () {
          if (ticking) return;
          ticking = true;
          window.requestAnimationFrame(function () {
            ticking = false;
            self.readScroll();
          });
        },
        { passive: true }
      );

      this.addEventListener('click', this.onClick.bind(this));

      if (this.lightbox) {
        this.lightbox.addEventListener('close', function () {
          if (typeof Gaia.unlockScroll === 'function') Gaia.unlockScroll();
        });
        this.lightbox.addEventListener('keydown', function (event) {
          if (event.key === 'ArrowLeft') self.stepZoom(-1);
          if (event.key === 'ArrowRight') self.stepZoom(1);
        });
      }

      this.setActive(0);
      this.setupXR();
    }

    get items() {
      return Array.prototype.slice.call(this.list.children);
    }

    /** True while the media are laid out as a horizontal slider (not as a grid). */
    isSlider() {
      return window.getComputedStyle(this.list).overflowX !== 'visible';
    }

    readScroll() {
      if (!this.isSlider()) return;
      var listLeft = this.list.getBoundingClientRect().left;
      var best = 0;
      var bestDistance = Infinity;
      this.items.forEach(function (item, i) {
        var distance = Math.abs(item.getBoundingClientRect().left - listLeft);
        if (distance < bestDistance) {
          bestDistance = distance;
          best = i;
        }
      });
      if (best !== this.index) this.setActive(best);
    }

    goTo(index, instant) {
      var items = this.items;
      if (!items.length) return;
      index = Math.max(0, Math.min(items.length - 1, index));
      if (this.isSlider()) {
        var delta = items[index].getBoundingClientRect().left - this.list.getBoundingClientRect().left;
        this.list.scrollTo({
          left: this.list.scrollLeft + delta,
          behavior: instant || prefersReducedMotion() ? 'auto' : 'smooth'
        });
      }
      this.setActive(index);
    }

    setActive(index) {
      var self = this;
      var items = this.items;
      this.index = index;

      items.forEach(function (item, i) {
        if (i !== index) self.stopDeferred(item);
      });

      this.querySelectorAll('[data-gallery-dot]').forEach(function (dot, i) {
        if (i === index) dot.setAttribute('aria-current', 'true');
        else dot.removeAttribute('aria-current');
      });

      var thumbs = this.querySelector('[data-gallery-thumbs]');
      if (thumbs) {
        Array.prototype.forEach.call(thumbs.children, function (thumbItem, i) {
          var thumb = thumbItem.querySelector('[data-gallery-thumb]');
          if (!thumb) return;
          if (i === index) {
            thumb.setAttribute('aria-current', 'true');
            thumbs.scrollTo({
              left: thumbItem.offsetLeft - thumbs.clientWidth / 2 + thumbItem.offsetWidth / 2,
              top: thumbItem.offsetTop - thumbs.clientHeight / 2 + thumbItem.offsetHeight / 2,
              behavior: prefersReducedMotion() ? 'auto' : 'smooth'
            });
          } else {
            thumb.removeAttribute('aria-current');
          }
        });
      }

      var counter = this.querySelector('[data-gallery-counter]');
      if (counter) counter.textContent = String(index + 1);

      var prev = this.querySelector('[data-gallery-prev]');
      var next = this.querySelector('[data-gallery-next]');
      if (prev) prev.disabled = index <= 0;
      if (next) next.disabled = index >= items.length - 1;
    }

    onClick(event) {
      var target = event.target;
      if (!(target instanceof Element)) return;

      if (this.lightbox && this.lightbox.contains(target)) {
        this.onLightboxClick(target);
        return;
      }

      var control;
      if ((control = target.closest('[data-gallery-prev]'))) {
        this.goTo(this.index - 1);
      } else if ((control = target.closest('[data-gallery-next]'))) {
        this.goTo(this.index + 1);
      } else if ((control = target.closest('[data-gallery-thumb]'))) {
        this.goTo(indexInParent(control.closest('li')));
      } else if ((control = target.closest('[data-gallery-dot]'))) {
        this.goTo(indexInParent(control.closest('li')));
      } else if ((control = target.closest('[data-deferred-media-play]'))) {
        this.playDeferred(control.closest('[data-deferred-media]'));
      } else if ((control = target.closest('[data-gallery-zoom]'))) {
        this.openZoom(control.closest('[data-media-id]'));
      }
    }

    /* ----- Videos and 3D models are only loaded when the shopper asks for them ----- */

    playDeferred(wrapper) {
      if (!wrapper || wrapper.hasAttribute('data-loaded')) return;
      var template = wrapper.querySelector('template');
      var holder = wrapper.querySelector('[data-deferred-media-holder]');
      if (!template || !holder) return;

      holder.appendChild(template.content.cloneNode(true));
      wrapper.setAttribute('data-loaded', '');

      var media = holder.querySelector('video, iframe, model-viewer');
      if (!media) return;

      if (media.tagName === 'VIDEO') {
        var playing = media.play();
        if (playing && typeof playing.catch === 'function') playing.catch(function () {});
        media.focus();
      } else if (media.tagName === 'MODEL-VIEWER') {
        if (window.Shopify && typeof window.Shopify.loadFeatures === 'function') {
          window.Shopify.loadFeatures([
            {
              name: 'model-viewer-ui',
              version: '1.0',
              onLoad: function (errors) {
                if (errors || !window.Shopify.ModelViewerUI) return;
                wrapper._modelUI = new window.Shopify.ModelViewerUI(media);
              }
            }
          ]);
        }
      } else {
        media.focus();
      }
    }

    stopDeferred(item) {
      var wrapper = item.querySelector('[data-deferred-media][data-loaded]');
      if (!wrapper) return;
      var holder = wrapper.querySelector('[data-deferred-media-holder]');
      var media = holder && holder.querySelector('video, iframe, model-viewer');
      if (!media) return;

      if (media.tagName === 'VIDEO') {
        media.pause();
      } else if (media.tagName === 'IFRAME') {
        // Removing the frame is the dependable way to stop an external video.
        holder.innerHTML = '';
        wrapper.removeAttribute('data-loaded');
      } else if (wrapper._modelUI && typeof wrapper._modelUI.pause === 'function') {
        wrapper._modelUI.pause();
      }
    }

    setupXR() {
      var data = this.querySelector('[data-gallery-models]');
      if (!data || !window.Shopify || typeof window.Shopify.loadFeatures !== 'function') return;
      var models;
      try {
        models = JSON.parse(data.textContent);
      } catch (error) {
        return;
      }
      window.Shopify.loadFeatures([
        {
          name: 'shopify-xr',
          version: '1.0',
          onLoad: function (errors) {
            if (errors || !window.ShopifyXR) return;
            window.ShopifyXR.addModels(models);
            window.ShopifyXR.setupXRElements();
          }
        }
      ]);
    }

    /* ----- Full-screen image viewer ----- */

    openZoom(item) {
      if (!this.lightbox || typeof this.lightbox.showModal !== 'function' || !item) return;
      this.zoomItems = this.items.filter(function (entry) {
        return entry.querySelector('[data-gallery-zoom]');
      });
      this.zoomIndex = Math.max(0, this.zoomItems.indexOf(item));
      this.showZoom();
      if (!this.lightbox.open) {
        this.lightbox.showModal();
        if (typeof Gaia.lockScroll === 'function') Gaia.lockScroll();
      }
    }

    showZoom() {
      var item = this.zoomItems[this.zoomIndex];
      var source = item && item.querySelector('[data-gallery-zoom]');
      var image = this.lightbox.querySelector('[data-lightbox-image]');
      var stage = this.lightbox.querySelector('[data-lightbox-stage]');
      if (!source || !image) return;

      if (stage) {
        stage.classList.remove('is-zoomed');
        stage.scrollTo(0, 0);
      }
      image.src = source.dataset.zoomSrc;
      image.alt = source.dataset.zoomAlt || '';
      if (source.dataset.zoomWidth) image.width = Number(source.dataset.zoomWidth);
      if (source.dataset.zoomHeight) image.height = Number(source.dataset.zoomHeight);

      var single = this.zoomItems.length < 2;
      var prev = this.lightbox.querySelector('[data-lightbox-prev]');
      var next = this.lightbox.querySelector('[data-lightbox-next]');
      if (prev) prev.hidden = single;
      if (next) next.hidden = single;
    }

    stepZoom(direction) {
      if (!this.zoomItems || this.zoomItems.length < 2) return;
      var count = this.zoomItems.length;
      this.zoomIndex = (this.zoomIndex + direction + count) % count;
      this.showZoom();
    }

    onLightboxClick(target) {
      if (target.closest('[data-lightbox-close]')) {
        this.lightbox.close();
      } else if (target.closest('[data-lightbox-prev]')) {
        this.stepZoom(-1);
      } else if (target.closest('[data-lightbox-next]')) {
        this.stepZoom(1);
      } else if (target.closest('[data-lightbox-stage]')) {
        var stage = target.closest('[data-lightbox-stage]');
        var zoomed = stage.classList.toggle('is-zoomed');
        if (zoomed) {
          stage.scrollTo((stage.scrollWidth - stage.clientWidth) / 2, (stage.scrollHeight - stage.clientHeight) / 2);
        }
      }
    }

    /* ----- Variant change -----
       Puts the media in the same order as a fresh server render (selected variant's media first)
       without reloading anything. Returns false when the set of media differs, so the caller
       replaces the markup instead. */

    reorderFrom(nextGallery) {
      if (!this.list) return false;
      var read = function (root, selector) {
        return Array.prototype.map.call(root.querySelectorAll(selector), function (node) {
          return node.dataset.mediaId;
        });
      };
      var current = read(this, '[data-gallery-list] > [data-media-id]');
      var wanted = read(nextGallery, '[data-gallery-list] > [data-media-id]');

      if (current.length !== wanted.length) return false;
      if (current.slice().sort().join() !== wanted.slice().sort().join()) return false;
      if (current.join() === wanted.join()) return true;

      var self = this;
      var reorder = function (container) {
        if (!container) return;
        var byId = {};
        Array.prototype.forEach.call(container.children, function (child) {
          byId[child.dataset.mediaId] = child;
        });
        wanted.forEach(function (id) {
          if (byId[id]) container.appendChild(byId[id]);
        });
      };

      this.items.forEach(function (item) {
        self.stopDeferred(item);
      });
      reorder(this.list);
      reorder(this.querySelector('[data-gallery-thumbs]'));

      if (this.isSlider()) this.list.scrollTo({ left: 0, behavior: 'auto' });
      this.setActive(0);
      return true;
    }
  }

  /* ------------------------------------------------------------------------
     <product-recommendations>
     ------------------------------------------------------------------------ */

  class ProductRecommendations extends HTMLElement {
    connectedCallback() {
      if (this.dataset.loaded === 'true' || !this.dataset.url) return;
      var self = this;

      if (!('IntersectionObserver' in window)) {
        this.load();
        return;
      }

      this.observer = new IntersectionObserver(
        function (entries, observer) {
          if (!entries[0].isIntersecting) return;
          observer.disconnect();
          self.load();
        },
        { rootMargin: '0px 0px 600px 0px' }
      );
      this.observer.observe(this);
    }

    disconnectedCallback() {
      if (this.observer) this.observer.disconnect();
    }

    load() {
      var self = this;
      var keepPlaceholder = this.hasAttribute('data-keep-placeholder');

      fetchText(this.dataset.url)
        .then(function (text) {
          var fresh = parseHTML(text).querySelector('product-recommendations');
          if (fresh && fresh.querySelector('[data-product-card]')) {
            self.innerHTML = fresh.innerHTML;
            self.dataset.loaded = 'true';
            self.hidden = false;
          } else if (!keepPlaceholder) {
            self.hidden = true;
          }
        })
        .catch(function () {
          if (!keepPlaceholder) self.hidden = true;
        });
    }
  }

  /* ------------------------------------------------------------------------
     Quick add
     ------------------------------------------------------------------------ */

  function cleanQuickAdd(root) {
    root.querySelectorAll(QUICK_ADD_REMOVE).forEach(function (node) {
      node.remove();
    });
  }

  function getQuickAddModal(trigger) {
    var modal = document.getElementById('quick-add-modal');
    if (modal) return modal;

    modal = document.createElement('gaia-modal');
    modal.id = 'quick-add-modal';
    modal.className = 'modal quick-add-modal';

    var overlay = document.createElement('div');
    overlay.className = 'modal__overlay';
    overlay.setAttribute('data-modal-close', '');

    var panel = document.createElement('div');
    panel.className = 'modal__panel quick-add-modal__panel';
    panel.setAttribute('role', 'dialog');
    panel.setAttribute('aria-modal', 'true');

    var close = document.createElement('button');
    close.type = 'button';
    close.className = 'modal__close';
    close.setAttribute('data-modal-close', '');
    close.setAttribute(
      'aria-label',
      (trigger && trigger.dataset.closeLabel) || (Gaia.strings && Gaia.strings.close) || 'Close'
    );
    close.innerHTML =
      '<svg class="icon" viewBox="0 0 24 24" width="24" height="24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" aria-hidden="true" focusable="false"><path d="M6 6l12 12M18 6 6 18"/></svg>';

    var content = document.createElement('div');
    content.className = 'quick-add-modal__content';
    content.setAttribute('data-quick-add-content', '');

    panel.appendChild(close);
    panel.appendChild(content);
    modal.appendChild(overlay);
    modal.appendChild(panel);
    document.body.appendChild(modal);
    return modal;
  }

  var quickAddRequest = null;

  Gaia.quickAdd = {
    /**
     * Opens the quick add window for a product.
     * @param {string} url      Product URL
     * @param {HTMLElement} [trigger]  The button that was pressed (gets focus back on close)
     */
    open: function (url, trigger) {
      if (!url) return;
      var modal = getQuickAddModal(trigger);
      var content = modal.querySelector('[data-quick-add-content]');
      var panel = modal.querySelector('[role="dialog"]');

      if (!content || typeof modal.open !== 'function') {
        window.location.href = url;
        return;
      }

      if (panel && trigger && trigger.dataset.productTitle) {
        panel.setAttribute('aria-label', trigger.dataset.productTitle);
      }

      var loading = document.createElement('div');
      loading.className = 'quick-add-modal__loading';
      var spinner = document.createElement('span');
      spinner.className = 'spinner';
      spinner.setAttribute('role', 'status');
      spinner.setAttribute(
        'aria-label',
        (trigger && trigger.dataset.loadingLabel) || (Gaia.strings && Gaia.strings.loading) || 'Loading'
      );
      loading.appendChild(spinner);
      content.replaceChildren(loading);

      modal.open(trigger);

      if (quickAddRequest) quickAddRequest.abort();
      var request = (quickAddRequest = new AbortController());

      fetchText(url, request.signal)
        .then(function (text) {
          var source = parseHTML(text).querySelector('product-info');
          if (!source) throw new Error('Product section not found');

          var sectionId = source.dataset.sectionId || '';
          var markup = source.outerHTML;
          if (sectionId) markup = markup.split(sectionId).join(QUICK_ADD_PREFIX + sectionId);

          var template = document.createElement('template');
          template.innerHTML = markup;
          var product = template.content.querySelector('product-info');
          if (!product) throw new Error('Product section not found');

          product.dataset.sectionId = sectionId;
          product.dataset.idPrefix = sectionId ? QUICK_ADD_PREFIX : '';
          product.dataset.quickAdd = 'true';
          product.dataset.updateUrl = 'false';
          product.classList.add('product--quick');
          cleanQuickAdd(product);

          var info = product.querySelector('.product__info');
          var detailsLabel = trigger && trigger.dataset.detailsLabel;
          if (info && detailsLabel) {
            var link = document.createElement('a');
            link.className = 'button button--link quick-add-modal__details';
            link.href = url;
            link.textContent = detailsLabel;
            info.appendChild(link);
          }

          content.replaceChildren(product);
        })
        .catch(function (error) {
          if (error && error.name === 'AbortError') return;
          window.location.href = url;
        });
    },

    close: function () {
      var modal = document.getElementById('quick-add-modal');
      if (modal && typeof modal.close === 'function') modal.close();
    }
  };

  // A product was added from the quick add window: close it (the cart takes over).
  document.addEventListener('cart:updated', function () {
    var modal = document.getElementById('quick-add-modal');
    if (modal && modal.hasAttribute('open') && modal.querySelector('product-info')) Gaia.quickAdd.close();
  });

  // Theme editor: open a collapsible row when the merchant selects its block.
  document.addEventListener('shopify:block:select', function (event) {
    var target = event.target;
    if (!(target instanceof Element)) return;
    var details = target.matches('details') ? target : target.querySelector('details');
    if (details && target.closest('product-info')) details.open = true;
  });

  if (!customElements.get('product-info')) customElements.define('product-info', ProductInfo);
  if (!customElements.get('media-gallery')) customElements.define('media-gallery', MediaGallery);
  if (!customElements.get('product-recommendations')) {
    customElements.define('product-recommendations', ProductRecommendations);
  }
})();
