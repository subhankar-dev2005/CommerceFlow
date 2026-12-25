import crypto from "crypto";

import Order from "../orders/order.model.js";
import WebhookEvent from "./webhook-event.model.js";
import { env } from "../../config/env.js";
import { getOrderPayableAmount, toPaise } from "../../utils/pricing.js";

/**
 * Classifies whether an order is currently ineligible to receive an online Razorpay payment webhook.
 * Returns null when the order state permits online payment completion.
 */
function classifyIneligiblePaymentOrder(targetOrder) {
  if (!targetOrder) {
    return null;
  }
  if (targetOrder.status === "cancelled") {
    return {
      code: "ORDER_CANCELLED",
      message: "Cannot process payment for a cancelled order"
    };
  }
  if (targetOrder.payment?.provider === "cod") {
    return {
      code: "COD_ORDER_ONLINE_PAYMENT_PROHIBITED",
      message: "Cannot process online webhook payment for a Cash on Delivery order"
    };
  }
  if (targetOrder.payment?.provider && targetOrder.payment.provider !== "razorpay") {
    return {
      code: "UNSUPPORTED_PAYMENT_PROVIDER",
      message: `Order payment provider "${targetOrder.payment.provider}" does not support Razorpay webhooks`
    };
  }
  if (targetOrder.payment?.status === "refunded") {
    return {
      code: "ORDER_ALREADY_REFUNDED",
      message: "Cannot process payment for a refunded order"
    };
  }
  if (targetOrder.checkoutState === "in_progress") {
    return {
      code: "ORDER_CHECKOUT_IN_PROGRESS",
      message: "Cannot process payment for an order with checkout in progress"
    };
  }
  if (targetOrder.checkoutState === "compensation_pending") {
    return {
      code: "ORDER_COMPENSATION_PENDING",
      message: "Cannot process payment for an order requiring reconciliation"
    };
  }
  return null;
}

function sendIneligibleWebhookError(res, requestId, ineligible) {
  return res.status(400).json({
    success: false,
    error: {
      code: ineligible.code,
      message: ineligible.message,
      details: []
    },
    requestId
  });
}

