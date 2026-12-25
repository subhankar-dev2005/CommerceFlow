import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import Order from "./order.model.js";
import { confirmCodPayment } from "./confirm-cod-payment.controller.js";
import { confirmCodPaymentSchema } from "./order.validator.js";
import * as adminAuditService from "../audit/admin-audit.service.js";

/**
 * Helper that simulates MongoDB document-level atomic findOneAndUpdate semantics
 * against an in-memory persisted order record.
 */
function installStatefulOrderMocks(stateRef) {
  vi.spyOn(Order, "findById").mockImplementation(async (id) => {
    const doc = stateRef.doc;
    if (!doc || doc._id.toString() !== id.toString()) return null;
    return structuredClone(doc);
  });

  vi.spyOn(Order, "findOneAndUpdate").mockImplementation(async (filter, update) => {
    if (typeof stateRef.beforeCas === "function") {
      await stateRef.beforeCas();
    }

    const doc = stateRef.doc;
    if (!doc || doc._id.toString() !== filter._id.toString()) {
      return null;
    }

    if (filter.status?.$ne && doc.status === filter.status.$ne) {
      return null;
    }
    if (
      Array.isArray(filter.checkoutState?.$nin) &&
      filter.checkoutState.$nin.includes(doc.checkoutState)
    ) {
      return null;
    }
    if (filter["payment.provider"] && doc.payment?.provider !== filter["payment.provider"]) {
      return null;
    }
    if (
      Array.isArray(filter["payment.status"]?.$nin) &&
      filter["payment.status"].$nin.includes(doc.payment?.status)
    ) {
      return null;
    }

    const setFields = update.$set || {};
    stateRef.transitionCount += 1;
    stateRef.doc = {
      ...doc,
      payment: {
        ...doc.payment,
        status: setFields["payment.status"] ?? doc.payment.status,
        capturedAmount: setFields["payment.capturedAmount"] ?? doc.payment.capturedAmount,
        capturedAmountPaise:
          setFields["payment.capturedAmountPaise"] ?? doc.payment.capturedAmountPaise,
        transactionId: setFields["payment.transactionId"] ?? doc.payment.transactionId
      }
    };

    return structuredClone(stateRef.doc);
  });
}

