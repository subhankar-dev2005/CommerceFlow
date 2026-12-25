import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import mongoose from "mongoose";
import Order from "./order.model.js";
import Product from "../products/product.model.js";
import cancelOrder from "./cancel-order.controller.js";
import updateOrderStatus from "./update-order-status.controller.js";
import { confirmCodPayment } from "./confirm-cod-payment.controller.js";
import * as adminAuditService from "../audit/admin-audit.service.js";

function getByDotPath(obj, path) {
  return path.split(".").reduce((acc, part) => (acc == null ? undefined : acc[part]), obj);
}

function setByDotPath(obj, path, value) {
  const parts = path.split(".");
  let cursor = obj;
  for (let i = 0; i < parts.length - 1; i++) {
    const key = parts[i];
    if (!cursor[key] || typeof cursor[key] !== "object") {
      cursor[key] = {};
    }
    cursor = cursor[key];
  }
  cursor[parts[parts.length - 1]] = value;
}

function matchesScalarOrOp(actual, condition) {
  if (condition && typeof condition === "object" && !Array.isArray(condition)) {
    if ("$in" in condition) {
      return condition.$in.includes(actual);
    }
    if ("$nin" in condition) {
      return !condition.$nin.includes(actual);
    }
    if ("$ne" in condition) {
      return actual !== condition.$ne;
    }
  }
  return String(actual) === String(condition);
}

function matchesFilter(doc, filter) {
  if (!doc) return false;
  for (const [key, condition] of Object.entries(filter)) {
    if (key === "$nor") {
      const anyMatched = condition.some((subFilter) => matchesFilter(doc, subFilter));
      if (anyMatched) return false;
      continue;
    }
    const actual = getByDotPath(doc, key);
    if (!matchesScalarOrOp(actual, condition)) {
      return false;
    }
  }
  return true;
}

function installStatefulPersistence(stateRef) {
  vi.spyOn(Order, "findById").mockImplementation(async (id) => {
    if (!stateRef.doc || stateRef.doc._id.toString() !== id.toString()) {
      return null;
    }
    return structuredClone(stateRef.doc);
  });

  vi.spyOn(Order, "findOneAndUpdate").mockImplementation(async (filter, update) => {
    if (typeof stateRef.onBeforeUpdate === "function") {
      await stateRef.onBeforeUpdate(filter, update);
    }

    if (!matchesFilter(stateRef.doc, filter)) {
      return null;
    }

    const updated = structuredClone(stateRef.doc);
    for (const [path, val] of Object.entries(update.$set || {})) {
      setByDotPath(updated, path, val);
    }
    stateRef.doc = updated;
    return structuredClone(stateRef.doc);
  });
}

