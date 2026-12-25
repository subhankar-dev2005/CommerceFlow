import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import request from "supertest";
import { createApp } from "../../app.js";
import { AUTH_COOKIE_NAME } from "../../config/cookie.js";
import generateToken from "../../utils/generate-token.js";
import User from "../../modules/users/user.model.js";
import Order from "../../modules/orders/order.model.js";
import WishlistItem from "../../modules/wishlist/wishlist-item.model.js";
import AppError from "../errors/app-error.js";
import {
  DEV_TEST_LOOPBACK_ORIGINS,
  extractNormalizedOrigin,
  extractOriginFromReferer,
  getTrustedOrigins,
  hasSessionCookie,
  csrfMiddleware
} from "./csrf.middleware.js";

function createMockReq({
  method = "POST",
  headers = {},
  cookies = undefined,
  corsOrigin = "https://shop.commerceflow.example"
} = {}) {
  const normalizedHeaders = {};
  for (const [key, value] of Object.entries(headers)) {
    normalizedHeaders[key.toLowerCase()] = value;
  }

  return {
    method,
    headers: normalizedHeaders,
    cookies,
    app: {
      get: (key) => (key === "corsOrigin" ? corsOrigin : undefined)
    },
    get(name) {
      return normalizedHeaders[String(name).toLowerCase()];
    }
  };
}

