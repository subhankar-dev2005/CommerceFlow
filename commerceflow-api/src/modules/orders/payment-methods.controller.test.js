import { describe, it, expect, vi, beforeEach } from "vitest";

import Address from "../users/address.model.js";
import Cart from "../cart/cart.model.js";
import Product from "../products/product.model.js";
import Order from "./order.model.js";
import StoreSettings, { STORE_SETTINGS_SINGLETON_KEY } from "../settings/store-settings.model.js";
import { createOrder } from "./order.controller.js";
import createPaymentOrder from "../payments/create-payment-order.controller.js";
import verifyPayment from "../payments/verify-payment.controller.js";
import { confirmCodPayment } from "./confirm-cod-payment.controller.js";
import { getPublicPaymentMethods } from "../settings/public-settings.controller.js";
import * as adminAuditService from "../audit/admin-audit.service.js";

describe("Payment Methods & Settings Lifecycle Tests", () => {
  const mockAddressId = "507f1f77bcf86cd799439011";
  const mockUserId = "507f1f77bcf86cd799439012";
  const mockProductId = "507f1f77bcf86cd799439013";
  const mockOrderId = "507f1f77bcf86cd799439014";

  beforeEach(() => {
    vi.restoreAllMocks();
    vi.spyOn(Order, "updateOne").mockResolvedValue({ acknowledged: true, modifiedCount: 1 });
    vi.spyOn(Order, "findByIdAndUpdate").mockResolvedValue(true);
    vi.spyOn(adminAuditService, "recordAdminAuditEvent").mockResolvedValue({ id: "audit-1" });
  });

  describe("1. Cash on Delivery (COD) Order Creation & Settings Enforcement", () => {
    it("creates a valid COD order with status pending and payment provider 'cod'", async () => {
      vi.spyOn(Address, "findOne").mockResolvedValue({
        _id: mockAddressId,
        user: mockUserId,
        fullName: "Test Customer",
        phone: "9876543210",
        addressLine1: "123 Trail Way",
        city: "Boulder",
        state: "CO",
        postalCode: "80302",
        country: "India"
      });

      const mockCartSave = vi.fn().mockResolvedValue(true);
      vi.spyOn(Cart, "findOne").mockReturnValue({
        populate: vi.fn().mockResolvedValue({
          _id: "507f1f77bcf86cd799439099",
          user: mockUserId,
          items: [
            {
              product: {
                _id: mockProductId,
                name: "Camping Tent",
                price: 100,
                stock: 10,
                isActive: true
              },
              quantity: 2
            }
          ],
          save: mockCartSave
        })
      });

      vi.spyOn(Product, "findOne").mockResolvedValue({
        _id: mockProductId,
        name: "Camping Tent",
        price: 100,
        stock: 10,
        isActive: true
      });

      vi.spyOn(Product, "findOneAndUpdate").mockResolvedValue({
        _id: mockProductId,
        stock: 8
      });

      vi.spyOn(StoreSettings, "findOne").mockReturnValue({
        lean: vi.fn().mockResolvedValue({
          singletonKey: STORE_SETTINGS_SINGLETON_KEY,
          codEnabled: true,
          upiEnabled: true
        })
      });

      let capturedOrderPayload = null;
      vi.spyOn(Order, "create").mockImplementation(async (payload) => {
        capturedOrderPayload = payload;
        return {
          ...payload,
          _id: mockOrderId,
          save: vi.fn().mockResolvedValue(true)
        };
      });

      const req = {
        body: {
          addressId: mockAddressId,
          paymentMethod: "cod"
        },
        user: { _id: mockUserId },
        requestId: "test-req-cod-1"
      };

      const res = {
        status: vi.fn().mockReturnThis(),
        json: vi.fn()
      };
      const next = vi.fn();

      await createOrder(req, res, next);

      expect(next).not.toHaveBeenCalled();
      expect(res.status).toHaveBeenCalledWith(201);
      expect(capturedOrderPayload).not.toBeNull();
      expect(capturedOrderPayload.payment.provider).toBe("cod");
      expect(capturedOrderPayload.payment.method).toBe("cod");
      expect(capturedOrderPayload.payment.status).toBe("pending");
      expect(capturedOrderPayload.status).toBe("pending");
      expect(mockCartSave).toHaveBeenCalledTimes(1);
    });

    it("rejects COD order creation when COD is disabled in StoreSettings", async () => {
      vi.spyOn(Address, "findOne").mockResolvedValue({
        _id: mockAddressId,
        user: mockUserId
      });

      vi.spyOn(StoreSettings, "findOne").mockReturnValue({
        lean: vi.fn().mockResolvedValue({
          singletonKey: STORE_SETTINGS_SINGLETON_KEY,
          codEnabled: false
        })
      });

      const req = {
        body: {
          addressId: mockAddressId,
          paymentMethod: "cod"
        },
        user: { _id: mockUserId }
      };

      const res = { status: vi.fn().mockReturnThis(), json: vi.fn() };
      const next = vi.fn();

      await createOrder(req, res, next);

      expect(next).toHaveBeenCalledTimes(1);
      const error = next.mock.calls[0][0];
      expect(error.statusCode).toBe(400);
      expect(error.code).toBe("COD_DISABLED");
    });
  });

  describe("2. Buy Now Cart Isolation with COD & UPI", () => {
    it("preserves unrelated cart items completely when placing a direct purchase order via COD", async () => {
      vi.spyOn(Address, "findOne").mockResolvedValue({
        _id: mockAddressId,
        user: mockUserId,
        fullName: "Test Customer",
        phone: "9876543210",
        addressLine1: "123 Trail Way",
        city: "Boulder",
        state: "CO",
        postalCode: "80302",
        country: "India"
      });

      const mockCartSave = vi.fn();
      const cartFindSpy = vi.spyOn(Cart, "findOne").mockReturnValue({
        populate: vi.fn().mockResolvedValue({
          _id: "507f1f77bcf86cd799439099",
          user: mockUserId,
          items: [{ product: "unrelated-product-id", quantity: 5 }],
          save: mockCartSave
        })
      });

      vi.spyOn(Product, "findOne").mockResolvedValue({
        _id: mockProductId,
        name: "Sleeping Bag",
        price: 80,
        stock: 5,
        isActive: true
      });

      vi.spyOn(Product, "findOneAndUpdate").mockResolvedValue({
        _id: mockProductId,
        stock: 3
      });

      vi.spyOn(StoreSettings, "findOne").mockReturnValue({
        lean: vi.fn().mockResolvedValue({ codEnabled: true })
      });

      let createdOrder = null;
      vi.spyOn(Order, "create").mockImplementation(async (payload) => {
        createdOrder = { ...payload, _id: mockOrderId };
        return createdOrder;
      });

      const req = {
        body: {
          addressId: mockAddressId,
          paymentMethod: "cod",
          directPurchase: {
            productId: mockProductId,
            quantity: 2
          }
        },
        user: { _id: mockUserId },
        requestId: "test-req-direct-cod"
      };

      const res = { status: vi.fn().mockReturnThis(), json: vi.fn() };
      const next = vi.fn();

      await createOrder(req, res, next);

      expect(next).not.toHaveBeenCalled();
      expect(res.status).toHaveBeenCalledWith(201);
      expect(cartFindSpy).not.toHaveBeenCalled();
      expect(mockCartSave).not.toHaveBeenCalled();
      expect(createdOrder.payment.provider).toBe("cod");
      expect(createdOrder.items).toHaveLength(1);
      expect(createdOrder.items[0].product).toBe(mockProductId);
      expect(createdOrder.items[0].quantity).toBe(2);
    });
  });

  describe("3. UPI Order Creation & Rejection when Disabled", () => {
    it("creates an order with method upi and provider razorpay when upi is enabled", async () => {
      vi.spyOn(Address, "findOne").mockResolvedValue({
        _id: mockAddressId,
        user: mockUserId,
        fullName: "Test Customer",
        phone: "9876543210",
        addressLine1: "123 Trail Way",
        city: "Boulder",
        state: "CO",
        postalCode: "80302",
        country: "India"
      });

      vi.spyOn(Product, "findOne").mockResolvedValue({
        _id: mockProductId,
        name: "Trail Stove",
        price: 50,
        stock: 10,
        isActive: true
      });

      vi.spyOn(Product, "findOneAndUpdate").mockResolvedValue({
        _id: mockProductId,
        stock: 9
      });

      vi.spyOn(StoreSettings, "findOne").mockReturnValue({
        lean: vi.fn().mockResolvedValue({ upiEnabled: true })
      });

      let capturedPayload = null;
      vi.spyOn(Order, "create").mockImplementation(async (p) => {
        capturedPayload = p;
        return { ...p, _id: mockOrderId };
      });

      const req = {
        body: {
          addressId: mockAddressId,
          paymentMethod: "upi",
          directPurchase: { productId: mockProductId, quantity: 1 }
        },
        user: { _id: mockUserId }
      };

      const res = { status: vi.fn().mockReturnThis(), json: vi.fn() };
      const next = vi.fn();

      await createOrder(req, res, next);

      expect(res.status).toHaveBeenCalledWith(201);
      expect(capturedPayload.payment.provider).toBe("razorpay");
      expect(capturedPayload.payment.method).toBe("upi");
      expect(capturedPayload.payment.status).toBe("pending");
    });

    it("rejects UPI order creation when upiEnabled is false", async () => {
      vi.spyOn(Address, "findOne").mockResolvedValue({
        _id: mockAddressId,
        user: mockUserId
      });

      vi.spyOn(StoreSettings, "findOne").mockReturnValue({
        lean: vi.fn().mockResolvedValue({ upiEnabled: false })
      });

      const req = {
        body: {
          addressId: mockAddressId,
          paymentMethod: "upi"
        },
        user: { _id: mockUserId }
      };

      const res = { status: vi.fn().mockReturnThis(), json: vi.fn() };
      const next = vi.fn();

      await createOrder(req, res, next);

      expect(next).toHaveBeenCalledTimes(1);
      const err = next.mock.calls[0][0];
      expect(err.statusCode).toBe(400);
      expect(err.code).toBe("UPI_DISABLED");
    });
  });

  describe("4. Online Payment Prohibition on COD Orders", () => {
    it("createPaymentOrder throws COD_ORDER_ONLINE_PAYMENT_PROHIBITED when order provider is cod", async () => {
      vi.spyOn(Order, "findOne").mockResolvedValue({
        _id: mockOrderId,
        user: mockUserId,
        status: "pending",
        checkoutState: "none",
        payment: { provider: "cod", status: "pending" },
        total: 200
      });

      const req = {
        params: { orderId: mockOrderId },
        user: { _id: mockUserId }
      };
      const res = { status: vi.fn().mockReturnThis(), json: vi.fn() };
      const next = vi.fn();

      await createPaymentOrder(req, res, next);

      expect(next).toHaveBeenCalledTimes(1);
      const err = next.mock.calls[0][0];
      expect(err.statusCode).toBe(400);
      expect(err.code).toBe("COD_ORDER_ONLINE_PAYMENT_PROHIBITED");
    });

    it("verifyPayment throws COD_ORDER_ONLINE_PAYMENT_PROHIBITED when order provider is cod", async () => {
      vi.spyOn(Order, "findOne").mockResolvedValue({
        _id: mockOrderId,
        user: mockUserId,
        status: "pending",
        checkoutState: "none",
        payment: { provider: "cod", status: "pending" },
        total: 200
      });

      const req = {
        params: { orderId: mockOrderId },
        body: {
          razorpayPaymentId: "pay_123",
          razorpayOrderId: "order_123",
          razorpaySignature: "sig_123"
        },
        user: { _id: mockUserId }
      };
      const res = { status: vi.fn().mockReturnThis(), json: vi.fn() };
      const next = vi.fn();

      await verifyPayment(req, res, next);

      expect(next).toHaveBeenCalledTimes(1);
      const err = next.mock.calls[0][0];
      expect(err.statusCode).toBe(400);
      expect(err.code).toBe("COD_ORDER_ONLINE_PAYMENT_PROHIBITED");
    });
  });

  describe("5. Admin COD Payment Collection Confirmation Workflow (Atomic CAS)", () => {
    it("confirms COD payment collection atomically, updates status to paid, and records audit trail", async () => {
      const mockOrder = {
        _id: mockOrderId,
        status: "delivered",
        checkoutState: "none",
        total: 199,
        payment: {
          provider: "cod",
          status: "pending",
          transactionId: ""
        }
      };

      vi.spyOn(Order, "findById").mockResolvedValue(mockOrder);
      vi.spyOn(Order, "findOneAndUpdate").mockImplementation(async (_filter, update) => ({
        ...mockOrder,
        payment: {
          ...mockOrder.payment,
          status: update.$set["payment.status"],
          capturedAmount: update.$set["payment.capturedAmount"],
          capturedAmountPaise: update.$set["payment.capturedAmountPaise"],
          transactionId: update.$set["payment.transactionId"]
        }
      }));

      const req = {
        params: { orderId: mockOrderId },
        user: { _id: "admin-user-id", role: "admin" },
        requestId: "req-admin-cod-confirm"
      };
      const res = { status: vi.fn().mockReturnThis(), json: vi.fn() };
      const next = vi.fn();

      await confirmCodPayment(req, res, next);

      expect(next).not.toHaveBeenCalled();
      expect(res.status).toHaveBeenCalledWith(200);
      expect(res.json).toHaveBeenCalledWith(
        expect.objectContaining({
          success: true,
          data: expect.objectContaining({
            order: expect.objectContaining({
              payment: expect.objectContaining({
                status: "paid",
                capturedAmount: 199,
                transactionId: `COD-${mockOrderId}`
              })
            })
          })
        })
      );
      expect(adminAuditService.recordAdminAuditEvent).toHaveBeenCalledTimes(1);
    });

    it("is idempotent: does not duplicate transaction ID or audit log if order is already paid", async () => {
      const mockOrder = {
        _id: mockOrderId,
        status: "delivered",
        checkoutState: "none",
        total: 199,
        payment: {
          provider: "cod",
          status: "paid",
          transactionId: `COD-${mockOrderId}`,
          capturedAmount: 199
        }
      };

      vi.spyOn(Order, "findById").mockResolvedValue(mockOrder);
      const casSpy = vi.spyOn(Order, "findOneAndUpdate");

      const req = {
        params: { orderId: mockOrderId },
        user: { _id: "admin-user-id", role: "admin" }
      };
      const res = { status: vi.fn().mockReturnThis(), json: vi.fn() };
      const next = vi.fn();

      await confirmCodPayment(req, res, next);

      expect(res.status).toHaveBeenCalledWith(200);
      expect(casSpy).not.toHaveBeenCalled();
      expect(adminAuditService.recordAdminAuditEvent).not.toHaveBeenCalled();
    });

    it("rejects confirmation for cancelled orders or non-COD orders", async () => {
      vi.spyOn(Order, "findById").mockResolvedValue({
        _id: mockOrderId,
        status: "cancelled",
        checkoutState: "none",
        payment: { provider: "cod", status: "pending" }
      });

      const req = {
        params: { orderId: mockOrderId },
        user: { _id: "admin-user-id", role: "admin" }
      };
      const res = { status: vi.fn().mockReturnThis(), json: vi.fn() };
      const next = vi.fn();

      await confirmCodPayment(req, res, next);

      expect(next).toHaveBeenCalledTimes(1);
      expect(next.mock.calls[0][0].code).toBe("ORDER_CANCELLED");
    });
  });

  describe("6. Public Payment Methods Availability Endpoint", () => {
    it("returns active availability flags matching StoreSettings without leaking credentials", async () => {
      vi.spyOn(StoreSettings, "findOne").mockReturnValue({
        lean: vi.fn().mockResolvedValue({
          singletonKey: STORE_SETTINGS_SINGLETON_KEY,
          codEnabled: true,
          upiEnabled: false
        })
      });

      const req = { requestId: "pub-pay-methods-req" };
      let jsonResponse = null;
      const res = {
        status: vi.fn().mockReturnThis(),
        json: vi.fn((data) => {
          jsonResponse = data;
        })
      };
      const next = vi.fn();

      await getPublicPaymentMethods(req, res, next);

      expect(res.status).toHaveBeenCalledWith(200);
      expect(jsonResponse.success).toBe(true);
      expect(jsonResponse.data.cod.enabled).toBe(true);
      expect(jsonResponse.data.upi.enabled).toBe(false);
      expect(jsonResponse.data.card.enabled).toBe(true);
      expect(jsonResponse.data.keySecret).toBeUndefined();
      expect(jsonResponse.data.webhookSecret).toBeUndefined();
    });
  });
});
