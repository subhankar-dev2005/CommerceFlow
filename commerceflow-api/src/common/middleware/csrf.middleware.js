import AppError from "../errors/app-error.js";
import { env } from "../../config/env.js";
import { AUTH_COOKIE_NAME, REFRESH_COOKIE_NAME } from "../../config/cookie.js";
import { parseCookies } from "../../utils/parse-cookies.js";

const SAFE_METHODS = new Set(["GET", "HEAD", "OPTIONS"]);

/**
 * Explicit, narrowly scoped loopback origins trusted ONLY in development and test environments.
 * Strictly omitted and disallowed in staging and production environments.
 */
export const DEV_TEST_LOOPBACK_ORIGINS = Object.freeze([
  "http://localhost:3000",
  "http://127.0.0.1:3000",
  "http://localhost:5173",
  "http://127.0.0.1:5173"
]);

/**
 * Normalizes and parses an origin string into a lowercase WHATWG origin (scheme + host + port).
 * Rejects opaque origins ("null"), invalid URLs, non-http/https protocols, credentials, and empty strings.
 *
 * @param {string|undefined|null} originStr
 * @returns {string|null}
 */
export function extractNormalizedOrigin(originStr) {
  if (!originStr || typeof originStr !== "string") return null;
  const trimmed = originStr.trim();
  if (!trimmed || trimmed === "null") return null;
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return null;
    if (parsed.username || parsed.password) return null;
    if (parsed.origin === "null") return null;
    return parsed.origin.toLowerCase();
  } catch {
    return null;
  }
}

/**
 * Normalizes and parses the origin component from a Referer header URL.
 * Rejects opaque origins ("null"), invalid URLs, non-http/https protocols, credentials, and empty strings.
 *
 * @param {string|undefined|null} refererStr
 * @returns {string|null}
 */
export function extractOriginFromReferer(refererStr) {
  if (!refererStr || typeof refererStr !== "string") return null;
  const trimmed = refererStr.trim();
  if (!trimmed || trimmed === "null") return null;
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return null;
    if (parsed.username || parsed.password) return null;
    if (parsed.origin === "null") return null;
    return parsed.origin.toLowerCase();
  } catch {
    return null;
  }
}

/**
 * Resolves the set of trusted origins from explicitly configured HTTP(S) origins.
 *
 * Security policy:
 * - Production & Staging: strictly limited to explicitly configured origins (env.CORS_ORIGIN).
 * - Development & Test: includes explicitly configured origins PLUS standard loopback origins
 *   (DEV_TEST_LOOPBACK_ORIGINS) to support local Vite/React developer tooling.
 * - Request-supplied headers (Host, X-Forwarded-Host, X-Forwarded-Proto) are NEVER consulted
 *   or added to the trusted origins set, eliminating Host-Header Poisoning vectors.
 *
 * @param {import("express").Request} [req]
 * @param {object} [options]
 * @param {string[]|string|null} [options.configuredOrigins]
 * @param {string} [options.nodeEnv]
 * @returns {Set<string>}
 */
export function getTrustedOrigins(req, options = {}) {
  const configured =
    options.configuredOrigins ??
    (req?.app?.get && req.app.get("corsOrigin")) ??
    env.CORS_ORIGIN;
  const currentEnv = options.nodeEnv ?? env.NODE_ENV;

  const trusted = new Set();

  if (Array.isArray(configured)) {
    for (const item of configured) {
      const norm = extractNormalizedOrigin(item);
      if (norm) trusted.add(norm);
    }
  } else if (typeof configured === "string" && configured.trim()) {
    for (const item of configured.split(",")) {
      const norm = extractNormalizedOrigin(item);
      if (norm) trusted.add(norm);
    }
  }

  // Explicit, narrowly scoped development and test loopback policy
  // Strictly disallowed in production and staging
  if (currentEnv === "development" || currentEnv === "test") {
    for (const devOrigin of DEV_TEST_LOOPBACK_ORIGINS) {
      const norm = extractNormalizedOrigin(devOrigin);
      if (norm) trusted.add(norm);
    }
  }

  return trusted;
}

/**
 * Determines whether the incoming request contains an ambient session cookie
 * (e.g. auth_token or refresh_token).
 *
 * @param {import("express").Request} req
 * @returns {boolean}
 */
