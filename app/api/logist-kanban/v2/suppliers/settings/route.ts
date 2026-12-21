import { NextRequest, NextResponse } from 'next/server';
import { getSession } from '@/lib/auth/session';
import { systemDb } from '@/lib/db/clients';
import { err, NO_STORE } from '@/features/logist-kanban/engine/tasks/http';
import { canManageLogistKanban } from '@/features/logist-kanban/engine/requests/actor';
import type { SupplierSettingsResponse } from '@/features/logist-kanban/engine/suppliers/contract';
import {
  SupplierSettingsInputError, canEditSupplierSettings, loadSupplierSettings, saveSupplierSettings,
} from '@/features/logist-kanban/engine/suppliers/settings';

// Настройки блока «Поставщики и закупки» (стоимость заезда к поставщику, правка владельца 21.12).
// GET — тем, кому открыты настройки канбана (canManageLogistKanban); PUT { tripCost } — только админу
// (супер-админ / «Администратор», canEditSupplierSettings).
export const dynamic = 'force-dynamic';

export async function GET() {
  const s = await getSession();
  if (!s) return err('Unauthorized', 401);
  if (!canManageLogistKanban(s)) return err('Настройки канбана — только руководителю логистики', 403, 'forbidden');
  const v = await loadSupplierSettings(systemDb());
  return NextResponse.json({ ...v, canEdit: canEditSupplierSettings(s) } satisfies SupplierSettingsResponse, { headers: NO_STORE });
}

export async function PUT(req: NextRequest) {
  const s = await getSession();
  if (!s) return err('Unauthorized', 401);
  if (!canEditSupplierSettings(s)) return err('Стоимость заезда меняет только администратор', 403, 'forbidden');
  try {
    const v = await saveSupplierSettings(systemDb(), await req.json().catch(() => ({})), s.login);
    return NextResponse.json({ ...v, canEdit: true } satisfies SupplierSettingsResponse, { headers: NO_STORE });
  } catch (e) {
    if (e instanceof SupplierSettingsInputError) return err(e.message, 400, 'invalid');
    console.error('[logist-v2] suppliers/settings:put', e instanceof Error ? e.message : e);
    return err('Не удалось сохранить настройку — повторите', 500);
  }
}
