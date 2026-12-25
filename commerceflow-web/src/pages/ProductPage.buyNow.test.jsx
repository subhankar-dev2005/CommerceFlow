import { describe, it, before, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import ProductPage from './ProductPage.jsx';
import { AuthContext } from '../features/auth/auth.context.jsx';
import { apiClient } from '../lib/apiClient.js';
import { reviewService } from '../features/reviews/review.service.js';
import { BUY_NOW_STORAGE_KEY } from '../features/checkout/buyNow.storage.js';

const nativeImport = (specifier) => new Function('u', 'return import(u)')(new URL(specifier, import.meta.url).href);
let CartProvider;
let WishlistProvider;

before(async () => {
  const [cartMod, wishMod] = await Promise.all([
    nativeImport('../features/cart/cart.context.jsx'),
    nativeImport('../features/wishlist/wishlist.context.jsx'),
  ]);
  CartProvider = cartMod.default?.CartProvider || cartMod.CartProvider;
  WishlistProvider = wishMod.default?.WishlistProvider || wishMod.WishlistProvider;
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
  const isSelect = tag.toUpperCase() === 'SELECT';
  Object.assign(el, {
    nodeType: 1,
    tagName: tag.toUpperCase(),
    nodeName: tag.toUpperCase(),
    ownerDocument: doc,
    style: {},
    childNodes: children,
    options: isSelect ? [] : undefined,
    querySelectorAll: () => [],
    querySelector: () => null,
    setAttribute: (name, val) => {
      attributes[name] = String(val);
      if (name === 'disabled') el.disabled = val === true || val === 'true' || val === '';
      if (name === 'aria-label') el.ariaLabel = String(val);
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
      const propsKey = Object.keys(el).find((k) => k.startsWith('__reactProps'));
      if (propsKey && type === 'click' && typeof el[propsKey]?.onClick === 'function') {
        el[propsKey].onClick(evt);
      }
      return true;
    },
    appendChild: (c) => {
      if (c.parentNode && c.parentNode !== el) c.parentNode.removeChild(c);
      c.parentNode = el;
      children.push(c);
      if (el.options && (c.tagName === 'OPTION' || c.nodeName === 'OPTION')) {
        el.options.push(c);
      }
      return c;
    },
    removeChild: (c) => {
      const idx = children.indexOf(c);
      if (idx !== -1) {
        children.splice(idx, 1);
        c.parentNode = null;
      }
      if (el.options) {
        const oIdx = el.options.indexOf(c);
        if (oIdx !== -1) el.options.splice(oIdx, 1);
      }
      return c;
    },
    insertBefore: (c, ref) => {
      if (c.parentNode && c.parentNode !== el) c.parentNode.removeChild(c);
      c.parentNode = el;
      const idx = children.indexOf(ref);
      if (idx !== -1) children.splice(idx, 0, c);
      else children.push(c);
      if (el.options && (c.tagName === 'OPTION' || c.nodeName === 'OPTION')) {
        el.options.push(c);
      }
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

let storageMap = {};
let pushedUrls = [];

const mockWin = {
  document: mockDoc,
  Node,
  Element,
  HTMLElement,
  HTMLIFrameElement,
  location: { pathname: '/products/507f1f77bcf86cd799439011', search: '' },
  history: {
    pushState: (_state, _title, url) => pushedUrls.push(url),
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

describe('ProductPage Buy Now Flow Tests', () => {
  const productId = '507f1f77bcf86cd799439011';

  beforeEach(() => {
    storageMap = {};
    pushedUrls = [];
    reviewService.getProductReviews = async () => ({ reviews: [], pagination: { page: 1, totalPages: 1 } });
  });

  it('stores Buy Now intent in sessionStorage and navigates to /checkout?buyNow=1', async () => {
    apiClient.get = async (url) => {
      if (url.startsWith(`products/${productId}`)) {
        return {
          data: {
            product: {
              _id: productId,
              name: 'Trail Tent',
              price: 4999,
              stock: 8,
              category: 'Tents',
              isActive: true,
            },
          },
        };
      }
      return { data: { products: [] } };
    };

    const container = mockDoc.createElement('div');
    const root = createRoot(container);

    await act(async () => {
      root.render(
        <AuthContext.Provider value={{ user: null, isAuthenticated: false }}>
          <CartProvider>
            <WishlistProvider>
              <ProductPage productId={productId} />
            </WishlistProvider>
          </CartProvider>
        </AuthContext.Provider>
      );
    });

    await act(async () => {
      await new Promise((r) => setTimeout(r, 30));
    });

    const buyNowBtn = collectElements(container, (el) => el.tagName === 'BUTTON').find((b) =>
      b.textContent?.includes('Buy Now')
    );
    assert.ok(buyNowBtn, 'Buy Now button must render for in-stock product');

    await act(async () => {
      buyNowBtn.dispatchEvent({ type: 'click', bubbles: true });
    });

    const saved = JSON.parse(storageMap[BUY_NOW_STORAGE_KEY]);
    assert.equal(saved.productId, productId);
    assert.equal(saved.quantity, 1);
    assert.match(saved.idempotencyKey, /^buynow-/);
    assert.ok(pushedUrls.includes('/checkout?buyNow=1'));

    await act(async () => { root.unmount(); });
  });

  it('disables Buy Now button when product is out of stock', async () => {
    apiClient.get = async (url) => {
      if (url.startsWith(`products/${productId}`)) {
        return {
          data: {
            product: {
              _id: productId,
              name: 'Sold Out Tent',
              price: 4999,
              stock: 0,
              category: 'Tents',
              isActive: true,
            },
          },
        };
      }
      return { data: { products: [] } };
    };

    const container = mockDoc.createElement('div');
    const root = createRoot(container);

    await act(async () => {
      root.render(
        <AuthContext.Provider value={{ user: null, isAuthenticated: false }}>
          <CartProvider>
            <WishlistProvider>
              <ProductPage productId={productId} />
            </WishlistProvider>
          </CartProvider>
        </AuthContext.Provider>
      );
    });

    await act(async () => {
      await new Promise((r) => setTimeout(r, 30));
    });

    const unavailableBtn = collectElements(container, (el) => el.tagName === 'BUTTON').find((b) =>
      b.getAttribute('aria-label')?.includes('currently out of stock') && b.textContent?.includes('Unavailable')
    );
    assert.ok(unavailableBtn);
    assert.equal(unavailableBtn.disabled, true);
    assert.equal(storageMap[BUY_NOW_STORAGE_KEY], undefined);

    await act(async () => { root.unmount(); });
  });
});
