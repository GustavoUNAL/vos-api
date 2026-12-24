import {
  IsBoolean,
  IsEnum,
  IsInt,
  IsNotEmpty,
  IsNumber,
  IsOptional,
  IsString,
  Min,
  ValidateIf,
} from 'class-validator';
import { InventoryBehavior } from '@prisma/client';

export class UpdateInventoryItemDto {
  @IsString()
  @IsOptional()
  @IsNotEmpty()
  name?: string;

  @IsString()
  @IsOptional()
  categoryId?: string | null;

  @IsNumber()
  @IsOptional()
  @Min(0)
  quantity?: number;

  @IsBoolean()
  @IsOptional()
  asBottles?: boolean;

  @IsString()
  @IsOptional()
  @IsNotEmpty()
  unit?: string;

  @IsNumber()
  @IsOptional()
  @Min(0)
  unitCost?: number;

  @IsString()
  @IsOptional()
  lot?: string | null;

  @IsString()
  @IsOptional()
  supplier?: string | null;

  @IsNumber()
  @IsOptional()
  @Min(0)
  minStock?: number | null;

  @IsString()
  @IsOptional()
  expiresAt?: string | null;

  @ValidateIf((_, value) => value != null)
  @IsInt()
  @Min(1)
  shelfLifeDays?: number | null;

  @IsNumber()
  @IsOptional()
  @Min(1)
  bottleMl?: number | null;

  @IsString()
  @IsOptional()
  traceModifiedAt?: string | null;

  @IsString()
  @IsOptional()
  consumedAt?: string | null;

  @IsEnum(InventoryBehavior)
  @IsOptional()
  behavior?: InventoryBehavior;

  @IsBoolean()
  @IsOptional()
  active?: boolean;
}
