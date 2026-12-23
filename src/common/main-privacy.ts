import { ForbiddenException } from '@nestjs/common';

export const MAIN_COMPANY_ID = 'seed-main';

/** Cuentas del dueño del proyecto. Main es su vida privada. */
const MAIN_OWNER_EMAILS = new Set([
  'admin@vos.ai',
  'gustavoarteaga0508@gmail.com',
]);

export function isMainCompanyId(companyId?: string | null): boolean {
  return (companyId ?? '').trim() === MAIN_COMPANY_ID;
}

export function canAccessMain(email?: string | null): boolean {
  return MAIN_OWNER_EMAILS.has((email ?? '').trim().toLowerCase());
}

export function assertCanAccessMainCompany(
  companyId: string | null | undefined,
  email: string | null | undefined,
): void {
  if (!isMainCompanyId(companyId)) return;
  if (!canAccessMain(email)) {
    throw new ForbiddenException('Main es un espacio privado');
  }
}
