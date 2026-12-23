import {
  CanActivate,
  ExecutionContext,
  ForbiddenException,
  Injectable,
  UnauthorizedException,
} from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import type { JwtPayload } from '../auth/jwt.types';
import {
  readOnlyPermissions,
  resolveTenantCompanyId,
  supportWriteStillValid,
} from '../common/security-policy';
import type { TenantContext } from './tenant.types';
import { assertCanAccessMainCompany } from '../common/main-privacy';

@Injectable()
export class TenantGuard implements CanActivate {
  constructor(private readonly prisma: PrismaService) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const req = context.switchToHttp().getRequest<{
      user?: JwtPayload;
      headers: Record<string, string | string[] | undefined>;
      tenant?: TenantContext;
    }>();

    const jwtUser = req.user;
    if (!jwtUser?.sub) {
      throw new UnauthorizedException('Sesión inválida');
    }

    const headerCompany = req.headers['x-company-id'];
    const resolved = resolveTenantCompanyId({
      tokenCompanyId: jwtUser.companyId,
      headerCompanyId: typeof headerCompany === 'string' ? headerCompany : '',
    });
    if (!resolved.ok) {
      throw new ForbiddenException(
        resolved.code === 'mismatch'
          ? 'La empresa de la cabecera no coincide con la sesión. Cambiá de empresa desde el acceso autorizado.'
          : 'Seleccione una empresa',
      );
    }
    const companyId = resolved.companyId;
    assertCanAccessMainCompany(companyId, jwtUser.email);

    const membership = await this.prisma.companyMember.findFirst({
      where: {
        companyId,
        userId: jwtUser.sub,
        status: 'ACTIVE',
      },
      include: {
        company: { select: { id: true, name: true, status: true } },
        memberRoles: {
          include: {
            role: {
              include: {
                rolePermissions: {
                  include: { permission: { select: { slug: true } } },
                },
              },
            },
          },
        },
      },
    });

    if (!membership || membership.company.status !== 'ACTIVE') {
      if (
        jwtUser.isPlatformAdmin &&
        !jwtUser.platformView &&
        jwtUser.companyId === companyId
      ) {
        const company = await this.prisma.company.findFirst({
          where: { id: companyId, status: 'ACTIVE' },
          select: { id: true, name: true, status: true },
        });
        if (!company) {
          throw new ForbiddenException('Sin acceso a esta empresa');
        }
        const write = supportWriteStillValid({
          supportMode: jwtUser.supportMode,
          supportUntil: jwtUser.supportUntil,
        });
        const permissions = write
          ? (jwtUser.permissions ?? [])
          : readOnlyPermissions(jwtUser.permissions ?? []);
        req.tenant = {
          userId: jwtUser.sub,
          email: jwtUser.email,
          name: jwtUser.name,
          companyId: company.id,
          companyName: company.name,
          permissions,
          role: 'platform-support',
        };
        return true;
      }
      throw new ForbiddenException('Sin acceso a esta empresa');
    }

    const permissions = [
      ...new Set(
        membership.memberRoles.flatMap((mr) =>
          mr.role.rolePermissions.map((rp) => rp.permission.slug),
        ),
      ),
    ];

    const primaryRole =
      membership.memberRoles[0]?.role.slug ?? jwtUser.role ?? 'member';

    req.tenant = {
      userId: jwtUser.sub,
      email: jwtUser.email,
      name: jwtUser.name,
      companyId: membership.company.id,
      companyName: membership.company.name,
      permissions,
      role: primaryRole,
    };

    return true;
  }
}
