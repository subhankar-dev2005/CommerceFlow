import { describe, it, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import React, { act, useContext } from 'react';
import { createRoot } from 'react-dom/client';
import { PaymentProvider, PaymentContext } from './payment.context.jsx';
import { AuthContext } from '../auth/auth.context.jsx';
import { apiClient } from '../../lib/apiClient.js';

globalThis.React = React;
globalThis.IS_REACT_ACT_ENVIRONMENT = true;

class Node {}
class Element extends Node {}
class HTMLElement extends Element {}
class HTMLIFrameElement extends HTMLElement {}

function createMockElement(tag, doc) {
  const el = new HTMLElement();
  const children = [];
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
    setAttribute: () => {},
    getAttribute: () => null,
    hasAttribute: () => false,
    removeAttribute: () => {},
    addEventListener: (type, handler) => {
      if (!listeners[type]) listeners[type] = [];
      listeners[type].push(handler);
    },
    removeEventListener: (type, handler) => {
      if (listeners[type]) listeners[type] = listeners[type].filter((h) => h !== handler);
    },
    dispatchEvent: () => true,
    appendChild: (c) => {
      c.parentNode = el;
      children.push(c);
      return c;
    },
    removeChild: (c) => {
      const idx = children.indexOf(c);
      if (idx !== -1) children.splice(idx, 1);
      return c;
    },
    insertBefore: (c, ref) => {
      c.parentNode = el;
      const idx = children.indexOf(ref);
      if (idx !== -1) children.splice(idx, 0, c);
      else children.push(c);
      return c;
    },
  });
  return el;
}

const mockDoc = {
  nodeType: 9,
  body: null,
  createElement: (tag) => createMockElement(tag, mockDoc),
  createElementNS: (_ns, tag) => createMockElement(tag, mockDoc),
  createTextNode: (t) => ({ nodeType: 3, nodeValue: String(t), ownerDocument: mockDoc }),
  createComment: () => ({ nodeType: 8, ownerDocument: mockDoc }),
  querySelector: () => null,
  addEventListener: () => {},
  removeEventListener: () => {},
};
mockDoc.body = createMockElement('body', mockDoc);
globalThis.window = {
  document: mockDoc,
  Node,
  Element,
  HTMLElement,
  HTMLIFrameElement,
  addEventListener: () => {},
  removeEventListener: () => {},
};
mockDoc.defaultView = globalThis.window;
globalThis.document = mockDoc;
globalThis.Node = Node;
globalThis.Element = Element;
globalThis.HTMLElement = HTMLElement;
globalThis.HTMLIFrameElement = HTMLIFrameElement;

describe('PaymentContext openCheckout COD & Already-Paid Guards', () => {
  beforeEach(() => {
    apiClient.post = async () => {
      throw new Error('apiClient.post should not be called when openCheckout guard blocks');
    };
  });

  it('rejects COD orders immediately with COD_ORDER_ONLINE_PAYMENT_PROHIBITED without calling backend', async () => {
    let ctxValue = null;
    function Harness() {
      ctxValue = useContext(PaymentContext);
      return null;
    }

    const container = mockDoc.createElement('div');
    const root = createRoot(container);
    await act(async () => {
      root.render(
        <AuthContext.Provider value={{ user: { _id: 'u1' }, isAuthenticated: true }}>
          <PaymentProvider>
            <Harness />
          </PaymentProvider>
        </AuthContext.Provider>
      );
    });

    let capturedError = null;
    await act(async () => {
      await ctxValue.openCheckout(
        { _id: '507f1f77bcf86cd799439011', payment: { provider: 'cod', status: 'pending' } },
        { onError: (err) => { capturedError = err; } }
      );
    });

    assert.ok(capturedError);
    assert.equal(capturedError.code, 'COD_ORDER_ONLINE_PAYMENT_PROHIBITED');

    await act(async () => {
      root.unmount();
    });
  });

  it('rejects already-paid orders immediately with ORDER_ALREADY_PAID', async () => {
    let ctxValue = null;
    function Harness() {
      ctxValue = useContext(PaymentContext);
      return null;
    }

    const container = mockDoc.createElement('div');
    const root = createRoot(container);
    await act(async () => {
      root.render(
        <AuthContext.Provider value={{ user: { _id: 'u1' }, isAuthenticated: true }}>
          <PaymentProvider>
            <Harness />
          </PaymentProvider>
        </AuthContext.Provider>
      );
    });

    let capturedError = null;
    await act(async () => {
      await ctxValue.openCheckout(
        { _id: '507f1f77bcf86cd799439011', payment: { provider: 'razorpay', status: 'paid' } },
        { onError: (err) => { capturedError = err; } }
      );
    });

    assert.ok(capturedError);
    assert.equal(capturedError.code, 'ORDER_ALREADY_PAID');

    await act(async () => {
      root.unmount();
    });
  });

  it('rejects unsupported providers (e.g. stripe) with UNSUPPORTED_PAYMENT_PROVIDER', async () => {
    let ctxValue = null;
    function Harness() {
      ctxValue = useContext(PaymentContext);
      return null;
    }

    const container = mockDoc.createElement('div');
    const root = createRoot(container);
    await act(async () => {
      root.render(
        <AuthContext.Provider value={{ user: { _id: 'u1' }, isAuthenticated: true }}>
          <PaymentProvider>
            <Harness />
          </PaymentProvider>
        </AuthContext.Provider>
      );
    });

    let capturedError = null;
    await act(async () => {
      await ctxValue.openCheckout(
        { _id: '507f1f77bcf86cd799439011', payment: { provider: 'stripe', status: 'pending' } },
        { onError: (err) => { capturedError = err; } }
      );
    });

    assert.ok(capturedError);
    assert.equal(capturedError.code, 'UNSUPPORTED_PAYMENT_PROVIDER');

    await act(async () => {
      root.unmount();
    });
  });
});
