import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import request from "supertest";
import mongoose from "mongoose";
import { createApp } from "../../app.js";
import User from "../users/user.model.js";
import Order from "./order.model.js";
import Product from "../products/product.model.js";
import * as adminAuditService from "../audit/admin-audit.service.js";
import generateToken from "../../utils/generate-token.js";
import { AUTH_COOKIE_NAME } from "../../config/cookie.js";

describe("Admin & Order Mutation Routes CSRF, Authorization & Preservation Tests", () => {
  let app;
  const adminId = "507f1f77bcf86cd799439001";
  const customerId = "507f1f77bcf86cd799439002";
  const superAdminId = "507f1f77bcf86cd799439003";
  const orderId = "507f1f77bcf86cd799439066";
  const trustedOrigin = "http://localhost:5173";
  const untrustedOrigin = "https://attacker.example.com";

  let adminToken;
  let customerToken;
  let superAdminToken;

  const newOrderMutationTargets = [
    { method: "patch", path: `/api/v1/admin/orders/${orderId}/status`, body: { status: "processing" } },
    { method: "put", path: `/api/v1/admin/orders/${orderId}/shipment`, body: { carrier: "Blue Dart", trackingNumber: "BD123" } },
    { method: "post", path: `/api/v1/admin/orders/${orderId}/confirm-cod-payment`, body: {} },
    { method: "post", path: `/api/v1/orders/${orderId}/confirm-cod-payment`, body: {} }
  ];

  const existingOrderAdminTargets = [
    { method: "patch", path: `/api/v1/orders/${orderId}/status`, body: { status: "processing" } },
    { method: "put", path: `/api/v1/orders/${orderId}/shipment`, body: { carrier: "Blue Dart", trackingNumber: "BD123" } }
  ];

  beforeEach(() => {
    vi.restoreAllMocks();
    app = createApp();
    adminToken = generateToken({ userId: adminId, email: "admin@example.com", role: "admin" });
    customerToken = generateToken({ userId: customerId, email: "customer@example.com", role: "customer" });
    superAdminToken = generateToken({ userId: superAdminId, email: "superadmin@example.com", role: "super_admin" });

    vi.spyOn(adminAuditService, "recordAdminAuditEvent").mockResolvedValue({ id: "audit-1" });
    vi.spyOn(User, "findById").mockImplementation(async (id) => {
      if (id === adminId) {
        return { _id: adminId, name: "Admin", email: "admin@example.com", role: "admin", isActive: true, tokenVersion: 0 };
      }
      if (id === superAdminId) {
        return { _id: superAdminId, name: "Super Admin", email: "superadmin@example.com", role: "super_admin", isActive: true, tokenVersion: 0 };
      }
      return { _id: customerId, name: "Customer", email: "customer@example.com", role: "customer", isActive: true, tokenVersion: 0 };
    });
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  describe("1. CSRF Enforcement on Cookie-Authenticated Mutations", () => {
    it("rejects cookie-authenticated mutations missing X-CommerceFlow-Client: web with 403 CSRF_HEADER_MISSING before touching Order", async () => {
      const findSpy = vi.spyOn(Order, "findById");
      const updateSpy = vi.spyOn(Order, "findOneAndUpdate");

      for (const target of [...newOrderMutationTargets, ...existingOrderAdminTargets]) {
        const res = await request(app)[target.method](target.path)
          .set("Cookie", `${AUTH_COOKIE_NAME}=${adminToken}`)
          .set("Origin", trustedOrigin)
          .send(target.body);

        expect(res.status).toBe(403);
        expect(res.body.success).toBe(false);
        expect(res.body.error.code).toBe("CSRF_HEADER_MISSING");
      }

      expect(findSpy).not.toHaveBeenCalled();
      expect(updateSpy).not.toHaveBeenCalled();
    });

    it("rejects cookie-authenticated mutations from untrusted Origin with 403 CSRF_ORIGIN_INVALID before touching Order", async () => {
      const findSpy = vi.spyOn(Order, "findById");
      const updateSpy = vi.spyOn(Order, "findOneAndUpdate");

      for (const target of [...newOrderMutationTargets, ...existingOrderAdminTargets]) {
        const res = await request(app)[target.method](target.path)
          .set("Cookie", `${AUTH_COOKIE_NAME}=${adminToken}`)
          .set("Origin", untrustedOrigin)
          .set("X-CommerceFlow-Client", "web")
          .send(target.body);

        expect(res.status).toBe(403);
        expect(res.body.success).toBe(false);
        expect(res.body.error.code).toBe("CSRF_ORIGIN_INVALID");
      }

      expect(findSpy).not.toHaveBeenCalled();
      expect(updateSpy).not.toHaveBeenCalled();
    });

    it("allows valid trusted Origin + X-CommerceFlow-Client: web through CSRF to validation/controller", async () => {
      vi.spyOn(Order, "findById").mockResolvedValue({
        _id: orderId,
        status: "delivered",
        total: 250,
        payment: { provider: "cod", status: "pending", transactionId: "" }
      });
      vi.spyOn(Order, "findOneAndUpdate").mockResolvedValueOnce({
        _id: orderId,
        status: "delivered",
        total: 250,
        payment: {
          provider: "cod",
          status: "paid",
          capturedAmount: 250,
          capturedAmountPaise: 25000,
          transactionId: `COD-${orderId}`
        }
      });

      const statusValidationRes = await request(app)
        .patch(`/api/v1/admin/orders/${orderId}/status`)
        .set("Cookie", `${AUTH_COOKIE_NAME}=${adminToken}`)
        .set("Origin", trustedOrigin)
        .set("X-CommerceFlow-Client", "web")
        .send({ status: "invalid-status" });
      expect(statusValidationRes.status).toBe(400);
      expect(statusValidationRes.body.error.code).toBe("VALIDATION_ERROR");

      const shipmentValidationRes = await request(app)
        .put(`/api/v1/admin/orders/${orderId}/shipment`)
        .set("Cookie", `${AUTH_COOKIE_NAME}=${adminToken}`)
        .set("Origin", trustedOrigin)
        .set("X-CommerceFlow-Client", "web")
        .send({ carrier: "A" });
      expect(shipmentValidationRes.status).toBe(400);
      expect(shipmentValidationRes.body.error.code).toBe("VALIDATION_ERROR");

      const adminCodRes = await request(app)
        .post(`/api/v1/admin/orders/${orderId}/confirm-cod-payment`)
        .set("Cookie", `${AUTH_COOKIE_NAME}=${adminToken}`)
        .set("Origin", trustedOrigin)
        .set("X-CommerceFlow-Client", "web")
        .send({});
      expect(adminCodRes.status).toBe(200);
      expect(adminCodRes.body.success).toBe(true);
      expect(adminCodRes.body.data.order.payment.status).toBe("paid");
      expect(adminCodRes.body.data.order.payment.capturedAmount).toBe(250);
      expect(adminCodRes.body.data.order.payment.transactionId).toBe(`COD-${orderId}`);

      // Reset to pending for the /orders/:orderId/confirm-cod-payment route
      vi.spyOn(Order, "findById").mockResolvedValue({
        _id: orderId,
        status: "delivered",
        total: 300,
        payment: { provider: "cod", status: "pending", transactionId: "" }
      });
      vi.spyOn(Order, "findOneAndUpdate").mockResolvedValueOnce({
        _id: orderId,
        status: "delivered",
        total: 300,
        payment: {
          provider: "cod",
          status: "paid",
          capturedAmount: 300,
          capturedAmountPaise: 30000,
          transactionId: `COD-${orderId}`
        }
      });

      const orderCodRes = await request(app)
        .post(`/api/v1/orders/${orderId}/confirm-cod-payment`)
        .set("Cookie", `${AUTH_COOKIE_NAME}=${adminToken}`)
        .set("Origin", trustedOrigin)
        .set("X-CommerceFlow-Client", "web")
        .send({});
      expect(orderCodRes.status).toBe(200);
      expect(orderCodRes.body.data.order.payment.capturedAmountPaise).toBe(30000);
    });
  });

  describe("2. Bearer-Only Compatibility", () => {
    it("permits Authorization: Bearer admin mutations without cookies or X-CommerceFlow-Client header", async () => {
      vi.spyOn(Order, "findById").mockResolvedValue({
        _id: orderId,
        status: "confirmed",
        total: 150,
        payment: { provider: "cod", status: "pending", transactionId: "" },
        shipment: null,
        save: vi.fn().mockResolvedValue(true)
      });
      vi.spyOn(Order, "findOneAndUpdate").mockResolvedValue({
        _id: orderId,
        status: "confirmed",
        total: 150,
        payment: {
          provider: "cod",
          status: "paid",
          capturedAmount: 150,
          capturedAmountPaise: 15000,
          transactionId: `COD-${orderId}`
        }
      });

      const statusRes = await request(app)
        .patch(`/api/v1/admin/orders/${orderId}/status`)
        .set("Authorization", `Bearer ${adminToken}`)
        .send({ status: "processing" });
      expect(statusRes.status).toBe(200);

      const shipmentRes = await request(app)
        .put(`/api/v1/admin/orders/${orderId}/shipment`)
        .set("Authorization", `Bearer ${adminToken}`)
        .send({ carrier: "Blue Dart", trackingNumber: "BD123" });
      expect(shipmentRes.status).toBe(200);

      const adminCodRes = await request(app)
        .post(`/api/v1/admin/orders/${orderId}/confirm-cod-payment`)
        .set("Authorization", `Bearer ${adminToken}`)
        .send({});
      expect(adminCodRes.status).toBe(200);

      const orderCodRes = await request(app)
        .post(`/api/v1/orders/${orderId}/confirm-cod-payment`)
        .set("Authorization", `Bearer ${adminToken}`)
        .send({});
      expect(orderCodRes.status).toBe(200);
    });
  });

  describe("3. Role Authorization Semantics (customer & super_admin)", () => {
    it("rejects customers on all four routes regardless of valid CSRF headers", async () => {
      const findSpy = vi.spyOn(Order, "findById");

      for (const target of newOrderMutationTargets.slice(0, 3)) {
        const res = await request(app)[target.method](target.path)
          .set("Cookie", `${AUTH_COOKIE_NAME}=${customerToken}`)
          .set("Origin", trustedOrigin)
          .set("X-CommerceFlow-Client", "web")
          .send(target.body);

        expect(res.status).toBe(403);
        expect(res.body.error.code).toBe("FORBIDDEN");
      }

      const orderCodCustomerRes = await request(app)
        .post(`/api/v1/orders/${orderId}/confirm-cod-payment`)
        .set("Cookie", `${AUTH_COOKIE_NAME}=${customerToken}`)
        .set("Origin", trustedOrigin)
        .set("X-CommerceFlow-Client", "web")
        .send({});
      expect(orderCodCustomerRes.status).toBe(403);
      expect(orderCodCustomerRes.body.error.code).toBe("ADMIN_ACCESS_REQUIRED");

      expect(findSpy).not.toHaveBeenCalled();
    });

    it("preserves authorize('admin') vs adminMiddleware and updateShipment super_admin distinction", async () => {
      vi.spyOn(Order, "findById").mockResolvedValue({
        _id: orderId,
        status: "confirmed",
        total: 150,
        payment: { provider: "cod", status: "pending", transactionId: "" },
        save: vi.fn().mockResolvedValue(true)
      });
      vi.spyOn(Order, "findOneAndUpdate").mockResolvedValue({
        _id: orderId,
        status: "confirmed",
        total: 150,
        payment: {
          provider: "cod",
          status: "paid",
          capturedAmount: 150,
          capturedAmountPaise: 15000,
          transactionId: `COD-${orderId}`
        }
      });

      // authorize("admin") permits super_admin on /admin/orders/:orderId/status and /confirm-cod-payment
      const adminStatusRes = await request(app)
        .patch(`/api/v1/admin/orders/${orderId}/status`)
        .set("Cookie", `${AUTH_COOKIE_NAME}=${superAdminToken}`)
        .set("Origin", trustedOrigin)
        .set("X-CommerceFlow-Client", "web")
        .send({ status: "processing" });
      expect(adminStatusRes.status).toBe(200);

      const adminCodRes = await request(app)
        .post(`/api/v1/admin/orders/${orderId}/confirm-cod-payment`)
        .set("Cookie", `${AUTH_COOKIE_NAME}=${superAdminToken}`)
        .set("Origin", trustedOrigin)
        .set("X-CommerceFlow-Client", "web")
        .send({});
      expect(adminCodRes.status).toBe(200);

      // updateShipment controller enforces req.user.role === "admin"
      const adminShipmentRes = await request(app)
        .put(`/api/v1/admin/orders/${orderId}/shipment`)
        .set("Cookie", `${AUTH_COOKIE_NAME}=${superAdminToken}`)
        .set("Origin", trustedOrigin)
        .set("X-CommerceFlow-Client", "web")
        .send({ carrier: "Blue Dart", trackingNumber: "BD123" });
      expect(adminShipmentRes.status).toBe(403);
      expect(adminShipmentRes.body.error.code).toBe("ADMIN_ACCESS_REQUIRED");

      // orderRoutes uses adminMiddleware (strict role === "admin")
      const orderCodSuperAdminRes = await request(app)
        .post(`/api/v1/orders/${orderId}/confirm-cod-payment`)
        .set("Cookie", `${AUTH_COOKIE_NAME}=${superAdminToken}`)
        .set("Origin", trustedOrigin)
        .set("X-CommerceFlow-Client", "web")
        .send({});
      expect(orderCodSuperAdminRes.status).toBe(403);
      expect(orderCodSuperAdminRes.body.error.code).toBe("ADMIN_ACCESS_REQUIRED");
    });
  });

  describe("4. Preserved Business, Inventory & Payment-State Safeguards over HTTP", () => {
    it("enforces ORDER_NOT_FOUND, ORDER_CANCELLED, NOT_A_COD_ORDER, and idempotency over HTTP", async () => {
      vi.spyOn(Order, "findById").mockResolvedValueOnce(null);
      const notFoundRes = await request(app)
        .post(`/api/v1/admin/orders/${orderId}/confirm-cod-payment`)
        .set("Cookie", `${AUTH_COOKIE_NAME}=${adminToken}`)
        .set("Origin", trustedOrigin)
        .set("X-CommerceFlow-Client", "web")
        .send({});
      expect(notFoundRes.status).toBe(404);
      expect(notFoundRes.body.error.code).toBe("ORDER_NOT_FOUND");

      vi.spyOn(Order, "findById").mockResolvedValueOnce({
        _id: orderId,
        status: "cancelled",
        payment: { provider: "cod", status: "pending" }
      });
      const cancelledRes = await request(app)
        .post(`/api/v1/orders/${orderId}/confirm-cod-payment`)
        .set("Cookie", `${AUTH_COOKIE_NAME}=${adminToken}`)
        .set("Origin", trustedOrigin)
        .set("X-CommerceFlow-Client", "web")
        .send({});
      expect(cancelledRes.status).toBe(400);
      expect(cancelledRes.body.error.code).toBe("ORDER_CANCELLED");

      vi.spyOn(Order, "findById").mockResolvedValueOnce({
        _id: orderId,
        status: "delivered",
        payment: { provider: "razorpay", status: "pending" }
      });
      const nonCodRes = await request(app)
        .post(`/api/v1/admin/orders/${orderId}/confirm-cod-payment`)
        .set("Cookie", `${AUTH_COOKIE_NAME}=${adminToken}`)
        .set("Origin", trustedOrigin)
        .set("X-CommerceFlow-Client", "web")
        .send({});
      expect(nonCodRes.status).toBe(400);
      expect(nonCodRes.body.error.code).toBe("NOT_A_COD_ORDER");

      const alreadyPaidOrder = {
        _id: orderId,
        status: "delivered",
        total: 199,
        payment: { provider: "cod", status: "paid", transactionId: `COD-${orderId}` },
        save: vi.fn()
      };
      vi.spyOn(Order, "findById").mockResolvedValueOnce(alreadyPaidOrder);
      const idempotentRes = await request(app)
        .post(`/api/v1/orders/${orderId}/confirm-cod-payment`)
        .set("Cookie", `${AUTH_COOKIE_NAME}=${adminToken}`)
        .set("Origin", trustedOrigin)
        .set("X-CommerceFlow-Client", "web")
        .send({});
      expect(idempotentRes.status).toBe(200);
      expect(alreadyPaidOrder.save).not.toHaveBeenCalled();
      expect(adminAuditService.recordAdminAuditEvent).not.toHaveBeenCalled();
    });

    it("preserves transactional inventory restoration on PATCH /api/v1/admin/orders/:orderId/status cancellation", async () => {
      const mockSession = {
        id: "mock-session-http-cancel",
        withTransaction: vi.fn(async (fn) => fn()),
        endSession: vi.fn().mockResolvedValue(undefined)
      };
      vi.spyOn(mongoose, "startSession").mockResolvedValue(mockSession);
      vi.spyOn(mongoose.connection, "readyState", "get").mockReturnValue(1);
      vi.spyOn(Order, "findOneAndUpdate").mockResolvedValue({
        _id: orderId,
        status: "cancelled",
        items: [{ product: "507f1f77bcf86cd799439013", quantity: 2 }]
      });
      const stockSpy = vi.spyOn(Product, "findByIdAndUpdate").mockResolvedValue(true);

      const res = await request(app)
        .patch(`/api/v1/admin/orders/${orderId}/status`)
        .set("Cookie", `${AUTH_COOKIE_NAME}=${adminToken}`)
        .set("Origin", trustedOrigin)
        .set("X-CommerceFlow-Client", "web")
        .send({ status: "cancelled", reason: "customer_request" });

      expect(res.status).toBe(200);
      expect(res.body.data.order.status).toBe("cancelled");
      expect(stockSpy).toHaveBeenCalledWith(
        "507f1f77bcf86cd799439013",
        {
          $inc: { stock: 2 },
          $set: { changeToken: expect.stringMatching(/^[0-9a-fA-F]{24}$/) }
        },
        { session: mockSession }
      );
      expect(adminAuditService.recordAdminAuditEvent).toHaveBeenCalledTimes(1);
    });

    it("rejects shipment updates for cancelled orders on PUT /api/v1/admin/orders/:orderId/shipment", async () => {
      vi.spyOn(Order, "findById").mockResolvedValue({
        _id: orderId,
        status: "cancelled",
        save: vi.fn()
      });

      const res = await request(app)
        .put(`/api/v1/admin/orders/${orderId}/shipment`)
        .set("Cookie", `${AUTH_COOKIE_NAME}=${adminToken}`)
        .set("Origin", trustedOrigin)
        .set("X-CommerceFlow-Client", "web")
        .send({ carrier: "Blue Dart", trackingNumber: "BD123" });

      expect(res.status).toBe(400);
      expect(res.body.error.code).toBe("ORDER_CANCELLED");
    });
  });
});
