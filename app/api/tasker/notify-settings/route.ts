// Задачник: настройки из «Шаблонов» — за сколько напоминать менеджеру (собрание 26.11, п.2), минимум символов отчёта при
// закрытии задачи и режим календаря Битрикса (собрание 30.11, пп.2 и 5).
// GET — всем с разделом; PUT — право «Задачник: шаблоны» (как конструктор тем); любое из полей.
import { NextRequest, NextResponse } from 'next/server';
import { taskerAuth } from '@/features/tasker/engine/http';
import { DONE_NOTE_MIN_RANGE, clampDoneNoteMin, errorResponse, loadSettings, saveSettingPatch, TaskerError } from '@/features/tasker/engine/config';
import { canManageTemplates } from '@/features/tasker/engine/templates';
import { loadRemindMinutes, REMIND_OPTIONS, saveRemindMinutes } from '@/features/tasker/engine/managerNotify';

export const dynamic = 'force-dynamic';

async function state(canEdit: boolean) {
  const [remindMinutes, s] = await Promise.all([loadRemindMinutes(), loadSettings()]);
  return { remindMinutes, options: REMIND_OPTIONS, canEdit, doneNoteMin: s.doneNoteMin, doneNoteRange: DONE_NOTE_MIN_RANGE, calendarMode: s.calendarMode };
}

export async function GET() {
  const auth = await taskerAuth();
  if (auth instanceof Response) return auth;
  try {
    return NextResponse.json(await state(canManageTemplates(auth.session)));
  } catch (e) {
    return errorResponse(e);
  }
}

export async function PUT(req: NextRequest) {
  const auth = await taskerAuth();
  if (auth instanceof Response) return auth;
  if (!canManageTemplates(auth.session)) return NextResponse.json({ error: 'Forbidden' }, { status: 403 });
  try {
    const b = (await req.json().catch(() => null) ?? {}) as { remindMinutes?: unknown; doneNoteMin?: unknown; calendarMode?: unknown };
    if (b.remindMinutes !== undefined) {
      const n = Number(b.remindMinutes);
      if (!(REMIND_OPTIONS as readonly number[]).includes(n)) throw new TaskerError('Напоминание — за 15 минут, 30 минут, час или день');
      await saveRemindMinutes(n);
    }
    if (b.doneNoteMin !== undefined) {
      const n = Number(b.doneNoteMin);
      if (!Number.isFinite(n) || n < DONE_NOTE_MIN_RANGE[0] || n > DONE_NOTE_MIN_RANGE[1]) {
        throw new TaskerError(`Минимум отчёта — от ${DONE_NOTE_MIN_RANGE[0]} до ${DONE_NOTE_MIN_RANGE[1]} символов`);
      }
      await saveSettingPatch('done_note', { min_chars: clampDoneNoteMin(n) });
    }
    if (b.calendarMode !== undefined) {
      if (b.calendarMode !== 'personal' && b.calendarMode !== 'meeting') throw new TaskerError('Режим календаря — personal или meeting');
      await saveSettingPatch('calendar', { mode: b.calendarMode });
    }
    return NextResponse.json(await state(true));
  } catch (e) {
    return errorResponse(e);
  }
}