export function hasSessionCookie(req) {
  if (req.cookies) {
    if (typeof req.cookies[AUTH_COOKIE_NAME] === "string" && req.cookies[AUTH_COOKIE_NAME].trim()) {
      return true;
    }
    if (typeof req.cookies[REFRESH_COOKIE_NAME] === "string" && req.cookies[REFRESH_COOKIE_NAME].trim()) {
      return true;
    }
  }

  if (req.headers?.cookie) {
    const parsed = parseCookies(req.headers.cookie);
    if (typeof parsed[AUTH_COOKIE_NAME] === "string" && parsed[AUTH_COOKIE_NAME].trim()) {
      return true;
    }
    if (typeof parsed[REFRESH_COOKIE_NAME] === "string" && parsed[REFRESH_COOKIE_NAME].trim()) {
      return true;
    }
  }

  return false;
}

/**
 * Centralized Cross-Site Request Forgery (CSRF) defense middleware.
 *
 * Defends cookie-authenticated state-changing customer mutations (POST, PUT, PATCH, DELETE)
 * against CSRF via:
 * 1. Request-Origin Validation (Origin header, falling back to Referer) against explicitly trusted origins.
 * 2. Custom Client-Identification Header Enforcement (X-CommerceFlow-Client: web).
 *
 * Preserves compatibility for non-browser/CLI clients authenticating solely via Authorization: Bearer
 * when no ambient session cookie is present.
 */
export function csrfMiddleware(req, res, next) {
  // 1. Safe HTTP methods (GET, HEAD, OPTIONS) are read-only and not blocked by mutation policy
  const method = (req.method || "").toUpperCase();
  if (SAFE_METHODS.has(method)) {
    return next();
  }

  const authCookiePresent = hasSessionCookie(req);
  const bearerPresent = Boolean(
    req.headers?.authorization && req.headers.authorization.startsWith("Bearer ")
  );

  // A request using only Authorization: Bearer authentication, with no session-authentication
  // cookie present, retains existing API compatibility for non-browser/CLI clients.
  if (bearerPresent && !authCookiePresent) {
    return next();
  }

  // If request has neither a session cookie nor a Bearer token (e.g. unauthenticated mutation
  // without cookies), bypass CSRF checks. If the endpoint requires authentication, authMiddleware
  // will handle rejecting it with AUTH_TOKEN_REQUIRED.
  if (!authCookiePresent) {
    return next();
  }

  // At this point, the request relies on ambient session cookies (or sends a session cookie alongside Bearer).
  // Enforce strict Origin / Referer validation and custom client header enforcement.

  // 2. Origin / Referer Validation
  const rawOrigin = req.headers.origin;
  const rawReferer = req.headers.referer;
  const trustedOrigins = getTrustedOrigins(req);

  if (rawOrigin !== undefined) {
    const parsedOrigin = extractNormalizedOrigin(rawOrigin);
    if (!parsedOrigin || !trustedOrigins.has(parsedOrigin)) {
      return next(
        new AppError(
          "Cross-origin request rejected by security policy",
          403,
          [],
          "CSRF_ORIGIN_INVALID"
        )
      );
    }
  } else if (rawReferer !== undefined) {
    const parsedRefererOrigin = extractOriginFromReferer(rawReferer);
    if (!parsedRefererOrigin) {
      return next(
        new AppError(
          "Invalid referer header",
          403,
          [],
          "CSRF_REFERER_INVALID"
        )
      );
    }
    if (!trustedOrigins.has(parsedRefererOrigin)) {
      return next(
        new AppError(
          "Cross-origin referer rejected by security policy",
          403,
          [],
          "CSRF_ORIGIN_INVALID"
        )
      );
    }
  } else {
    // Both Origin and Referer are absent
    return next(
      new AppError(
        "Missing request origin or referer",
        403,
        [],
        "CSRF_ORIGIN_INVALID"
      )
    );
  }

  // 3. Custom Client Header Validation
  // Requires X-CommerceFlow-Client: web (case-insensitive header name)
  const clientHeader = req.get("x-commerceflow-client");
  if (!clientHeader) {
    return next(
      new AppError(
        "Missing required client header (X-CommerceFlow-Client: web)",
        403,
        [],
        "CSRF_HEADER_MISSING"
      )
    );
  }

  if (clientHeader.trim().toLowerCase() !== "web") {
    return next(
      new AppError(
        "Invalid client header value",
        403,
        [],
        "CSRF_HEADER_INVALID"
      )
    );
  }

  next();
}

export default csrfMiddleware;
