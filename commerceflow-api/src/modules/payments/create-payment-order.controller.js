import Order from "../orders/order.model.js";
import razorpay from "./razorpay.service.js";
import { env } from "../../config/env.js";
import AppError from "../../common/errors/app-error.js";
import StoreSettings, { STORE_SETTINGS_SINGLETON_KEY } from "../settings/store-settings.model.js";
import { getOrderPayableAmount, toPaise } from "../../utils/pricing.js";

async function createPaymentOrder(req, res, next) {
  try {
    const { orderId } = req.params;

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
        "Cannot create payment for a cancelled order",
        400,
        [],
        "ORDER_CANCELLED"
      );
    }

    if (order.payment?.provider === "cod") {
      throw new AppError(
        "Cannot create online payment order for a Cash on Delivery order",
        400,
        [],
        "COD_ORDER_ONLINE_PAYMENT_PROHIBITED"
      );
    }

    if (order.payment?.provider && order.payment.provider !== "razorpay") {
      throw new AppError(
        `Order payment provider "${order.payment.provider}" does not support Razorpay checkout`,
        400,
        [],
        "UNSUPPORTED_PAYMENT_PROVIDER"
      );
    }

    if (order.checkoutState === "in_progress") {
      throw new AppError(
        "Cannot create payment for an order with checkout in progress",
        400,
        [],
        "ORDER_CHECKOUT_IN_PROGRESS"
      );
    }

    if (order.checkoutState === "compensation_pending") {
      throw new AppError(
        "Cannot create payment for an order requiring reconciliation",
        400,
        [],
        "ORDER_COMPENSATION_PENDING"
      );
    }

    if (order.payment.status === "paid") {
      throw new AppError(
        "Order has already been paid",
        400,
        [],
        "ORDER_ALREADY_PAID"
      );
    }

    if (order.payment.status === "refunded") {
      throw new AppError(
        "Cannot create payment for a refunded order",
        400,
        [],
        "ORDER_ALREADY_REFUNDED"
      );
    }

    if (order.payment?.method === "upi") {
      const storeSettings = await StoreSettings.findOne({
        singletonKey: STORE_SETTINGS_SINGLETON_KEY
      }).lean();

      if (storeSettings?.upiEnabled === false) {
        throw new AppError(
          "UPI payments are currently disabled",
          400,
          [],
          "UPI_DISABLED"
        );
      }
    }

    const payableAmount = getOrderPayableAmount(order);
    const amountInPaise = toPaise(payableAmount);

    if (order.payment.razorpayOrderId) {
      return res.status(200).json({
        success: true,
        message: "Payment order already exists",
        data: {
          razorpayOrderId: order.payment.razorpayOrderId,
          amount: amountInPaise,
          currency: "INR",
          keyId: env.RAZORPAY_KEY_ID
        },
        requestId: req.requestId
      });
    }

    const razorpayOrder = await razorpay.orders.create({
      amount: amountInPaise,
      currency: "INR",
      receipt: order._id.toString()
    });

    const updatedOrder = await Order.findOneAndUpdate(
      {
        _id: orderId,
        user: req.user._id,
        status: { $ne: "cancelled" },
        checkoutState: { $nin: ["in_progress", "compensation_pending"] },
        "payment.provider": { $nin: ["cod", "stripe"] },
        "payment.status": { $nin: ["paid", "refunded"] },
        $or: [
          { "payment.razorpayOrderId": "" },
          { "payment.razorpayOrderId": null },
          { "payment.razorpayOrderId": { $exists: false } }
        ]
      },
      {
        $set: {
          "payment.razorpayOrderId": razorpayOrder.id
        }
      },
      {
        returnDocument: "after"
      }
    );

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
          "Cannot create payment for a cancelled order",
          400,
          [],
          "ORDER_CANCELLED"
        );
      }
      if (latestOrder.payment?.provider === "cod") {
        throw new AppError(
          "Cannot create online payment order for a Cash on Delivery order",
          400,
          [],
          "COD_ORDER_ONLINE_PAYMENT_PROHIBITED"
        );
      }
      if (latestOrder.payment?.provider && latestOrder.payment.provider !== "razorpay") {
        throw new AppError(
          `Order payment provider "${latestOrder.payment.provider}" does not support Razorpay checkout`,
          400,
          [],
          "UNSUPPORTED_PAYMENT_PROVIDER"
        );
      }
      if (latestOrder.checkoutState === "in_progress") {
        throw new AppError(
          "Cannot create payment for an order with checkout in progress",
          400,
          [],
          "ORDER_CHECKOUT_IN_PROGRESS"
        );
      }
      if (latestOrder.checkoutState === "compensation_pending") {
        throw new AppError(
          "Cannot create payment for an order requiring reconciliation",
          400,
          [],
          "ORDER_COMPENSATION_PENDING"
        );
      }
      if (latestOrder.payment?.status === "paid") {
        throw new AppError("Order has already been paid", 400, [], "ORDER_ALREADY_PAID");
      }
      if (latestOrder.payment?.status === "refunded") {
        throw new AppError("Cannot create payment for a refunded order", 400, [], "ORDER_ALREADY_REFUNDED");
      }
      if (latestOrder.payment?.razorpayOrderId) {
        const latestAmountInPaise = toPaise(getOrderPayableAmount(latestOrder));
        return res.status(200).json({
          success: true,
          message: "Payment order already exists",
          data: {
            razorpayOrderId: latestOrder.payment.razorpayOrderId,
            amount: latestAmountInPaise,
            currency: "INR",
            keyId: env.RAZORPAY_KEY_ID
          },
          requestId: req.requestId
        });
      }

      throw new AppError(
        "Order state changed concurrently; payment order could not be saved",
        409,
        [],
        "ORDER_STATE_CONFLICT"
      );
    }

    return res.status(201).json({
      success: true,
      message: "Payment order created successfully",
      data: {
        razorpayOrderId: updatedOrder.payment.razorpayOrderId || razorpayOrder.id,
        amount: razorpayOrder.amount,
        currency: razorpayOrder.currency,
        keyId: env.RAZORPAY_KEY_ID
      },
      requestId: req.requestId
    });
  } catch (error) {
    next(error);
  }
}

export default createPaymentOrder;