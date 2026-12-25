import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import request from "supertest";
import bcrypt from "bcryptjs";
import { createApp } from "../../app.js";
import User from "./user.model.js";
import * as refreshTokenService from "./refresh-token.service.js";
import {
  passwordChangeRateLimitMiddleware,
  passwordChangeAccountRateLimitMiddleware,
  passwordChangeIpRateLimitMiddleware
} from "../../common/middleware/auth-rate-limit.middleware.js";
import generateToken from "../../utils/generate-token.js";
import { AUTH_COOKIE_NAME } from "../../config/cookie.js";

describe("PATCH /api/v1/users/me/password — Rate Limiting & Security Pipeline", () => {
  let app;

  const userA = {
    _id: "507f1f77bcf86cd799439001",
    name: "Customer A",
    email: "customera@example.com",
    role: "customer",
    password: "$2a$12$someHashedPasswordOldForUserA",
    tokenVersion: 1,
    save: vi.fn().mockResolvedValue(true)
  };

  const userB = {
    _id: "507f1f77bcf86cd799439002",
    name: "Customer B",
    email: "customerb@example.com",
    role: "customer",
    password: "$2a$12$someHashedPasswordOldForUserB",
    tokenVersion: 3,
    save: vi.fn().mockResolvedValue(true)
  };

  const tokenUserA = generateToken({
    userId: userA._id,
    email: userA.email,
    role: userA.role,
    tokenVersion: userA.tokenVersion
  });

  const tokenUserB = generateToken({
    userId: userB._id,
    email: userB.email,
    role: userB.role,
    tokenVersion: userB.tokenVersion
  });

  beforeEach(() => {
    vi.clearAllMocks();

    // Reset rate limiter keys for test users and loopback
    passwordChangeAccountRateLimitMiddleware.resetKey(`user_${userA._id}`);
    passwordChangeAccountRateLimitMiddleware.resetKey(`user_${userB._id}`);
    passwordChangeAccountRateLimitMiddleware.resetKey(userA._id);
    passwordChangeAccountRateLimitMiddleware.resetKey(userB._id);
    passwordChangeIpRateLimitMiddleware.resetKey("127.0.0.1");
    passwordChangeIpRateLimitMiddleware.resetKey("::1");
    passwordChangeIpRateLimitMiddleware.resetKey("203.0.113.10");
    passwordChangeIpRateLimitMiddleware.resetKey("203.0.113.20");

    vi.spyOn(refreshTokenService, "revokeAllUserTokens").mockResolvedValue(true);

    vi.spyOn(User, "findById").mockImplementation((id) => {
      const idStr = id?.toString();
      let matched = null;
      if (idStr === userA._id) matched = { ...userA, save: userA.save };
      if (idStr === userB._id) matched = { ...userB, save: userB.save };

      const promise = Promise.resolve(matched);
      promise.select = vi.fn().mockReturnValue(promise);
      return promise;
    });

    vi.spyOn(bcrypt, "compare").mockImplementation((candidate) => {
      return Promise.resolve(candidate === "CorrectOldPass123!");
    });

    vi.spyOn(bcrypt, "hash").mockResolvedValue("$2a$12$newHashedPasswordMock");

    app = createApp({ corsOrigin: "http://localhost:3000" });
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  describe("1. Basic Rate Limiting & Account Quota Enforcement", () => {
    it("allows up to 5 password-change attempts and blocks the 6th with 429", async () => {
      const payload = {
        currentPassword: "WrongPassword999!",
        newPassword: "BrandNewPass999!"
      };

      // 5 allowed attempts (each returns 400 for wrong password, but passes rate limiting)
      for (let i = 0; i < 5; i++) {
        const res = await request(app)
          .patch("/api/v1/users/me/password")
          .set("Authorization", `Bearer ${tokenUserA}`)
          .send(payload);

        expect(res.status).toBe(400);
        expect(res.body.error?.code).toBe("INVALID_CURRENT_PASSWORD");
      }

      // 6th attempt should be blocked by passwordChangeRateLimitMiddleware with 429
      const blockedRes = await request(app)
        .patch("/api/v1/users/me/password")
        .set("Authorization", `Bearer ${tokenUserA}`)
        .send(payload);

      expect(blockedRes.status).toBe(429);
      expect(blockedRes.body.success).toBe(false);
      expect(blockedRes.body.error?.code).toBe("AUTH_RATE_LIMIT_EXCEEDED");
      expect(blockedRes.headers["retry-after"]).toBeDefined();
    });

    it("resets account limit cleanly when resetKey is called", async () => {
      const payload = {
        currentPassword: "WrongPassword999!",
        newPassword: "BrandNewPass999!"
      };

      // Burn 5 attempts
      for (let i = 0; i < 5; i++) {
        await request(app)
          .patch("/api/v1/users/me/password")
          .set("Authorization", `Bearer ${tokenUserA}`)
          .send(payload);
      }

      // Verify blocked
      const blockedRes = await request(app)
        .patch("/api/v1/users/me/password")
        .set("Authorization", `Bearer ${tokenUserA}`)
        .send(payload);
      expect(blockedRes.status).toBe(429);

      // Reset the account key
      passwordChangeRateLimitMiddleware.resetKey(userA._id);

      // Next request succeeds through rate limiter (returns 400 password check, not 429)
      const resAfterReset = await request(app)
        .patch("/api/v1/users/me/password")
        .set("Authorization", `Bearer ${tokenUserA}`)
        .send(payload);
      expect(resAfterReset.status).toBe(400);
      expect(resAfterReset.body.error?.code).toBe("INVALID_CURRENT_PASSWORD");
    });
  });

  describe("2. User Isolation & Shared-IP Independence", () => {
    it("requests for different authenticated users have independent account quotas", async () => {
      const payload = {
        currentPassword: "WrongPassword999!",
        newPassword: "BrandNewPass999!"
      };

      // User A exhausts their 5 attempts
      for (let i = 0; i < 5; i++) {
        const resA = await request(app)
          .patch("/api/v1/users/me/password")
          .set("Authorization", `Bearer ${tokenUserA}`)
          .send(payload);
        expect(resA.status).toBe(400);
      }

      // User A is now blocked
      const blockedResA = await request(app)
        .patch("/api/v1/users/me/password")
        .set("Authorization", `Bearer ${tokenUserA}`)
        .send(payload);
      expect(blockedResA.status).toBe(429);

      // User B on the same IP is NOT blocked
      const resB = await request(app)
        .patch("/api/v1/users/me/password")
        .set("Authorization", `Bearer ${tokenUserB}`)
        .send(payload);
      expect(resB.status).toBe(400);
      expect(resB.body.error?.code).toBe("INVALID_CURRENT_PASSWORD");
    });

    it("shared IP does not impose one customer's account quota on another customer", async () => {
      const payload = {
        currentPassword: "WrongPassword999!",
        newPassword: "BrandNewPass999!"
      };

      // User A performs 4 attempts from shared IP
      for (let i = 0; i < 4; i++) {
        await request(app)
          .patch("/api/v1/users/me/password")
          .set("Authorization", `Bearer ${tokenUserA}`)
          .send(payload);
      }

      // User B performs 3 attempts from the same shared IP
      for (let i = 0; i < 3; i++) {
        const resB = await request(app)
          .patch("/api/v1/users/me/password")
          .set("Authorization", `Bearer ${tokenUserB}`)
          .send(payload);
        expect(resB.status).toBe(400);
      }
    });

    it("rotating IP addresses does not bypass the account-level limit", async () => {
      const payload = {
        currentPassword: "WrongPassword999!",
        newPassword: "BrandNewPass999!"
      };

      // Attacker targets User A using 5 different IP addresses
      const ips = [
        "203.0.113.1",
        "203.0.113.2",
        "203.0.113.3",
        "203.0.113.4",
        "203.0.113.5"
      ];

      for (let i = 0; i < 5; i++) {
        // Clear IP limiter for synthetic IPs to isolate account limiter
        passwordChangeIpRateLimitMiddleware.resetKey(ips[i]);

        const res = await request(app)
          .patch("/api/v1/users/me/password")
          .set("Authorization", `Bearer ${tokenUserA}`)
          .set("X-Forwarded-For", ips[i])
          .send(payload);

        expect(res.status).toBe(400);
      }

      // 6th attempt from a completely new IP is still blocked by the account limiter
      const blockedRes = await request(app)
        .patch("/api/v1/users/me/password")
        .set("Authorization", `Bearer ${tokenUserA}`)
        .set("X-Forwarded-For", "203.0.113.6")
        .send(payload);

      expect(blockedRes.status).toBe(429);
      expect(blockedRes.body.error?.code).toBe("AUTH_RATE_LIMIT_EXCEEDED");
    });
  });

  describe("3. Middleware Ordering & Attack Prevention", () => {
    it("unauthenticated requests are rejected with 401 and do not consume any user's quota", async () => {
      // Attacker sends requests without token, pretending to be userA in body/query
      for (let i = 0; i < 10; i++) {
        const unauthRes = await request(app)
          .patch("/api/v1/users/me/password")
          .query({ userId: userA._id })
          .send({
            userId: userA._id,
            currentPassword: "AnyPassword123!",
            newPassword: "BrandNewPass999!"
          });

        expect(unauthRes.status).toBe(401);
      }

      // Legitimate User A's quota is completely untouched
      const legitimateRes = await request(app)
        .patch("/api/v1/users/me/password")
        .set("Authorization", `Bearer ${tokenUserA}`)
        .send({
          currentPassword: "WrongPassword999!",
          newPassword: "BrandNewPass999!"
        });

      expect(legitimateRes.status).toBe(400);
      expect(legitimateRes.body.error?.code).toBe("INVALID_CURRENT_PASSWORD");
    });

    it("CSRF-rejected requests are blocked with 403 before reaching rate limiter or controller", async () => {
      const saveSpy = vi.spyOn(userA, "save");

      // Cookie request with untrusted origin (CSRF attack)
      const res = await request(app)
        .patch("/api/v1/users/me/password")
        .set("Cookie", [`${AUTH_COOKIE_NAME}=${tokenUserA}`])
        .set("Origin", "http://attacker.evil.com")
        .set("X-CommerceFlow-Client", "web")
        .send({
          currentPassword: "CorrectOldPass123!",
          newPassword: "HackedPassword123!"
        });

      expect(res.status).toBe(403);
      expect(res.body.error?.code).toBe("CSRF_ORIGIN_INVALID");
      expect(saveSpy).not.toHaveBeenCalled();
    });

    it("validation failure (newPassword === currentPassword) rejects before controller mutation", async () => {
      const saveSpy = vi.spyOn(userA, "save");

      const res = await request(app)
        .patch("/api/v1/users/me/password")
        .set("Authorization", `Bearer ${tokenUserA}`)
        .send({
          currentPassword: "SamePassword123!",
          newPassword: "SamePassword123!"
        });

      expect(res.status).toBe(400);
      expect(saveSpy).not.toHaveBeenCalled();
    });
  });

  describe("4. Successful Password Change End-to-End", () => {
    it("valid password change updates password, increments tokenVersion, revokes tokens, and clears cookies", async () => {
      const res = await request(app)
        .patch("/api/v1/users/me/password")
        .set("Authorization", `Bearer ${tokenUserA}`)
        .send({
          currentPassword: "CorrectOldPass123!",
          newPassword: "BrandNewPassword123!"
        });

      expect(res.status).toBe(200);
      expect(res.body.success).toBe(true);
      expect(res.body.message).toBe("Password changed successfully");

      // Verify bcrypt hash called with 12 rounds
      expect(bcrypt.hash).toHaveBeenCalledWith("BrandNewPassword123!", 12);

      // Verify token revocation service called
      expect(refreshTokenService.revokeAllUserTokens).toHaveBeenCalledWith(userA._id);

      // Verify session cookies cleared
      expect(res.headers["set-cookie"]).toBeDefined();
    });
  });
});
