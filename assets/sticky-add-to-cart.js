/**
 * Sticky Add to Cart Web Component
 *
 * Drives both sticky bars that use the <sticky-add-to-cart> tag:
 *
 * 1. Conversion bar (snippets/sticky-add-to-cart.liquid, Theme settings > CRO: Product page >
 *    Sticky Add to Cart Bar). Configuration comes from data-attributes:
 *      data-variant-id        initially selected variant
 *      data-cart-add-url      locale-aware cart add route
 *      data-cart-url          locale-aware cart route
 *      data-show-compare      "false" hides the compare-at price when the variant changes
 *      data-trigger           "after_buy" (default) shows the bar once the main buy button is scrolled past,
 *                             "always" keeps it visible from page load
 *      data-label-add         button text for a purchasable variant
 *      data-label-sold-out    button text for a sold-out variant
 *
 * 2. Built-in bar of the Product information section (section setting "Sticky add to cart bar"),
 *    recognised by its .sticky-add-to-cart__bar child. It is shown while the main buy buttons are
 *    scrolled out of view and forwards its click to the main product form.
 */
const PRODUCT_SELECT_EVENT = 'shopify:product:select';

if (!customElements.get('sticky-add-to-cart')) {
  customElements.define(
    'sticky-add-to-cart',
    class StickyAddToCart extends HTMLElement {
      constructor() {
        super();
        this.form = null;
        this.variantSelect = null;
        this.quantityInput = null;
        this.submitBtn = null;
        this.priceContainer = null;
        this.observer = null;
        this.targetObserver = null;
        this.lastMainVariantId = '';
        this.stockBar = null;
        this.abortController = null;
        this.variantData = null;
        this.errorTimeout = null;
      }

      connectedCallback() {
        this.abortController = new AbortController();

        // Built-in bar of the Product information section
        this.stockBar = this.querySelector('.sticky-add-to-cart__bar');
        if (this.stockBar) {
          this.initStockBar();
          return;
        }

        this.variantSelect = this.querySelector('[data-sticky-variant-select]');
        this.quantityInput = this.querySelector('[data-sticky-quantity-input]');
        this.submitBtn = this.querySelector('[data-sticky-submit-btn]');
        this.priceContainer = this.querySelector('[data-sticky-price]');
        this.cartAddUrl = this.dataset.cartAddUrl || '/cart/add';
        this.cartUrl = this.dataset.cartUrl || '/cart';
        this.showCompare = this.dataset.showCompare !== 'false';

        // Prices per variant, rendered only when the bar has no variant dropdown
        const variantJson = this.querySelector('[data-sticky-variants]');
        if (variantJson) {
          try {
            this.variantData = JSON.parse(variantJson.textContent || '{}');
          } catch (error) {
            this.variantData = null;
          }
        }

        this.initScrollObserver();
        this.initEventListeners();
      }

      disconnectedCallback() {
        if (this.observer) this.observer.disconnect();
        if (this.onScrollCheck) document.removeEventListener('scroll', this.onScrollCheck, { capture: true });
        if (this.abortController) this.abortController.abort();
        if (this.errorTimeout) clearTimeout(this.errorTimeout);
        document.body.classList.remove('has-sticky-atc');
      }

      /* ---------------------------------------------------------------------------------------
       * Built-in bar (Product information section)
       * ------------------------------------------------------------------------------------- */

      initStockBar() {
        const section = this.closest('.shopify-section') || document;
        const signal = this.abortController.signal;
        const target = section.querySelector(
          '.buy-buttons-block, product-form-component, form[action*="/cart/add"]'
        );

        if (target) {
          this.observer = new IntersectionObserver((entries) => {
            entries.forEach((entry) => {
              const stuck = !entry.isIntersecting && entry.boundingClientRect.top < 0;
              if (this.stockBar) this.stockBar.dataset.stuck = String(stuck);
              document.body.classList.toggle('has-sticky-atc', stuck);
            });
          });
          this.observer.observe(target);
        }

        // The bar's button adds through the main product form, so every rule of that form applies
        this.addEventListener(
          'click',
          (event) => {
            const button = event.target instanceof Element ? event.target.closest('.sticky-add-to-cart__button') : null;
            if (!button) return;
            const mainButton = section.querySelector(
              'product-form-component [name="add"], form[action*="/cart/add"] [name="add"]'
            );
            if (mainButton instanceof HTMLButtonElement && !mainButton.disabled) mainButton.click();
          },
          { signal }
        );

        // Variant change: take the freshly rendered bar from the section HTML the variant picker fetched
        section.addEventListener(
          PRODUCT_SELECT_EVENT,
          (event) => {
            if (event.target instanceof Element && event.target.closest('product-card')) return;
            const promise = /** @type {any} */ (event).promise;
            if (!promise || typeof promise.then !== 'function') return;
            promise
              .then((/** @type {any} */ result) => {
                const html = result && result.detail ? result.detail.html : null;
                const freshBar = html ? html.querySelector('sticky-add-to-cart .sticky-add-to-cart__bar') : null;
                if (!freshBar || !this.stockBar) return;
                const freshHost = freshBar.closest('sticky-add-to-cart');
                this.stockBar.innerHTML = freshBar.innerHTML;
                if (freshHost instanceof HTMLElement) {
                  this.dataset.variantAvailable = freshHost.dataset.variantAvailable || 'false';
                  this.dataset.currentVariantId = freshHost.dataset.currentVariantId || '';
                }
                this.updateStockQuantity(section);
              })
              .catch(() => {});
          },
          { signal }
        );

        // Quantity shown on the button, e.g. "Add to cart (2)"
        const onQuantity = (/** @type {Event} */ event) => {
          const input =
            event.target instanceof Element
              ? event.target.closest('input[name="quantity"], input[name="cro_qty_break"]')
              : null;
          // Deferred: the quantity breaks block writes the new quantity in a document-level listener
          if (input || event.type === 'quantity-selector:update') {
            setTimeout(() => this.updateStockQuantity(section), 0);
          }
        };
        section.addEventListener('input', onQuantity, { signal });
        section.addEventListener('change', onQuantity, { signal });
        section.addEventListener('quantity-selector:update', onQuantity, { signal });
      }

      /**
       * @param {ParentNode} section
       */
      updateStockQuantity(section) {
        const input = section.querySelector('product-form-component input[name="quantity"]');
        const number = this.querySelector('[ref="quantityNumber"]');
        const display = this.querySelector('[ref="quantityDisplay"]');
        if (!(input instanceof HTMLInputElement) || !number || !(display instanceof HTMLElement)) return;
        const quantity = Math.max(1, parseInt(input.value || '1', 10) || 1);
        number.textContent = String(quantity);
        display.style.display = quantity > 1 && this.dataset.variantAvailable === 'true' ? 'inline' : 'none';
      }

      /* ---------------------------------------------------------------------------------------
       * Conversion bar (Theme settings > CRO: Product page)
       * ------------------------------------------------------------------------------------- */

      /**
       * Variant currently selected in the main product form (kept in a hidden input by the theme).
       * @returns {string} variant id or an empty string
       */
      getMainVariantId() {
        const input = document.querySelector(
          '#MainContent form[data-type="add-to-cart-form"] input[name="id"], #MainContent form[action*="/cart/add"] [name="id"]'
        );
        return input && input.value ? String(input.value) : '';
      }

      /**
       * Mirrors the main form's variant in the sticky dropdown (when that variant is purchasable).
       */
      syncFromMainForm() {
        if (!this.variantSelect) return;
        const mainId = this.getMainVariantId();
        // Only react when the main form's variant actually changed, so a choice made in the sticky bar is kept
        if (!mainId || mainId === this.lastMainVariantId) return;
        this.lastMainVariantId = mainId;
        if (this.variantSelect.value === mainId) return;

        const option = Array.from(this.variantSelect.options).find((opt) => opt.value === mainId && !opt.disabled);
        if (!option) return;

        this.variantSelect.value = mainId;
        this.updatePrice(option);
      }

      /**
       * Follows a variant picked in the main product form right away (price, dropdown, button state).
       * @param {{ id?: number | string, available?: boolean } | null} variant
       */
      applyMainVariant(variant) {
        if (!variant || !variant.id) return;
        const id = String(variant.id);
        this.lastMainVariantId = id;
        this.dataset.variantId = id;

        if (this.variantSelect) {
          const option = Array.from(this.variantSelect.options).find((opt) => opt.value === id && !opt.disabled);
          if (option) {
            this.variantSelect.value = id;
            this.updatePrice(option);
            this.setAvailability(true);
          }
          return;
        }

        const data = this.variantData ? this.variantData[id] : null;
        if (data) this.renderPrice(data.price, data.compare);
        this.setAvailability(variant.available !== false);
      }

      /**
       * @param {boolean} available
       */
      setAvailability(available) {
        if (!this.submitBtn) return;
        this.submitBtn.disabled = !available;
        const label = available ? this.dataset.labelAdd : this.dataset.labelSoldOut;
        const text = this.submitBtn.querySelector('span');
        if (label && text) text.textContent = label;
      }

      /**
       * @param {HTMLOptionElement} selectedOption
       */
      updatePrice(selectedOption) {
        this.renderPrice(selectedOption.dataset.price, selectedOption.dataset.comparePrice);
      }

      /**
       * @param {string | undefined} price formatted money
       * @param {string | undefined} comparePrice formatted money or empty
       */
      renderPrice(price, comparePrice) {
        if (price && this.priceContainer) {
          let priceHTML = `<span class="sticky-atc__price-current">${price}</span>`;
          if (this.showCompare && comparePrice && comparePrice !== price) {
            priceHTML += `<span class="sticky-atc__price-compare">${comparePrice}</span>`;
          }
          this.priceContainer.innerHTML = priceHTML;
        }
      }

      /** @returns {Element | null} the main product form / add-to-cart button the bar reacts to */
      findPrimaryTarget() {
        return document.querySelector(
          '#MainContent .product-form, #MainContent form[action*="/cart/add"], #MainContent [name="add"], #MainContent .add-to-cart-button'
        );
      }

      initScrollObserver() {
        // "Always visible" (Theme settings > CRO: Product page > Sticky Add to Cart Bar > When to show)
        if (this.dataset.trigger === 'always') {
          this.syncFromMainForm();
          this.classList.add('is-visible');
          document.body.classList.add('has-sticky-atc');
          return;
        }

        this.observer = new IntersectionObserver(
          (entries) => {
            entries.forEach((entry) => {
              if (entry.target !== this.primaryTarget) return;
              // Show sticky bar when primary form is scrolled past top (boundingClientRect.top < 0 and not intersecting)
              if (!entry.isIntersecting && entry.boundingClientRect.top < 0) {
                this.syncFromMainForm();
                this.classList.add('is-visible');
                document.body.classList.add('has-sticky-atc');
              } else {
                this.classList.remove('is-visible');
                document.body.classList.remove('has-sticky-atc');
              }
            });
          },
          { threshold: 0.1 }
        );

        this.observePrimaryTarget();

        // The theme can re-render the product form after load (variant change, section re-render), which
        // replaces the observed element. Re-attach when that happens; the check is a single boolean per
        // scroll event and causes no layout work.
        this.onScrollCheck = () => {
          if (!this.primaryTarget || !this.primaryTarget.isConnected) this.observePrimaryTarget();
        };
        document.addEventListener('scroll', this.onScrollCheck, { capture: true, passive: true });
      }

      observePrimaryTarget() {
        if (!this.observer) return;
        if (this.primaryTarget) this.observer.unobserve(this.primaryTarget);
        this.primaryTarget = this.findPrimaryTarget();
        if (this.primaryTarget) this.observer.observe(this.primaryTarget);
      }

      initEventListeners() {
        if (this.variantSelect) {
          this.variantSelect.addEventListener('change', this.handleVariantChange.bind(this));
        }

        const qtyMinus = this.querySelector('[data-sticky-qty-minus]');
        const qtyPlus = this.querySelector('[data-sticky-qty-plus]');

        if (qtyMinus && this.quantityInput) {
          qtyMinus.addEventListener('click', () => {
            const currentVal = parseInt(this.quantityInput.value || '1', 10);
            if (currentVal > 1) {
              this.quantityInput.value = currentVal - 1;
              this.quantityInput.dispatchEvent(new Event('input', { bubbles: true }));
            }
          });
        }

        if (qtyPlus && this.quantityInput) {
          qtyPlus.addEventListener('click', () => {
            const currentVal = parseInt(this.quantityInput.value || '1', 10);
            this.quantityInput.value = currentVal + 1;
            this.quantityInput.dispatchEvent(new Event('input', { bubbles: true }));
          });
        }

        if (this.submitBtn) {
          this.submitBtn.addEventListener('click', this.handleSubmit.bind(this));
        }

        // Variant picked in the main product form (not in product cards or the quick add modal)
        document.addEventListener(
          PRODUCT_SELECT_EVENT,
          (event) => {
            if (event.target instanceof Element && event.target.closest('product-card, dialog')) return;
            const promise = /** @type {any} */ (event).promise;
            if (!promise || typeof promise.then !== 'function') return;
            promise
              .then((/** @type {any} */ result) => {
                this.applyMainVariant(result && result.detail ? result.detail.resource : null);
              })
              .catch(() => {});
          },
          { signal: this.abortController.signal }
        );
      }

      handleVariantChange(e) {
        const selectedOption = e.target.options[e.target.selectedIndex];
        if (!selectedOption) return;

        this.updatePrice(selectedOption);
        this.setAvailability(!selectedOption.disabled);

        // Sync with main product form if available
        const mainVariantSelect = document.querySelector('select[name="id"], variant-selects select');
        if (mainVariantSelect && mainVariantSelect.value !== e.target.value) {
          mainVariantSelect.value = e.target.value;
          mainVariantSelect.dispatchEvent(new Event('change', { bubbles: true }));
        }
      }

      /**
       * Shows the store's own error message (e.g. not enough stock) on the button for a moment.
       * @param {string} message
       */
      showError(message) {
        const text = this.submitBtn ? this.submitBtn.querySelector('span') : null;
        if (!text || !message) return;
        const previous = this.dataset.labelAdd || text.textContent || '';
        text.textContent = message;
        if (this.errorTimeout) clearTimeout(this.errorTimeout);
        this.errorTimeout = setTimeout(() => {
          text.textContent = previous;
        }, 3000);
      }

      handleSubmit(e) {
        e.preventDefault();
        if (!this.submitBtn) return;

        // Without the sticky dropdown, add the variant the shopper picked in the main product form
        const variantId = this.variantSelect
          ? this.variantSelect.value
          : this.getMainVariantId() || this.dataset.variantId;
        const quantity = this.quantityInput ? Math.max(1, parseInt(this.quantityInput.value || '1', 10) || 1) : 1;

        if (!variantId) return;

        this.submitBtn.disabled = true;
        this.submitBtn.classList.add('is-loading');

        fetch(`${this.cartAddUrl}.js?sections=cart-drawer-section`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'Accept': 'application/json' },
          body: JSON.stringify({ items: [{ id: parseInt(variantId, 10), quantity }] })
        })
          .then((res) => res.json())
          .then((cartData) => {
            this.submitBtn.disabled = false;
            this.submitBtn.classList.remove('is-loading');

            // The store refused the add (sold out, quantity limit...): show its message, keep the drawer closed
            if (cartData.status) {
              this.showError(cartData.description || cartData.message || '');
              return;
            }

            // Update cart drawer dynamically from rendered section HTML
            if (cartData.sections && cartData.sections['cart-drawer-section']) {
              const parser = new DOMParser();
              const doc = parser.parseFromString(cartData.sections['cart-drawer-section'], 'text/html');
              const newInner = doc.querySelector('.cart-drawer__inner');
              const currentInner = document.querySelector('.cart-drawer__inner');
              if (newInner && currentInner) {
                // Also copy the wrapper classes (e.g. the "empty cart" modifier) so the layout matches the new content
                currentInner.className = newInner.className;
                currentInner.innerHTML = newInner.innerHTML;
              }
            }

            // Fetch cart and dispatch standard update
            fetch(`${this.cartUrl}.js`)
              .then((r) => r.json())
              .then((cart) => {
                document.dispatchEvent(new CustomEvent('cart:updated', { detail: { cart } }));
                const badges = document.querySelectorAll(
                  '.header-actions__cart-icon .cart-bubble, .theme-drawer__badge, [data-cart-count]'
                );
                badges.forEach((b) => {
                  b.textContent = cart.item_count;
                  b.classList.toggle('visually-hidden', cart.item_count === 0);
                });
              })
              .catch(() => {});

            // Open theme drawer smoothly
            const cartDrawer = document.querySelector('theme-drawer#cart-drawer');
            if (cartDrawer && typeof cartDrawer.open === 'function') {
              cartDrawer.open();
            } else {
              const drawerDialog = document.querySelector('#cart-drawer dialog');
              if (drawerDialog && typeof drawerDialog.showModal === 'function') {
                drawerDialog.showModal();
              } else if (!cartDrawer) {
                // Cart type is set to "page" (no drawer on the page): confirm the add by going to the cart
                window.location.assign(this.cartUrl);
              }
            }
          })
          .catch((err) => {
            console.error('Sticky ATC error:', err);
            this.submitBtn.disabled = false;
            this.submitBtn.classList.remove('is-loading');
          });
      }
    }
  );
}
