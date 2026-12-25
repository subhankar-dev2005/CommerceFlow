import Order from "./order.model.js";
import AppError from "../../common/errors/app-error.js";
import { recordAdminAuditEvent, AUDIT_EVENT_TYPES } from "../audit/admin-audit.service.js";
import { getOrderPayableAmount, toPaise } from "../../utils/pricing.js";

/**
 * POST /api/v1/admin/orders/:orderId/confirm-cod-payment
 * POST /api/v1/orders/:orderId/confirm-cod-payment
 * Administrative workflow to confirm that Cash on Delivery payment was physically collected.
 * Strict admin authorization, atomic conditional persistence, and idempotent execution.
 */
export async function confirmCodPayment(req, res, next) {
  try {
    const { orderId } = req.params;

    const order = await Order.findById(orderId);

    if (!order) {
      throw new AppError(
        "Order not found",
        404,
        [],
        "ORDER_NOT_FOUND"
      );
    }

    if (order.status === "cancelled") {
      throw new AppError(
        "Cannot confirm payment for a cancelled order",
        400,
        [],
        "ORDER_CANCELLED"
      );
    }

    if (order.checkoutState === "in_progress") {
      throw new AppError(
        "Cannot confirm payment for an order with checkout in progress",
        400,
        [],
        "ORDER_CHECKOUT_IN_PROGRESS"
      );
    }

    if (order.checkoutState === "compensation_pending") {
      throw new AppError(
        "Cannot confirm payment for an order requiring reconciliation",
        400,
        [],
        "ORDER_COMPENSATION_PENDING"
      );
    }

    if (order.payment?.provider !== "cod") {
      throw new AppError(
        "Order payment provider is not Cash on Delivery",
        400,
        [],
        "NOT_A_COD_ORDER"
      );
    }

    // Idempotency: if already paid, return without duplicate audit logging or side effects
    if (order.payment.status === "paid") {
      return res.status(200).json({
        success: true,
        message: "COD payment has already been marked as collected",
        data: {
          order
        },
        requestId: req.requestId
      });
    }

    if (order.payment.status === "refunded") {
      throw new AppError(
        "Cannot confirm payment for a refunded order",
        400,
        [],
        "ORDER_ALREADY_REFUNDED"
      );
    }

    const payableAmount = getOrderPayableAmount(order);
    const payableAmountPaise = toPaise(payableAmount);
    const authoritativeTransactionId = `COD-${order._id.toString()}`;

    // Atomic conditional update prevents concurrent duplicate transitions/audit logs
    // and blocks marking a concurrently cancelled or non-COD order as paid.
    const updatedOrder = await Order.findOneAndUpdate(
      {
        _id: orderId,
        status: { $ne: "cancelled" },
        checkoutState: { $nin: ["in_progress", "compensation_pending"] },
        "payment.provider": "cod",
        "payment.status": { $nin: ["paid", "refunded"] }
      },
      {
        $set: {
          "payment.status": "paid",
          "payment.capturedAmount": payableAmount,
          "payment.capturedAmountPaise": payableAmountPaise,
          "payment.transactionId": authoritativeTransactionId
        }
      },
      {
        returnDocument: "after"
      }
    );

    if (!updatedOrder) {
      const latestOrder = await Order.findById(orderId);

      if (!latestOrder) {
        throw new AppError(
          "Order not found",
          404,
          [],
          "ORDER_NOT_FOUND"
        );
      }

      if (latestOrder.status === "cancelled") {
        throw new AppError(
          "Cannot confirm payment for a cancelled order",
          400,
          [],
          "ORDER_CANCELLED"
        );
      }

      if (latestOrder.checkoutState === "in_progress") {
        throw new AppError(
          "Cannot confirm payment for an order with checkout in progress",
          400,
          [],
          "ORDER_CHECKOUT_IN_PROGRESS"
        );
      }

      if (latestOrder.checkoutState === "compensation_pending") {
        throw new AppError(
          "Cannot confirm payment for an order requiring reconciliation",
          400,
          [],
          "ORDER_COMPENSATION_PENDING"
        );
      }

      if (latestOrder.payment?.provider !== "cod") {
        throw new AppError(
          "Order payment provider is not Cash on Delivery",
          400,
          [],
          "NOT_A_COD_ORDER"
        );
      }

      if (latestOrder.payment?.status === "paid") {
        return res.status(200).json({
          success: true,
          message: "COD payment has already been marked as collected",
          data: {
            order: latestOrder
          },
          requestId: req.requestId
        });
      }

      if (latestOrder.payment?.status === "refunded") {
        throw new AppError(
          "Cannot confirm payment for a refunded order",
          400,
          [],
          "ORDER_ALREADY_REFUNDED"
        );
      }

      throw new AppError(
        "Order state changed concurrently; COD payment could not be confirmed",
        409,
        [],
        "ORDER_STATE_CONFLICT"
      );
    }

    if (req.user) {
      await recordAdminAuditEvent({
        eventType: AUDIT_EVENT_TYPES.ORDER_STATUS_UPDATED || "ORDER_PAYMENT_COLLECTED",
        resourceType: "order",
        resourceId: orderId,
        metadata: {
          orderId,
          amount: payableAmount,
          method: "cod",
          action: "CONFIRM_COD_PAYMENT"
        },
        req
      }).catch((auditErr) => {
        req.log?.error?.({ err: auditErr }, "Failed to record COD payment collection audit log");
      });
    }

    return res.status(200).json({
      success: true,
      message: "COD payment collection confirmed successfully",
      data: {
        order: updatedOrder
      },
      requestId: req.requestId
    });
  } catch (error) {
    next(error);
  }
}

export default confirmCodPayment;
