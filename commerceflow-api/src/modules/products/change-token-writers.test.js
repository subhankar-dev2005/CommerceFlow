import { describe, it, expect, vi, beforeEach } from "vitest";
import mongoose from "mongoose";
import Product from "./product.model.js";
import { createProduct } from "./product.controller.js";
import updateProduct from "./update-product.controller.js";
import deleteProduct from "./delete-product.controller.js";
import { updateAdminProductStatus } from "./admin-product.controller.js";
import { updateAdminCategory, deleteAdminCategory } from "./admin-category.controller.js";
import { createOrder } from "../orders/order.controller.js";
import { cancelOrderWithInventoryRestoration } from "../orders/order-cancellation.service.js";
import { compensateOrderRedemption } from "../orders/compensate-order-redemption.js";
import { restoreReturnInventory } from "../returns/return-inventory.service.js";
import { adjustInventoryStock } from "../inventory/admin-inventory.controller.js";
import { recalculateProductRating } from "../reviews/review.service.js";
import Order from "../orders/order.model.js";
import Address from "../users/address.model.js";
import Cart from "../cart/cart.model.js";
import InventoryAdjustment from "../inventory/inventory-adjustment.model.js";
import Review from "../reviews/review.model.js";
import AdminAuditLog from "../audit/admin-audit-log.model.js";

