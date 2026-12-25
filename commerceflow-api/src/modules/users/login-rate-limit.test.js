import { describe, it, expect, beforeEach, vi } from "vitest";
import request from "supertest";
import bcrypt from "bcryptjs";

import { createApp } from "../../app.js";
import User from "./user.model.js";
import {
  customerLoginRateLimitMiddleware,
  adminLoginRateLimitMiddleware
} from "../../common/middleware/auth-rate-limit.middleware.js";

describe("POST /api/v1/users/login rate limiting", () => {
  beforeEach(() => {
    vi.restoreAllMocks();
    vi.spyOn(User, "findOne").mockReturnValue({
      select: vi.fn().mockResolvedValue(null)
    });
    vi.spyOn(bcrypt, "compare").mockResolvedValue(false);

    customerLoginRateLimitMiddleware.resetKey("127.0.0.1");
    customerLoginRateLimitMiddleware.resetKey("::1");
    customerLoginRateLimitMiddleware.resetKey("::ffff:127.0.0.1");
    customerLoginRateLimitMiddleware.resetKey("not-a-valid-user");
    customerLoginRateLimitMiddleware.resetKey("victim@example.com");
    customerLoginRateLimitMiddleware.resetKey("admin@example.com");
    customerLoginRateLimitMiddleware.resetKey("legitcustomer@example.com");
    customerLoginRateLimitMiddleware.resetKey("legitadmin@example.com");
    customerLoginRateLimitMiddleware.resetKey("customer9@example.com");
    customerLoginRateLimitMiddleware.resetKey("concurrent@example.com");

    adminLoginRateLimitMiddleware.resetKey("127.0.0.1");
    adminLoginRateLimitMiddleware.resetKey("::1");
    adminLoginRateLimitMiddleware.resetKey("::ffff:127.0.0.1");
    adminLoginRateLimitMiddleware.resetKey("admin@example.com");
    adminLoginRateLimitMiddleware.resetKey("legitadmin@example.com");
  });

  it("1. allows 10 customer login attempts from single IP and blocks the 11th attempt", async () => {
    const app = createApp();

    const loginPayload = {
      email: "not-a-valid-user",
      password: "wrong-password"
    };

    const responses = [];

    for (let i = 0; i < 11; i += 1) {
      const response = await request(app)
        .post("/api/v1/users/login")
        .send(loginPayload);

      responses.push(response);
    }

    for (let i = 0; i < 10; i += 1) {
      expect(responses[i].status).not.toBe(429);
    }

    expect(responses[10].status).toBe(429);
    expect(responses[10].body.success).toBe(false);
    expect(responses[10].body.error.code).toBe("AUTH_RATE_LIMIT_EXCEEDED");
  });

  it("2. blocks distributed attacks against single customer account across rotating IPs", async () => {
    const app = createApp();
    app.set("trust proxy", 1);

    const targetEmail = "victim@example.com";

    // 10 attempts from 10 distinct IP addresses targeting the same victim account
    for (let i = 0; i < 10; i += 1) {
      const res = await request(app)
        .post("/api/v1/users/login")
        .set("X-Forwarded-For", `198.51.100.${i + 1}`)
        .send({
          email: targetEmail,
          password: "guessed-password"
        });

      expect(res.status).not.toBe(429);
    }

    // 11th attempt from a brand new, never-before-seen IP address targeting the same account must be blocked
    const blockedRes = await request(app)
      .post("/api/v1/users/login")
      .set("X-Forwarded-For", "198.51.100.99")
      .send({
        email: targetEmail,
        password: "guessed-password"
      });

    expect(blockedRes.status).toBe(429);
    expect(blockedRes.body.error.code).toBe("AUTH_RATE_LIMIT_EXCEEDED");
  });

  it("3. customer login exhaustion does NOT consume or block administrator login quota", async () => {
    const app = createApp();

    // Exhaust customer login quota from 127.0.0.1
    for (let i = 0; i < 10; i += 1) {
      await request(app)
        .post("/api/v1/users/login")
        .send({
          email: `testcustomer${i}@example.com`,
          password: "wrong-password"
        });
    }

    // Verify 11th customer request is blocked
    const customerBlocked = await request(app)
      .post("/api/v1/users/login")
      .send({
        email: "testcustomer99@example.com",
        password: "wrong-password"
      });
    expect(customerBlocked.status).toBe(429);

    // Verify administrator login from the same IP is NOT blocked by customer exhaustion
    const adminRes = await request(app)
      .post("/api/v1/users/admin/login")
      .send({
        email: "admin@example.com",
        password: "AdminPassword123!"
      });

    expect(adminRes.status).not.toBe(429);
  });

  it("4. administrator login exhaustion does NOT consume or block customer login quota", async () => {
    const app = createApp();

    // Exhaust admin login quota from 127.0.0.1
    for (let i = 0; i < 10; i += 1) {
      await request(app)
        .post("/api/v1/users/admin/login")
        .send({
          email: `admin${i}@example.com`,
          password: "wrong-password"
        });
    }

    // 11th admin attempt is blocked
    const adminBlocked = await request(app)
      .post("/api/v1/users/admin/login")
      .send({
        email: "admin99@example.com",
        password: "wrong-password"
      });
    expect(adminBlocked.status).toBe(429);

    // Customer login from the same IP is NOT blocked by admin exhaustion
    const customerRes = await request(app)
      .post("/api/v1/users/login")
      .send({
        email: "customer@example.com",
        password: "CustomerPassword123!"
      });

    expect(customerRes.status).not.toBe(429);
  });

  it("5. normalizes mixed-case and whitespace-padded email to the same account rate limit bucket", async () => {
    const app = createApp();
    app.set("trust proxy", 1);

    // Send 5 attempts with uppercase and trailing spaces, and 5 with lowercase from rotating IPs
    for (let i = 0; i < 5; i += 1) {
      const res = await request(app)
        .post("/api/v1/users/login")
        .set("X-Forwarded-For", `203.0.113.${i + 1}`)
        .send({
          email: "  NormalizedCustomer@Example.COM  ",
          password: "wrong-password"
        });
      expect(res.status).not.toBe(429);
    }

    for (let i = 0; i < 5; i += 1) {
      const res = await request(app)
        .post("/api/v1/users/login")
        .set("X-Forwarded-For", `203.0.113.${i + 10}`)
        .send({
          email: "normalizedcustomer@example.com",
          password: "wrong-password"
        });
      expect(res.status).not.toBe(429);
    }

    // 11th attempt (regardless of casing or whitespace) hits 429
    const blocked = await request(app)
      .post("/api/v1/users/login")
      .set("X-Forwarded-For", "203.0.113.99")
      .send({
        email: "   NORMALIZEDCUSTOMER@EXAMPLE.COM ",
        password: "wrong-password"
      });

    expect(blocked.status).toBe(429);
    expect(blocked.body.error.code).toBe("AUTH_RATE_LIMIT_EXCEEDED");
  });

  it("6. handles missing or malformed identifier payload safely via IP fallback", async () => {
    const app = createApp();

    const resEmpty = await request(app)
      .post("/api/v1/users/login")
      .send({});

    expect(resEmpty.status).toBe(400); // Fails Zod schema validation
    expect(resEmpty.body.error.code).toBe("VALIDATION_ERROR");
  });

  it("7. successful customer login does not count as a failed attempt against account quota", async () => {
    const app = createApp();
    app.set("trust proxy", 1);

    const customerUser = {
      _id: "507f1f77bcf86cd799439011",
      name: "Legit Customer",
      email: "legitcustomer@example.com",
      role: "customer",
      isActive: true,
      password: "hashed-password"
    };

    // 3 successful logins from distinct IPs
    vi.spyOn(User, "findOne").mockReturnValue({
      select: vi.fn().mockResolvedValue(customerUser)
    });
    vi.spyOn(bcrypt, "compare").mockResolvedValue(true);

    for (let i = 0; i < 3; i += 1) {
      const successRes = await request(app)
        .post("/api/v1/users/login")
        .set("X-Forwarded-For", `192.0.2.${10 + i}`)
        .send({
          email: "legitcustomer@example.com",
          password: "correct-password"
        });
      expect(successRes.status).toBe(200);
    }

    // Now send 10 failed attempts from rotating IPs targeting the same account
    vi.spyOn(User, "findOne").mockReturnValue({
      select: vi.fn().mockResolvedValue(null)
    });
    vi.spyOn(bcrypt, "compare").mockResolvedValue(false);

    for (let i = 0; i < 10; i += 1) {
      const res = await request(app)
        .post("/api/v1/users/login")
        .set("X-Forwarded-For", `192.0.2.${20 + i}`)
        .send({
          email: "legitcustomer@example.com",
          password: "incorrect-password"
        });
      expect(res.status).toBe(401);
    }

    // The 11th failed attempt must be blocked with 429 AUTH_RATE_LIMIT_EXCEEDED
    const blockedRes = await request(app)
      .post("/api/v1/users/login")
      .set("X-Forwarded-For", "192.0.2.35")
      .send({
        email: "legitcustomer@example.com",
        password: "incorrect-password"
      });

    expect(blockedRes.status).toBe(429);
    expect(blockedRes.body.error.code).toBe("AUTH_RATE_LIMIT_EXCEEDED");
  });

  it("8. successful administrator login does not count as a failed attempt against admin quota", async () => {
    const app = createApp();
    app.set("trust proxy", 1);

    const adminUser = {
      _id: "507f1f77bcf86cd799439001",
      name: "Legit Admin",
      email: "legitadmin@example.com",
      role: "admin",
      isActive: true,
      password: "hashed-admin-password"
    };

    // 3 successful admin logins from distinct IPs
    vi.spyOn(User, "findOne").mockReturnValue({
      select: vi.fn().mockResolvedValue(adminUser)
    });
    vi.spyOn(bcrypt, "compare").mockResolvedValue(true);

    for (let i = 0; i < 3; i += 1) {
      const successRes = await request(app)
        .post("/api/v1/users/admin/login")
        .set("X-Forwarded-For", `198.51.100.${10 + i}`)
        .send({
          email: "legitadmin@example.com",
          password: "correct-admin-password"
        });
      expect(successRes.status).toBe(200);
    }

    // Now send 10 failed attempts from rotating IPs targeting the admin account
    vi.spyOn(User, "findOne").mockReturnValue({
      select: vi.fn().mockResolvedValue(null)
    });
    vi.spyOn(bcrypt, "compare").mockResolvedValue(false);

    for (let i = 0; i < 10; i += 1) {
      const res = await request(app)
        .post("/api/v1/users/admin/login")
        .set("X-Forwarded-For", `198.51.100.${20 + i}`)
        .send({
          email: "legitadmin@example.com",
          password: "wrong-admin-password"
        });
      expect(res.status).toBe(401);
    }

    // 11th failed attempt must be blocked with 429
    const blockedRes = await request(app)
      .post("/api/v1/users/admin/login")
      .set("X-Forwarded-For", "198.51.100.35")
      .send({
        email: "legitadmin@example.com",
        password: "wrong-admin-password"
      });

    expect(blockedRes.status).toBe(429);
    expect(blockedRes.body.error.code).toBe("AUTH_RATE_LIMIT_EXCEEDED");
  });

  it("9. failed attempts remain counted and are not erased by an intervening successful login", async () => {
    const app = createApp();
    app.set("trust proxy", 1);

    const customerUser = {
      _id: "507f1f77bcf86cd799439044",
      name: "Customer Nine",
      email: "customer9@example.com",
      role: "customer",
      isActive: true,
      password: "hashed-password"
    };

    // 5 failed attempts from rotating IPs
    vi.spyOn(User, "findOne").mockReturnValue({
      select: vi.fn().mockResolvedValue(null)
    });
    vi.spyOn(bcrypt, "compare").mockResolvedValue(false);

    for (let i = 0; i < 5; i += 1) {
      const res = await request(app)
        .post("/api/v1/users/login")
        .set("X-Forwarded-For", `203.0.113.${10 + i}`)
        .send({
          email: "customer9@example.com",
          password: "bad-password"
        });
      expect(res.status).toBe(401);
    }

    // 1 intervening successful login
    vi.spyOn(User, "findOne").mockReturnValue({
      select: vi.fn().mockResolvedValue(customerUser)
    });
    vi.spyOn(bcrypt, "compare").mockResolvedValue(true);

    const successRes = await request(app)
      .post("/api/v1/users/login")
      .set("X-Forwarded-For", "203.0.113.50")
      .send({
        email: "customer9@example.com",
        password: "good-password"
      });
    expect(successRes.status).toBe(200);

    // Prior 5 failures must NOT have been erased:
    // Sending 5 more failed attempts brings total failures to 10
    vi.spyOn(User, "findOne").mockReturnValue({
      select: vi.fn().mockResolvedValue(null)
    });
    vi.spyOn(bcrypt, "compare").mockResolvedValue(false);

    for (let i = 0; i < 5; i += 1) {
      const res = await request(app)
        .post("/api/v1/users/login")
        .set("X-Forwarded-For", `203.0.113.${60 + i}`)
        .send({
          email: "customer9@example.com",
          password: "bad-password"
        });
      expect(res.status).toBe(401);
    }

    // 11th total failure must trigger 429 AUTH_RATE_LIMIT_EXCEEDED
    const blockedRes = await request(app)
      .post("/api/v1/users/login")
      .set("X-Forwarded-For", "203.0.113.99")
      .send({
        email: "customer9@example.com",
        password: "bad-password"
      });

    expect(blockedRes.status).toBe(429);
    expect(blockedRes.body.error.code).toBe("AUTH_RATE_LIMIT_EXCEEDED");
  });

  it("10. a successful login completing after a concurrent failed attempt does not erase the failed attempt counter", async () => {
    const app = createApp();
    app.set("trust proxy", 1);

    const targetEmail = "concurrent@example.com";
    const validUser = {
      _id: "507f1f77bcf86cd799439055",
      name: "Concurrent User",
      email: targetEmail,
      role: "customer",
      isActive: true,
      password: "hashed-password"
    };

    vi.spyOn(User, "findOne").mockReturnValue({
      select: vi.fn().mockResolvedValue(validUser)
    });

    let resolveSuccessBcrypt;
    const successBcryptGate = new Promise((resolve) => {
      resolveSuccessBcrypt = resolve;
    });

    vi.spyOn(bcrypt, "compare").mockImplementation((pwd) => {
      if (pwd === "correct-pwd") {
        return successBcryptGate.then(() => true);
      }
      return Promise.resolve(false);
    });

    // Launch Request A (successful request) from IP 1; it pauses inside bcrypt.compare
    const requestAPromise = request(app)
      .post("/api/v1/users/login")
      .set("X-Forwarded-For", "192.0.2.100")
      .send({ email: targetEmail, password: "correct-pwd" });

    // Allow Request A to enter rate limiter and wait on gate
    await new Promise((r) => setTimeout(r, 25));

    // Launch Request B (failed attempt) from IP 2 while Request A is in-flight
    const requestBPromise = request(app)
      .post("/api/v1/users/login")
      .set("X-Forwarded-For", "192.0.2.101")
      .send({ email: targetEmail, password: "wrong-pwd" });

    // Request B completes immediately with 401
    const resB = await requestBPromise;
    expect(resB.status).toBe(401);

    // Release Request A to complete with 200 OK
    resolveSuccessBcrypt();
    const resA = await requestAPromise;
    expect(resA.status).toBe(200);

    // Request B's failed attempt must NOT have been erased:
    // With 1 failure already recorded, exactly 9 more failed attempts should be allowed before 429
    vi.spyOn(bcrypt, "compare").mockResolvedValue(false);
    for (let i = 0; i < 9; i += 1) {
      const res = await request(app)
        .post("/api/v1/users/login")
        .set("X-Forwarded-For", `192.0.2.${110 + i}`)
        .send({ email: targetEmail, password: "wrong-pwd" });
      expect(res.status).toBe(401);
    }

    // The next failed attempt (1 concurrent fail + 9 subsequent fails + 1 = 11th) must hit 429
    const blockedRes = await request(app)
      .post("/api/v1/users/login")
      .set("X-Forwarded-For", "192.0.2.199")
      .send({ email: targetEmail, password: "wrong-pwd" });

    expect(blockedRes.status).toBe(429);
    expect(blockedRes.body.error.code).toBe("AUTH_RATE_LIMIT_EXCEEDED");
  });
});
