import { Router } from "express";
import authMiddleware from "../../common/middleware/auth.middleware.js";
import csrfMiddleware from "../../common/middleware/csrf.middleware.js";
import validate from "../../common/middleware/validate.middleware.js";
import {
  createReview,
  getReviews,
  updateReview,
  deleteReview
} from "./review.controller.js";
import {
  createReviewSchema,
  updateReviewSchema,
  reviewQuerySchema,
  reviewParamsSchema
} from "./review.validator.js";

const router = Router({ mergeParams: true });

router.post(
  "/",
  authMiddleware,
  csrfMiddleware,
  validate(createReviewSchema),
  createReview
);

router.get(
  "/",
  validate(reviewQuerySchema),
  getReviews
);

router.patch(
  "/:reviewId",
  authMiddleware,
  csrfMiddleware,
  validate(updateReviewSchema),
  updateReview
);

router.delete(
  "/:reviewId",
  authMiddleware,
  csrfMiddleware,
  validate(reviewParamsSchema),
  deleteReview
);

export default router;
