import { NextRequest, NextResponse } from 'next/server';
import { isViewAllRole } from '@/lib/auth/readOnly';
import { getSession } from '@/lib/auth/session';
import { analyticsDb } from '@/lib/db/clients';
import { buildDepartmentCard } from '@/features/manager-card/engine/teamCard';
import type { CardSegment } from '@/features/manager-card/engine/managerCard';
import {
  getUserDepartmentOptions, getRootDepartmentOptions, resolveManagersForDepartments,
  getAllManagedDepartmentIds, bucketManagersByDepartments,
} from '@/lib/org/teamRoster';
import { branchLabel } from '@/lib/org/branchLabel';
import { getCallControlManagedDepts } from '@/lib/org/callControlScope';
import { canViewDepartmentData } from '@/lib/org/managerAccess';
import type { ProductGroupMode } from '@/lib/metrics/types';

// «Карточка отдела» (карточка менеджера v2, бриф 10.07, п.3) — та же форма, что
// карточка одного менеджера (ManagerCardPanel переиспользуется на клиенте один в
// один — см. features/manager-card/ui/ManagerCardPanel.tsx, проп mode="department"),
// но посчитанная агрегатом по отделу («виртуальный менеджер», см. teamCard.ts).
//
// Доступ — та же граница, что /api/manager-card/team (РОП/Директор/Администратор/
// супер-админ); departmentId — тот же селектор, включая синтетический 'all'
// (объединение всех назначенных отделов пользователя). Для 'all' сравнение с
// пирами не считаем осмысленным (это не единый узел дерева) — честный прочерк
// (peerCount=1, insufficientPeers=true).
export async function POST(req: NextRequest) {
  const session = await getSession();
  if (!session) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });

  // Роль ИЛИ фактическое руководство отделом по оргструктуре — см.
  // lib/org/managerAccess.ts (иначе РОП, автосозданный при входе из Битрикса,
  // получал 403 на свою же карточку отдела).
  if (!(await canViewDepartmentData(session))) {
    return NextResponse.json({ error: 'Forbidden' }, { status: 403 });
  }

  const body = await req.json().catch(() => ({}));
  const { period, comparisonPeriod, segment = 'all' as CardSegment, departmentId, productGroupMode } = body;
  if (!period?.from || !period?.to) {
    return NextResponse.json({ error: 'period.from/period.to обязательны' }, { status: 400 });
  }
  if (comparisonPeriod !== undefined && (!comparisonPeriod?.from || !comparisonPeriod?.to)) {
    return NextResponse.json({ error: 'comparisonPeriod, если передан, должен содержать from/to' }, { status: 400 });
  }
  if (!departmentId) return NextResponse.json({ error: 'departmentId обязателен' }, { status: 400 });
  if (productGroupMode !== undefined && !['kc', 'by_max'].includes(productGroupMode)) {
    return NextResponse.json({ error: 'productGroupMode должен быть kc/by_max' }, { status: 400 });
  }

  let options = await getUserDepartmentOptions(session.id);
  const isElevated = session.isSuperadmin || session.roleName === 'Директор' || session.roleName === 'Администратор' || isViewAllRole(session);
  if (options.length === 0 && isElevated) options = await getRootDepartmentOptions();
  const optionIds = new Set(options.map(o => o.id));

  const periodRange = { from: new Date(period.from), to: new Date(period.to) };
  const comparisonRange = comparisonPeriod ? { from: new Date(comparisonPeriod.from), to: new Date(comparisonPeriod.to) } : undefined;
  const pgMode = productGroupMode as ProductGroupMode | undefined;
  const start = Date.now();

  async function branchOf(deptId: string): Promise<string | null> {
    const row = await analyticsDb().query<{ branch: string | null }>(
      `SELECT branch FROM sa.org_resolved_hierarchy
        WHERE department_id = $1 AND is_active = true LIMIT 1`,
      [deptId],
    );
    return branchLabel(row.rows[0]?.branch ?? null) || null;
  }

  /**
   * Карточка для «моих отделов»/«всех отделов» — со сравнением с ОСТАЛЬНЫМИ отделами
   * компании (задача владельца 30.07).
   *
   * Раньше сюда передавался ОДИН bucket (отдел сам себе пир) → insufficientPeers,
   * все оси радара приходили как null, а ManagerCardRadar трактует null как 0 — и
   * РОП видел паутину, схлопнутую в точку, плюс прочерк вместо рейтинга. То есть
   * блок был мёртвым для всей целевой аудитории кабинета.
   *
   * Два случая:
   *  * руководит ОДНИМ отделом — это обычный отдел среди отделов, считаем ровно как
   *    при явном uuid: сравнение полностью корректное, включая абсолютные оси;
   *  * руководит НЕСКОЛЬКИМИ — агрегат сравниваем с остальными отделами, а СВОИ из
   *    пула исключаем: сопоставлять агрегат с его же частями бессмысленно (и он бы
   *    ещё и разбавлял сам себя в рейтинге). Оговорка: абсолютные оси (например
   *    «Сумма продаж») у агрегата из N отделов закономерно выше одиночного отдела —
   *    поэтому отдаём aggregateOf, и UI это честно поясняет.
   */
  async function respondAggregate(cfg: {
    ownIds: string[];
    ownNames: Array<string | null>;
    aggregateKey: 'my' | 'all';
    aggregateName: (n: number) => string;
  }) {
    const [roster, peerOptions] = await Promise.all([
      resolveManagersForDepartments(cfg.ownIds),
      getAllManagedDepartmentIds(),
    ]);

    if (cfg.ownIds.length === 1) {
      const deptId = cfg.ownIds[0];
      const peerIds = [...new Set([deptId, ...peerOptions.map(o => o.id)])];
      const [peerBuckets, branch] = await Promise.all([
        bucketManagersByDepartments(peerIds),
        branchOf(deptId),
      ]);
      const result = await buildDepartmentCard({
        deptId,
        deptName: cfg.ownNames[0] ?? peerOptions.find(o => o.id === deptId)?.name ?? '—',
        branch,
        roster, peerBuckets,
        period: periodRange, comparisonPeriod: comparisonRange, segment, productGroupMode: pgMode,
      });
      return NextResponse.json({
        ...result,
        deptComparison: { ...result.deptComparison, aggregateOf: 1 },
        meta: { ...result.meta, durationMs: Date.now() - start },
      });
    }

    const otherIds = peerOptions.map(o => o.id).filter(id => !cfg.ownIds.includes(id));
    const peerBuckets = await bucketManagersByDepartments(otherIds);
    peerBuckets.set(cfg.aggregateKey, roster);

    const result = await buildDepartmentCard({
      deptId: cfg.aggregateKey,
      deptName: cfg.aggregateName(cfg.ownIds.length),
      branch: null,
      roster, peerBuckets,
      period: periodRange, comparisonPeriod: comparisonRange, segment, productGroupMode: pgMode,
    });
    return NextResponse.json({
      ...result,
      deptComparison: { ...result.deptComparison, aggregateOf: cfg.ownIds.length },
      meta: { ...result.meta, durationMs: Date.now() - start },
    });
  }

  // Живой смок деплоя 44: на отделах >5 менеджеров buildDepartmentCard валился
  // необработанным исключением (N+1 fetchByProductGroups по менеджеру упирался в
  // connectionTimeoutMillis пула analyticsDb) → голый 500. N+1 убран (см. teamCard.ts),
  // но на случай ЛЮБОЙ другой неожиданной ошибки агрегата отдаём внятный 502, а не
  // бессодержательный 500.
  try {
    // 'my' — отделы, где пользователь эффективный руководитель ПО ОРГСТРУКТУРЕ
    // «КОНТРОЛЯ ЗВОНКОВ» (ЛК РОПа/директора, «Карточка 10.0»): ручные назначения
    // из call_control_recipient_overrides приоритетнее битриксовой структуры.
    if (departmentId === 'my') {
      if (!session.bitrixUserId) return NextResponse.json({ error: 'Аккаунт не связан с Битриксом' }, { status: 403 });
      const managed = await getCallControlManagedDepts(session.bitrixUserId);
      if (managed.length === 0) return NextResponse.json({ error: 'Нет отделов по структуре «Контроля звонков»' }, { status: 403 });
      return respondAggregate({
        ownIds: managed.map(m => m.deptId),
        ownNames: managed.map(m => m.deptName),
        aggregateKey: 'my',
        aggregateName: n => `Мои отделы (${n})`,
      });
    }

    if (departmentId === 'all') {
      if (options.length === 0) return NextResponse.json({ error: 'Отделы не назначены' }, { status: 403 });
      return respondAggregate({
        ownIds: options.map(o => o.id),
        ownNames: options.map(o => o.name),
        aggregateKey: 'all',
        aggregateName: n => `Все отделы (${n})`,
      });
    }

    if (!optionIds.has(departmentId)) return NextResponse.json({ error: 'Отдел недоступен' }, { status: 403 });

    const [roster, peerOptions, branchRow] = await Promise.all([
      resolveManagersForDepartments([departmentId]),
      getAllManagedDepartmentIds(),
      analyticsDb().query<{ branch: string | null }>(
        `SELECT branch FROM sa.org_resolved_hierarchy
          WHERE department_id = $1 AND is_active = true LIMIT 1`,
        [departmentId],
      ),
    ]);

    const peerIds = [...new Set([departmentId, ...peerOptions.map(o => o.id)])];
    const peerBuckets = await bucketManagersByDepartments(peerIds);

    const deptName = options.find(o => o.id === departmentId)?.name
      ?? peerOptions.find(o => o.id === departmentId)?.name
      ?? '—';

    const result = await buildDepartmentCard({
      deptId: departmentId, deptName, branch: branchLabel(branchRow.rows[0]?.branch ?? null) || null,
      roster, peerBuckets,
      period: periodRange, comparisonPeriod: comparisonRange, segment, productGroupMode: pgMode,
    });

    return NextResponse.json({ ...result, meta: { ...result.meta, durationMs: Date.now() - start } });
  } catch (err) {
    console.error('[department-card] build failed', { departmentId, error: err instanceof Error ? err.message : err });
    return NextResponse.json({ error: 'Не удалось построить карточку отдела' }, { status: 502 });
  }
}
