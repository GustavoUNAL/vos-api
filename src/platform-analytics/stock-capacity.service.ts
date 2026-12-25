import { Injectable } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import type { TenantContext } from '../tenant/tenant.types';
import { isHotDogProductName, unitsFromStock } from './stock-capacity.math';

type CapacityIngredient = {
  inventoryItemId: string;
  name: string;
  unit: string;
  stock: number;
  needPerUnit: number;
  possibleUnits: number;
  limiting: boolean;
};

type CapacityProduct = {
  productId: string;
  productName: string;
  salePriceCOP: number;
  recipeYield: number;
  possibleUnits: number;
  potentialSalesCOP: number;
  missingRecipe: boolean;
  limitingNames: string[];
  ingredients: CapacityIngredient[];
};

@Injectable()
export class StockCapacityService {
  constructor(private readonly prisma: PrismaService) {}

  async getHotDogCapacity(tenant: TenantContext) {
    const products = await this.prisma.product.findMany({
      where: {
        companyId: tenant.companyId,
        status: 'ACTIVE',
      },
      include: {
        recipe: {
          include: {
            ingredients: {
              orderBy: { sortOrder: 'asc' },
              include: {
                inventoryItem: {
                  select: { id: true, name: true, quantity: true, unit: true },
                },
              },
            },
          },
        },
      },
      orderBy: { name: 'asc' },
    });

    const hotDogs = products.filter((product) =>
      isHotDogProductName(product.name),
    );

    const plans: CapacityProduct[] = hotDogs.map((product) => {
      const salePriceCOP = Math.round(Number(product.salePrice) || 0);
      const recipe = product.recipe;
      if (!recipe || recipe.ingredients.length === 0) {
        return {
          productId: product.id,
          productName: product.name,
          salePriceCOP,
          recipeYield: 1,
          possibleUnits: 0,
          potentialSalesCOP: 0,
          missingRecipe: true,
          limitingNames: [],
          ingredients: [],
        };
      }

      const recipeYield = Number(recipe.recipeYield) || 1;
      const ingredients: CapacityIngredient[] = recipe.ingredients.map((ing) => {
        const needPerUnit = Number(ing.quantity) / recipeYield;
        const stock = Number(ing.inventoryItem.quantity) || 0;
        return {
          inventoryItemId: ing.inventoryItem.id,
          name: ing.inventoryItem.name,
          unit: ing.unit || ing.inventoryItem.unit,
          stock,
          needPerUnit,
          possibleUnits: unitsFromStock(stock, needPerUnit),
          limiting: false,
        };
      });

      const possibleUnits = ingredients.reduce(
        (min, row) => Math.min(min, row.possibleUnits),
        ingredients[0]?.possibleUnits ?? 0,
      );
      for (const row of ingredients) {
        row.limiting = row.possibleUnits === possibleUnits;
      }
      ingredients.sort((a, b) => {
        if (a.possibleUnits !== b.possibleUnits) {
          return a.possibleUnits - b.possibleUnits;
        }
        return a.name.localeCompare(b.name, 'es');
      });

      return {
        productId: product.id,
        productName: product.name,
        salePriceCOP,
        recipeYield,
        possibleUnits,
        potentialSalesCOP: possibleUnits * salePriceCOP,
        missingRecipe: false,
        limitingNames: ingredients
          .filter((row) => row.limiting)
          .map((row) => row.name),
        ingredients,
      };
    });

    plans.sort((a, b) => {
      if (a.missingRecipe !== b.missingRecipe) return a.missingRecipe ? 1 : -1;
      return b.possibleUnits - a.possibleUnits;
    });

    return {
      asOf: new Date().toISOString(),
      products: plans,
    };
  }
}
