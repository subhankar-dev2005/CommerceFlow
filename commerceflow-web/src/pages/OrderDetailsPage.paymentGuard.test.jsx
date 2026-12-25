import { describe, it, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import OrderDetailsPage from './OrderDetailsPage.jsx';
import { CartContext } from '../features/cart/cart.context.jsx';
import { WishlistContext } from '../features/wishlist/wishlist.context.jsx';
import { apiClient } from '../lib/apiClient.js';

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
      attributes[name] = String(val);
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
    dispatchEvent: () => true,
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
  createTextNode: (text) => ({ nodeType: 3, nodeValue: String(text), textContent: String(text), ownerDocument: mockDoc }),
  createComment: () => ({ nodeType: 8, ownerDocument: mockDoc }),
  addEventListener: () => {},
  removeEventListener: () => {},
};
globalThis.document = mockDoc;
globalThis.window = {
  document: mockDoc,
  Node,
  Element,
  HTMLElement,
  HTMLIFrameElement,
  addEventListener: () => {},
  removeEventListener: () => {},
  scrollTo: () => {},
};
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

describe('OrderDetailsPage Payment Provider Guard Tests', () => {
  beforeEach(() => {
    apiClient.get = async () => ({ data: { returns: [] } });
  });

  async function renderDetails(order) {
    const container = mockDoc.createElement('div');
    const root = createRoot(container);

    await act(async () => {
      root.render(
        <WishlistContext.Provider value={mockWishlistValue}>
          <CartContext.Provider value={{ refreshCart: async () => {} }}>
            <OrderDetailsPage
              orderId={order._id}
              orderContext={{
                selectedOrder: order,
                isLoadingDetail: false,
                detailError: null,
                getOrderById: async () => order,
                cancelOrder: async () => order,
                isMutating: false,
              }}
              paymentContext={{
                openCheckout: async () => {},
                isCreatingPaymentOrder: false,
                isVerifyingPayment: false,
                isCheckoutOpen: false,
              }}
            />
          </CartContext.Provider>
        </WishlistContext.Provider>
      );
    });

    await act(async () => {
      await new Promise((r) => setTimeout(r, 20));
    });

    return { container, root };
  }

  it('hides Pay Now button and shows Cash on Delivery message when payment.provider is cod', async () => {
    const { container, root } = await renderDetails({
      _id: '507f1f77bcf86cd799439011',
      status: 'pending',
      payment: { provider: 'cod', method: 'cod', status: 'pending' },
      items: [{ product: 'p1', name: 'Trail Pack', price: 2500, quantity: 1 }],
      shippingAddress: { fullName: 'Jane Doe', phone: '9876543210', addressLine1: '123 Way', city: 'Pune', state: 'MH', postalCode: '411001' },
      subtotal: 2500,
      total: 2500,
      createdAt: '2026-10-01T10:00:00.000Z',
    });

    assert.ok(container.textContent.includes('Online payment is disabled for COD orders'));
    const payNowBtn = collectElements(container, (el) => el.tagName === 'BUTTON').find((b) =>
      b.textContent?.includes('Pay Now')
    );
    assert.equal(payNowBtn, undefined);

    await act(async () => { root.unmount(); });
  });

  it('renders Pay Now button for pending Razorpay orders (including legacy orders without payment.method)', async () => {
    const { container, root } = await renderDetails({
      _id: '507f1f77bcf86cd799439012',
      status: 'pending',
      payment: { provider: 'razorpay', status: 'pending' },
      items: [{ product: 'p1', name: 'Trail Pack', price: 2500, quantity: 1 }],
      shippingAddress: { fullName: 'Jane Doe', phone: '9876543210', addressLine1: '123 Way', city: 'Pune', state: 'MH', postalCode: '411001' },
      subtotal: 2500,
      total: 2500,
      createdAt: '2026-10-01T10:00:00.000Z',
    });

    const payNowBtn = collectElements(container, (el) => el.tagName === 'BUTTON').find((b) =>
      b.textContent?.includes('Pay Now')
    );
    assert.ok(payNowBtn);

    await act(async () => { root.unmount(); });
  });
});
