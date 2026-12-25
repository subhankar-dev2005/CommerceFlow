import { describe, it, before, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import OrderConfirmationPage from './OrderConfirmationPage.jsx';
import { OrderContext } from '../features/orders/order.context.jsx';
import { PaymentContext } from '../features/payments/payment.context.jsx';

const nativeImport = (specifier) => new Function('u', 'return import(u)')(new URL(specifier, import.meta.url).href);
let CartContext;
let WishlistContext;

before(async () => {
  const [cartMod, wishMod] = await Promise.all([
    nativeImport('../features/cart/cart.context.jsx'),
    nativeImport('../features/wishlist/wishlist.context.jsx'),
  ]);
  CartContext = cartMod.default?.CartContext || cartMod.CartContext || cartMod.default;
  WishlistContext = wishMod.default?.WishlistContext || wishMod.WishlistContext || wishMod.default;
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

  Object.assign(el, {
    nodeType: 1,
    tagName: tag.toUpperCase(),
    nodeName: tag.toUpperCase(),
    ownerDocument: doc,
    style: {},
    childNodes: children,
    querySelectorAll: () => [],
    querySelector: () => null,
    setAttribute: (name, val) => {
      const sVal = String(val);
      attributes[name] = sVal;
      if (name === 'disabled') el.disabled = val === true || val === 'true' || val === '';
    },
    getAttribute: (name) => attributes[name] || null,
    hasAttribute: (name) => name in attributes,
    removeAttribute: (name) => {
      delete attributes[name];
      if (name === 'disabled') el.disabled = false;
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

function createMockDocument() {
  const doc = {
    nodeType: 9,
    createElement: (tag) => createMockElement(tag, doc),
    createElementNS: (_ns, tag) => createMockElement(tag, doc),
    createTextNode: (text) => {
      const t = new Node();
      t.nodeType = 3;
      t.nodeValue = String(text);
      t.ownerDocument = doc;
      Object.defineProperty(t, 'textContent', {
        get: () => t.nodeValue,
        set: (v) => { t.nodeValue = String(v); },
      });
      return t;
    },
    createComment: () => ({ nodeType: 8, ownerDocument: doc }),
    addEventListener: () => {},
    removeEventListener: () => {},
  };
  return doc;
}

const mockDoc = createMockDocument();
const mockWin = {
  document: mockDoc,
  Node,
  Element,
  HTMLElement,
  HTMLIFrameElement,
  location: { pathname: '/order-confirmation', search: '' },
  history: { state: null },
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

const mockWishlistValue = {
  wishlist: { items: [], totalItems: 0 },
  isLoading: false,
  isMutating: false,
  error: null,
  isWishlisted: () => false,
  isProductMutating: () => false,
  toggleWishlist: async () => {},
};

describe('OrderConfirmationPage Payment Methods Tests', () => {
  beforeEach(() => {
    mockWin.history.state = null;
    mockWin.location.search = '';
  });

  async function renderConfirmation(order) {
    mockWin.history.state = { order };
    const container = mockDoc.createElement('div');
    const root = createRoot(container);

    await act(async () => {
      root.render(
        <WishlistContext.Provider value={mockWishlistValue}>
          <CartContext.Provider value={{ refreshCart: async () => {} }}>
            <OrderContext.Provider value={{ getOrderById: async () => order }}>
              <PaymentContext.Provider
                value={{
                  openCheckout: async () => {},
                  isCreatingPaymentOrder: false,
                  isVerifyingPayment: false,
                  isCheckoutOpen: false,
                  resetPaymentState: () => {},
                }}
              >
                <OrderConfirmationPage />
              </PaymentContext.Provider>
            </OrderContext.Provider>
          </CartContext.Provider>
        </WishlistContext.Provider>
      );
    });

    await act(async () => {
      await new Promise((r) => setTimeout(r, 20));
    });

    return { container, root };
  }

  it('renders COD order instructions and hides Pay Now button', async () => {
    const { container, root } = await renderConfirmation({
      _id: '507f1f77bcf86cd799439011',
      status: 'pending',
      payment: { provider: 'cod', method: 'cod', status: 'pending' },
      items: [{ name: 'Backpacking Stove', price: 90, quantity: 1 }],
      shippingAddress: { fullName: 'Sam Rivers', addressLine1: '12 Ridge Rd', city: 'Boulder', postalCode: '80302' },
      subtotal: 90,
      total: 90,
    });

    assert.ok(container.textContent.includes('Payment Method: Cash on Delivery'));
    assert.ok(container.textContent.includes('Payment Due on Delivery'));
    const payNowBtn = collectElements(container, (el) => el.tagName === 'BUTTON').find((b) =>
      b.textContent?.includes('Pay Now')
    );
    assert.equal(payNowBtn, undefined);

    await act(async () => { root.unmount(); });
  });

  it('renders Pay Now button for pending online orders and handles legacy orders without payment.method', async () => {
    const { container, root } = await renderConfirmation({
      _id: '507f1f77bcf86cd799439012',
      status: 'pending',
      payment: { provider: 'razorpay', status: 'pending' },
      items: [{ name: 'Camp Lantern', price: 50, quantity: 1 }],
      shippingAddress: { fullName: 'Sam Rivers', addressLine1: '12 Ridge Rd', city: 'Boulder', postalCode: '80302' },
      subtotal: 50,
      total: 50,
    });

    const payNowBtn = collectElements(container, (el) => el.tagName === 'BUTTON').find((b) =>
      b.textContent?.includes('Pay Now')
    );
    assert.ok(payNowBtn);

    await act(async () => { root.unmount(); });
  });
});
