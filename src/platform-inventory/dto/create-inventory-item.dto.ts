import {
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

export class CreateInventoryItemDto {
  @IsString()
  @IsNotEmpty()
  name!: string;

  @IsString()
  @IsOptional()
  categoryId?: string;

  @IsNumber()
  @Min(0)
  quantity!: number;

  @IsString()
  @IsNotEmpty()
  unit!: string;

  @IsNumber()
  @Min(0)
  unitCost!: number;

  @IsString()
  @IsOptional()
  lot?: string;

  @IsString()
  @IsOptional()
  supplier?: string;

  @IsNumber()
  @IsOptional()
  @Min(0)
  minStock?: number;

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
  bottleMl?: number;

  @IsEnum(InventoryBehavior)
  @IsOptional()
  behavior?: InventoryBehavior;
}
