import { describe, it, expect, vi, beforeEach } from "vitest";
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
          "x-forwarded-host": "evil-spoofed-host.example.com"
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
  });
});
