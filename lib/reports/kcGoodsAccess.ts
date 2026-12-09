import type { SessionUser } from '@/lib/auth/session';
import { hasPerm } from '@/lib/auth/perms';

/** Кто правит «Товары КЦ: соответствия» (/kc-goods-map): супер-админ, «Администратор» или явное
 *  право роли section.kc_goods_map (как остальные пункты «Ещё»). */
export function canEditKcGoodsMap(session: SessionUser | null): boolean {
  if (!session) return false;
  return session.isSuperadmin || session.roleName === 'Администратор' || hasPerm(session, 'section.kc_goods_map');
}