async function handleRazorpayWebhook(req, res, next) {
  try {
    const signature = req.headers["x-razorpay-signature"];

    if (!signature) {
      return res.status(400).json({
        success: false,
        error: {
          code: "MISSING_WEBHOOK_SIGNATURE",
          message: "Razorpay webhook signature is required",
          details: []
        },
        requestId: req.requestId
      });
    }

    if (!env.RAZORPAY_WEBHOOK_SECRET) {
      return res.status(500).json({
        success: false,
        error: {
          code: "WEBHOOK_SECRET_NOT_CONFIGURED",
          message: "Razorpay webhook secret is not configured",
          details: []
        },
        requestId: req.requestId
      });
    }

    const rawBody = req.rawBody;

if (!rawBody) {
  return res.status(400).json({
    success: false,
    error: {
      code: "MISSING_RAW_BODY",
      message: "Raw webhook body is required",
      details: []
    },
    requestId: req.requestId
  });
}

    const generatedSignature = crypto
      .createHmac("sha256", env.RAZORPAY_WEBHOOK_SECRET)
      .update(rawBody)
      .digest("hex");

    const signatureBuffer = Buffer.from(signature, "utf8");
    const generatedBuffer = Buffer.from(generatedSignature, "utf8");

    if (
      signatureBuffer.length !== generatedBuffer.length ||
      !crypto.timingSafeEqual(
        signatureBuffer,
        generatedBuffer
      )
    ) {
      return res.status(400).json({
        success: false,
        error: {
          code: "INVALID_WEBHOOK_SIGNATURE",
          message: "Razorpay webhook signature verification failed",
          details: []
        },
        requestId: req.requestId
      });
    }

    let event;
    try {
      event = JSON.parse(rawBody.toString("utf8"));
    } catch {
      return res.status(400).json({
        success: false,
        error: {
          code: "INVALID_JSON_PAYLOAD",
          message: "Invalid JSON payload in webhook body",
          details: []
        },
        requestId: req.requestId
      });
    }

    const eventId = event?.id;

    if (!eventId) {
      return res.status(400).json({
        success: false,
        error: {
          code: "MISSING_WEBHOOK_EVENT_ID",
          message: "Webhook event ID is required",
          details: []
        },
        requestId: req.requestId
      });
    }

    switch (event.event) {
      case "payment.captured": {
        const paymentEntity =
          event.payload?.payment?.entity;

        const razorpayOrderId =
          paymentEntity?.order_id;

        const paymentId =
          paymentEntity?.id;

        if (!razorpayOrderId || !paymentId) {
          return res.status(400).json({
            success: false,
            error: {
              code: "INVALID_WEBHOOK_PAYLOAD",
              message: "Payment information is missing",
              details: []
            },
            requestId: req.requestId
          });
        }

        const order = await Order.findOne({
          "payment.razorpayOrderId": razorpayOrderId
        });

        if (!order) {
          try {
            await WebhookEvent.create({
              eventId,
              provider: "razorpay",
              event: event.event
            });
          } catch (error) {
            if (error?.code === 11000) {
              return res.status(200).json({
                success: true,
                message: "Webhook already processed"
              });
            }
            throw error;
          }

          return res.status(200).json({
            success: true,
            message: "Webhook received"
          });
        }

        const initialIneligible = classifyIneligiblePaymentOrder(order);
        if (initialIneligible) {
          return sendIneligibleWebhookError(res, req.requestId, initialIneligible);
        }

        const payableAmount = getOrderPayableAmount(order);
        const expectedAmount = toPaise(payableAmount);

        if (
          paymentEntity.amount !== expectedAmount ||
          paymentEntity.currency !== "INR"
        ) {
          return res.status(400).json({
            success: false,
            error: {
              code: "PAYMENT_AMOUNT_MISMATCH",
              message: "Payment amount or currency does not match the order",
              details: []
            },
            requestId: req.requestId
          });
        }

        // Atomically claim eventId BEFORE mutating order to guarantee idempotency and prevent concurrent duplicate mutation races
        let claimedEvent;
        try {
          claimedEvent = await WebhookEvent.create({
            eventId,
            provider: "razorpay",
            event: event.event
          });
        } catch (claimError) {
          if (claimError?.code === 11000) {
            return res.status(200).json({
              success: true,
              message: "Webhook already processed"
            });
          }
          throw claimError;
        }

        try {
          if (order.payment.status !== "paid") {
            const paymentSetFields = {
              "payment.status": "paid",
              "payment.transactionId": paymentId,
              "payment.capturedAmount": paymentEntity.amount / 100,
              "payment.capturedAmountPaise": paymentEntity.amount,
              ...(paymentEntity.method ? { "payment.method": paymentEntity.method } : {})
            };

            const baseWebhookFilter = {
              _id: order._id,
              checkoutState: { $nin: ["in_progress", "compensation_pending"] },
              "payment.provider": { $nin: ["cod", "stripe"] },
              "payment.status": { $nin: ["paid", "refunded"] }
            };

            let updatedOrder = null;
            if (order.status === "pending") {
              updatedOrder = await Order.findOneAndUpdate(
                { ...baseWebhookFilter, status: "pending" },
                { $set: { ...paymentSetFields, status: "confirmed" } },
                { returnDocument: "after" }
              );
            } else {
              updatedOrder = await Order.findOneAndUpdate(
                { ...baseWebhookFilter, status: { $nin: ["cancelled", "pending"] } },
                { $set: paymentSetFields },
                { returnDocument: "after" }
              );
            }

            if (!updatedOrder) {
              const latestOrder = await Order.findOne({ _id: order._id });

              if (latestOrder?.payment?.status === "paid") {
                break;
              }

              const latestIneligible = classifyIneligiblePaymentOrder(latestOrder);
              if (latestIneligible) {
                if (claimedEvent?._id) {
                  await WebhookEvent.deleteOne({ _id: claimedEvent._id }).catch(() => {});
                }
                return sendIneligibleWebhookError(res, req.requestId, latestIneligible);
              }

              if (latestOrder && latestOrder.status !== "pending") {
                updatedOrder = await Order.findOneAndUpdate(
                  { ...baseWebhookFilter, status: { $nin: ["cancelled", "pending"] } },
                  { $set: paymentSetFields },
                  { returnDocument: "after" }
                );
              }

              if (!updatedOrder) {
                const finalOrder =
                  latestOrder && latestOrder.status === "pending"
                    ? latestOrder
                    : await Order.findOne({ _id: order._id });

                if (finalOrder?.payment?.status === "paid") {
                  break;
                }

                if (claimedEvent?._id) {
                  await WebhookEvent.deleteOne({ _id: claimedEvent._id }).catch(() => {});
                }

                const finalIneligible = classifyIneligiblePaymentOrder(finalOrder);
                if (finalIneligible) {
                  return sendIneligibleWebhookError(res, req.requestId, finalIneligible);
                }

                return res.status(409).json({
                  success: false,
                  error: {
                    code: "ORDER_STATE_CONFLICT",
                    message: "Order state changed concurrently; webhook payment could not be finalized",
                    details: []
                  },
                  requestId: req.requestId
                });
              }
            }
          }
        } catch (mutationError) {
          await WebhookEvent.deleteOne({ _id: claimedEvent._id }).catch(() => {});
          throw mutationError;
        }

        break;
      }

      case "payment.failed": {
        const paymentEntity =
          event.payload?.payment?.entity;

        const razorpayOrderId =
          paymentEntity?.order_id;

        if (razorpayOrderId) {
          const order = await Order.findOne({
            "payment.razorpayOrderId": razorpayOrderId
          });

          if (order) {
            if (order.payment?.provider === "cod") {
              return res.status(400).json({
                success: false,
                error: {
                  code: "COD_ORDER_ONLINE_PAYMENT_PROHIBITED",
                  message: "Cannot process online webhook event for a Cash on Delivery order",
                  details: []
                },
                requestId: req.requestId
              });
            }

            if (order.payment?.provider && order.payment.provider !== "razorpay") {
              return res.status(400).json({
                success: false,
                error: {
                  code: "UNSUPPORTED_PAYMENT_PROVIDER",
                  message: `Order payment provider "${order.payment.provider}" does not support Razorpay webhooks`,
                  details: []
                },
                requestId: req.requestId
              });
            }

            let claimedEvent;
            try {
              claimedEvent = await WebhookEvent.create({
                eventId,
                provider: "razorpay",
                event: event.event
              });
            } catch (claimError) {
              if (claimError?.code === 11000) {
                return res.status(200).json({
                  success: true,
                  message: "Webhook already processed"
                });
              }
              throw claimError;
            }

            try {
              if (
                order.status !== "cancelled" &&
                order.checkoutState !== "in_progress" &&
                order.checkoutState !== "compensation_pending" &&
                order.payment.status !== "paid" &&
                order.payment.status !== "refunded"
              ) {
                await Order.findOneAndUpdate(
                  {
                    _id: order._id,
                    status: { $ne: "cancelled" },
                    checkoutState: { $nin: ["in_progress", "compensation_pending"] },
                    "payment.provider": { $nin: ["cod", "stripe"] },
                    "payment.status": { $nin: ["paid", "refunded"] }
                  },
                  {
                    $set: { "payment.status": "failed" }
                  },
                  { returnDocument: "after" }
                );
              }
            } catch (mutationError) {
              await WebhookEvent.deleteOne({ _id: claimedEvent._id }).catch(() => {});
              throw mutationError;
            }

            return res.status(200).json({
              success: true,
              message: "Webhook processed successfully"
            });
          }
        }

        break;
      }

      default: {
        try {
          await WebhookEvent.create({
            eventId,
            provider: "razorpay",
            event: event.event
          });
        } catch (claimError) {
          if (claimError?.code === 11000) {
            return res.status(200).json({
              success: true,
              message: "Webhook already processed"
            });
          }
          throw claimError;
        }
        break;
      }
    }

    return res.status(200).json({
      success: true,
      message: "Webhook processed successfully"
    });
  } catch (error) {
    next(error);
  }
}

export default handleRazorpayWebhook;