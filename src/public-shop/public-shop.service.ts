import {
  BadRequestException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import {
  Prisma,
  ProductStatus,
  ShopOrderStatus,
  ShopPaymentMethod,
} from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { UsageService } from '../billing/usage.service';
import { TelegramService } from '../telegram/telegram.service';
import { ShopOrdersRealtimeService } from '../platform-shop-orders/shop-orders-realtime.service';
import { ShopCheckoutDto } from './dto/shop-checkout.dto';
import { PaymentLinkService } from './payment-link.service';
import {
  hashShopAccessToken,
  newShopAccessToken,
} from '../common/shop-access-token';
import {
  formatShopOrderInternalAlert,
  settleShopOrderAsSale,
  shopPaymentLabel,
  type ShopCartLine,
} from './shop-order-settlement';

@Injectable()
export class PublicShopService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly paymentLinks: PaymentLinkService,
    private readonly telegram: TelegramService,
    private readonly config: ConfigService,
    private readonly shopRealtime: ShopOrdersRealtimeService,
    private readonly usage: UsageService,
  ) {}

  private publicShopEnabled(): boolean {
    return (this.config.get<string>('PUBLIC_SHOP_ENABLED') ?? '')
      .trim()
      .toLowerCase() === 'true';
  }

  private async resolveCompany(slug: string) {
    if (!this.publicShopEnabled()) {
      throw new NotFoundException('Tienda no encontrada');
    }
    if (slug.trim().toLowerCase() === 'mi-narino-bonito') {
      throw new NotFoundException('Tienda no encontrada');
    }
    const company = await this.prisma.company.findFirst({
      where: {
        shopSlug: { equals: slug, mode: 'insensitive' },
        status: 'ACTIVE',
      },
      select: {
        id: true,
        name: true,
        shopSlug: true,
        phone: true,
        address: true,
      },
    });
    if (!company) {
      throw new NotFoundException('Tienda no encontrada');
    }
    return company;
  }

  async getCatalog(slug: string) {
    const company = await this.resolveCompany(slug);
    const isInternalCategory = (name: string | null | undefined) =>
      (name ?? '').trim().toUpperCase().startsWith('INVENTORY::');

    const [categories, products] = await Promise.all([
      this.prisma.productCategory.findMany({
        where: { companyId: company.id, active: true },
        orderBy: [{ sortOrder: 'asc' }, { name: 'asc' }],
        select: { id: true, name: true, slug: true, sortOrder: true },
      }),
      this.prisma.product.findMany({
        where: { companyId: company.id, status: ProductStatus.ACTIVE },
        orderBy: { name: 'asc' },
        select: {
          id: true,
          name: true,
          description: true,
          sku: true,
          salePrice: true,
          primaryImageUrl: true,
          categoryId: true,
          category: { select: { id: true, name: true, slug: true } },
        },
      }),
    ]);

    return {
      company: {
        id: company.id,
        name: company.name,
        slug: company.shopSlug,
        phone: company.phone,
        address: company.address,
      },
      categories: categories.filter((c) => !isInternalCategory(c.name)),
      products: products
        .filter((p) => !isInternalCategory(p.category?.name))
        .filter((p) => p.sku !== 'POS-OPEN' && p.sku !== 'POS-EXTRA')
        .map((p) => ({
        id: p.id,
        name: p.name,
        description: p.description,
        price: Number(p.salePrice.toString()),
        imageUrl: p.primaryImageUrl,
        categoryId: p.categoryId,
        category: p.category,
      })),
    };
  }

  private normalizePhone(raw: string): string {
    const digits = raw.replace(/\D/g, '');
    if (digits.length === 10 && digits.startsWith('3')) return digits;
    if (digits.length === 12 && digits.startsWith('57')) return digits.slice(2);
    throw new BadRequestException('Celular inválido (10 dígitos, Colombia).');
  }

  private async nextOrderCode(companyId: string): Promise<string> {
    const count = await this.prisma.shopOrder.count({ where: { companyId } });
    return `SHOP-${String(count + 1).padStart(5, '0')}`;
  }

  async checkout(slug: string, dto: ShopCheckoutDto) {
    const company = await this.resolveCompany(slug);
    await this.usage.assertWithinQuota(company.id);
    const phone = this.normalizePhone(dto.customerPhone);
    const paymentMethod = dto.paymentMethod ?? ShopPaymentMethod.NEQUI;

    const productIds = [...new Set(dto.items.map((i) => i.productId))];
    const dbProducts = await this.prisma.product.findMany({
      where: {
        companyId: company.id,
        id: { in: productIds },
        status: ProductStatus.ACTIVE,
      },
      select: { id: true, name: true, salePrice: true, sku: true },
    });
    const priceById = new Map(
      dbProducts.map((p) => [p.id, Number(p.salePrice.toString())]),
    );
    const hiddenSku = new Set(['POS-OPEN', 'POS-EXTRA']);

    const lines: ShopCartLine[] = [];
    let total = 0;
    for (const item of dto.items) {
      const product = dbProducts.find((p) => p.id === item.productId);
      if (!product || (product.sku && hiddenSku.has(product.sku))) {
        throw new BadRequestException(`Producto no disponible: ${item.productId}`);
      }
      const unitPrice = priceById.get(item.productId);
      if (unitPrice == null) {
        throw new BadRequestException(`Producto no disponible: ${item.productId}`);
      }
      if (item.quantity < 1) {
        throw new BadRequestException('Cantidad inválida');
      }
      const lineTotal = unitPrice * item.quantity;
      total += lineTotal;
      lines.push({
        productId: item.productId,
        productName:
          item.productName.trim() ||
          dbProducts.find((p) => p.id === item.productId)!.name,
        quantity: item.quantity,
        unitPrice,
      });
    }

    const orderCode = await this.nextOrderCode(company.id);
    const shopFront = this.config.get<string>('SHOP_FRONT_URL')?.trim();
    const payment =
      paymentMethod === ShopPaymentMethod.CASH
        ? {
            paymentRef: null,
            paymentLink: null,
            paymentInstructions:
              'Pagás en caja al recibir tu pedido (efectivo, Nequi o Bre-B).',
          }
        : this.paymentLinks.build(paymentMethod, {
            orderCode,
            totalCOP: total,
            customerPhone: phone,
            shopFrontUrl: shopFront
              ? `${shopFront.replace(/\/$/, '')}/#/tienda/pedido/${orderCode}`
              : undefined,
          });

    const expiresAt = new Date(Date.now() + 2 * 60 * 60 * 1000);
    const accessToken = newShopAccessToken();
    const order = await this.prisma.shopOrder.create({
      data: {
        companyId: company.id,
        orderCode,
        accessTokenHash: hashShopAccessToken(accessToken),
        status: ShopOrderStatus.PENDING,
        paymentMethod,
        customerName: dto.customerName?.trim() || null,
        customerPhone: phone,
        customerNotes: dto.customerNotes?.trim() || null,
        items: lines as unknown as Prisma.InputJsonValue,
        total: new Prisma.Decimal(Math.round(total)),
        paymentRef: payment.paymentRef,
        paymentLink: payment.paymentLink,
        paymentInstructions: payment.paymentInstructions,
        expiresAt,
      },
    });

    await this.telegram.sendInternalNotification(
      formatShopOrderInternalAlert({
        orderCode: order.orderCode,
        customerName: order.customerName,
        customerPhone: order.customerPhone,
        total: order.total,
        items: lines,
      }),
    );

    const formatted = this.formatOrder(order, company.name);
    this.shopRealtime.emitCreated(company.id, formatted);
    return { ...formatted, accessToken };
  }

  async getOrderByCode(slug: string, orderCode: string, token: string) {
    const company = await this.resolveCompany(slug);
    const accessToken = token?.trim();
    if (!accessToken) throw new NotFoundException('Pedido no encontrado');
    const order = await this.prisma.shopOrder.findFirst({
      where: {
        companyId: company.id,
        orderCode,
        accessTokenHash: hashShopAccessToken(accessToken),
      },
    });
    if (!order) throw new NotFoundException('Pedido no encontrado');
    return this.formatOrder(order, company.name);
  }

  async recordProviderPayment(input: {
    reference: string;
    status: string;
    transactionId?: string;
  }) {
    const orders = await this.prisma.shopOrder.findMany({
      where: { OR: [{ orderCode: input.reference }, { paymentRef: input.reference }] },
      select: { id: true, companyId: true, providerPaymentStatus: true },
    });
    if (orders.length !== 1) {
      return { updated: false, reason: orders.length === 0 ? 'not_found' : 'ambiguous' };
    }
    const order = orders[0];
    if (order.providerPaymentStatus === input.status) {
      return { updated: false, reason: 'duplicate', id: order.id };
    }
    await this.prisma.shopOrder.update({
      where: { id: order.id },
      data: { providerPaymentStatus: input.status.slice(0, 40) },
    });
    return { updated: true, id: order.id, status: input.status };
  }

  /** El navegador no puede marcar un pedido como pagado. */
  async confirmPayment(_orderId: string) {
    throw new BadRequestException(
      'El pago se confirma en caja cuando el pedido esté entregado.',
    );
  }

  private formatOrder(
    order: {
      id: string;
      orderCode: string;
      status: ShopOrderStatus;
      paymentMethod: ShopPaymentMethod;
      customerName: string | null;
      customerPhone: string;
      items: unknown;
      total: Prisma.Decimal;
      paymentRef: string | null;
      paymentLink: string | null;
      paymentInstructions: string | null;
      saleId: string | null;
      preparingAt?: Date | null;
      deliveredAt?: Date | null;
      createdAt: Date;
      paidAt: Date | null;
      expiresAt: Date | null;
    },
    companyName: string,
    extra?: {
      whatsappSent?: boolean;
      saleId?: string | null;
      saleCode?: string | null;
    },
  ) {
    return {
      id: order.id,
      orderCode: order.orderCode,
      status: order.status,
      paymentMethod: order.paymentMethod,
      paymentMethodLabel: shopPaymentLabel(order.paymentMethod),
      customerName: order.customerName,
      customerPhone: order.customerPhone,
      items: order.items,
      total: Number(order.total.toString()),
      totalCOP: order.total.toFixed(0),
      paymentRef: order.paymentRef,
      paymentLink: order.paymentLink,
      paymentInstructions: order.paymentInstructions,
      saleId: extra?.saleId ?? order.saleId,
      saleCode: extra?.saleCode ?? null,
      companyName,
      createdAt: order.createdAt.toISOString(),
      paidAt: order.paidAt?.toISOString() ?? null,
      preparingAt: order.preparingAt?.toISOString() ?? null,
      deliveredAt: order.deliveredAt?.toISOString() ?? null,
      expiresAt: order.expiresAt?.toISOString() ?? null,
      whatsappSent: extra?.whatsappSent,
    };
  }
}