describe("csrfMiddleware unit & security contract tests", () => {
  let res;
  let next;

  beforeEach(() => {
    vi.clearAllMocks();
    res = {};
    next = vi.fn();
  });

  describe("Origin and Referer parsing helpers", () => {
    it("normalizes valid HTTP/HTTPS origins and strips paths", () => {
      expect(extractNormalizedOrigin("HTTPS://Shop.Example.com:8443/path")).toBe(
        "https://shop.example.com:8443"
      );
      expect(extractOriginFromReferer("http://localhost:5173/products/123?tab=reviews")).toBe(
        "http://localhost:5173"
      );
    });

    it("rejects opaque null, malformed, non-HTTP(S), and credential-bearing URLs", () => {
      expect(extractNormalizedOrigin("null")).toBeNull();
      expect(extractNormalizedOrigin("javascript:alert(1)")).toBeNull();
      expect(extractNormalizedOrigin("https://user:pass@shop.example.com")).toBeNull();
      expect(extractOriginFromReferer("not-a-url")).toBeNull();
      expect(extractOriginFromReferer("ftp://files.example.com/a")).toBeNull();
      expect(extractOriginFromReferer("")).toBeNull();
    });
  });

  describe("getTrustedOrigins", () => {
    it("includes configured origins plus dev/test loopback origins in test environment", () => {
      const trusted = getTrustedOrigins(undefined, {
        configuredOrigins: ["https://shop.example.com", "https://admin.example.com"],
        nodeEnv: "test"
      });

      expect(trusted.has("https://shop.example.com")).toBe(true);
      expect(trusted.has("https://admin.example.com")).toBe(true);
      for (const loopback of DEV_TEST_LOOPBACK_ORIGINS) {
        expect(trusted.has(loopback)).toBe(true);
      }
    });

    it("excludes dev loopback origins in production and staging and never trusts Host headers", () => {
      const req = createMockReq({
        headers: {
          host: "evil-spoofed-host.example.com",
          "x-forwarded-host": "evil-spoofed-host.example.com",
          "x-forwarded-proto": "https"
        },
        corsOrigin: "https://shop.example.com"
      });

      for (const envName of ["production", "staging"]) {
        const trusted = getTrustedOrigins(req, {
          configuredOrigins: "https://shop.example.com",
          nodeEnv: envName
        });
        expect(trusted.has("https://shop.example.com")).toBe(true);
        expect(trusted.has("http://localhost:5173")).toBe(false);
        expect(trusted.has("https://evil-spoofed-host.example.com")).toBe(false);
      }
    });
  });

  describe("hasSessionCookie", () => {
    it("detects auth_token or refresh_token from parsed cookies or raw Cookie header", () => {
      expect(hasSessionCookie({ cookies: { auth_token: "jwt-value" }, headers: {} })).toBe(true);
      expect(hasSessionCookie({ cookies: { refresh_token: "ref-value" }, headers: {} })).toBe(true);
      expect(hasSessionCookie({ headers: { cookie: "theme=dark; auth_token=abc.def.ghi" } })).toBe(true);
      expect(hasSessionCookie({ headers: { cookie: "auth_token=   ; theme=dark" } })).toBe(false);
      expect(hasSessionCookie({ headers: {} })).toBe(false);
    });
  });

  describe("csrfMiddleware enforcement", () => {
    it("allows safe read-only methods (GET, HEAD, OPTIONS) with session cookies", () => {
      for (const method of ["GET", "HEAD", "OPTIONS"]) {
        const req = createMockReq({
          method,
          cookies: { auth_token: "jwt-token" }
        });
        const localNext = vi.fn();
        csrfMiddleware(req, res, localNext);
        expect(localNext).toHaveBeenCalledTimes(1);
        expect(localNext).toHaveBeenCalledWith();
      }
    });

    it("permits non-browser Authorization: Bearer mutations when no session cookie is present", () => {
      const req = createMockReq({
        method: "POST",
        headers: {
          authorization: "Bearer cli-jwt-token"
        }
      });

      csrfMiddleware(req, res, next);

      expect(next).toHaveBeenCalledTimes(1);
      expect(next).toHaveBeenCalledWith();
    });

    it("passes unauthenticated mutations with neither cookie nor Bearer through to authMiddleware", () => {
      const req = createMockReq({
        method: "PATCH",
        headers: {}
      });

      csrfMiddleware(req, res, next);

      expect(next).toHaveBeenCalledTimes(1);
      expect(next).toHaveBeenCalledWith();
    });

    it("allows cookie-authenticated mutations from a trusted Origin with X-CommerceFlow-Client: web", () => {
      const req = createMockReq({
        method: "PATCH",
        cookies: { auth_token: "jwt-token" },
        headers: {
          origin: "https://shop.commerceflow.example",
          "x-commerceflow-client": " Web "
        }
      });

      csrfMiddleware(req, res, next);

      expect(next).toHaveBeenCalledTimes(1);
      expect(next).toHaveBeenCalledWith();
    });

    it("allows cookie-authenticated mutations using a trusted Referer fallback when Origin is absent", () => {
      const req = createMockReq({
        method: "DELETE",
        headers: {
          cookie: "auth_token=jwt-token",
          referer: "https://shop.commerceflow.example/account/addresses",
          "x-commerceflow-client": "web"
        }
      });

      csrfMiddleware(req, res, next);

      expect(next).toHaveBeenCalledTimes(1);
      expect(next).toHaveBeenCalledWith();
    });

    it("rejects cookie-authenticated mutations lacking both Origin and Referer with 403 CSRF_ORIGIN_INVALID", () => {
      const req = createMockReq({
        method: "POST",
        cookies: { auth_token: "jwt-token" },
        headers: {
          "x-commerceflow-client": "web"
        }
      });

      csrfMiddleware(req, res, next);

      const err = next.mock.calls[0][0];
      expect(err).toBeInstanceOf(AppError);
      expect(err.statusCode).toBe(403);
      expect(err.code).toBe("CSRF_ORIGIN_INVALID");
    });

    it("rejects cookie-authenticated mutations from untrusted Origin even when Bearer token is also sent", () => {
      const req = createMockReq({
        method: "POST",
        cookies: { auth_token: "jwt-token" },
        headers: {
          authorization: "Bearer also-sent-token",
          origin: "https://attacker.example.com",
          "x-commerceflow-client": "web"
        }
      });

      csrfMiddleware(req, res, next);

      const err = next.mock.calls[0][0];
      expect(err).toBeInstanceOf(AppError);
      expect(err.statusCode).toBe(403);
      expect(err.code).toBe("CSRF_ORIGIN_INVALID");
    });

    it("rejects malformed Referer with 403 CSRF_REFERER_INVALID and untrusted Referer with 403 CSRF_ORIGIN_INVALID", () => {
      const malformedReq = createMockReq({
        method: "POST",
        cookies: { auth_token: "jwt-token" },
        headers: {
          referer: "://bad-referer",
          "x-commerceflow-client": "web"
        }
      });
      const malformedNext = vi.fn();
      csrfMiddleware(malformedReq, res, malformedNext);
      expect(malformedNext.mock.calls[0][0].statusCode).toBe(403);
      expect(malformedNext.mock.calls[0][0].code).toBe("CSRF_REFERER_INVALID");

      const untrustedReq = createMockReq({
        method: "POST",
        cookies: { auth_token: "jwt-token" },
        headers: {
          referer: "https://evil.example.org/form",
          "x-commerceflow-client": "web"
        }
      });
      const untrustedNext = vi.fn();
      csrfMiddleware(untrustedReq, res, untrustedNext);
      expect(untrustedNext.mock.calls[0][0].statusCode).toBe(403);
      expect(untrustedNext.mock.calls[0][0].code).toBe("CSRF_ORIGIN_INVALID");
    });

    it("rejects cookie-authenticated mutations missing X-CommerceFlow-Client header with 403 CSRF_HEADER_MISSING", () => {
      const req = createMockReq({
        method: "PATCH",
        cookies: { auth_token: "jwt-token" },
        headers: {
          origin: "https://shop.commerceflow.example",
          "x-requested-with": "XMLHttpRequest"
        }
      });

      csrfMiddleware(req, res, next);

      const err = next.mock.calls[0][0];
      expect(err).toBeInstanceOf(AppError);
      expect(err.statusCode).toBe(403);
      expect(err.code).toBe("CSRF_HEADER_MISSING");
    });

    it("rejects cookie-authenticated mutations with an invalid X-CommerceFlow-Client value with 403 CSRF_HEADER_INVALID", () => {
      const req = createMockReq({
        method: "DELETE",
        cookies: { auth_token: "jwt-token" },
        headers: {
          origin: "https://shop.commerceflow.example",
          "x-commerceflow-client": "mobile-app"
        }
      });

      csrfMiddleware(req, res, next);

      const err = next.mock.calls[0][0];
      expect(err).toBeInstanceOf(AppError);
      expect(err.statusCode).toBe(403);
      expect(err.code).toBe("CSRF_HEADER_INVALID");
    });

    it("rejects cookie-authenticated mutations when Host or forwarded headers match an untrusted Origin", () => {
      const req = createMockReq({
        method: "POST",
        cookies: { auth_token: "jwt-token" },
        headers: {
          host: "attacker.evil.com",
          "x-forwarded-host": "attacker.evil.com",
          "x-forwarded-proto": "https",
          origin: "https://attacker.evil.com",
          "x-commerceflow-client": "web"
        }
      });

      csrfMiddleware(req, res, next);

      const err = next.mock.calls[0][0];
      expect(err).toBeInstanceOf(AppError);
      expect(err.statusCode).toBe(403);
      expect(err.code).toBe("CSRF_ORIGIN_INVALID");
    });
  });

  describe("Integration: Customer Mutation Routes Protected Against CSRF", () => {
    const TRUSTED_ORIGIN = "http://localhost:3000";
    const UNTRUSTED_ORIGIN = "https://attacker.evil.com";
    const validId = "507f1f77bcf86cd799439099";

    const mockCustomer = {
      _id: "507f1f77bcf86cd799439011",
      name: "Test Customer",
      email: "customer@example.com",
      role: "customer",
      isActive: true,
      tokenVersion: 0,
      save: vi.fn().mockResolvedValue(true)
    };

    const validToken = generateToken({
      userId: mockCustomer._id,
      email: mockCustomer.email,
      role: mockCustomer.role,
      tokenVersion: 0
    });

    let app;

    beforeEach(() => {
      vi.restoreAllMocks();
      vi.spyOn(User, "findById").mockResolvedValue(mockCustomer);
      app = createApp({ corsOrigin: TRUSTED_ORIGIN });
    });

    afterEach(() => {
      vi.restoreAllMocks();
    });

    const customerMutationTargets = [
      { method: "post", path: "/api/v1/cart/coupon", body: { code: "SAVE10" } },
      { method: "delete", path: "/api/v1/cart/coupon" },
      { method: "post", path: "/api/v1/cart/merge", body: { items: [] } },
      { method: "post", path: "/api/v1/cart/items", body: { productId: validId, quantity: 1 } },
      { method: "patch", path: `/api/v1/cart/items/${validId}`, body: { quantity: 2 } },
      { method: "delete", path: `/api/v1/cart/items/${validId}` },
      { method: "delete", path: "/api/v1/cart" },
      { method: "post", path: "/api/v1/wishlist/items", body: { productId: validId } },
      { method: "delete", path: `/api/v1/wishlist/items/${validId}` },
      { method: "delete", path: "/api/v1/wishlist" },
      { method: "post", path: `/api/v1/payments/orders/${validId}`, body: {} },
      { method: "post", path: `/api/v1/payments/orders/${validId}/verify`, body: {} },
      { method: "post", path: "/api/v1/recently-viewed", body: { productId: validId } },
      { method: "delete", path: "/api/v1/recently-viewed" },
      { method: "post", path: "/api/v1/recently-viewed/merge", body: { productIds: [validId] } },
      { method: "post", path: `/api/v1/orders/${validId}/returns`, body: { reason: "defective" } },
      { method: "post", path: `/api/v1/returns/${validId}/cancel`, body: {} },
      { method: "post", path: "/api/v1/orders", body: { addressId: validId } },
      { method: "patch", path: `/api/v1/orders/${validId}/cancel`, body: { reason: "changed_mind" } }
    ];

    it("rejects all cookie-authenticated customer mutations missing X-CommerceFlow-Client: web with 403 CSRF_HEADER_MISSING", async () => {
      const orderCreateSpy = vi.spyOn(Order, "create");

      for (const target of customerMutationTargets) {
        let req = request(app)[target.method](target.path)
          .set("Cookie", `${AUTH_COOKIE_NAME}=${validToken}`)
          .set("Origin", TRUSTED_ORIGIN);
        if (target.body !== undefined) {
          req = req.send(target.body);
        }

        const res = await req;
        expect(res.status).toBe(403);
        expect(res.body.error?.code).toBe("CSRF_HEADER_MISSING");
      }

      expect(orderCreateSpy).not.toHaveBeenCalled();
    });

    it("rejects cookie-authenticated customer mutations from untrusted or poisoned Origins with 403 CSRF_ORIGIN_INVALID", async () => {
      for (const target of customerMutationTargets) {
        let req = request(app)[target.method](target.path)
          .set("Cookie", `${AUTH_COOKIE_NAME}=${validToken}`)
          .set("Host", "attacker.evil.com")
          .set("X-Forwarded-Host", "attacker.evil.com")
          .set("X-Forwarded-Proto", "https")
          .set("Origin", UNTRUSTED_ORIGIN)
          .set("X-CommerceFlow-Client", "web");
        if (target.body !== undefined) {
          req = req.send(target.body);
        }

        const res = await req;
        expect(res.status).toBe(403);
        expect(res.body.error?.code).toBe("CSRF_ORIGIN_INVALID");
      }
    });

    it("permits cookie-authenticated customer mutations with trusted Origin and X-CommerceFlow-Client: web", async () => {
      vi.spyOn(WishlistItem, "deleteOne").mockResolvedValue({ deletedCount: 1 });

      const wishlistDeleteRes = await request(app)
        .delete(`/api/v1/wishlist/items/${validId}`)
        .set("Cookie", `${AUTH_COOKIE_NAME}=${validToken}`)
        .set("Origin", TRUSTED_ORIGIN)
        .set("X-CommerceFlow-Client", "web");

      expect(wishlistDeleteRes.status).toBe(200);
      expect(wishlistDeleteRes.body.success).toBe(true);

      const orderValidationRes = await request(app)
        .post("/api/v1/orders")
        .set("Cookie", `${AUTH_COOKIE_NAME}=${validToken}`)
        .set("Origin", TRUSTED_ORIGIN)
        .set("X-CommerceFlow-Client", "web")
        .send({});

      expect(orderValidationRes.status).toBe(400);
      expect(orderValidationRes.body.error?.code).toBe("VALIDATION_ERROR");
    });

    it("preserves Bearer-only non-browser compatibility without cookies or CSRF header", async () => {
      vi.spyOn(WishlistItem, "deleteOne").mockResolvedValue({ deletedCount: 1 });

      const res = await request(app)
        .delete(`/api/v1/wishlist/items/${validId}`)
        .set("Authorization", `Bearer ${validToken}`);

      expect(res.status).toBe(200);
      expect(res.body.success).toBe(true);
    });

    it("preserves safe GET exemptions and payment webhook signature-verification exemption", async () => {
      vi.spyOn(Order, "find").mockReturnValue({
        sort: vi.fn().mockReturnThis(),
        skip: vi.fn().mockReturnThis(),
        limit: vi.fn().mockReturnThis(),
        select: vi.fn().mockReturnThis(),
        lean: vi.fn().mockResolvedValue([])
      });
      vi.spyOn(Order, "countDocuments").mockResolvedValue(0);

      const getOrdersRes = await request(app)
        .get("/api/v1/orders")
        .set("Cookie", `${AUTH_COOKIE_NAME}=${validToken}`);

      expect(getOrdersRes.status).toBe(200);

      const webhookRes = await request(app)
        .post("/api/v1/payments/webhook")
        .set("Content-Type", "application/json")
        .send({ event: "payment.captured" });

      expect(webhookRes.status).toBe(400);
      expect(webhookRes.body.error?.code).toBe("MISSING_WEBHOOK_SIGNATURE");
    });
  });
});