describe("confirmCodPayment Controller, Schema & Concurrency Unit Tests", () => {
  const mockOrderId = "507f1f77bcf86cd799439014";

  beforeEach(() => {
    vi.restoreAllMocks();
    vi.spyOn(adminAuditService, "recordAdminAuditEvent").mockResolvedValue({ id: "audit-1" });
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("includes 'cod' in Order payment.provider enum and exposes Batch 2 payment.method enum", () => {
    const providerPath = Order.schema.path("payment.provider");
    expect(providerPath?.enumValues).toEqual(["stripe", "razorpay", "cod"]);
    const methodPath = Order.schema.path("payment.method");
    expect(methodPath?.enumValues).toEqual([
      "card",
      "upi",
      "netbanking",
      "wallet",
      "cod",
      "online",
      "other"
    ]);
  });

  it("validates 24-hex ObjectId parameter in confirmCodPaymentSchema", () => {
    expect(
      confirmCodPaymentSchema.safeParse({
        params: { orderId: mockOrderId },
        body: {},
        query: {}
      }).success
    ).toBe(true);

    expect(
      confirmCodPaymentSchema.safeParse({
        params: { orderId: "invalid-id" },
        body: {},
        query: {}
      }).success
    ).toBe(false);
  });

  it("returns 404 ORDER_NOT_FOUND when order does not exist", async () => {
    vi.spyOn(Order, "findById").mockResolvedValue(null);
    const updateSpy = vi.spyOn(Order, "findOneAndUpdate");

    const req = {
      params: { orderId: mockOrderId },
      user: { _id: "admin-user-id", role: "admin" }
    };
    const res = { status: vi.fn().mockReturnThis(), json: vi.fn() };
    const next = vi.fn();

    await confirmCodPayment(req, res, next);

    expect(updateSpy).not.toHaveBeenCalled();
    expect(next).toHaveBeenCalledTimes(1);
    expect(next.mock.calls[0][0].statusCode).toBe(404);
    expect(next.mock.calls[0][0].code).toBe("ORDER_NOT_FOUND");
    expect(adminAuditService.recordAdminAuditEvent).not.toHaveBeenCalled();
  });

  it("rejects cancelled orders with 400 ORDER_CANCELLED and leaves payment unpaid", async () => {
    const state = {
      transitionCount: 0,
      doc: {
        _id: mockOrderId,
        status: "cancelled",
        total: 199,
        payment: { provider: "cod", status: "pending", transactionId: "" }
      }
    };
    installStatefulOrderMocks(state);

    const req = {
      params: { orderId: mockOrderId },
      user: { _id: "admin-user-id", role: "admin" }
    };
    const res = { status: vi.fn().mockReturnThis(), json: vi.fn() };
    const next = vi.fn();

    await confirmCodPayment(req, res, next);

    expect(state.transitionCount).toBe(0);
    expect(state.doc.payment.status).toBe("pending");
    expect(next).toHaveBeenCalledTimes(1);
    expect(next.mock.calls[0][0].statusCode).toBe(400);
    expect(next.mock.calls[0][0].code).toBe("ORDER_CANCELLED");
    expect(adminAuditService.recordAdminAuditEvent).not.toHaveBeenCalled();
  });

  it("rejects non-COD orders with 400 NOT_A_COD_ORDER", async () => {
    vi.spyOn(Order, "findById").mockResolvedValue({
      _id: mockOrderId,
      status: "delivered",
      payment: { provider: "razorpay", status: "pending" }
    });
    const updateSpy = vi.spyOn(Order, "findOneAndUpdate");

    const req = {
      params: { orderId: mockOrderId },
      user: { _id: "admin-user-id", role: "admin" }
    };
    const res = { status: vi.fn().mockReturnThis(), json: vi.fn() };
    const next = vi.fn();

    await confirmCodPayment(req, res, next);

    expect(updateSpy).not.toHaveBeenCalled();
    expect(next).toHaveBeenCalledTimes(1);
    expect(next.mock.calls[0][0].statusCode).toBe(400);
    expect(next.mock.calls[0][0].code).toBe("NOT_A_COD_ORDER");
    expect(adminAuditService.recordAdminAuditEvent).not.toHaveBeenCalled();
  });

  it("rejects refunded orders with 400 ORDER_ALREADY_REFUNDED", async () => {
    vi.spyOn(Order, "findById").mockResolvedValue({
      _id: mockOrderId,
      status: "delivered",
      total: 199,
      payment: { provider: "cod", status: "refunded" }
    });
    const updateSpy = vi.spyOn(Order, "findOneAndUpdate");

    const req = {
      params: { orderId: mockOrderId },
      user: { _id: "admin-user-id", role: "admin" }
    };
    const res = { status: vi.fn().mockReturnThis(), json: vi.fn() };
    const next = vi.fn();

    await confirmCodPayment(req, res, next);

    expect(updateSpy).not.toHaveBeenCalled();
    expect(next).toHaveBeenCalledTimes(1);
    expect(next.mock.calls[0][0].statusCode).toBe(400);
    expect(next.mock.calls[0][0].code).toBe("ORDER_ALREADY_REFUNDED");
    expect(adminAuditService.recordAdminAuditEvent).not.toHaveBeenCalled();
  });

  it("confirms COD payment atomically using server-authoritative order total and records audit trail", async () => {
    const state = {
      transitionCount: 0,
      doc: {
        _id: mockOrderId,
        status: "delivered",
        total: 199.5,
        payment: {
          provider: "cod",
          status: "pending",
          transactionId: ""
        }
      }
    };
    installStatefulOrderMocks(state);

    const req = {
      params: { orderId: mockOrderId },
      body: {
        capturedAmount: 1,
        transactionId: "SPOOFED-TXN-123"
      },
      user: { _id: "admin-user-id", role: "admin" },
      requestId: "req-admin-cod-confirm"
    };
    const res = { status: vi.fn().mockReturnThis(), json: vi.fn() };
    const next = vi.fn();

    await confirmCodPayment(req, res, next);

    expect(next).not.toHaveBeenCalled();
    expect(state.transitionCount).toBe(1);
    expect(res.status).toHaveBeenCalledWith(200);
    expect(state.doc.payment.status).toBe("paid");
    expect(state.doc.payment.capturedAmount).toBe(199.5);
    expect(state.doc.payment.capturedAmountPaise).toBe(19950);
    expect(state.doc.payment.transactionId).toBe(`COD-${mockOrderId}`);
    expect(Order.findOneAndUpdate).toHaveBeenCalledWith(
      {
        _id: mockOrderId,
        status: { $ne: "cancelled" },
        checkoutState: { $nin: ["in_progress", "compensation_pending"] },
        "payment.provider": "cod",
        "payment.status": { $nin: ["paid", "refunded"] }
      },
      {
        $set: {
          "payment.status": "paid",
          "payment.capturedAmount": 199.5,
          "payment.capturedAmountPaise": 19950,
          "payment.transactionId": `COD-${mockOrderId}`
        }
      },
      { returnDocument: "after" }
    );
    expect(adminAuditService.recordAdminAuditEvent).toHaveBeenCalledTimes(1);
  });

  it("is idempotent on repeated confirmation of an already-paid order without update or audit log", async () => {
    const state = {
      transitionCount: 0,
      doc: {
        _id: mockOrderId,
        status: "delivered",
        total: 199,
        payment: {
          provider: "cod",
          status: "paid",
          transactionId: `COD-${mockOrderId}`,
          capturedAmount: 199,
          capturedAmountPaise: 19900
        }
      }
    };
    installStatefulOrderMocks(state);

    const req = {
      params: { orderId: mockOrderId },
      user: { _id: "admin-user-id", role: "admin" }
    };
    const res = { status: vi.fn().mockReturnThis(), json: vi.fn() };
    const next = vi.fn();

    await confirmCodPayment(req, res, next);

    expect(next).not.toHaveBeenCalled();
    expect(Order.findOneAndUpdate).not.toHaveBeenCalled();
    expect(state.transitionCount).toBe(0);
    expect(res.status).toHaveBeenCalledWith(200);
    expect(res.json).toHaveBeenCalledWith(
      expect.objectContaining({
        success: true,
        message: "COD payment has already been marked as collected"
      })
    );
    expect(adminAuditService.recordAdminAuditEvent).not.toHaveBeenCalled();
  });

  it("serializes two simultaneous confirmation requests: exactly one state transition, one audit event, and idempotent loser", async () => {
    const state = {
      transitionCount: 0,
      doc: {
        _id: mockOrderId,
        status: "delivered",
        total: 250,
        payment: {
          provider: "cod",
          status: "pending",
          transactionId: ""
        }
      }
    };
    installStatefulOrderMocks(state);

    const res1 = { status: vi.fn().mockReturnThis(), json: vi.fn() };
    const res2 = { status: vi.fn().mockReturnThis(), json: vi.fn() };
    const next1 = vi.fn();
    const next2 = vi.fn();

    await Promise.all([
      confirmCodPayment(
        { params: { orderId: mockOrderId }, user: { _id: "admin-1", role: "admin" }, requestId: "r1" },
        res1,
        next1
      ),
      confirmCodPayment(
        { params: { orderId: mockOrderId }, user: { _id: "admin-2", role: "admin" }, requestId: "r2" },
        res2,
        next2
      )
    ]);

    expect(next1).not.toHaveBeenCalled();
    expect(next2).not.toHaveBeenCalled();
    expect(state.transitionCount).toBe(1);
    expect(adminAuditService.recordAdminAuditEvent).toHaveBeenCalledTimes(1);
    expect(state.doc.payment.status).toBe("paid");
    expect(state.doc.payment.capturedAmount).toBe(250);
    expect(state.doc.payment.capturedAmountPaise).toBe(25000);

    expect(res1.status).toHaveBeenCalledWith(200);
    expect(res2.status).toHaveBeenCalledWith(200);
    const messages = [res1.json.mock.calls[0][0].message, res2.json.mock.calls[0][0].message];
    expect(messages).toContain("COD payment collection confirmed successfully");
    expect(messages).toContain("COD payment has already been marked as collected");
  });

  it("prevents marking a concurrently cancelled order as paid and returns 400 ORDER_CANCELLED", async () => {
    let simulatedConcurrentCancellation = false;
    const state = {
      transitionCount: 0,
      doc: {
        _id: mockOrderId,
        status: "processing",
        total: 400,
        payment: {
          provider: "cod",
          status: "pending",
          transactionId: ""
        }
      },
      beforeCas: async () => {
        if (!simulatedConcurrentCancellation) {
          simulatedConcurrentCancellation = true;
          state.doc.status = "cancelled";
        }
      }
    };
    installStatefulOrderMocks(state);

    const req = {
      params: { orderId: mockOrderId },
      user: { _id: "admin-user-id", role: "admin" }
    };
    const res = { status: vi.fn().mockReturnThis(), json: vi.fn() };
    const next = vi.fn();

    await confirmCodPayment(req, res, next);

    expect(state.transitionCount).toBe(0);
    expect(state.doc.status).toBe("cancelled");
    expect(state.doc.payment.status).toBe("pending");
    expect(state.doc.payment.transactionId).toBe("");
    expect(adminAuditService.recordAdminAuditEvent).not.toHaveBeenCalled();
    expect(res.status).not.toHaveBeenCalled();
    expect(next).toHaveBeenCalledTimes(1);
    expect(next.mock.calls[0][0].statusCode).toBe(400);
    expect(next.mock.calls[0][0].code).toBe("ORDER_CANCELLED");
  });

  it("returns 404 ORDER_NOT_FOUND if order disappears between initial read and conditional update", async () => {
    const state = {
      transitionCount: 0,
      doc: {
        _id: mockOrderId,
        status: "delivered",
        total: 100,
        payment: { provider: "cod", status: "pending", transactionId: "" }
      },
      beforeCas: async () => {
        state.doc = null;
      }
    };
    installStatefulOrderMocks(state);

    const req = {
      params: { orderId: mockOrderId },
      user: { _id: "admin-user-id", role: "admin" }
    };
    const res = { status: vi.fn().mockReturnThis(), json: vi.fn() };
    const next = vi.fn();

    await confirmCodPayment(req, res, next);

    expect(state.transitionCount).toBe(0);
    expect(adminAuditService.recordAdminAuditEvent).not.toHaveBeenCalled();
    expect(next).toHaveBeenCalledTimes(1);
    expect(next.mock.calls[0][0].statusCode).toBe(404);
    expect(next.mock.calls[0][0].code).toBe("ORDER_NOT_FOUND");
  });

  it("still returns 200 if audit event persistence fails asynchronously", async () => {
    const state = {
      transitionCount: 0,
      doc: {
        _id: mockOrderId,
        status: "delivered",
        total: 100,
        payment: { provider: "cod", status: "pending", transactionId: "" }
      }
    };
    installStatefulOrderMocks(state);
    vi.spyOn(adminAuditService, "recordAdminAuditEvent").mockRejectedValue(
      new Error("Audit unavailable")
    );
    const errorLog = vi.fn();

    const req = {
      params: { orderId: mockOrderId },
      user: { _id: "admin-user-id", role: "admin" },
      log: { error: errorLog }
    };
    const res = { status: vi.fn().mockReturnThis(), json: vi.fn() };
    const next = vi.fn();

    await confirmCodPayment(req, res, next);

    expect(next).not.toHaveBeenCalled();
    expect(state.transitionCount).toBe(1);
    expect(res.status).toHaveBeenCalledWith(200);
    expect(errorLog).toHaveBeenCalledTimes(1);
  });

  it("rejects COD confirmation when checkoutState is in_progress or compensation_pending", async () => {
    for (const [checkoutState, expectedCode] of [
      ["in_progress", "ORDER_CHECKOUT_IN_PROGRESS"],
      ["compensation_pending", "ORDER_COMPENSATION_PENDING"]
    ]) {
      const state = {
        transitionCount: 0,
        doc: {
          _id: mockOrderId,
          status: "pending",
          checkoutState,
          total: 199,
          payment: { provider: "cod", status: "pending", transactionId: "" }
        }
      };
      installStatefulOrderMocks(state);

      const req = {
        params: { orderId: mockOrderId },
        user: { _id: "admin-user-id", role: "admin" }
      };
      const res = { status: vi.fn().mockReturnThis(), json: vi.fn() };
      const next = vi.fn();

      await confirmCodPayment(req, res, next);

      expect(state.transitionCount).toBe(0);
      expect(next).toHaveBeenCalledTimes(1);
      expect(next.mock.calls[0][0].statusCode).toBe(400);
      expect(next.mock.calls[0][0].code).toBe(expectedCode);
    }
  });
});
