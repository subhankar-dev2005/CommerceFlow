import { describe, it, before, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import CheckoutPage from './CheckoutPage.jsx';
import { AddressContext } from '../features/address/address.context.jsx';
import { OrderContext } from '../features/orders/order.context.jsx';
import { PaymentContext } from '../features/payments/payment.context.jsx';
import { apiClient, ApiError } from '../lib/apiClient.js';
import { BUY_NOW_STORAGE_KEY } from '../features/checkout/buyNow.storage.js';

const nativeImport = (specifier) => new Function('u', 'return import(u)')(new URL(specifier, import.meta.url).href);
let CartContext;

before(async () => {
  const cartMod = await nativeImport('../features/cart/cart.context.jsx');
  CartContext = cartMod.default?.CartContext || cartMod.CartContext || cartMod.default;
});

globalThis.React = React;
globalThis.IS_REACT_ACT_ENVIRONMENT = true;

class Node {}
class Element extends Node {}
class HTMLElement extends Element {}
class HTMLIFrameElement extends HTMLElement {}

function createMockElement(tag, doc) {
  const el = new HTMLElement();
  const children = [];
  const attributes = {};
  const listeners = {};
  let _type = '';
  let _value = '';

  Object.assign(el, {
    nodeType: 1,
    tagName: tag.toUpperCase(),
    nodeName: tag.toUpperCase(),
    ownerDocument: doc,
    style: {},
    childNodes: children,
    checked: false,
    disabled: false,
    querySelectorAll: () => [],
    querySelector: () => null,
    setAttribute: (name, val) => {
      const sVal = String(val);
      attributes[name] = sVal;
      if (name === 'type') _type = sVal;
      if (name === 'value') _value = sVal;
      if (name === 'id') el.id = sVal;
      if (name === 'disabled') el.disabled = val === true || val === 'true' || val === '';
      if (name === 'checked') el.checked = val === true || val === 'true' || val === '';
    },
    getAttribute: (name) => {
      if (name in attributes) return attributes[name];
      if (name === 'type') return _type || null;
      if (name === 'value') return _value || null;
      return null;
    },
    hasAttribute: (name) => name in attributes,
    removeAttribute: (name) => {
      delete attributes[name];
      if (name === 'disabled') el.disabled = false;
      if (name === 'checked') el.checked = false;
    },
    addEventListener: (type, handler) => {
      if (!listeners[type]) listeners[type] = [];
      listeners[type].push(handler);
    },
    _listeners: listeners,
    removeEventListener: (type, handler) => {
      if (listeners[type]) listeners[type] = listeners[type].filter((h) => h !== handler);
    },
    dispatchEvent: (event) => {
      const type = event?.type;
      const evt = { ...event, target: el };
      for (let curr = el; curr; curr = curr.parentNode) {
        evt.currentTarget = curr;
        if (curr._listeners && curr._listeners[type]) {
          for (const h of curr._listeners[type]) h(evt);
        }
      }
      const propsKey = Object.keys(el).find((k) => k.startsWith('__reactProps'));
      const rp = propsKey ? el[propsKey] : null;
      if (rp && type === 'change' && typeof rp.onChange === 'function') {
        rp.onChange(evt);
      }
      return true;
    },
    appendChild: (c) => {
      if (c.parentNode && c.parentNode !== el) c.parentNode.removeChild(c);
      c.parentNode = el;
      children.push(c);
      return c;
    },
    removeChild: (c) => {
      const idx = children.indexOf(c);
      if (idx !== -1) {
        children.splice(idx, 1);
        c.parentNode = null;
      }
      return c;
    },
    insertBefore: (c, ref) => {
      if (c.parentNode && c.parentNode !== el) c.parentNode.removeChild(c);
      c.parentNode = el;
      const idx = children.indexOf(ref);
      if (idx !== -1) children.splice(idx, 0, c);
      else children.push(c);
      return c;
    },
  });

  Object.defineProperty(el, 'firstChild', { get: () => children[0] || null });
  Object.defineProperty(el, 'lastChild', { get: () => children[children.length - 1] || null });
  Object.defineProperty(el, 'children', { get: () => children.filter((c) => c.nodeType === 1) });
  Object.defineProperty(el, 'textContent', {
    get: () => children.map((c) => c.textContent || c.nodeValue || '').join(''),
    set: (val) => {
      children.length = 0;
      if (val !== undefined && val !== null && val !== '') {
        const tn = doc.createTextNode(String(val));
        tn.parentNode = el;
        children.push(tn);
      }
    },
  });

  return el;
}

const mockDoc = {
  nodeType: 9,
  createElement: (tag) => createMockElement(tag, mockDoc),
  createElementNS: (_ns, tag) => createMockElement(tag, mockDoc),
  createTextNode: (text) => {
    const t = new Node();
    t.nodeType = 3;
    t.nodeValue = String(text);
    t.ownerDocument = mockDoc;
    Object.defineProperty(t, 'textContent', {
      get: () => t.nodeValue,
      set: (v) => { t.nodeValue = String(v); },
    });
    return t;
  },
  createComment: () => ({ nodeType: 8, ownerDocument: mockDoc }),
  addEventListener: () => {},
  removeEventListener: () => {},
};

let storageMap = {};
let pushedHistory = [];

const mockWin = {
  document: mockDoc,
  Node,
  Element,
  HTMLElement,
  HTMLIFrameElement,
  location: { pathname: '/checkout', search: '' },
  history: {
    state: null,
    pushState: (state, _title, url) => pushedHistory.push({ state, url }),
  },
  sessionStorage: {
    getItem: (k) => (k in storageMap ? storageMap[k] : null),
    setItem: (k, v) => { storageMap[k] = String(v); },
    removeItem: (k) => { delete storageMap[k]; },
  },
  Event: class Event { constructor(t) { this.type = t; } },
  addEventListener: () => {},
  removeEventListener: () => {},
  dispatchEvent: () => true,
  scrollTo: () => {},
};
mockDoc.defaultView = mockWin;
globalThis.window = mockWin;
globalThis.document = mockDoc;
globalThis.Node = Node;
globalThis.Element = Element;
globalThis.HTMLElement = HTMLElement;
globalThis.HTMLIFrameElement = HTMLIFrameElement;

function collectElements(node, predicate, results = []) {
  if (!node) return results;
  if (predicate(node)) results.push(node);
  if (node.childNodes) {
    for (const c of node.childNodes) collectElements(c, predicate, results);
  }
  return results;
}

const ADDRESS = {
  _id: '507f1f77bcf86cd799439001',
  fullName: 'Sam Rivers',
  phone: '9876543210',
  addressLine1: '12 Ridge Rd',
  city: 'Boulder',
  state: 'CO',
  postalCode: '80302',
  isDefault: true,
};

describe('CheckoutPage Buy Now, Payment Methods & Lock Guards', () => {
  beforeEach(() => {
    storageMap = {};
    pushedHistory = [];
    mockWin.location.search = '';
  });

  function renderCheckout({
    cartItems = [{ product: { _id: 'cart-p1', name: 'Cart Backpack', price: 2000, stock: 5, isActive: true }, quantity: 1 }],
    createOrderMock = async () => ({ _id: 'ord-1', payment: { provider: 'razorpay', method: 'online', status: 'pending' }, total: 2000 }),
    openCheckoutMock = async () => {},
  } = {}) {
    const container = mockDoc.createElement('div');
    const root = createRoot(container);

    const cartValue = {
      cart: { items: cartItems },
      totals: { itemCount: cartItems.length, totalQuantity: cartItems.length, subtotal: 2000, total: 2000 },
      coupon: null,
      financials: { subtotal: 2000, shippingAmount: 0, taxAmount: 0, discountAmount: 0, total: 2000 },
      isLoading: false,
      error: null,
      refreshCart: async () => {},
    };

    const addressValue = {
      addresses: [ADDRESS],
      isLoading: false,
      isMutating: false,
      createAddress: async () => ADDRESS,
    };

    const orderValue = {
      createOrder: createOrderMock,
      isMutating: false,
    };

    const paymentValue = {
      openCheckout: openCheckoutMock,
      isCreatingPaymentOrder: false,
      isVerifyingPayment: false,
      isCheckoutOpen: false,
      isVerificationUncertain: false,
      resetPaymentState: () => {},
    };

    return { container, root, cartValue, addressValue, orderValue, paymentValue };
  }

  async function mountCheckout(setup) {
    await act(async () => {
      setup.root.render(
        <CartContext.Provider value={setup.cartValue}>
          <AddressContext.Provider value={setup.addressValue}>
            <OrderContext.Provider value={setup.orderValue}>
              <PaymentContext.Provider value={setup.paymentValue}>
                <CheckoutPage />
              </PaymentContext.Provider>
            </OrderContext.Provider>
          </AddressContext.Provider>
        </CartContext.Provider>
      );
    });
    await act(async () => {
      await new Promise((r) => setTimeout(r, 30));
    });
  }

  it('hides disabled payment methods returned by public settings API', async () => {
    apiClient.get = async (url) => {
      if (url.includes('settings/payment-methods')) {
        return {
          data: {
            cod: { enabled: false, name: 'Cash on Delivery' },
            upi: { enabled: false, name: 'UPI' },
            card: { enabled: true, name: 'Card' },
          },
        };
      }
      return { data: {} };
    };

    const setup = renderCheckout();
    await mountCheckout(setup);

    assert.equal(setup.container.textContent.includes('Cash on Delivery (COD)'), false);
    assert.equal(setup.container.textContent.includes('UPI (Google Pay'), false);
    assert.ok(setup.container.textContent.includes('Credit / Debit Card'));

    await act(async () => { setup.root.unmount(); });
  });

  it('places COD order directly without calling openCheckout and isolates Buy Now from Cart', async () => {
    mockWin.location.search = '?buyNow=1';
    const directProductId = '507f1f77bcf86cd799439022';
    storageMap[BUY_NOW_STORAGE_KEY] = JSON.stringify({
      productId: directProductId,
      quantity: 2,
      variantId: null,
      idempotencyKey: 'buynow-fixed-idemp-key-01',
      timestamp: Date.now(),
    });

    apiClient.get = async (url) => {
      if (url.includes(`products/${directProductId}`)) {
        return {
          data: {
            product: { _id: directProductId, name: 'Expedition Stove', price: 1500, stock: 5, isActive: true },
          },
        };
      }
      return {
        data: {
          cod: { enabled: true },
          upi: { enabled: true },
          card: { enabled: true },
        },
      };
    };

    let createOrderArgs = null;
    let openCheckoutCalled = false;
    const setup = renderCheckout({
      createOrderMock: async (...args) => {
        createOrderArgs = args;
        return {
          _id: '507f1f77bcf86cd799439099',
          status: 'pending',
          payment: { provider: 'cod', method: 'cod', status: 'pending' },
          total: 3000,
        };
      },
      openCheckoutMock: async () => {
        openCheckoutCalled = true;
      },
    });
    await mountCheckout(setup);

    assert.ok(setup.container.textContent.includes('Expedition Stove'));
    assert.equal(setup.container.textContent.includes('Cart Backpack'), false);

    const codLabel = collectElements(
      setup.container,
      (el) => el.tagName === 'LABEL' && el.getAttribute('for') === 'payment-method-cod'
    )[0];
    assert.ok(codLabel);
    await act(async () => {
      codLabel.dispatchEvent({ type: 'click', bubbles: true });
      await new Promise((r) => setTimeout(r, 10));
    });

    const submitBtn = collectElements(setup.container, (el) => el.tagName === 'BUTTON').find((b) =>
      b.textContent?.includes('Place Order (Cash on Delivery)')
    );
    assert.ok(submitBtn);

    await act(async () => {
      submitBtn.dispatchEvent({ type: 'click', bubbles: true });
      await new Promise((r) => setTimeout(r, 20));
    });

    assert.equal(openCheckoutCalled, false);
    assert.equal(createOrderArgs[0], ADDRESS._id);
    assert.equal(createOrderArgs[1], null);
    assert.deepEqual(createOrderArgs[2], { productId: directProductId, quantity: 2 });
    assert.equal(createOrderArgs[3], 'cod');
    assert.equal(createOrderArgs[4], 'buynow-fixed-idemp-key-01');
    assert.equal(storageMap[BUY_NOW_STORAGE_KEY], undefined);
    assert.equal(pushedHistory[0].url, '/order-confirmation?orderId=507f1f77bcf86cd799439099');

    await act(async () => { setup.root.unmount(); });
  });

  it('locks payment method once Razorpay order is created and never reinterprets dismissed online order as COD', async () => {
    apiClient.get = async () => ({
      data: { cod: { enabled: true }, upi: { enabled: true }, card: { enabled: true } },
    });

    let openCheckoutCount = 0;
    const setup = renderCheckout({
      createOrderMock: async () => ({
        _id: '507f1f77bcf86cd799439088',
        status: 'pending',
        payment: { provider: 'razorpay', method: 'online', status: 'pending' },
        total: 2000,
      }),
      openCheckoutMock: async (_order, callbacks) => {
        openCheckoutCount += 1;
        callbacks.onDismiss?.();
      },
    });
    await mountCheckout(setup);

    const submitBtn = collectElements(setup.container, (el) => el.tagName === 'BUTTON').find((b) =>
      b.textContent?.includes('Place Order & Pay')
    );
    await act(async () => {
      submitBtn.dispatchEvent({ type: 'click', bubbles: true });
      await new Promise((r) => setTimeout(r, 20));
    });

    assert.equal(openCheckoutCount, 1);
    assert.ok(setup.container.textContent.includes('Payment method is locked for your created order.'));

    // Radio buttons must now be disabled and clicking/changing COD must NOT unlock or switch to COD
    const codRadio = collectElements(setup.container, (el) => el.id === 'payment-method-cod')[0];
    assert.equal(codRadio.disabled, true);
    await act(async () => {
      codRadio.dispatchEvent({ type: 'click', bubbles: true });
      codRadio.dispatchEvent({ type: 'change', bubbles: true });
      await new Promise((r) => setTimeout(r, 10));
    });

    // Clicking Retry Payment must launch Razorpay again, NEVER push COD confirmation
    const retryBtn = collectElements(setup.container, (el) => el.tagName === 'BUTTON').find((b) =>
      b.textContent?.includes('Retry Payment •')
    );
    assert.ok(retryBtn);
    await act(async () => {
      retryBtn.dispatchEvent({ type: 'click', bubbles: true });
      await new Promise((r) => setTimeout(r, 20));
    });

    assert.equal(openCheckoutCount, 2);
    assert.equal(pushedHistory.length, 0);

    await act(async () => { setup.root.unmount(); });
  });

  it('preserves idempotencyKey across NETWORK_ERROR retries and rotates it after definitive server rejection', async () => {
    mockWin.location.search = '?buyNow=1';
    const directProductId = '507f1f77bcf86cd799439033';
    storageMap[BUY_NOW_STORAGE_KEY] = JSON.stringify({
      productId: directProductId,
      quantity: 1,
      variantId: null,
      idempotencyKey: 'buynow-initial-key-1234',
      timestamp: Date.now(),
    });

    apiClient.get = async (url) => {
      if (url.includes(`products/${directProductId}`)) {
        return { data: { product: { _id: directProductId, name: 'Stove', price: 999, stock: 5, isActive: true } } };
      }
      return { data: { cod: { enabled: true }, upi: { enabled: true } } };
    };

    const seenKeys = [];
    let attempt = 0;
    const setup = renderCheckout({
      createOrderMock: async (_addr, _coupon, _dp, _pm, idempKey) => {
        seenKeys.push(idempKey);
        attempt += 1;
        if (attempt === 1) {
          throw new ApiError({ status: 0, code: 'NETWORK_ERROR', message: 'Network lost' });
        }
        if (attempt === 2) {
          throw new ApiError({ status: 400, code: 'COD_DISABLED', message: 'COD disabled' });
        }
        return {
          _id: '507f1f77bcf86cd799439077',
          status: 'pending',
          payment: { provider: 'razorpay', method: 'online', status: 'pending' },
          total: 999,
        };
      },
    });
    await mountCheckout(setup);

    const placeBtn = () =>
      collectElements(setup.container, (el) => el.tagName === 'BUTTON').find((b) =>
        b.textContent?.includes('Place Order')
      );

    await act(async () => { placeBtn().dispatchEvent({ type: 'click', bubbles: true }); });
    await act(async () => { placeBtn().dispatchEvent({ type: 'click', bubbles: true }); });
    await act(async () => { placeBtn().dispatchEvent({ type: 'click', bubbles: true }); });

    assert.equal(seenKeys.length, 3);
    assert.equal(seenKeys[0], 'buynow-initial-key-1234');
    assert.equal(seenKeys[1], 'buynow-initial-key-1234', 'NETWORK_ERROR retry must reuse exact same idempotencyKey');
    assert.notEqual(seenKeys[2], 'buynow-initial-key-1234', 'Definitive 400 error must rotate idempotencyKey for next attempt');

    await act(async () => { setup.root.unmount(); });
  });
});