describe("COD Payment Confirmation & Order Cancellation Consistency (Option A)", () => {
  const orderId = "507f1f77bcf86cd799439011";
  const customerId = "507f1f77bcf86cd799439012";
  const otherCustomerId = "507f1f77bcf86cd799439099";
  const adminId = "507f1f77bcf86cd799439001";
  const productId = "507f1f77bcf86cd799439013";

  let mockSession;

  beforeEach(() => {
    vi.restoreAllMocks();
    mockSession = {
      id: "mock-session-cod-cancel",
      withTransaction: vi.fn(async (fn) => fn()),
      endSession: vi.fn().mockResolvedValue(undefined)
    };
    vi.spyOn(mongoose, "startSession").mockResolvedValue(mockSession);
    vi.spyOn(mongoose.connection, "readyState", "get").mockReturnValue(1);
    vi.spyOn(adminAuditService, "recordAdminAuditEvent").mockResolvedValue({ id: "audit-1" });
    vi.spyOn(Product, "findByIdAndUpdate").mockResolvedValue(true);
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  function createOrderState({
    status = "processing",
    provider = "cod",
    paymentStatus = "pending",
    user = customerId
  } = {}) {
    return {
      doc: {
        _id: orderId,
        user,
        status,
        total: 350,
        checkoutState: "none",
        items: [{ product: productId, quantity: 2 }],
        payment: {
          provider,
          status: paymentStatus,
          transactionId: paymentStatus === "paid" ? `COD-${orderId}` : ""
        }
      }
    };
  }

  it("1. allows admin cancellation of an unpaid COD order and restores inventory", async () => {
    const state = createOrderState({ status: "processing", provider: "cod", paymentStatus: "pending" });
    installStatefulPersistence(state);

    const res = { status: vi.fn().mockReturnThis(), json: vi.fn() };
    const next = vi.fn();

    await updateOrderStatus(
      {
        params: { orderId },
        body: { status: "cancelled", reason: "customer_request" },
        user: { _id: adminId, role: "admin" },
        requestId: "req-admin-unpaid-cod"
      },
      res,
      next
    );

    expect(next).not.toHaveBeenCalled();
    expect(res.status).toHaveBeenCalledWith(200);
    expect(state.doc.status).toBe("cancelled");
    expect(state.doc.payment.status).toBe("pending");
    expect(Product.findByIdAndUpdate).toHaveBeenCalledWith(
      productId,
      {
        $inc: { stock: 2 },
        $set: { changeToken: expect.stringMatching(/^[0-9a-fA-F]{24}$/) }
      },
      { session: mockSession }
    );
  });

  it("2. allows customer cancellation of an unpaid COD order and restores inventory", async () => {
    const state = createOrderState({ status: "confirmed", provider: "cod", paymentStatus: "pending" });
    installStatefulPersistence(state);

    const res = { status: vi.fn().mockReturnThis(), json: vi.fn() };
    const next = vi.fn();

    await cancelOrder(
      {
        params: { orderId },
        body: { reason: "changed_mind" },
        user: { _id: customerId },
        requestId: "req-cust-unpaid-cod"
      },
      res,
      next
    );

    expect(next).not.toHaveBeenCalled();
    expect(res.status).toHaveBeenCalledWith(200);
    expect(state.doc.status).toBe("cancelled");
    expect(state.doc.payment.status).toBe("pending");
    expect(Product.findByIdAndUpdate).toHaveBeenCalledWith(
      productId,
      {
        $inc: { stock: 2 },
        $set: { changeToken: expect.stringMatching(/^[0-9a-fA-F]{24}$/) }
      },
      { session: mockSession }
    );
  });

  it("3. rejects admin cancellation of a COD-paid order with 409 COD_PAID_ORDER_CANNOT_BE_CANCELLED without touching inventory", async () => {
    const state = createOrderState({ status: "processing", provider: "cod", paymentStatus: "paid" });
    installStatefulPersistence(state);

    const res = { status: vi.fn().mockReturnThis(), json: vi.fn() };
    const next = vi.fn();

    await updateOrderStatus(
      {
        params: { orderId },
        body: { status: "cancelled", reason: "customer_request" },
        user: { _id: adminId, role: "admin" },
        requestId: "req-admin-paid-cod"
      },
      res,
      next
    );

    expect(res.status).not.toHaveBeenCalled();
    expect(next).toHaveBeenCalledWith(
      expect.objectContaining({
        statusCode: 409,
        code: "COD_PAID_ORDER_CANNOT_BE_CANCELLED"
      })
    );
    expect(state.doc.status).toBe("processing");
    expect(state.doc.payment.status).toBe("paid");
    expect(Product.findByIdAndUpdate).not.toHaveBeenCalled();
  });

  it("4. rejects customer cancellation of a COD-paid order with 409 COD_PAID_ORDER_CANNOT_BE_CANCELLED without touching status or inventory", async () => {
    const state = createOrderState({ status: "shipped", provider: "cod", paymentStatus: "paid" });
    installStatefulPersistence(state);

    const res = { status: vi.fn().mockReturnThis(), json: vi.fn() };
    const next = vi.fn();

    await cancelOrder(
      {
        params: { orderId },
        body: { reason: "changed_mind" },
        user: { _id: customerId },
        requestId: "req-cust-paid-cod"
      },
      res,
      next
    );

    expect(res.status).not.toHaveBeenCalled();
    expect(next).toHaveBeenCalledWith(
      expect.objectContaining({
        statusCode: 409,
        code: "COD_PAID_ORDER_CANNOT_BE_CANCELLED"
      })
    );
    expect(state.doc.status).toBe("shipped");
    expect(state.doc.payment.status).toBe("paid");
    expect(Product.findByIdAndUpdate).not.toHaveBeenCalled();
  });

  it("5. preserves online-paid (Razorpay) cancellation behavior for both admin and customer", async () => {
    const adminState = createOrderState({ status: "confirmed", provider: "razorpay", paymentStatus: "paid" });
    adminState.doc.payment.transactionId = "pay_rzp_123";
    installStatefulPersistence(adminState);

    const adminRes = { status: vi.fn().mockReturnThis(), json: vi.fn() };
    const adminNext = vi.fn();

    await updateOrderStatus(
      {
        params: { orderId },
        body: { status: "cancelled", reason: "item_unavailable" },
        user: { _id: adminId, role: "admin" }
      },
      adminRes,
      adminNext
    );

    expect(adminNext).not.toHaveBeenCalled();
    expect(adminRes.status).toHaveBeenCalledWith(200);
    expect(adminState.doc.status).toBe("cancelled");
    expect(adminState.doc.payment.status).toBe("paid");

    vi.restoreAllMocks();
    vi.spyOn(mongoose, "startSession").mockResolvedValue(mockSession);
    vi.spyOn(mongoose.connection, "readyState", "get").mockReturnValue(1);
    vi.spyOn(Product, "findByIdAndUpdate").mockResolvedValue(true);

    const custState = createOrderState({ status: "processing", provider: "razorpay", paymentStatus: "paid" });
    custState.doc.payment.transactionId = "pay_rzp_456";
    installStatefulPersistence(custState);

    const custRes = { status: vi.fn().mockReturnThis(), json: vi.fn() };
    const custNext = vi.fn();

    await cancelOrder(
      {
        params: { orderId },
        body: { reason: "changed_mind" },
        user: { _id: customerId }
      },
      custRes,
      custNext
    );

    expect(custNext).not.toHaveBeenCalled();
    expect(custRes.status).toHaveBeenCalledWith(200);
    expect(custState.doc.status).toBe("cancelled");
    expect(custState.doc.payment.status).toBe("paid");
    expect(Product.findByIdAndUpdate).toHaveBeenCalledTimes(1);
  });

  it("6a. race: when confirmCodPayment commits first, competing admin cancellation fails with 409 COD_PAID_ORDER_CANNOT_BE_CANCELLED", async () => {
    const state = createOrderState({ status: "processing", provider: "cod", paymentStatus: "pending" });
    installStatefulPersistence(state);

    const codRes = { status: vi.fn().mockReturnThis(), json: vi.fn() };
    const codNext = vi.fn();
    const cancelRes = { status: vi.fn().mockReturnThis(), json: vi.fn() };
    const cancelNext = vi.fn();

    // confirmCodPayment runs its CAS update first, then admin cancellation runs CAS against the same doc
    await Promise.all([
      confirmCodPayment(
        { params: { orderId }, user: { _id: adminId, role: "admin" }, requestId: "race-cod" },
        codRes,
        codNext
      ),
      updateOrderStatus(
        {
          params: { orderId },
          body: { status: "cancelled", reason: "customer_request" },
          user: { _id: adminId, role: "admin" },
          requestId: "race-cancel"
        },
        cancelRes,
        cancelNext
      )
    ]);

    expect(codNext).not.toHaveBeenCalled();
    expect(codRes.status).toHaveBeenCalledWith(200);
    expect(cancelRes.status).not.toHaveBeenCalled();
    expect(cancelNext).toHaveBeenCalledWith(
      expect.objectContaining({
        statusCode: 409,
        code: "COD_PAID_ORDER_CANNOT_BE_CANCELLED"
      })
    );
    expect(state.doc.status).toBe("processing");
    expect(state.doc.payment.status).toBe("paid");
    expect(Product.findByIdAndUpdate).not.toHaveBeenCalled();
    expect(adminAuditService.recordAdminAuditEvent).toHaveBeenCalledTimes(1);
  });

  it("6b. race: when customer cancellation commits between COD read and COD CAS, COD confirmation fails with 400 ORDER_CANCELLED", async () => {
    const state = createOrderState({ status: "confirmed", provider: "cod", paymentStatus: "pending" });
    let triggeredConcurrentCancel = false;
    state.onBeforeUpdate = async (filter) => {
      if (!triggeredConcurrentCancel && filter["payment.provider"] === "cod") {
        triggeredConcurrentCancel = true;
        // Simulate competing customer cancellation winning before confirmCodPayment's CAS executes
        state.doc.status = "cancelled";
      }
    };
    installStatefulPersistence(state);

    const codRes = { status: vi.fn().mockReturnThis(), json: vi.fn() };
    const codNext = vi.fn();

    await confirmCodPayment(
      { params: { orderId }, user: { _id: adminId, role: "admin" }, requestId: "race-cod-loses" },
      codRes,
      codNext
    );

    expect(codRes.status).not.toHaveBeenCalled();
    expect(codNext).toHaveBeenCalledWith(
      expect.objectContaining({
        statusCode: 400,
        code: "ORDER_CANCELLED"
      })
    );
    expect(state.doc.status).toBe("cancelled");
    expect(state.doc.payment.status).toBe("pending");
    expect(adminAuditService.recordAdminAuditEvent).not.toHaveBeenCalled();
  });

  it("6c. race: when COD confirmation commits between customer read and customer CAS, customer cancellation returns 409 COD_PAID_ORDER_CANNOT_BE_CANCELLED", async () => {
    const state = createOrderState({ status: "confirmed", provider: "cod", paymentStatus: "pending" });
    let triggeredConcurrentCod = false;
    state.onBeforeUpdate = async (filter) => {
      if (!triggeredConcurrentCod && filter.$nor) {
        triggeredConcurrentCod = true;
        state.doc.payment.status = "paid";
        state.doc.payment.transactionId = `COD-${orderId}`;
      }
    };
    installStatefulPersistence(state);

    const custRes = { status: vi.fn().mockReturnThis(), json: vi.fn() };
    const custNext = vi.fn();

    await cancelOrder(
      {
        params: { orderId },
        body: { reason: "changed_mind" },
        user: { _id: customerId }
      },
      custRes,
      custNext
    );

    expect(custRes.status).not.toHaveBeenCalled();
    expect(custNext).toHaveBeenCalledWith(
      expect.objectContaining({
        statusCode: 409,
        code: "COD_PAID_ORDER_CANNOT_BE_CANCELLED"
      })
    );
    expect(state.doc.status).toBe("confirmed");
    expect(state.doc.payment.status).toBe("paid");
    expect(Product.findByIdAndUpdate).not.toHaveBeenCalled();
  });

  it("7. preserves ownership check (403 ORDER_ACCESS_DENIED) and non-cancellable status rejections on COD-paid orders", async () => {
    const otherUsersCodPaidState = createOrderState({
      status: "processing",
      provider: "cod",
      paymentStatus: "paid",
      user: otherCustomerId
    });
    installStatefulPersistence(otherUsersCodPaidState);

    const nextOther = vi.fn();
    await cancelOrder(
      { params: { orderId }, body: { reason: "changed_mind" }, user: { _id: customerId } },
      { status: vi.fn().mockReturnThis(), json: vi.fn() },
      nextOther
    );
    // Must reject with 403 ORDER_ACCESS_DENIED rather than leaking 409 COD_PAID_ORDER_CANNOT_BE_CANCELLED
    expect(nextOther).toHaveBeenCalledWith(
      expect.objectContaining({ statusCode: 403, code: "ORDER_ACCESS_DENIED" })
    );

    const deliveredCodPaidState = createOrderState({
      status: "delivered",
      provider: "cod",
      paymentStatus: "paid"
    });
    installStatefulPersistence(deliveredCodPaidState);

    const nextDeliveredCust = vi.fn();
    await cancelOrder(
      { params: { orderId }, body: { reason: "changed_mind" }, user: { _id: customerId } },
      { status: vi.fn().mockReturnThis(), json: vi.fn() },
      nextDeliveredCust
    );
    expect(nextDeliveredCust).toHaveBeenCalledWith(
      expect.objectContaining({ statusCode: 400, code: "ORDER_CANNOT_BE_CANCELLED" })
    );

    const nextDeliveredAdmin = vi.fn();
    await updateOrderStatus(
      { params: { orderId }, body: { status: "cancelled" }, user: { _id: adminId, role: "admin" } },
      { status: vi.fn().mockReturnThis(), json: vi.fn() },
      nextDeliveredAdmin
    );
    expect(nextDeliveredAdmin).toHaveBeenCalledWith(
      expect.objectContaining({ statusCode: 400, code: "INVALID_ORDER_STATUS_TRANSITION" })
    );
  });
});
