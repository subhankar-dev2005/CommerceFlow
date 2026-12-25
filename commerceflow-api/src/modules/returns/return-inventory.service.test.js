import { describe, it, expect, beforeEach, vi } from "vitest";
import mongoose from "mongoose";
import Product from "../products/product.model.js";
import { restoreReturnInventory } from "./return-inventory.service.js";

describe("return-inventory.service — changeToken and Inventory Restoration", () => {
  const returnId = "607f1f77bcf86cd799439001";
  const productId = "607f1f77bcf86cd799439011";
  const variantId = "var_return_blue_l";

  beforeEach(() => {
    vi.restoreAllMocks();
  });

  it("advances changeToken atomically during variant item inventory restoration", async () => {
    const returnDoc = {
      _id: returnId,
      items: [
        {
          productId,
          variantId,
          requestedQuantity: 2,
          inventoryRestored: false
        }
      ]
    };

    const findOneAndUpdateSpy = vi.spyOn(Product, "findOneAndUpdate").mockResolvedValue({
      _id: productId,
      stock: 12
    });

    const result = await restoreReturnInventory({ returnDoc });

    expect(result.success).toBe(true);
    expect(result.restoredCount).toBe(1);
    expect(findOneAndUpdateSpy).toHaveBeenCalledWith(
      {
        _id: productId,
        restorationKeys: { $ne: `ret_${returnId}_${productId}_${variantId}_0` },
        variants: {
          $elemMatch: {
            variantId
          }
        }
      },
      {
        $inc: { "variants.$.stock": 2 },
        $set: { changeToken: expect.stringMatching(/^[0-9a-fA-F]{24}$/) },
        $push: {
          restorationKeys: {
            $each: [`ret_${returnId}_${productId}_${variantId}_0`],
            $slice: -50
          }
        }
      },
      { new: true }
    );
  });

  it("advances changeToken atomically during simple product inventory restoration", async () => {
    const returnDoc = {
      _id: returnId,
      items: [
        {
          productId,
          variantId: null,
          requestedQuantity: 3,
          inventoryRestored: false
        }
      ]
    };

    const findOneAndUpdateSpy = vi.spyOn(Product, "findOneAndUpdate").mockResolvedValue({
      _id: productId,
      stock: 15
    });

    const result = await restoreReturnInventory({ returnDoc });

    expect(result.success).toBe(true);
    expect(result.restoredCount).toBe(1);
    expect(findOneAndUpdateSpy).toHaveBeenCalledWith(
      {
        _id: productId,
        restorationKeys: { $ne: `ret_${returnId}_${productId}_root_0` }
      },
      {
        $inc: { stock: 3 },
        $set: { changeToken: expect.stringMatching(/^[0-9a-fA-F]{24}$/) },
        $push: {
          restorationKeys: {
            $each: [`ret_${returnId}_${productId}_root_0`],
            $slice: -50
          }
        }
      },
      { new: true }
    );
  });

  it("advances changeToken during variant fallback restoration when restorationKeys is unrecorded", async () => {
    const returnDoc = {
      _id: returnId,
      items: [
        {
          productId,
          variantId,
          requestedQuantity: 1,
          inventoryRestored: false
        }
      ]
    };

    // First findOneAndUpdate with restorationKeys query returns null
    const findOneAndUpdateSpy = vi.spyOn(Product, "findOneAndUpdate")
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce({ _id: productId });

    vi.spyOn(Product, "findById").mockResolvedValue({
      _id: productId,
      restorationKeys: [],
      variants: [{ variantId, stock: 5 }]
    });

    const result = await restoreReturnInventory({ returnDoc });

    expect(result.success).toBe(true);
    expect(result.restoredCount).toBe(1);
    expect(findOneAndUpdateSpy).toHaveBeenCalledTimes(2);
    expect(findOneAndUpdateSpy).toHaveBeenNthCalledWith(
      2,
      {
        _id: productId,
        variants: {
          $elemMatch: {
            variantId
          }
        }
      },
      {
        $inc: { "variants.$.stock": 1 },
        $set: { changeToken: expect.stringMatching(/^[0-9a-fA-F]{24}$/) }
      },
      { new: true }
    );
  });

  it("advances changeToken during simple product fallback restoration when restorationKeys is unrecorded", async () => {
    const returnDoc = {
      _id: returnId,
      items: [
        {
          productId,
          variantId: null,
          requestedQuantity: 4,
          inventoryRestored: false
        }
      ]
    };

    vi.spyOn(Product, "findOneAndUpdate").mockResolvedValue(null);
    vi.spyOn(Product, "findById").mockResolvedValue({
      _id: productId,
      restorationKeys: []
    });
    const findByIdAndUpdateSpy = vi.spyOn(Product, "findByIdAndUpdate").mockResolvedValue({
      _id: productId,
      stock: 20
    });

    const result = await restoreReturnInventory({ returnDoc });

    expect(result.success).toBe(true);
    expect(result.restoredCount).toBe(1);
    expect(findByIdAndUpdateSpy).toHaveBeenCalledWith(
      productId,
      {
        $inc: { stock: 4 },
        $set: { changeToken: expect.stringMatching(/^[0-9a-fA-F]{24}$/) }
      },
      { new: true }
    );
  });

  it("refuses root stock fallback when variant subdocument is missing from product document", async () => {
    const returnDoc = {
      _id: returnId,
      items: [
        {
          productId,
          variantId: "non_existent_var",
          requestedQuantity: 1,
          inventoryRestored: false
        }
      ]
    };

    vi.spyOn(Product, "findOneAndUpdate").mockResolvedValue(null);
    vi.spyOn(Product, "findById").mockResolvedValue({
      _id: productId,
      restorationKeys: [],
      variants: [] // variant not present
    });
    const findByIdAndUpdateSpy = vi.spyOn(Product, "findByIdAndUpdate");

    const result = await restoreReturnInventory({ returnDoc });

    expect(result.success).toBe(false);
    expect(result.error?.code).toBe("VARIANT_SUBDOCUMENT_MISSING");
    expect(findByIdAndUpdateSpy).not.toHaveBeenCalled();
  });
});