describe("Stage 2.3C Phase 1 — Comprehensive Change-Token Writer Instrumentation Matrix", () => {
  const productId = "607f1f77bcf86cd799439011";
  const variantId = "var_matrix_test_101";

  beforeEach(() => {
    vi.restoreAllMocks();
    vi.spyOn(AdminAuditLog, "create").mockResolvedValue({});
  });

  describe("Product Core Lifecycle Writers", () => {
    it("Writer Path 1 & 2: Product.model schema default assigns 24-char hex changeToken upon creation", async () => {
      const product = new Product({
        name: "Matrix Test Product",
        description: "Test description",
        price: 999,
        stock: 10,
        category: "Hardware"
      });
      await product.validate();

      expect(product.changeToken).toBeDefined();
      expect(product.changeToken).toMatch(/^[0-9a-fA-F]{24}$/);
    });

    it("Writer Path 3: updateProduct advances changeToken atomically in findByIdAndUpdate", async () => {
      vi.spyOn(Product, "findById").mockResolvedValue({
        _id: productId,
        name: "Original Name",
        price: 500,
        stock: 10,
        variants: []
      });
      const findByIdAndUpdateSpy = vi.spyOn(Product, "findByIdAndUpdate").mockResolvedValue({
        _id: productId,
        name: "Updated Name"
      });

      const req = {
        params: { id: productId },
        body: { name: "Updated Name" },
        requestId: "req-update-token"
      };
      const res = { status: vi.fn().mockReturnThis(), json: vi.fn() };
      const next = vi.fn();

      await updateProduct(req, res, next);

      expect(findByIdAndUpdateSpy).toHaveBeenCalledWith(
        productId,
        expect.objectContaining({
          name: "Updated Name",
          changeToken: expect.stringMatching(/^[0-9a-fA-F]{24}$/)
        }),
        { new: true, runValidators: true }
      );
    });

    it("Writer Path 4: deleteProduct advances changeToken atomically in findByIdAndUpdate during soft-delete", async () => {
      const findByIdAndUpdateSpy = vi.spyOn(Product, "findByIdAndUpdate").mockResolvedValue({
        _id: productId,
        isActive: false
      });

      const req = {
        params: { id: productId },
        requestId: "req-del-token"
      };
      const res = { status: vi.fn().mockReturnThis(), json: vi.fn() };
      const next = vi.fn();

      await deleteProduct(req, res, next);

      expect(findByIdAndUpdateSpy).toHaveBeenCalledWith(
        productId,
        expect.objectContaining({
          isActive: false,
          changeToken: expect.stringMatching(/^[0-9a-fA-F]{24}$/)
        }),
        { new: true }
      );
    });

    it("Writer Path 5: updateAdminProductStatus advances changeToken atomically in findByIdAndUpdate", async () => {
      const queryMock = {
        select: vi.fn().mockReturnThis(),
        lean: vi.fn().mockResolvedValue({ _id: productId, isActive: false })
      };
      const findByIdAndUpdateSpy = vi.spyOn(Product, "findByIdAndUpdate").mockReturnValue(queryMock);

      const req = {
        params: { id: productId },
        body: { isActive: false },
        requestId: "req-status-token"
      };
      const res = { status: vi.fn().mockReturnThis(), json: vi.fn() };
      const next = vi.fn();

      await updateAdminProductStatus(req, res, next);

      expect(findByIdAndUpdateSpy).toHaveBeenCalledWith(
        productId,
        expect.objectContaining({
          isActive: false,
          changeToken: expect.stringMatching(/^[0-9a-fA-F]{24}$/)
        }),
        { new: true, runValidators: true }
      );
    });
  });

  describe("Order Stock Reservation Writers", () => {
    it("Writer Path 8: createOrder advances changeToken atomically during variant stock deduction", async () => {
      const mockProduct = {
        _id: productId,
        name: "Test Variant Product",
        price: 500,
        stock: 10,
        isActive: true,
        variants: [{ variantId, sku: "TEST-SKU", stock: 10, price: 500, isActive: true }]
      };

      vi.spyOn(Address, "findOne").mockResolvedValue({
        _id: "607f1f77bcf86cd799439002",
        user: "607f1f77bcf86cd799439003"
      });
      vi.spyOn(Cart, "findOne").mockReturnValue({
        populate: vi.fn().mockResolvedValue({
          _id: "607f1f77bcf86cd799439004",
          user: "607f1f77bcf86cd799439003",
          items: [
            {
              product: mockProduct,
              variantId,
              quantity: 2,
              price: 500
            }
          ],
          save: vi.fn().mockResolvedValue(true)
        })
      });
      vi.spyOn(Product, "findOne").mockResolvedValue(mockProduct);
      vi.spyOn(Order, "create").mockResolvedValue({
        _id: "607f1f77bcf86cd799439005",
        checkoutCompensation: { restoredItems: [{ product: productId, variantId, deducted: false }] }
      });
      vi.spyOn(Order, "updateOne").mockResolvedValue({ acknowledged: true });
      vi.spyOn(Order, "findByIdAndUpdate").mockResolvedValue(true);

      const findOneAndUpdateSpy = vi.spyOn(Product, "findOneAndUpdate").mockResolvedValue({
        ...mockProduct,
        variants: [{ variantId, sku: "TEST-SKU", stock: 8, price: 500, isActive: true }]
      });

      const req = {
        body: { addressId: "607f1f77bcf86cd799439002" },
        user: { _id: "607f1f77bcf86cd799439003" },
        requestId: "req-order-variant"
      };
      const res = { status: vi.fn().mockReturnThis(), json: vi.fn() };
      const next = vi.fn();

      await createOrder(req, res, next);

      expect(findOneAndUpdateSpy).toHaveBeenCalledWith(
        expect.objectContaining({
          _id: productId,
          variants: {
            $elemMatch: expect.objectContaining({
              variantId,
              stock: { $gte: 2 }
            })
          }
        }),
        expect.objectContaining({
          $inc: { "variants.$.stock": -2 },
          $set: { changeToken: expect.stringMatching(/^[0-9a-fA-F]{24}$/) }
        }),
        { new: true }
      );
    });

    it("Writer Path 9: createOrder advances changeToken atomically during simple product stock deduction", async () => {
      const mockProduct = {
        _id: productId,
        name: "Test Simple Product",
        price: 300,
        stock: 10,
        isActive: true,
        variants: []
      };

      vi.spyOn(Address, "findOne").mockResolvedValue({
        _id: "607f1f77bcf86cd799439002",
        user: "607f1f77bcf86cd799439003"
      });
      vi.spyOn(Cart, "findOne").mockReturnValue({
        populate: vi.fn().mockResolvedValue({
          _id: "607f1f77bcf86cd799439004",
          user: "607f1f77bcf86cd799439003",
          items: [
            {
              product: mockProduct,
              quantity: 3,
              price: 300
            }
          ],
          save: vi.fn().mockResolvedValue(true)
        })
      });
      vi.spyOn(Product, "findOne").mockResolvedValue(mockProduct);
      vi.spyOn(Order, "create").mockResolvedValue({
        _id: "607f1f77bcf86cd799439005",
        checkoutCompensation: { restoredItems: [{ product: productId, deducted: false }] }
      });
      vi.spyOn(Order, "updateOne").mockResolvedValue({ acknowledged: true });
      vi.spyOn(Order, "findByIdAndUpdate").mockResolvedValue(true);

      const findOneAndUpdateSpy = vi.spyOn(Product, "findOneAndUpdate").mockResolvedValue({
        ...mockProduct,
        stock: 7
      });

      const req = {
        body: { addressId: "607f1f77bcf86cd799439002" },
        user: { _id: "607f1f77bcf86cd799439003" },
        requestId: "req-order-simple"
      };
      const res = { status: vi.fn().mockReturnThis(), json: vi.fn() };
      const next = vi.fn();

      await createOrder(req, res, next);

      expect(findOneAndUpdateSpy).toHaveBeenCalledWith(
        expect.objectContaining({
          _id: productId,
          stock: { $gte: 3 }
        }),
        expect.objectContaining({
          $inc: { stock: -3 },
          $set: { changeToken: expect.stringMatching(/^[0-9a-fA-F]{24}$/) }
        }),
        { new: true }
      );
    });
  });

  describe("Order Cancellation Writers", () => {
    it("Writer Path 10: cancelOrderWithInventoryRestoration advances changeToken during variant stock restoration", async () => {
      const mockSession = {
        withTransaction: vi.fn(async (fn) => fn()),
        endSession: vi.fn().mockResolvedValue(undefined)
      };
      vi.spyOn(mongoose, "startSession").mockResolvedValue(mockSession);
      vi.spyOn(mongoose.connection, "readyState", "get").mockReturnValue(1);

      const mockOrder = {
        _id: "607f1f77bcf86cd799439005",
        status: "pending",
        user: "607f1f77bcf86cd799439003",
        items: [{ product: productId, variantId, quantity: 2 }]
      };

      vi.spyOn(Order, "findById").mockResolvedValue(mockOrder);
      vi.spyOn(Order, "findOneAndUpdate").mockResolvedValue(mockOrder);

      const findOneAndUpdateSpy = vi.spyOn(Product, "findOneAndUpdate").mockResolvedValue({
        _id: productId,
        variants: [{ variantId, stock: 12 }]
      });

      await cancelOrderWithInventoryRestoration({
        orderId: "607f1f77bcf86cd799439005",
        actor: "customer",
        userId: "607f1f77bcf86cd799439003",
        reason: "customer_requested"
      });

      expect(findOneAndUpdateSpy).toHaveBeenCalledWith(
        expect.objectContaining({
          _id: productId,
          variants: {
            $elemMatch: { variantId }
          }
        }),
        expect.objectContaining({
          $inc: { "variants.$.stock": 2 },
          $set: { changeToken: expect.stringMatching(/^[0-9a-fA-F]{24}$/) }
        }),
        expect.objectContaining({ new: true })
      );
    });

    it("Writer Path 11: cancelOrderWithInventoryRestoration advances changeToken during simple product stock restoration", async () => {
      const mockSession = {
        withTransaction: vi.fn(async (fn) => fn()),
        endSession: vi.fn().mockResolvedValue(undefined)
      };
      vi.spyOn(mongoose, "startSession").mockResolvedValue(mockSession);
      vi.spyOn(mongoose.connection, "readyState", "get").mockReturnValue(1);

      const mockOrder = {
        _id: "607f1f77bcf86cd799439005",
        status: "pending",
        user: "607f1f77bcf86cd799439003",
        items: [{ product: productId, variantId: null, quantity: 5 }]
      };

      vi.spyOn(Order, "findById").mockResolvedValue(mockOrder);
      vi.spyOn(Order, "findOneAndUpdate").mockResolvedValue(mockOrder);

      const findByIdAndUpdateSpy = vi.spyOn(Product, "findByIdAndUpdate").mockResolvedValue({
        _id: productId,
        stock: 25
      });

      await cancelOrderWithInventoryRestoration({
        orderId: "607f1f77bcf86cd799439005",
        actor: "customer",
        userId: "607f1f77bcf86cd799439003",
        reason: "customer_requested"
      });

      expect(findByIdAndUpdateSpy).toHaveBeenCalledWith(
        productId,
        expect.objectContaining({
          $inc: { stock: 5 },
          $set: { changeToken: expect.stringMatching(/^[0-9a-fA-F]{24}$/) }
        }),
        expect.anything()
      );
    });
  });

  describe("Inventory Manual Adjustment Writers", () => {
    it("Writer Path 24: adjustInventoryStock advances changeToken during variant stock adjustment", async () => {
      vi.spyOn(Product, "findById").mockResolvedValue({
        _id: productId,
        name: "Adjustment Product",
        variants: [{ variantId, stock: 10 }]
      });
      const findOneAndUpdateSpy = vi.spyOn(Product, "findOneAndUpdate").mockResolvedValue({
        _id: productId,
        variants: [{ variantId, stock: 15 }]
      });
      vi.spyOn(InventoryAdjustment, "create").mockResolvedValue({ _id: "adj1" });

      const req = {
        body: {
          productId,
          variantId,
          adjustment: 5,
          reason: "received_shipment",
          note: "Stock addition"
        },
        user: { _id: "607f1f77bcf86cd799439001", email: "admin@example.com", role: "admin" },
        requestId: "req-adj-variant"
      };
      const res = { status: vi.fn().mockReturnThis(), json: vi.fn() };
      const next = vi.fn();

      await adjustInventoryStock(req, res, next);

      expect(findOneAndUpdateSpy).toHaveBeenCalledWith(
        expect.objectContaining({ _id: productId }),
        expect.objectContaining({
          $inc: { "variants.$.stock": 5 },
          $set: { changeToken: expect.stringMatching(/^[0-9a-fA-F]{24}$/) }
        }),
        { new: true }
      );
    });

    it("Writer Path 25: adjustInventoryStock advances changeToken during simple product stock adjustment", async () => {
      vi.spyOn(Product, "findById").mockResolvedValue({
        _id: productId,
        name: "Simple Product",
        stock: 20,
        variants: []
      });
      const findOneAndUpdateSpy = vi.spyOn(Product, "findOneAndUpdate").mockResolvedValue({
        _id: productId,
        stock: 28
      });
      vi.spyOn(InventoryAdjustment, "create").mockResolvedValue({ _id: "adj1" });

      const req = {
        body: {
          productId,
          adjustment: 8,
          reason: "received_shipment",
          note: "Stock addition"
        },
        user: { _id: "607f1f77bcf86cd799439001", email: "admin@example.com", role: "admin" },
        requestId: "req-adj-simple"
      };
      const res = { status: vi.fn().mockReturnThis(), json: vi.fn() };
      const next = vi.fn();

      await adjustInventoryStock(req, res, next);

      expect(findOneAndUpdateSpy).toHaveBeenCalledWith(
        expect.objectContaining({ _id: productId }),
        expect.objectContaining({
          $inc: { stock: 8 },
          $set: { changeToken: expect.stringMatching(/^[0-9a-fA-F]{24}$/) }
        }),
        { new: true }
      );
    });
  });

  describe("Review Rating Metrics Recalculation Writer", () => {
    it("Writer Path 26: recalculateProductRating advances changeToken during rating metrics aggregation", async () => {
      vi.spyOn(Product, "exists").mockResolvedValue({ _id: productId });
      vi.spyOn(Review, "aggregate").mockResolvedValue([
        { _id: productId, ratingAverage: 4.67, ratingCount: 3 }
      ]);
      const findByIdAndUpdateSpy = vi.spyOn(Product, "findByIdAndUpdate").mockResolvedValue({
        _id: productId,
        ratingAverage: 4.67,
        ratingCount: 3
      });

      const result = await recalculateProductRating(productId);

      expect(result.ratingAverage).toBe(4.67);
      expect(result.ratingCount).toBe(3);
      expect(findByIdAndUpdateSpy).toHaveBeenCalledWith(
        expect.anything(),
        expect.objectContaining({
          $set: expect.objectContaining({
            ratingAverage: 4.67,
            ratingCount: 3,
            changeToken: expect.stringMatching(/^[0-9a-fA-F]{24}$/)
          })
        }),
        { new: true }
      );
    });
  });

  describe("Category Bulk Mutation Writers (Resolved Blockers B-01 & B-02)", () => {
    it("Writer Path B-01: updateAdminCategory generates unique per-document changeToken for each affected product", async () => {
      const mockProducts = [
        { _id: "607f1f77bcf86cd799439001" },
        { _id: "607f1f77bcf86cd799439002" }
      ];

      vi.spyOn(Product, "countDocuments").mockImplementation(async (query) => {
        if (query.category?.$regex) return 0;
        return 2;
      });

      vi.spyOn(Product, "find").mockReturnValue({
        select: vi.fn().mockReturnThis(),
        lean: vi.fn().mockReturnValue({
          cursor: vi.fn().mockReturnValue(mockProducts)
        })
      });

      const bulkWriteSpy = vi.spyOn(Product, "bulkWrite").mockResolvedValue({
        matchedCount: 2,
        modifiedCount: 2
      });

      const req = {
        params: { name: "Electronics" },
        body: { newName: "Consumer Tech" },
        requestId: "req-cat-rename"
      };
      const res = { status: vi.fn().mockReturnThis(), json: vi.fn() };
      const next = vi.fn();

      await updateAdminCategory(req, res, next);

      expect(bulkWriteSpy).toHaveBeenCalledTimes(1);
      const [ops] = bulkWriteSpy.mock.calls[0];
      expect(ops).toHaveLength(2);

      const tokens = new Set();
      for (const op of ops) {
        expect(op.updateOne.filter).toEqual({
          _id: expect.anything(),
          category: "Electronics"
        });
        expect(op.updateOne.update.$set.category).toBe("Consumer Tech");
        expect(op.updateOne.update.$set.changeToken).toMatch(/^[0-9a-fA-F]{24}$/);
        tokens.add(op.updateOne.update.$set.changeToken);
      }
      expect(tokens.size).toBe(2);
    });

    it("Writer Path B-02: deleteAdminCategory cascade=true generates unique per-document changeToken", async () => {
      const mockProducts = [
        { _id: "607f1f77bcf86cd799439001" },
        { _id: "607f1f77bcf86cd799439002" }
      ];

      vi.spyOn(Product, "countDocuments").mockResolvedValue(2);
      vi.spyOn(Product, "find").mockReturnValue({
        select: vi.fn().mockReturnThis(),
        lean: vi.fn().mockReturnValue({
          cursor: vi.fn().mockReturnValue(mockProducts)
        })
      });

      const bulkWriteSpy = vi.spyOn(Product, "bulkWrite").mockResolvedValue({
        matchedCount: 2,
        modifiedCount: 2
      });

      const req = {
        params: { name: "OldCategory" },
        query: { cascade: "true" },
        requestId: "req-cat-del"
      };
      const res = { status: vi.fn().mockReturnThis(), json: vi.fn() };
      const next = vi.fn();

      await deleteAdminCategory(req, res, next);

      expect(bulkWriteSpy).toHaveBeenCalledTimes(1);
      const [ops] = bulkWriteSpy.mock.calls[0];
      expect(ops).toHaveLength(2);

      const tokens = new Set();
      for (const op of ops) {
        expect(op.updateOne.filter).toEqual({
          _id: expect.anything(),
          category: "OldCategory"
        });
        expect(op.updateOne.update.$set.category).toBe("Uncategorized");
        expect(op.updateOne.update.$set.changeToken).toMatch(/^[0-9a-fA-F]{24}$/);
        tokens.add(op.updateOne.update.$set.changeToken);
      }
      expect(tokens.size).toBe(2);
    });
  });

  describe("Order Redemption Compensation Writers (Resolved Blockers W-10 to W-17)", () => {
    it("Writer Path W-14 & W-15: compensateOrderRedemption advances changeToken for variant and simple items", async () => {
      const deductedItems = [
        {
          product: productId,
          variantId,
          quantity: 2
        },
        {
          product: "607f1f77bcf86cd799439012",
          variantId: null,
          quantity: 1
        }
      ];

      const findOneAndUpdateSpy = vi.spyOn(Product, "findOneAndUpdate").mockResolvedValue({
        _id: productId
      });

      await compensateOrderRedemption({ deductedItems });

      expect(findOneAndUpdateSpy).toHaveBeenCalledTimes(2);

      // Verify variant call
      expect(findOneAndUpdateSpy).toHaveBeenNthCalledWith(
        1,
        expect.objectContaining({
          _id: productId,
          variants: { $elemMatch: { variantId } }
        }),
        expect.objectContaining({
          $inc: { "variants.$.stock": 2 },
          $set: { changeToken: expect.stringMatching(/^[0-9a-fA-F]{24}$/) }
        }),
        { new: true }
      );

      // Verify simple product call
      expect(findOneAndUpdateSpy).toHaveBeenNthCalledWith(
        2,
        expect.objectContaining({
          _id: "607f1f77bcf86cd799439012"
        }),
        expect.objectContaining({
          $inc: { stock: 1 },
          $set: { changeToken: expect.stringMatching(/^[0-9a-fA-F]{24}$/) }
        }),
        { new: true }
      );
      expect(deductedItems[0].restored).toBe(true);
      expect(deductedItems[1].restored).toBe(true);
    });
  });
});
