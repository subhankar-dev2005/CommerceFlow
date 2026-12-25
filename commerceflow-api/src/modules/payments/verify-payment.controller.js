import crypto from "crypto";

import Order from "../orders/order.model.js";
import razorpay from "./razorpay.service.js";
import { env } from "../../config/env.js";
import AppError from "../../common/errors/app-error.js";
import { getOrderPayableAmount, toPaise } from "../../utils/pricing.js";

async function verifyPayment(req, res, next) {
  try {
    const { orderId } = req.params;

    const {
      razorpayPaymentId,
      razorpayOrderId,
      razorpaySignature
    } = req.body;

    const order = await Order.findOne({
      _id: orderId,
      user: req.user._id
    });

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
        "Cannot verify payment for a cancelled order",
        400,
        [],
        "ORDER_CANCELLED"
      );
    }

    if (order.payment?.provider === "cod") {
      throw new AppError(
        "Cannot verify online payment for a Cash on Delivery order",
        400,
        [],
        "COD_ORDER_ONLINE_PAYMENT_PROHIBITED"
      );
    }

    if (order.payment?.provider && order.payment.provider !== "razorpay") {
      throw new AppError(
        `Order payment provider "${order.payment.provider}" does not support Razorpay verification`,
        400,
        [],
        "UNSUPPORTED_PAYMENT_PROVIDER"
      );
    }

    if (order.checkoutState === "in_progress") {
      throw new AppError(
        "Cannot verify payment for an order with checkout in progress",
        400,
        [],
        "ORDER_CHECKOUT_IN_PROGRESS"
      );
    }

    if (order.checkoutState === "compensation_pending") {
      throw new AppError(
        "Cannot verify payment for an order requiring reconciliation",
        400,
        [],
        "ORDER_COMPENSATION_PENDING"
      );
    }

    if (order.payment.status === "refunded") {
      throw new AppError(
        "Cannot verify payment for a refunded order",
        400,
        [],
        "ORDER_ALREADY_REFUNDED"
      );
    }

    if (order.payment.status === "paid") {
      return res.status(200).json({
        success: true,
        message: "Payment already verified",
        data: {
          orderId: order._id,
          paymentStatus: order.payment.status,
          transactionId: order.payment.transactionId
        },
        requestId: req.requestId
      });
    }

    if (
      !order.payment.razorpayOrderId ||
      order.payment.razorpayOrderId !== razorpayOrderId
    ) {
      throw new AppError(
        "Razorpay order does not match this order",
        400,
        [],
        "INVALID_RAZORPAY_ORDER"
      );
    }

    const generatedSignature = crypto
      .createHmac("sha256", env.RAZORPAY_KEY_SECRET)
      .update(`${razorpayOrderId}|${razorpayPaymentId}`)
      .digest("hex");

    const signatureBuffer = Buffer.from(
      typeof razorpaySignature === "string" ? razorpaySignature : "",
      "utf8"
    );
    const generatedBuffer = Buffer.from(generatedSignature, "utf8");

    if (
      !razorpaySignature ||
      signatureBuffer.length !== generatedBuffer.length ||
      !crypto.timingSafeEqual(signatureBuffer, generatedBuffer)
    ) {
      throw new AppError(
        "Payment signature verification failed",
        400,
        [],
        "INVALID_PAYMENT_SIGNATURE"
      );
    }

    const payment = await razorpay.payments.fetch(
      razorpayPaymentId
    );

    if (payment.order_id !== razorpayOrderId) {
      throw new AppError(
        "Payment does not belong to this Razorpay order",
        400,
        [],
        "PAYMENT_ORDER_MISMATCH"
      );
    }

    const payableAmount = getOrderPayableAmount(order);
    const expectedAmount = toPaise(payableAmount);

    if (
      payment.amount !== expectedAmount ||
      payment.currency !== "INR"
    ) {
      throw new AppError(
        "Payment amount or currency does not match the order",
        400,
        [],
        "PAYMENT_AMOUNT_MISMATCH"
      );
    }

    if (payment.status !== "captured") {
      throw new AppError(
        "Payment has not been captured",
        400,
        [],
        "PAYMENT_NOT_CAPTURED"
      );
    }

    const paymentSetFields = {
      "payment.status": "paid",
      "payment.transactionId": razorpayPaymentId,
      "payment.capturedAmount": payment.amount / 100,
      "payment.capturedAmountPaise": payment.amount,
      ...(payment.method ? { "payment.method": payment.method } : {})
    };

    const baseVerifyFilter = {
      _id: orderId,
      user: req.user._id,
      checkoutState: { $nin: ["in_progress", "compensation_pending"] },
      "payment.provider": { $nin: ["cod", "stripe"] },
      "payment.status": { $nin: ["paid", "refunded"] }
    };

    let updatedOrder = null;
    if (order.status === "pending") {
      updatedOrder = await Order.findOneAndUpdate(
        { ...baseVerifyFilter, status: "pending" },
        { $set: { ...paymentSetFields, status: "confirmed" } },
        { returnDocument: "after" }
      );
    } else {
      updatedOrder = await Order.findOneAndUpdate(
        { ...baseVerifyFilter, status: { $nin: ["cancelled", "pending"] } },
        { $set: paymentSetFields },
        { returnDocument: "after" }
      );
    }

    if (!updatedOrder) {
      const latestOrder = await Order.findOne({
        _id: orderId,
        user: req.user._id
      });

      if (!latestOrder) {
        throw new AppError("Order not found", 404, [], "ORDER_NOT_FOUND");
      }
      if (latestOrder.status === "cancelled") {
        throw new AppError(
          "Cannot verify payment for a cancelled order",
          400,
          [],
          "ORDER_CANCELLED"
        );
      }
      if (latestOrder.payment?.provider === "cod") {
        throw new AppError(
          "Cannot verify online payment for a Cash on Delivery order",
          400,
          [],
          "COD_ORDER_ONLINE_PAYMENT_PROHIBITED"
        );
      }
      if (latestOrder.payment?.provider && latestOrder.payment.provider !== "razorpay") {
        throw new AppError(
          `Order payment provider "${latestOrder.payment.provider}" does not support Razorpay verification`,
          400,
          [],
          "UNSUPPORTED_PAYMENT_PROVIDER"
        );
      }
      if (latestOrder.checkoutState === "in_progress") {
        throw new AppError(
          "Cannot verify payment for an order with checkout in progress",
          400,
          [],
          "ORDER_CHECKOUT_IN_PROGRESS"
        );
      }
      if (latestOrder.checkoutState === "compensation_pending") {
        throw new AppError(
          "Cannot verify payment for an order requiring reconciliation",
          400,
          [],
          "ORDER_COMPENSATION_PENDING"
        );
      }
      if (latestOrder.payment?.status === "refunded") {
        throw new AppError(
          "Cannot verify payment for a refunded order",
          400,
          [],
          "ORDER_ALREADY_REFUNDED"
        );
      }
      if (latestOrder.payment?.status === "paid") {
        return res.status(200).json({
          success: true,
          message: "Payment already verified",
          data: {
            orderId: latestOrder._id,
            paymentStatus: latestOrder.payment.status,
            transactionId: latestOrder.payment.transactionId
          },
          requestId: req.requestId
        });
      }

      if (latestOrder.status !== "pending") {
        updatedOrder = await Order.findOneAndUpdate(
          { ...baseVerifyFilter, status: { $nin: ["cancelled", "pending"] } },
          { $set: paymentSetFields },
          { returnDocument: "after" }
        );
      }

      if (!updatedOrder) {
        throw new AppError(
          "Order state changed concurrently; payment verification could not be finalized",
          409,
          [],
          "ORDER_STATE_CONFLICT"
        );
      }
    }

    return res.status(200).json({
      success: true,
      message: "Payment verified successfully",
      data: {
        orderId: updatedOrder._id,
        paymentStatus: updatedOrder.payment.status,
        transactionId: updatedOrder.payment.transactionId,
        orderStatus: updatedOrder.status
      },
      requestId: req.requestId
    });
  } catch (error) {
    next(error);
  }
}

export default verifyPayment;