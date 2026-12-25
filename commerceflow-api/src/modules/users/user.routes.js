
import { Router } from "express";

import validate from "../../common/middleware/validate.middleware.js";
import authMiddleware from "../../common/middleware/auth.middleware.js";
import csrfMiddleware from "../../common/middleware/csrf.middleware.js";

import registerUser from "./user.controller.js";
import registerUserSchema from "./user.validator.js";

import loginUser from "./login-user.controller.js";
import adminLoginUser from "./admin-login-user.controller.js";
import adminMfaRoutes from "./admin-mfa.routes.js";
import loginUserSchema from "./login-user.validator.js";
import logoutUser from "./logout-user.controller.js";
import logoutAllUser from "./logout-all.controller.js";
import refreshToken from "./refresh-token.controller.js";
import refreshCsrfMiddleware from "./refresh-csrf.middleware.js";

import getProfile from "./profile.controller.js";
import getMe from "./get-me.controller.js";

import updateProfile from "./update-profile.controller.js";
import updateProfileSchema from "./update-profile.validator.js";

import changePassword from "./change-password.controller.js";
import changePasswordSchema from "./change-password.validator.js";

import {
  createAddressSchema,
  updateAddressSchema,
  addressIdSchema
} from "./address.validator.js";

import {
  createAddress,
  getAddresses,
  updateAddress,
  setDefaultAddress,
  deleteAddress
} from "./address.controller.js";

import {
  authRateLimitMiddleware,
  customerLoginRateLimitMiddleware,
  passwordChangeRateLimitMiddleware,
  registerRateLimitMiddleware,
  refreshRateLimitMiddleware,
  adminLoginRateLimitMiddleware
} from "../../common/middleware/auth-rate-limit.middleware.js";
const router = Router();

router.post(
  "/register",
  registerRateLimitMiddleware,
  validate(registerUserSchema),
  registerUser
);

router.post(
  "/login",
  customerLoginRateLimitMiddleware,
  validate(loginUserSchema),
  loginUser
);

router.post(
  "/admin/login",
  adminLoginRateLimitMiddleware,
  validate(loginUserSchema),
  adminLoginUser
);

router.use("/admin/mfa", adminMfaRoutes);

router.post(
  "/logout",
  logoutUser
);

router.post(
  "/logout-all",
  authMiddleware,
  csrfMiddleware,
  logoutAllUser
);

router.post(
  "/refresh",
  refreshRateLimitMiddleware,
  refreshCsrfMiddleware,
  refreshToken
);

router.get(
  "/profile",
  authMiddleware,
  getProfile
);

router.get(
  "/me",
  authMiddleware,
  getMe
);

router.patch(
  "/me",
  authMiddleware,
  csrfMiddleware,
  validate(updateProfileSchema),
  updateProfile
);

router.patch(
  "/me/password",
  authMiddleware,
  csrfMiddleware,
  passwordChangeRateLimitMiddleware,
  validate(changePasswordSchema),
  changePassword
);

router.post(
  "/me/addresses",
  authMiddleware,
  csrfMiddleware,
  validate(createAddressSchema),
  createAddress
);

router.get(
  "/me/addresses",
  authMiddleware,
  getAddresses
);

router.patch(
  "/me/addresses/:addressId",
  authMiddleware,
  csrfMiddleware,
  validate(updateAddressSchema),
  updateAddress
);

router.patch(
  "/me/addresses/:addressId/default",
  authMiddleware,
  csrfMiddleware,
  validate(addressIdSchema),
  setDefaultAddress
);

router.delete(
  "/me/addresses/:addressId",
  authMiddleware,
  csrfMiddleware,
  validate(addressIdSchema),
  deleteAddress
);

export default router;
