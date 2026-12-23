import {
  IsDateString,
  IsEnum,
  IsNumber,
  IsOptional,
  IsString,
  Matches,
  MaxLength,
  Min,
} from 'class-validator';
import { OperatingExpenseKind, PaymentStatus } from '@prisma/client';

export class CreateBillDto {
  @IsEnum(OperatingExpenseKind)
  kind!: OperatingExpenseKind;

  @IsNumber()
  @Min(0)
  amountCOP!: number;

  /** YYYY-MM or YYYY-MM-01 */
  @IsString()
  @Matches(/^\d{4}-\d{2}(-\d{2})?$/)
  expenseMonth!: string;

  @IsOptional()
  @IsString()
  @MaxLength(200)
  vendor?: string;

  @IsOptional()
  @IsDateString()
  dueDate?: string;

  @IsOptional()
  @IsDateString()
  paidAt?: string;

  @IsOptional()
  @IsString()
  @MaxLength(40)
  paymentMethod?: string;

  @IsOptional()
  @IsEnum(PaymentStatus)
  paymentStatus?: PaymentStatus;

  @IsOptional()
  @IsString()
  @MaxLength(2000)
  notes?: string;

  @IsOptional()
  @IsString()
  receiptImageDataUrl?: string;
}

export class UpdateBillDto {
  @IsOptional()
  @IsEnum(OperatingExpenseKind)
  kind?: OperatingExpenseKind;

  @IsOptional()
  @IsNumber()
  @Min(0)
  amountCOP?: number;

  @IsOptional()
  @IsString()
  @Matches(/^\d{4}-\d{2}(-\d{2})?$/)
  expenseMonth?: string;

  @IsOptional()
  @IsString()
  @MaxLength(200)
  vendor?: string | null;

  @IsOptional()
  @IsDateString()
  dueDate?: string | null;

  @IsOptional()
  @IsDateString()
  paidAt?: string | null;

  @IsOptional()
  @IsString()
  @MaxLength(40)
  paymentMethod?: string | null;

  @IsOptional()
  @IsEnum(PaymentStatus)
  paymentStatus?: PaymentStatus;

  @IsOptional()
  @IsString()
  @MaxLength(2000)
  notes?: string | null;

  @IsOptional()
  @IsString()
  receiptImageDataUrl?: string | null;
}
