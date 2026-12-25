/**
 * CommerceFlow Direct Purchase (Buy Now) Storage Utility
 *
 * Manages temporary, short-lived direct-purchase intent in sessionStorage.
 *
 * Isolation & security guarantees:
 * 1. Stores only minimal references: { productId, quantity, variantId, idempotencyKey, timestamp }.
 * 2. Never stores product prices, discounts, totals, or payment tokens.
 * 3. Enforces a 1-hour expiration threshold to invalidate stale intent.
 * 4. Completely isolated from persistent or guest Cart storage.
 */

export const BUY_NOW_STORAGE_KEY = 'commerceflow_buy_now_intent';
export const BUY_NOW_EXPIRATION_MS = 60 * 60 * 1000; // 1 hour

function generateIdempotencyKey() {
  if (typeof globalThis !== 'undefined' && globalThis.crypto?.randomUUID) {
    return `buynow-${globalThis.crypto.randomUUID()}`;
  }
  return `buynow-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 12)}`;
}

/**
 * Validates a direct purchase intent object structure.
 * @param {unknown} intent
 * @returns {boolean}
 */
export function isValidBuyNowIntent(intent) {
  if (!intent || typeof intent !== 'object') return false;

  const { productId, quantity, timestamp, idempotencyKey } = intent;

  if (typeof productId !== 'string' || !/^[0-9a-fA-F]{24}$/.test(productId.trim())) {
    return false;
  }

  const numQty = Number(quantity);
  if (!Number.isInteger(numQty) || numQty < 1 || numQty > 99) {
    return false;
  }

  const numTime = Number(timestamp);
  if (!Number.isFinite(numTime) || numTime <= 0) {
    return false;
  }

  const age = Date.now() - numTime;
  if (age < 0 || age > BUY_NOW_EXPIRATION_MS) {
    return false;
  }

  if (
    idempotencyKey !== undefined &&
    idempotencyKey !== null &&
    (typeof idempotencyKey !== 'string' || !/^[A-Za-z0-9_:-]{8,128}$/.test(idempotencyKey))
  ) {
    return false;
  }

  return true;
}

/**
 * Stores a direct purchase intent in sessionStorage with a fresh idempotencyKey.
 * @param {Object} params
 * @param {string} params.productId
 * @param {number} [params.quantity=1]
 * @param {string|null} [params.variantId=null]
 * @returns {Object|null}
 */
export function setBuyNowIntent({ productId, quantity = 1, variantId = null }) {
  if (typeof window === 'undefined') return null;

  const cleanProductId = typeof productId === 'string' ? productId.trim() : '';
  const numQty = Math.min(Math.max(1, Math.floor(Number(quantity) || 1)), 99);
  const cleanVariantId = typeof variantId === 'string' && variantId.trim() ? variantId.trim() : null;

  const intent = {
    productId: cleanProductId,
    quantity: numQty,
    variantId: cleanVariantId,
    idempotencyKey: generateIdempotencyKey(),
    timestamp: Date.now(),
  };

  if (!isValidBuyNowIntent(intent)) {
    return null;
  }

  try {
    window.sessionStorage.setItem(BUY_NOW_STORAGE_KEY, JSON.stringify(intent));
    return intent;
  } catch {
    return null;
  }
}

/**
 * Rotates only the idempotencyKey of an existing valid Buy Now intent after a definitive
 * server rejection (such as disabled payment method or stock/address adjustment).
 * @returns {Object|null}
 */
export function rotateBuyNowIdempotencyKey() {
  const current = getBuyNowIntent();
  if (!current || typeof window === 'undefined') return null;

  const updated = {
    ...current,
    idempotencyKey: generateIdempotencyKey(),
    timestamp: Date.now(),
  };

  try {
    window.sessionStorage.setItem(BUY_NOW_STORAGE_KEY, JSON.stringify(updated));
    return updated;
  } catch {
    return null;
  }
}

/**
 * Retrieves the active direct purchase intent from sessionStorage.
 * Returns null if missing, malformed, or expired.
 * @returns {Object|null}
 */
export function getBuyNowIntent() {
  if (typeof window === 'undefined') return null;

  try {
    const raw = window.sessionStorage.getItem(BUY_NOW_STORAGE_KEY);
    if (!raw) return null;

    const parsed = JSON.parse(raw);
    if (!isValidBuyNowIntent(parsed)) {
      clearBuyNowIntent();
      return null;
    }

    if (!parsed.idempotencyKey) {
      parsed.idempotencyKey = generateIdempotencyKey();
      window.sessionStorage.setItem(BUY_NOW_STORAGE_KEY, JSON.stringify(parsed));
    }

    return parsed;
  } catch {
    clearBuyNowIntent();
    return null;
  }
}

/**
 * Removes the direct purchase intent from sessionStorage.
 */
export function clearBuyNowIntent() {
  if (typeof window === 'undefined') return;

  try {
    window.sessionStorage.removeItem(BUY_NOW_STORAGE_KEY);
  } catch {
    // Ignore storage removal errors
  }
}
