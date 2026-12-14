import { Router } from "express";
import authMiddleware from "../../common/middleware/auth.middleware.js";
import authorize from "../../common/middleware/authorize.middleware.js";
import csrfMiddleware from "../../common/middleware/csrf.middleware.js";
import validate from "../../common/middleware/validate.middleware.js";
import {
  getAdminBanners,
  getBannerById,
  createBanner,
  updateBanner,
  updateBannerStatus,
  reorderBanners,
  uploadDesktopImage,
  uploadMobileImage,
  deleteBanner,
  serveBannerImage
} from "./banner.controller.js";
import {
  getAdminBannersSchema,
  bannerIdParamSchema,
  createBannerSchema,
  updateBannerSchema,
  updateBannerStatusSchema,
  reorderBannersSchema,
  uploadBannerImageSchema,
  bannerFilenameParamSchema
} from "./banner.validator.js";

const router = Router();

// Public banner image delivery endpoint (accessible without admin session for static img tags)
router.get("/images/:filename", validate(bannerFilenameParamSchema), serveBannerImage);

// Protect all admin banner endpoints with authentication, admin role authorization, and CSRF defense
router.use(authMiddleware);
router.use(authorize("admin"));
router.use(csrfMiddleware);

// List admin banners
router.get("/", validate(getAdminBannersSchema), getAdminBanners);

// Create banner
router.post("/", validate(createBannerSchema), createBanner);

// Reorder banners (must be registered before /:id)
router.patch("/reorder", validate(reorderBannersSchema), reorderBanners);

// Get single banner
router.get("/:id", validate(bannerIdParamSchema), getBannerById);

// Update banner fields
router.patch("/:id", validate(updateBannerSchema), updateBanner);

// Upload/replace desktop image
router.post("/:id/desktop-image", validate(uploadBannerImageSchema), uploadDesktopImage);

// Upload/replace mobile image
router.post("/:id/mobile-image", validate(uploadBannerImageSchema), uploadMobileImage);

// Toggle/update banner status
router.patch("/:id/status", validate(updateBannerStatusSchema), updateBannerStatus);

// Delete banner and clean up associated storage assets
router.delete("/:id", validate(bannerIdParamSchema), deleteBanner);

export default router;
