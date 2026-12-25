import { describe, it, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import {
  setBuyNowIntent,
  getBuyNowIntent,
  rotateBuyNowIdempotencyKey,
  clearBuyNowIntent,
  isValidBuyNowIntent,
  BUY_NOW_STORAGE_KEY,
  BUY_NOW_EXPIRATION_MS,
} from './buyNow.storage.js';

describe('Buy Now Storage Utility (buyNow.storage.js)', () => {
  let mockStorage = {};

  beforeEach(() => {
    mockStorage = {};
    globalThis.window = {
      sessionStorage: {
        getItem: (key) => (key in mockStorage ? mockStorage[key] : null),
        setItem: (key, val) => {
          mockStorage[key] = String(val);
        },
        removeItem: (key) => {
          delete mockStorage[key];
        },
      },
    };
  });

  it('validates strict intent structure and rejects invalid productIds, quantities, or expired timestamps', () => {
    assert.equal(
      isValidBuyNowIntent({
        productId: '507f1f77bcf86cd799439011',
        quantity: 2,
        timestamp: Date.now(),
      }),
      true
    );
    assert.equal(isValidBuyNowIntent(null), false);
    assert.equal(isValidBuyNowIntent({ productId: 'invalid', quantity: 1, timestamp: Date.now() }), false);
    assert.equal(isValidBuyNowIntent({ productId: '507f1f77bcf86cd799439011', quantity: 0, timestamp: Date.now() }), false);
    assert.equal(isValidBuyNowIntent({ productId: '507f1f77bcf86cd799439011', quantity: 100, timestamp: Date.now() }), false);
    assert.equal(
      isValidBuyNowIntent({
        productId: '507f1f77bcf86cd799439011',
        quantity: 1,
        timestamp: Date.now() - (BUY_NOW_EXPIRATION_MS + 1000),
      }),
      false
    );
    assert.equal(
      isValidBuyNowIntent({
        productId: '507f1f77bcf86cd799439011',
        quantity: 1,
        timestamp: Date.now(),
        idempotencyKey: 'bad space key',
      }),
      false
    );
  });

  it('stores minimal intent with generated idempotencyKey and clamps quantity to [1, 99]', () => {
    const stored = setBuyNowIntent({
      productId: '507f1f77bcf86cd799439011',
      quantity: 150,
      variantId: 'var_olive_4p',
    });

    assert.ok(stored);
    assert.equal(stored.quantity, 99);
    assert.equal(stored.variantId, 'var_olive_4p');
    assert.match(stored.idempotencyKey, /^[A-Za-z0-9_:-]{8,128}$/);
    assert.equal(stored.price, undefined);
    assert.equal(stored.total, undefined);

    const retrieved = getBuyNowIntent();
    assert.equal(retrieved.idempotencyKey, stored.idempotencyKey);
  });

  it('rotates idempotencyKey without losing product/quantity/variant intent', () => {
    const first = setBuyNowIntent({
      productId: '507f1f77bcf86cd799439011',
      quantity: 2,
      variantId: 'var_blue_m',
    });
    const rotated = rotateBuyNowIdempotencyKey();

    assert.ok(rotated);
    assert.equal(rotated.productId, first.productId);
    assert.equal(rotated.quantity, first.quantity);
    assert.equal(rotated.variantId, first.variantId);
    assert.notEqual(rotated.idempotencyKey, first.idempotencyKey);
  });

  it('clears expired intent automatically and clears on clearBuyNowIntent()', () => {
    mockStorage[BUY_NOW_STORAGE_KEY] = JSON.stringify({
      productId: '507f1f77bcf86cd799439011',
      quantity: 1,
      timestamp: Date.now() - (BUY_NOW_EXPIRATION_MS + 5000),
    });

    assert.equal(getBuyNowIntent(), null);
    assert.equal(mockStorage[BUY_NOW_STORAGE_KEY], undefined);

    setBuyNowIntent({ productId: '507f1f77bcf86cd799439011', quantity: 1 });
    clearBuyNowIntent();
    assert.equal(getBuyNowIntent(), null);
  });
});
