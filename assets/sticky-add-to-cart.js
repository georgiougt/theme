/*
 * Gaia theme: sticky add-to-cart bar.
 *
 * Serves snippets/sticky-add-to-cart.liquid only (custom element <gaia-sticky-bar>).
 *
 * What it relies on from the rest of the theme:
 *   - the main product section root <product-info data-section-id data-product-id>
 *   - the main buy form  form[data-type="add-to-cart-form"]  with [name="id"] and input[name="quantity"]
 *   - the document event "variant:change"  { sectionId, productId, variant, html }
 *   - window.Gaia.cart.add(formData)  (refreshes the cart, updates counts, opens the drawer)
 *
 * Everything else (markup, labels, per-variant data) comes from the snippet.
 */
(function () {
  'use strict';

  if (!('customElements' in window) || customElements.get('gaia-sticky-bar')) return;

  var MOBILE_QUERY = '(max-width: 749px)';
  var MAIN_FORM = 'form[data-type="add-to-cart-form"]';
  var ERROR_TIMEOUT = 6000;

  function fire(el, type) {
    el.dispatchEvent(new Event(type, { bubbles: true }));
  }

  function toQuantity(value) {
    var number = parseInt(value, 10);
    return number > 0 ? number : 1;
  }

  class GaiaStickyBar extends HTMLElement {
    connectedCallback() {
      this.button = this.querySelector('[data-sticky-submit-btn]');
      this.buttonLabel = this.button ? this.button.querySelector('span') : null;
      this.select = this.querySelector('[data-sticky-variant-select]');
      this.quantityInput = this.querySelector('[data-sticky-quantity-input]');
      this.priceEl = this.querySelector('[data-sticky-price]');
      this.errorEl = this.querySelector('[data-sticky-error]');
      this.image = this.querySelector('[data-sticky-image] img');
      if (this.image && !this.imageDefaults) {
        this.imageDefaults = {
          src: this.image.getAttribute('src'),
          srcset: this.image.getAttribute('srcset'),
          sizes: this.image.getAttribute('sizes'),
        };
      }

      this.variants = this.readVariants();
      this.variantId = this.dataset.variantId || '';
      this.available = this.button ? !this.button.disabled : true;
      this.pastBuyButtons = false;
      this.busy = false;
      this.mainProduct = null;
      this.target = null;

      this.media = window.matchMedia(MOBILE_QUERY);
      this.abort = new AbortController();
      var signal = this.abort.signal;

      this.addEventListener('click', this.onClick.bind(this), { signal: signal });
      this.addEventListener('change', this.onOwnChange.bind(this), { signal: signal });
      document.addEventListener('variant:change', this.onVariantChange.bind(this), { signal: signal });
      document.addEventListener('change', this.onMainQuantity.bind(this), { signal: signal });
      document.addEventListener('input', this.onMainQuantity.bind(this), { signal: signal });
      window.addEventListener('scroll', this.onScroll.bind(this), { passive: true, signal: signal });
      if (this.media.addEventListener) {
        this.media.addEventListener('change', this.render.bind(this), { signal: signal });
      }

      if ('ResizeObserver' in window) {
        this.resizeObserver = new ResizeObserver(this.publishHeight.bind(this));
        this.resizeObserver.observe(this);
      }

      // Start from the state of the main form (it may differ from the server render after a back navigation)
      var mainId = this.getMainIdField();
      if (mainId && mainId.value && mainId.value !== this.variantId) {
        this.setVariant(mainId.value, null);
      }
      var mainQuantity = this.getMainQuantityInput();
      if (mainQuantity && this.quantityInput) {
        this.quantityInput.value = String(toQuantity(mainQuantity.value));
      }

      this.watchBuyButtons();
      this.render();
    }

    disconnectedCallback() {
      if (this.abort) this.abort.abort();
      if (this.observer) this.observer.disconnect();
      if (this.resizeObserver) this.resizeObserver.disconnect();
      clearTimeout(this.errorTimer);
      document.body.classList.remove('has-sticky-atc');
      document.documentElement.style.removeProperty('--sticky-atc-height');
    }

    /* ---------- lookups in the main product section ---------- */

    readVariants() {
      var node = this.querySelector('[data-sticky-variants]');
      if (!node) return {};
      try {
        return JSON.parse(node.textContent) || {};
      } catch (error) {
        return {};
      }
    }

    getMainProduct() {
      if (this.mainProduct && this.mainProduct.isConnected) return this.mainProduct;
      var found = this.closest('product-info');
      if (!found) {
        var section = this.closest('.shopify-section');
        found = section ? section.querySelector('product-info') : null;
      }
      if (!found) {
        found =
          Array.prototype.find.call(document.querySelectorAll('#MainContent product-info'), function (el) {
            return !el.closest('gaia-modal, [data-product-card]');
          }) || null;
      }
      this.mainProduct = found;
      return found;
    }

    getMainForm() {
      var root = this.getMainProduct() || document.getElementById('MainContent');
      return root ? root.querySelector(MAIN_FORM) : null;
    }

    // A field of the main form: inside it, or tied to it with the form="" attribute
    getMainField(name) {
      var form = this.getMainForm();
      if (!form) return null;
      var field = form.querySelector('[name="' + name + '"]');
      if (!field && form.id) {
        field = document.querySelector('[name="' + name + '"][form="' + form.id + '"]');
      }
      return field;
    }

    getMainIdField() {
      return this.getMainField('id');
    }

    getMainQuantityInput() {
      var field = this.getMainField('quantity');
      return field && field !== this.quantityInput ? field : null;
    }

    /* ---------- visibility ---------- */

    watchBuyButtons() {
      if (this.observer) this.observer.disconnect();
      this.target = null;
      if (this.dataset.trigger === 'always' || !('IntersectionObserver' in window)) return;

      var form = this.getMainForm();
      if (!form) return;
      var submit = form.querySelector('[type="submit"]');
      if (!submit && form.id) submit = document.querySelector('[type="submit"][form="' + form.id + '"]');
      this.target = submit || form;

      var self = this;
      this.observer = new IntersectionObserver(function (entries) {
        var entry = entries[entries.length - 1];
        // A button that was just replaced (variant change) reports "not visible": keep the current state
        if (!entry.target.isConnected) return;
        // Shown once the buy button has left the screen at the top, hidden while it is visible or still below
        self.pastBuyButtons = !entry.isIntersecting && entry.boundingClientRect.top < 0;
        self.render();
      });
      this.observer.observe(this.target);
    }

    onScroll() {
      // The buy area is re-rendered on variant change: follow the new button when the old one is gone
      if (this.dataset.trigger === 'always' || (this.target && this.target.isConnected)) return;
      if (this.scrollFrame) return;
      var self = this;
      this.scrollFrame = requestAnimationFrame(function () {
        self.scrollFrame = 0;
        self.watchBuyButtons();
        // No buy button at all: behave like "always", so the bar is not lost
        if (!self.target) {
          self.pastBuyButtons = true;
          self.render();
        }
      });
    }

    allowedOnThisScreen() {
      var allowed = this.media.matches ? this.dataset.showMobile : this.dataset.showDesktop;
      return allowed !== 'false';
    }

    render() {
      var always = this.dataset.trigger === 'always' || (!this.target && !('IntersectionObserver' in window));
      var visible = this.allowedOnThisScreen() && (always || this.pastBuyButtons);

      this.classList.toggle('is-visible', visible);
      this.toggleAttribute('inert', !visible);
      document.body.classList.toggle('has-sticky-atc', visible);
      this.publishHeight();
    }

    publishHeight() {
      if (!this.classList.contains('is-visible')) return;
      document.documentElement.style.setProperty('--sticky-atc-height', this.offsetHeight + 'px');
    }

    /* ---------- variant ---------- */

    onVariantChange(event) {
      var detail = event.detail || {};
      // Only the main product: quick add and other product sections announce other ids
      if (this.dataset.productId && detail.productId != null && String(detail.productId) !== this.dataset.productId) {
        return;
      }
      var main = this.getMainProduct();
      var sectionId = main ? main.dataset.sectionId : '';
      if (sectionId && detail.sectionId && String(detail.sectionId) !== sectionId) return;

      var variant = detail.variant || null;
      this.setVariant(variant ? variant.id : '', variant);

      // The buy area may have been replaced: watch the new button and take over its quantity
      var self = this;
      requestAnimationFrame(function () {
        if (!self.isConnected) return;
        if (!self.target || !self.target.isConnected) self.watchBuyButtons();
        var mainQuantity = self.getMainQuantityInput();
        if (mainQuantity && self.quantityInput) {
          self.quantityInput.value = String(toQuantity(mainQuantity.value));
        }
      });
    }

    describe(id, variant) {
      var known = id ? this.variants[String(id)] : null;
      if (!known && !variant) return null;

      var info = {
        price: known ? known.price : '',
        compare: known ? known.compare : '',
        available: known ? known.available !== false : false,
        image: known ? known.image : '',
      };
      if (variant) {
        info.available = !!variant.available;
        if (!known) {
          var format = window.Gaia && typeof window.Gaia.formatMoney === 'function' ? window.Gaia.formatMoney : null;
          if (format) {
            info.price = format(variant.price);
            info.compare = variant.compare_at_price > variant.price ? format(variant.compare_at_price) : '';
          }
          if (variant.featured_image && variant.featured_image.src) info.image = variant.featured_image.src;
        }
      }
      return info;
    }

    // id: variant id, or '' when the chosen combination does not exist
    setVariant(id, variant) {
      this.variantId = id ? String(id) : '';
      var info = this.describe(this.variantId, variant);
      var available = !!info && info.available;

      if (this.select && this.variantId) {
        var option = Array.prototype.find.call(this.select.options, function (item) {
          return item.value === String(id);
        });
        if (option) this.select.value = option.value;
      }

      if (info && this.priceEl && info.price) {
        var html = '<span class="sticky-atc__price-current">' + info.price + '</span>';
        if (info.compare && this.dataset.showCompare !== 'false') {
          html += '<span class="sticky-atc__price-compare">' + info.compare + '</span>';
        }
        this.priceEl.innerHTML = html;
      }

      if (info && this.image && this.imageDefaults) {
        if (info.image) {
          this.image.removeAttribute('srcset');
          this.image.removeAttribute('sizes');
          this.image.src = info.image;
        } else {
          if (this.imageDefaults.srcset) this.image.setAttribute('srcset', this.imageDefaults.srcset);
          if (this.imageDefaults.sizes) this.image.setAttribute('sizes', this.imageDefaults.sizes);
          if (this.imageDefaults.src) this.image.src = this.imageDefaults.src;
        }
      }

      this.available = available;
      if (this.button && !this.busy) this.button.disabled = !available;
      if (this.buttonLabel) {
        this.buttonLabel.textContent = available ? this.dataset.labelAdd || '' : this.dataset.labelSoldOut || '';
      }
      this.hideError();
    }

    // Sticky dropdown -> main picker. Returns false when the main picker could not be driven.
    driveMainPicker(id) {
      var main = this.getMainProduct();
      if (!main) return false;

      var mainId = this.getMainIdField();
      if (mainId && mainId.value === id) return true;

      // 1. The main picker is (or contains) a native select of variant ids
      var selects = main.querySelectorAll('select[name="id"]');
      for (var s = 0; s < selects.length; s++) {
        if (this.contains(selects[s])) continue;
        var hit = Array.prototype.find.call(selects[s].options, function (item) {
          return item.value === id;
        });
        if (hit) {
          selects[s].value = id;
          fire(selects[s], 'change');
          return true;
        }
      }

      // 2. One native control (radio group or select) per product option, in option order
      var info = this.variants[id];
      var values = info && Array.isArray(info.options) ? info.options : null;
      if (!values || !values.length) return false;

      var scope = main.querySelector('[data-product-region="picker"]') || main;
      var self = this;
      var groups = [];
      var byName = {};
      Array.prototype.forEach.call(scope.querySelectorAll('input[type="radio"], select'), function (control) {
        if (self.contains(control) || control.closest('.cro-quantity-breaks, [data-cro-size-modal]')) return;
        if (control.name === 'id' || control.name === 'quantity' || control.name === 'selling_plan') return;
        if (control.tagName === 'SELECT') {
          groups.push({ select: control });
        } else if (control.name) {
          if (!byName[control.name]) {
            byName[control.name] = { radios: [] };
            groups.push(byName[control.name]);
          }
          byName[control.name].radios.push(control);
        }
      });
      if (groups.length !== values.length) return false;

      var planned = [];
      for (var i = 0; i < values.length; i++) {
        var wanted = String(values[i]);
        var group = groups[i];
        var match = Array.prototype.find.call(group.select ? group.select.options : group.radios, function (item) {
          return item.value === wanted;
        });
        if (!match) return false;
        planned.push({ group: group, match: match });
      }

      // Set every option first, then announce one change so the picker resolves the variant once
      var last = null;
      planned.forEach(function (step) {
        if (step.group.select) {
          if (step.group.select.value !== step.match.value) {
            step.group.select.value = step.match.value;
            last = step.group.select;
          }
        } else if (!step.match.checked) {
          step.match.checked = true;
          last = step.match;
        }
      });
      if (last) fire(last, 'change');
      return true;
    }

    /* ---------- own controls ---------- */

    onOwnChange(event) {
      var target = event.target;
      if (target === this.select) {
        var id = this.select.value;
        this.setVariant(id, null);
        if (!this.driveMainPicker(id)) {
          // No native control to drive: load the page for that variant
          var url = new URL(window.location.href);
          url.searchParams.set('variant', id);
          window.location.assign(url.toString());
        }
        return;
      }
      if (target === this.quantityInput) {
        var value = String(toQuantity(this.quantityInput.value));
        if (this.quantityInput.value !== value) this.quantityInput.value = value;
        var mainQuantity = this.getMainQuantityInput();
        if (mainQuantity && mainQuantity.value !== value) {
          mainQuantity.value = value;
          fire(mainQuantity, 'input');
          fire(mainQuantity, 'change');
        }
      }
    }

    // Main form quantity -> sticky quantity
    onMainQuantity(event) {
      var target = event.target;
      if (!this.quantityInput || !(target instanceof HTMLInputElement) || target.name !== 'quantity') return;
      if (target === this.quantityInput || target !== this.getMainQuantityInput()) return;
      var value = String(toQuantity(target.value));
      if (this.quantityInput.value !== value) this.quantityInput.value = value;
    }

    onClick(event) {
      var target = event.target instanceof Element ? event.target : null;
      if (!target) return;

      if (this.quantityInput && target.closest('[data-sticky-qty-minus], [data-sticky-qty-plus]')) {
        var step = target.closest('[data-sticky-qty-plus]') ? 1 : -1;
        var next = Math.max(1, toQuantity(this.quantityInput.value) + step);
        if (String(next) !== this.quantityInput.value) {
          this.quantityInput.value = String(next);
          fire(this.quantityInput, 'input');
          fire(this.quantityInput, 'change');
        }
        return;
      }

      if (target.closest('[data-sticky-submit-btn]')) {
        event.preventDefault();
        this.addToCart();
      }
    }

    /* ---------- add to cart ---------- */

    currentVariantId() {
      if (this.select && this.select.value) return this.select.value;
      var mainId = this.getMainIdField();
      if (mainId && mainId.value) return mainId.value;
      return this.variantId;
    }

    currentQuantity() {
      var source = this.quantityInput || this.getMainQuantityInput();
      return source ? toQuantity(source.value) : 1;
    }

    addToCart() {
      if (this.busy || this.available === false) return;
      var id = this.currentVariantId();
      if (!id) return;

      // When the main form shows the same variant, send its other fields too (selling plan, properties)
      var form = this.getMainForm();
      var mainId = this.getMainIdField();
      var data;
      if (form && mainId && mainId.value === id) {
        if (typeof form.checkValidity === 'function' && !form.checkValidity()) {
          form.scrollIntoView({ block: 'center' });
          form.reportValidity();
          return;
        }
        data = new FormData(form);
      } else {
        data = new FormData();
      }
      data.set('id', id);
      data.set('quantity', String(this.currentQuantity()));

      this.setBusy(true);
      this.hideError();

      var self = this;
      var cart = window.Gaia && window.Gaia.cart;
      var request;
      try {
        request =
          cart && typeof cart.add === 'function' ? cart.add(data, { open: true }) : this.addWithoutCartApi(data);
      } catch (error) {
        request = Promise.reject(error);
      }

      Promise.resolve(request)
        .catch(function (error) {
          self.showError(error);
        })
        .then(function () {
          self.setBusy(false);
        });
    }

    // Only used when the theme's cart script is missing: add, then go to the cart page
    addWithoutCartApi(data) {
      var cartUrl = this.dataset.cartUrl || '/cart';
      return fetch((this.dataset.cartAddUrl || '/cart/add') + '.js', {
        method: 'POST',
        headers: { Accept: 'application/json', 'X-Requested-With': 'XMLHttpRequest' },
        body: data,
      })
        .then(function (response) {
          return response.json();
        })
        .then(function (result) {
          if (result && result.status) throw result;
          window.location.assign(cartUrl);
        });
    }

    setBusy(busy) {
      this.busy = busy;
      if (!this.button) return;
      this.button.classList.toggle('is-loading', busy);
      if (busy) {
        this.button.setAttribute('aria-busy', 'true');
        this.button.disabled = true;
      } else {
        this.button.removeAttribute('aria-busy');
        this.button.disabled = this.available === false;
      }
    }

    showError(error) {
      if (!this.errorEl) return;
      var text = '';
      if (error && typeof error.description === 'string') text = error.description;
      if (!text && error && typeof error.message === 'string') text = error.message;
      this.errorEl.textContent = text || this.errorEl.dataset.fallback || '';
      this.errorEl.hidden = !this.errorEl.textContent;
      clearTimeout(this.errorTimer);
      this.errorTimer = setTimeout(this.hideError.bind(this), ERROR_TIMEOUT);
    }

    hideError() {
      clearTimeout(this.errorTimer);
      if (this.errorEl) {
        this.errorEl.hidden = true;
        this.errorEl.textContent = '';
      }
    }
  }

  customElements.define('gaia-sticky-bar', GaiaStickyBar);
})();
