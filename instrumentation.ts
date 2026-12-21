// Раз в 10 минут пересчитывает % выполнения годового плана по отгрузкам и кладёт в Redis
// (plan:summary) для страницы «Сводная» и iPhone-виджета. Отдельной cron-инфраструктуры на
// проекте нет (деплой — SSH+tar+nohup на голый VPS), поэтому таймер живёт прямо в процессе
// next start — единственном на инстанс, так что дублирования интервалов не будет.
export async function register() {
  if (process.env.NEXT_RUNTIME !== 'nodejs') return;

  // Быстрая остановка (11.11: каждая выкатка давала ~100 с 502 — systemd слал SIGTERM, процесс не выходил:
  // event loop держат setInterval фоновых джоб, пулы pg и Redis; через 90 с приходил SIGKILL). Даём 3 с
  // на дописать начатые ответы и выходим сами. Страховка — TimeoutStopSec в ops/monolitika.service.
  for (const sig of ['SIGTERM', 'SIGINT'] as const) {
    process.once(sig, () => {
      console.log(`[shutdown] ${sig} — выходим через 3 с`);
      setTimeout(() => process.exit(0), 3000).unref();
    });
  }

  // Очередь ИИ-анализа звонков (features/ai-analysis/engine/worker.ts): запускается по кнопке РОПа,
  // пишет только в свою ai_analyses и рассылок не делает — поэтому ДО рубильника
  // DISABLE_BACKGROUND_JOBS. Локально по умолчанию выключен (стоит денег на Cloud.ru):
  // AI_ANALYSIS_WORKER=1 — включить в `npm run dev`, AI_ANALYSIS_WORKER=0 — выключить на стенде.
  const aiWorker = process.env.AI_ANALYSIS_WORKER ?? (process.env.NODE_ENV === 'production' ? '1' : '0');
  if (aiWorker === '1') {
    const { startAiWorker } = await import('./features/ai-analysis/engine/worker');
    startAiWorker();
  }

  // «Увольнятор» (features/dismissal/engine/worker.ts): исполняет прогоны, которые админ/директор запустил
  // кнопкой «Готово» (и сбор по аккаунту) — работа по явному действию человека, поэтому ДО рубильника
  // DISABLE_BACKGROUND_JOBS. Локально по умолчанию выключен: dev смотрит в боевую БД и боевой Битрикс и
  // писать туда сам не должен. DISMISSAL_WORKER=1 — включить в `npm run dev`, =0 — выключить на стенде.
  const dismissalWorker = process.env.DISMISSAL_WORKER ?? (process.env.NODE_ENV === 'production' ? '1' : '0');
  if (dismissalWorker === '1') {
    const { startDismissalWorker } = await import('./features/dismissal/engine/worker');
    startDismissalWorker();
  }

  // Фоновые джобы НЕ поднимаются при локальной разработке (задача 3045, найдено
  // при подготовке к работе). Почему это важно: `.env.local` в рабочих копиях
  // смотрит в БОЕВЫЕ базы (`YC_SYSTEM_DB=system`, `sa` на Supabase — те же, что
  // у прода), а джобы ниже не читают, а ПИШУТ и РАССЫЛАЮТ: пересчёт наград
  // делает `DELETE FROM xp_ledger` с полной перезаписью, дайджесты и отчёт
  // «МОСКВА» отправляют сообщения живым людям в Битрикс. То есть любой
  // `npm run dev` на машине разработчика мог отправить реальную рассылку и
  // перетереть боевой леджер опыта — молча, через 30 секунд после старта.
  //
  // На стендах ничего не меняется: и дев, и прод запускаются собранной
  // production-сборкой (`NODE_ENV=production`), поэтому там условие ложно и
  // все джобы работают как раньше. Гасится ровно локальный `next dev`.
  // Нужно погонять джобу локально осознанно — `RUN_JOBS_LOCALLY=1 npm run dev`.
  if (process.env.NODE_ENV !== 'production' && process.env.RUN_JOBS_LOCALLY !== '1') {
    console.log('[jobs] локальная разработка — фоновые джобы не запущены (RUN_JOBS_LOCALLY=1, чтобы включить)');
    return;
  }

  const { computeAndCachePlanSummary } = await import('./lib/jobs/planSummary');

  const run = () => computeAndCachePlanSummary().catch(err => console.error('[planSummary] job failed:', err));

  run();
  setInterval(run, 10 * 60 * 1000);

  // Отчёт «МОСКВА» владельцу (получатель — env, как было).
  // Хотфикс (инцидент YC 08.10): стенд на восстановленной копии боевой system —
  // рассылки и пишущие джобы глушатся целиком, остаётся только пересчёт plan:summary.
  // BACKGROUND_JOBS_ALLOW — точечные исключения из рубильника (через запятую). После
  // ухода с YC (13.10) так включён «Контроль звонков»: он живёт на sa (va.calls) +
  // локальной system; остальные пишущие джобы ждут решения по данным копии от 04.08.
  // weeklyWeather — вопрос «как погода» по понедельникам (14.10): очереди нет, спрашивает
  // только про прошлую неделю, отправка дополнительно гейтится каналом weekly_weather.
  // dailyReport — отчёт «МОСКВА» в 18:00 (16.10, «почему не приходит»): ничего не пишет,
  // читает sa + manager_plans локальной system (октябрьские планы в копии есть),
  // отправка гейтится каналом daily_moscow_report.
  if (process.env.DISABLE_BACKGROUND_JOBS === '1') {
    const allow = new Set((process.env.BACKGROUND_JOBS_ALLOW ?? '').split(',').map(s => s.trim()).filter(Boolean));
    if (allow.has('callControl')) scheduleCallControl();
    if (allow.has('weeklyWeather')) scheduleWeeklyWeather();
    if (allow.has('supplyPanelSync')) scheduleSupplyPanelSync();
    if (allow.has('logistQueueMembers')) scheduleLogistQueueMembers();
    if (allow.has('logistBxSync')) scheduleLogistBxSync();
    if (allow.has('logistRequests')) scheduleLogistRequests();
    if (allow.has('dailyReport')) scheduleMoscowReport();
    if (allow.has('repeatKanbanSnapshot')) scheduleRepeatKanbanSnapshot();
    if (allow.has('repeatQueueIssue')) scheduleRepeatQueueIssue();
    if (allow.has('repeatMorning')) scheduleRepeatMorning();
    if (allow.has('repeatTaskStatus')) scheduleRepeatTaskStatus();
    if (allow.has('repeatAutoBrak')) scheduleRepeatAutoBrak();
    if (allow.has('metricMapNightly')) scheduleMetricMapNightly();
    if (allow.has('tasker')) scheduleTasker();
    if (allow.has('bigGasbeton')) scheduleBigGasbeton();
    if (allow.has('phoneStoplist')) schedulePhoneStoplist();
    if (allow.has('meetingPolls')) scheduleMeetingPolls();
    if (allow.has('idleWatch')) scheduleIdleWatch();
    if (allow.has('activityDaily')) scheduleActivityDaily();
    if (allow.has('bigBrotherDigest')) scheduleBigBrotherDigest();
    if (allow.has('ropCycles')) scheduleRopCycles();
    if (allow.has('activitiesSync')) scheduleActivitiesSync();
    if (allow.has('logistTaskEvents')) scheduleLogistTaskEvents();
    if (allow.has('logistOrgSeed')) scheduleLogistOrgSeed();
    if (allow.has('supplierDb')) scheduleSupplierDb();
    if (allow.has('myTasksSync')) scheduleMyTasksSync();
    console.log(`[jobs] DISABLE_BACKGROUND_JOBS=1 — фоновые джобы не запущены${allow.size ? `, кроме: ${[...allow].join(', ')}` : ''}`);
    return;
  }

  scheduleMoscowReport();
  // Отчёт «ОБЩЕСТРОЙ по командам» Коваленко (задача владельца 03.08). Получателя
  // можно переопределить env OS_TEAMS_REPORT_BITRIX_USER_ID; дефолт — 1923, зашит
  // в самой джобе, поэтому отдельная переменная на прод-сервере не требуется.
  scheduleDailyReport({
    name: 'osTeamsReport',
    lockPrefix: 'os-teams-report',
    recipient: process.env.OS_TEAMS_REPORT_BITRIX_USER_ID || '1923',
    send: async () => {
      const { sendOsTeamsReport } = await import('./lib/jobs/dailyOsTeamsReport');
      return sendOsTeamsReport();
    },
  });
  scheduleCallControl();
  scheduleWidgetMetrics();
  scheduleEmployeeRenameCheck();
  scheduleBadgeRecompute();
  scheduleManagerDigest();
  scheduleAdviceFeedback();
  scheduleRopDigest();
  scheduleRopAdviceFeedback();
  scheduleWeeklyWeather();
  scheduleSupplyPanelSync();
  scheduleLogistQueueMembers();
  scheduleLogistBxSync();
  scheduleLogistRequests();
  scheduleSupplierDb();
  scheduleTasker();
  scheduleBigGasbeton();
  schedulePhoneStoplist();
  scheduleMeetingPolls();
  scheduleIdleWatch();
  scheduleActivityDaily();
  scheduleBigBrotherDigest();
  scheduleRepeatQueueIssue();
  scheduleRepeatMorning();
  scheduleRepeatAutoBrak();
  scheduleReportSchedules();
  scheduleScenarios();
  scheduleDiagnostics();
  scheduleHowAreWe();
  scheduleB24Diag();
  scheduleDealAddresses();
  scheduleActivitiesSync();
  scheduleMyTasksSync();
  scheduleClientModuleSync();
  scheduleHealthCheck();
}

// Сторож систем (ТЗ владельца 28.09: «придумай ежедневный обходчик, который пишет мне
// в „Аналитика“ каждое утро в 9, что все системы работают»). Повод — ночной синк
// оргструктуры падал с permission denied, и об этом узнали только вручную из app.log.
// Тик раз в 10 минут: состояние пишется всегда, о НОВОЙ поломке критичной системы бот
// сообщает сразу, сводка — раз в сутки в час из настроек канала (по умолчанию 9 МСК).
function scheduleHealthCheck() {
  let running = false;
  let lastSummaryDate = '';
  const tick = async () => {
    if (running) return;
    running = true;
    try {
      const { healthTick } = await import('./lib/jobs/healthCheck');
      const { getBotFunctionConfig } = await import('./lib/bitrix/notify');
      const msk = new Date().toLocaleString('sv-SE', { timeZone: 'Europe/Moscow' });
      const [date, time] = msk.split(' ');
      const hour = Number(time.slice(0, 2));
      const cfg = await getBotFunctionConfig('system_health');
      const summaryHour = typeof cfg.hour === 'number' ? cfg.hour : 9;
      // Окно на час: тик десятиминутный, ловим первый заход в нужный час за сутки.
      const summary = hour === summaryHour && lastSummaryDate !== date;
      const checks = await healthTick(summary);
      if (summary) lastSummaryDate = date;
      const bad = checks.filter(c => !c.ok);
      if (bad.length) console.warn('[health] проблемы:', bad.map(c => `${c.title}: ${c.detail}`).join(' | '));
      else console.log(`[health] ок, проверок ${checks.length}${summary ? ', сводка отправлена' : ''}`);
    } catch (err) {
      console.error('[health] тик не удался:', err instanceof Error ? err.message : err);
    } finally { running = false; }
  };
  setTimeout(() => { void tick(); }, 2 * 60 * 1000);
  setInterval(() => { void tick(); }, 10 * 60 * 1000);
}

// Адреса объектов сделок (задача владельца 21.09). Днём — только новые сделки
// мелкими порциями с паузами («супервежливый режим до 20:00»), ночью — полный
// проход за правками адресов. Вся политика внутри dealAddressTick, здесь —
// только частота опроса.
function scheduleDealAddresses() {
  const tick = async () => {
    try {
      const { dealAddressTick } = await import('./lib/jobs/dealAddresses');
      await dealAddressTick();
    } catch (err) {
      console.error('[dealAddresses] импорт тика упал:', err instanceof Error ? err.message : err);
    }
  };
  setTimeout(() => { void tick(); }, 3 * 60 * 1000);      // не на старте — дать приложению подняться
  setInterval(() => { void tick(); }, 30 * 60 * 1000);
}

// Свой досинк открытых дел сделок (решение владельца 03.12): снимок sa.deals.activities от n8n отстаёт
// (не видит закрытие/перенос/удаление дел без правки сделки) → ложные просрочки. Каждые 10 минут —
// изменённые дела и ставшие просроченными, раз в сутки ночью — полная сверка. Пишет только свою
// public.deal_open_activities (миграция 311). Политика — внутри activitiesSyncTick, там же защита от
// наложения тиков. На проде — ключ activitiesSync в BACKGROUND_JOBS_ALLOW.
function scheduleActivitiesSync() {
  const tick = async () => {
    try {
      const { activitiesSyncTick } = await import('./lib/jobs/dealActivitiesSync');
      await activitiesSyncTick();
    } catch (err) {
      console.error('[activities-sync] импорт тика упал:', err instanceof Error ? err.message : err);
    }
  };
  setTimeout(() => { void tick(); }, 4 * 60 * 1000);      // не на старте — дать приложению подняться
  setInterval(() => { void tick(); }, 10 * 60 * 1000);
}

// «Мои задачи» (MY_TASKS_SPEC.md): синхронизация задач Битрикса в public.my_tasks_bx (миграция 336). Основное — события
// вебхука (features/my-tasks/engine/events.ts, тот же ключ). Тик раз в 3 мин: догон из payload_raw, опрос изменённых раз
// в 12 мин, сверка — только по ручному ключу sweep_mode в my_tasks_sync_state. Ключ myTasksSync.
function scheduleMyTasksSync() {
  const tick = async () => {
    try {
      const { myTasksSyncTick } = await import('./lib/jobs/myTasksSync');
      await myTasksSyncTick();
    } catch (err) {
      console.error('[my-tasks-sync] импорт тика упал:', err instanceof Error ? err.message : err);
    }
  };
  setTimeout(() => { void tick(); }, 2 * 60 * 1000);
  setInterval(() => { void tick(); }, 3 * 60 * 1000);
}

// Канбан логистов v2 (спека LOGIST_REQUESTS_SPEC.md «v2»): журнал переходов задач 29 проектов снабжения —
// дозаливка из sa.bitrix_task_payload_raw + страховочный опрос статусов и чатов (политика — внутри тика;
// без миграции 312 тик ничего не делает). Ключ logistTaskEvents.
function scheduleLogistTaskEvents() {
  const tick = async () => {
    try {
      const { logistTaskEventsTick } = await import('./features/logist-kanban/engine/events/poll');
      await logistTaskEventsTick();
    } catch (err) {
      console.error('[logist-task-events] тик упал:', err instanceof Error ? err.message : err);
    }
  };
  setTimeout(() => { void tick(); }, 3 * 60 * 1000);
  setInterval(() => { void tick(); }, 5 * 60 * 1000);
}

// Оргструктура логистики: посев из Битрикса (отделы + участники проектов) раз в 6 ч; ручные правки главнее
// (миграция 313). Ключ logistOrgSeed.
function scheduleLogistOrgSeed() {
  const tick = async () => {
    try {
      const { runLogistOrgSeedJob } = await import('./features/logist-kanban/engine/org/seed');
      await runLogistOrgSeedJob();
    } catch (err) {
      console.error('[logist-org-seed] тик упал:', err instanceof Error ? err.message : err);
    }
  };
  setTimeout(() => { void tick(); }, 7 * 60 * 1000);
  setInterval(() => { void tick(); }, 6 * 60 * 60 * 1000);
}

// Сверка модуля «Карточка клиента» Битрикс → sa (решение владельца 13.10:
// правка полей только из виджета, сверка периодически). Раз в сутки в 03:xx МСК;
// тик раз в 15 минут, флаг дня в памяти (инстанс один — дублей не будет).
function scheduleClientModuleSync() {
  let lastDate = '';
  let running = false;
  const tick = async () => {
    if (running) return;
    const [date, time] = new Date().toLocaleString('sv-SE', { timeZone: 'Europe/Moscow' }).split(' ');
    if (date === lastDate || !time.startsWith('03:')) return;
    running = true;
    try {
      const { runClientModuleSync } = await import('./lib/jobs/clientModuleSync');
      const r = await runClientModuleSync();
      lastDate = date;
      console.log('[clientModuleSync] готово:', JSON.stringify(r));
    } catch (err) {
      console.error('[clientModuleSync] упала:', err instanceof Error ? err.message : err);
    } finally {
      running = false;
    }
  };
  setInterval(() => { void tick(); }, 15 * 60 * 1000);
}

// Дайджест «Как дела?» (задача владельца 15.09): несколько выпусков в день по
// часам из настроек (12/15/18 МСК), будни. Тик раз в минуту; замок на пару
// «дата:час», поэтому неудачная отправка повторится на следующем тике в тот же
// час (как у отчёта «МОСКВА»), а соседние инстансы не задублируют.
function scheduleHowAreWe() {
  let running = false;
  let lastKey = '';
  const tick = async () => {
    if (running) return;
    running = true;
    try {
      const { howAreWeDue, sendHowAreWe } = await import('./lib/jobs/howAreWe');
      const due = await howAreWeDue();
      if (!due) return;
      const key = `${due.date}:${due.hour}`;
      if (lastKey === key) return;
      const outcome = await runOnceADayMsk(`how-are-we:${due.hour}`, due.date, async () => {
        const res = await sendHowAreWe({ cutHour: due.hour, dateStr: due.date });
        console.log(`[howAreWe] ${due.hour}:00 — отправлено ${res.recipients.length} получателям${res.imageUrl ? ' с картинкой' : ''}`);
      });
      if (outcome !== 'busy' && outcome !== 'lock-error') lastKey = key;
    } catch (err) {
      console.error('[howAreWe] тик упал:', err instanceof Error ? err.message : err);
    } finally { running = false; }
  };
  setTimeout(tick, 20_000);
  setInterval(tick, 60 * 1000);
}

// Авторассылка сохранённых отчётов «Мой отчёт» (задача владельца 09.09): раз в
// минуту спрашиваем БД, чьё время пришло. Всё «когда/кому/что» — в
// report_schedules, вся защита от дублей — внутри runDueReportSchedules
// (атомарный claim по дате), поэтому здесь ни локов, ни состояния.
function scheduleReportSchedules() {
  let running = false;
  const tick = async () => {
    if (running) return;
    running = true;
    try {
      const { runDueReportSchedules } = await import('./lib/jobs/reportSchedules');
      await runDueReportSchedules();
    } catch (err) {
      console.error('[report-schedules] тик не удался:', err instanceof Error ? err.message : err);
    } finally { running = false; }
  };
  setInterval(() => { void tick(); }, 60 * 1000);
}

// Логи сервера Битрикса (lib/b24diag): раз в 5 минут забираем новые файлы из /logs по SFTP,
// разбираем, при высокой нагрузке — оповещение через «Аналитика» (функция b24_diag_alerts,
// выключена по умолчанию). Без ключа .secrets/b24_diag_reader тихо пропускает тик.
function scheduleB24Diag() {
  let running = false;
  const tick = async () => {
    if (running) return;
    running = true;
    try {
      const { syncB24Diag } = await import('./lib/b24diag/sync');
      const r = await syncB24Diag({ limit: 40 });
      if (r.inserted || r.alert) console.log(`[b24diag] новых снимков ${r.inserted} из ${r.listed}${r.alert ? `, ${r.alert}` : ''}, ${r.ms}ms`);
      if (r.errors.length && !r.errors[0].startsWith('синхронизация выключена') && !r.errors[0].startsWith('нет SSH-ключа')) console.warn('[b24diag]', r.errors.slice(0, 3).join(' | '));
    } catch (err) {
      console.error('[b24diag] тик не удался:', err instanceof Error ? err.message : err);
    } finally { running = false; }
  };
  setTimeout(() => { void tick(); }, 90 * 1000);
  setInterval(() => { void tick(); }, 5 * 60 * 1000);
}

// Движок диагностики (features/diag/engine, ТЗ №1): ежедневно в 06:00 МСК — ряды и диагнозы
// (runDaily); 1-го числа в 05:30 — справочники (лаги, зомби-пороги, сезонность). Защита от
// дублей и нескольких инстансов — startRun (один прогон вида; повтор в тот же день не
// стартует, если сегодня уже был done). Отправок нет.
function scheduleDiagnostics() {
  let running = false;
  const tick = async () => {
    if (running) return;
    running = true;
    try {
      const now = new Date();
      const msk = now.toLocaleString('sv-SE', { timeZone: 'Europe/Moscow' });
      const [date, time] = msk.split(' ');
      const hour = Number(time.slice(0, 2)), minute = Number(time.slice(3, 5)), day = Number(date.slice(8, 10));
      const { systemDb } = await import('./lib/db/clients');
      const ranToday = async (kind: string) => (await systemDb().query(`SELECT 1 FROM diag_runs WHERE kind = $1 AND status = 'done' AND (started_at AT TIME ZONE 'Europe/Moscow')::date = $2::date LIMIT 1`, [kind, date])).rowCount;
      const { startRun } = await import('./features/diag/engine/runs');
      if (day === 1 && hour === 5 && minute >= 30 && !(await ranToday('refs'))) {
        await startRun('refs', 'scheduler', async (progress) => {
          const { computeLags, computeZombieThresholds, computeSeason } = await import('./features/diag/engine/refs');
          await progress('лаги', 0, 3); const lags = await computeLags();
          await progress('зомби-пороги', 1, 3); const z = await computeZombieThresholds();
          await progress('сезонность', 2, 3); const season = await computeSeason();
          return { lags: lags.rows, zombieGroups: z.groups, zombieFallback: z.fallback, season: season.rows };
        });
      }
      if (hour === 6 && !(await ranToday('daily'))) {
        const r = await startRun('daily', 'scheduler', async (progress) => {
          const { runDaily } = await import('./features/diag/engine/daily');
          const res = await runDaily({ progress });
          console.log(`[diag] ежедневный расчёт: менеджеров ${res.managers}, рядов ${res.series}, просадок ${res.drifts}, диагнозов открыто ${res.diagnoses?.opened ?? '—'}, ${res.ms}ms`);
          return res;
        });
        if ('busy' in r) console.log('[diag] ежедневный расчёт уже идёт');
      }
    } catch (err) {
      console.error('[diag] тик не удался:', err instanceof Error ? err.message : err);
    } finally { running = false; }
  };
  setInterval(() => { void tick(); }, 60 * 1000);
}

// Сценарии авто-коучинга (lib/jobs/scenarios.ts, задача владельца 09.09): раз в
// минуту спрашиваем БД, у каких включённых сценариев пришёл час проверки.
// Защита от дублей — атомарный claim по МСК-дате внутри runDueScenarios; гейт
// функции 'scenarios' — там же (выключено → даже не считаем).
function scheduleScenarios() {
  let running = false;
  const tick = async () => {
    if (running) return;
    running = true;
    try {
      const { runDueScenarios } = await import('./lib/jobs/scenarios');
      await runDueScenarios();
    } catch (err) {
      console.error('[scenarios] тик не удался:', err instanceof Error ? err.message : err);
    } finally { running = false; }
  };
  setInterval(() => { void tick(); }, 60 * 1000);
}

// ── Дайджест «Аналитика» менеджерам + цикл обратной связи (задача 2765) ──────
// Ежедневный (будни, короткий) и еженедельный (по понедельникам, итоги) пуш
// каждому активному менеджеру: движок lib/jobs/managerDigest.ts. Гейт —
// digest_settings (правится в «Настройки → Геймификация → Дайджест»), не env —
// как у call_control_settings, чтобы дев-стенд не слал дублей на общую БД
// (там свой YC system, junibaseone).

// Общий хелпер «раз в сутки по МСК с Redis-замком» — та же идея, что у
// scheduleDailyMoscowReport, но вынесена: дневное и недельное окно дайджеста
// почти идентичны, дублировать блок целиком незачем.
// Задача 2776: 'lock-error' — отдельный от 'busy' исход. Ошибка при чтении/
// взятии лока (Redis настроен, но бросил — ioredis переподключается после
// рестарта) — это НЕ «Redis отсутствует» и не должно вести себя как
// «свободно, шлём»: раньше `catch` глотал исключение и код всё равно слал
// дайджест. Теперь такой тик пропускается и не помечается как выполненный
// (см. вызовы ниже — `lastDate` не обновляется на 'lock-error', чтобы
// следующий минутный тик попробовал снова, пока не кончится часовое окно).
async function runOnceADayMsk(lockKey: string, dateStr: string, job: () => Promise<void>): Promise<'ran' | 'already' | 'busy' | 'lock-error'> {
  let redis: Awaited<ReturnType<typeof import('./lib/cache/redis')['getRedis']>> = null;
  try {
    const { redisReady } = await import('./lib/cache/redis');
    redis = await redisReady();
    if (redis) {
      if (await redis.get(`${lockKey}:sent:${dateStr}`)) return 'already';
      const attempt = await redis.set(`${lockKey}:attempt:${dateStr}`, '1', 'EX', 900, 'NX');
      if (attempt !== 'OK') return 'busy';
    }
  } catch (err) {
    console.warn(`[${lockKey}] Redis-лок не проверить (ошибка), пропускаю тик:`, err instanceof Error ? err.message : err);
    return 'lock-error';
  }
  await job();
  if (redis) await redis.set(`${lockKey}:sent:${dateStr}`, '1', 'EX', 24 * 3600).catch(() => {});
  return 'ran';
}

// Погода для спец-отчёта «Данные по годам» (решение владельца 28.08): каждый
// понедельник 09:00 МСК бот спрашивает ответственных «Как погодка на той неделе
// была?» и подтягивает автосводку Open-Meteo. Окно 09:00–11:59 — ретраи, если
// в 9 утра что-то лежало (тот же приём, что у отчёта «МОСКВА»).
function scheduleWeeklyWeather() {
  let lastDate = '';
  let running = false;
  const tick = async () => {
    if (running) return;
    const msk = new Date().toLocaleString('sv-SE', { timeZone: 'Europe/Moscow' });
    const [date, time] = msk.split(' ');
    const hour = parseInt(time.slice(0, 2), 10);
    const dow = new Date(`${date}T12:00:00Z`).getUTCDay(); // 1 = понедельник
    // Пн 09–20 — все про прошлую неделю (окно шире прежнего 09–11: рестарт/выкатка утром не теряет опрос,
    // runOnceADayMsk не даёт спросить дважды); пт 16–20 — Осипов про будни (09.11, weeklyWeather.ts).
    const monday = dow === 1 && hour >= 9 && hour <= 20;
    const friday = dow === 5 && hour >= 16 && hour <= 20;
    if ((!monday && !friday) || lastDate === date) return;
    running = true;
    try {
      const outcome = await runOnceADayMsk(friday ? 'weekly-weather-fri' : 'weekly-weather', date, async () => {
        const w = await import('./lib/weather/weeklyWeather');
        if (friday) {
          const res = await w.askWeekdaysWeather();
          console.log(`[weekly-weather] пятница: спрошено про будни ${res.asked}`);
          return;
        }
        const res = await w.askWeeklyWeatherAll();
        console.log(`[weekly-weather] спрошено ${res.asked}, автосводок ${res.autoFilled}`);
      });
      if (outcome !== 'busy' && outcome !== 'lock-error') lastDate = date;
    } catch (err) {
      console.error('[weekly-weather] тик не удался:', err);
    } finally { running = false; }
  };
  setInterval(() => { void tick(); }, 60 * 1000);
}

function scheduleManagerDigest() {
  let lastDailyDate = '';   // in-memory fallback, если Redis недоступен
  let lastWeeklyDate = '';
  let dailyRunning = false;
  let weeklyRunning = false;

  const tick = async () => {
    try {
      const { fetchDigestSettings, mskIsoWeekday, runDailyDigestForAllManagers, runWeeklyDigestForAllManagers } = await import('./lib/jobs/managerDigest');
      const now = new Date();
      const msk = now.toLocaleString('sv-SE', { timeZone: 'Europe/Moscow' }); // 'YYYY-MM-DD HH:mm:ss'
      const [date, time] = msk.split(' ');
      const hour = parseInt(time.slice(0, 2), 10);
      const weekday = mskIsoWeekday(now); // 1=Пн … 7=Вс
      const settings = await fetchDigestSettings();

      // Ежедневный: только будни (Пн-Пт) — «в выходные ежедневный не слать» из брифа.
      if (settings.dailyEnabled && weekday <= 5 && hour === settings.dailyHour && !dailyRunning && lastDailyDate !== date) {
        dailyRunning = true;
        try {
          const outcome = await runOnceADayMsk('digest:daily', date, async () => {
            const res = await runDailyDigestForAllManagers();
            console.log(`[digest] дневной: отправлено ${res.sent}, ошибок ${res.failed}`);
          });
          if (outcome !== 'busy' && outcome !== 'lock-error') lastDailyDate = date;
        } finally { dailyRunning = false; }
      }

      // Еженедельный: только понедельник, итоги закончившейся недели.
      if (settings.weeklyEnabled && weekday === 1 && hour === settings.weeklyHour && !weeklyRunning && lastWeeklyDate !== date) {
        weeklyRunning = true;
        try {
          const outcome = await runOnceADayMsk('digest:weekly', date, async () => {
            const res = await runWeeklyDigestForAllManagers();
            console.log(`[digest] недельный: отправлено ${res.sent}, ошибок ${res.failed}`);
          });
          if (outcome !== 'busy' && outcome !== 'lock-error') lastWeeklyDate = date;
        } finally { weeklyRunning = false; }
      }
    } catch (err) {
      console.error('[digest] тик упал:', err);
    }
  };

  setInterval(() => { void tick(); }, 60 * 1000);
}

// Цикл обратной связи по журналу подсказок (lib/jobs/adviceFeedback.ts) — тик
// чаще дайджеста (раз в 15 мин), строк обычно немного (открытых советов на
// менеджера — единицы), Redis-замок на случай нескольких инстансов на общей БД.
function scheduleAdviceFeedback() {
  let running = false;

  const tick = async () => {
    if (running) return;
    running = true;
    try {
      try {
        const { redisReady } = await import('./lib/cache/redis');
        const redis = await redisReady();
        if (redis) {
          const acquired = await redis.set('advice-feedback:tick', '1', 'EX', 14 * 60, 'NX');
          if (acquired !== 'OK') return;
        }
      } catch (err) {
        // Задача 2776: ошибка Redis ≠ «Redis не настроен» (та ветка — redis===null,
        // штатно, работаем на одном `running`). Не уверены, свободен ли лок —
        // пропускаем тик, следующий (через 15 мин) попробует снова.
        console.warn('[adviceFeedback] Redis-лок не проверить (ошибка), пропускаю тик:', err instanceof Error ? err.message : err);
        return;
      }

      const { runAdviceFeedbackTick } = await import('./lib/jobs/adviceFeedback');
      const stats = await runAdviceFeedbackTick();
      if (stats.checked > 0) {
        console.log(`[adviceFeedback] проверено ${stats.checked}: успех ${stats.success}, контакт ${stats.contacted}, напоминаний ${stats.reminded}, закрыто без контакта ${stats.closedNoContact}, закрыто без сделки ${stats.closedNoDeal}, ошибок ${stats.errors}`);
      }
    } catch (err) {
      console.error('[adviceFeedback] тик упал:', err);
    } finally {
      running = false;
    }
  };

  setTimeout(() => { void tick(); }, 45 * 1000); // сдвиг от старта — не толпиться с остальными job на боевом старте
  setInterval(() => { void tick(); }, 15 * 60 * 1000);
}

// ── Дайджест «Аналитика» РОПу — агрегированный по отделу (задача 2769,
// продолжение 2765) + свой цикл обратной связи (lib/jobs/ropAdviceFeedback.ts).
// ПЕРЕИСПОЛЬЗУЕТ те же часы/гейт, что менеджерский дайджест (digest_settings —
// отдельных настроек времени для РОПа не заводили, не просили), поэтому окна
// отправки daily/weekly у менеджеров и РОПов совпадают по времени — они не
// зависят друг от друга (свои Redis-замки `rop-digest:*`, своя таблица
// rop_bot_prefs/rop_advice_log), но не толпятся, т.к. это разные списки
// получателей (менеджер vs РОП одного отдела получают РАЗНЫЕ сообщения).
function scheduleRopDigest() {
  let lastDailyDate = '';
  let lastWeeklyDate = '';
  let dailyRunning = false;
  let weeklyRunning = false;

  const tick = async () => {
    try {
      const { fetchDigestSettings, mskIsoWeekday, runDailyDigestForAllRops, runWeeklyDigestForAllRops } = await import('./lib/jobs/ropDigest');
      const now = new Date();
      const msk = now.toLocaleString('sv-SE', { timeZone: 'Europe/Moscow' });
      const [date, time] = msk.split(' ');
      const hour = parseInt(time.slice(0, 2), 10);
      const weekday = mskIsoWeekday(now);
      const settings = await fetchDigestSettings();

      if (settings.dailyEnabled && weekday <= 5 && hour === settings.dailyHour && !dailyRunning && lastDailyDate !== date) {
        dailyRunning = true;
        try {
          const outcome = await runOnceADayMsk('rop-digest:daily', date, async () => {
            const res = await runDailyDigestForAllRops();
            console.log(`[ropDigest] дневной: отправлено ${res.sent}, ошибок ${res.failed}`);
          });
          if (outcome !== 'busy' && outcome !== 'lock-error') lastDailyDate = date;
        } finally { dailyRunning = false; }
      }

      if (settings.weeklyEnabled && weekday === 1 && hour === settings.weeklyHour && !weeklyRunning && lastWeeklyDate !== date) {
        weeklyRunning = true;
        try {
          const outcome = await runOnceADayMsk('rop-digest:weekly', date, async () => {
            const res = await runWeeklyDigestForAllRops();
            console.log(`[ropDigest] недельный: отправлено ${res.sent}, ошибок ${res.failed}`);
          });
          if (outcome !== 'busy' && outcome !== 'lock-error') lastWeeklyDate = date;
        } finally { weeklyRunning = false; }
      }
    } catch (err) {
      console.error('[ropDigest] тик упал:', err);
    }
  };

  setInterval(() => { void tick(); }, 60 * 1000);
}

// Цикл обратной связи по rop_advice_log (lib/jobs/ropAdviceFeedback.ts) — тот
// же ритм 15 мин, что и менеджерский, свой Redis-замок.
function scheduleRopAdviceFeedback() {
  let running = false;

  const tick = async () => {
    if (running) return;
    running = true;
    try {
      try {
        const { redisReady } = await import('./lib/cache/redis');
        const redis = await redisReady();
        if (redis) {
          const acquired = await redis.set('rop-advice-feedback:tick', '1', 'EX', 14 * 60, 'NX');
          if (acquired !== 'OK') return;
        }
      } catch (err) {
        console.warn('[ropAdviceFeedback] Redis-лок не проверить (ошибка), пропускаю тик:', err instanceof Error ? err.message : err);
        return;
      }

      const { runRopAdviceFeedbackTick } = await import('./lib/jobs/ropAdviceFeedback');
      const stats = await runRopAdviceFeedbackTick();
      if (stats.checked > 0) {
        console.log(`[ropAdviceFeedback] проверено ${stats.checked}: успех ${stats.success}, контакт ${stats.contacted}, напоминаний ${stats.reminded}, закрыто без контакта ${stats.closedNoContact}, закрыто без результата ${stats.closedNoDeal}, ошибок ${stats.errors}`);
      }
    } catch (err) {
      console.error('[ropAdviceFeedback] тик упал:', err);
    } finally {
      running = false;
    }
  };

  setTimeout(() => { void tick(); }, 60 * 1000); // сдвиг от старта, отличный от менеджерского (45с) — не толпиться
  setInterval(() => { void tick(); }, 15 * 60 * 1000);
}

// Бейджи менеджеров (задача 2655): ночной полный идемпотентный пересчёт наград
// (03:30+ МСК, Redis-замок на дату) + ретро-прогон при первом старте, если
// badge_awards ещё пуста. Планировщика в проекте нет — таймер в процессе
// next start, как у остальных джоб выше.
// Задача 2776 (QA-находка, гонка xp_ledger): у этой джобы, в отличие от
// callControl/widgetMetrics/adviceFeedback, не было in-process `running`-флага,
// а исключение при взятии Redis-лока молча глоталось (`catch {}`) — код шёл
// пересчитывать, как будто лок свободен, хотя ioredis мог просто не успеть
// переподключиться после рестарта процесса («Stream isn't writeable»). Реальная
// защита от гонки (в т.ч. с ручной кнопкой «Пересчитать», которая раньше вообще
// не проверяла лок) теперь — pg_try_advisory_lock ВНУТРИ runBadgeRecompute()
// (features/badges/engine/compute.ts); Redis-лок и `running` здесь — только
// дешёвый пре-фильтр, чтобы не открывать лишнее pg-соединение и не гонять
// тяжёлые SELECT'ы на каждый 15-минутный тик, если и так известно, что сегодня
// уже отработали.
function scheduleBadgeRecompute() {
  let lastRunDateMsk: string | null = null;
  let bootChecked = false;
  let running = false;

  const run = async (reason: string) => {
    const { runBadgeRecompute } = await import('./features/badges/engine/compute');
    const res = await runBadgeRecompute();
    if (res.skipped) {
      console.warn(`[badges] пересчёт (${reason}): пропущен — advisory-лок уже занят другим прогоном`);
      return;
    }
    console.log(`[badges] пересчёт (${reason}): +${res.inserted} новых, ${res.updated} обновлено, всего наград в проходе ${res.total}, ${res.ms}ms`);
  };

  const tick = async () => {
    if (running) return;
    running = true;
    try {
      const now = new Date();
      const msk = now.toLocaleString('sv-SE', { timeZone: 'Europe/Moscow' });
      const [date, time] = msk.split(' ');
      const hour = Number(time.slice(0, 2));

      if (!bootChecked) {
        bootChecked = true;
        try {
          const { systemDb } = await import('./lib/db/clients');
          const r = await systemDb().query<{ n: string }>('SELECT count(*) AS n FROM badge_awards');
          if (Number(r.rows[0]?.n ?? '0') === 0) {
            await run('первый запуск, ретро');
            lastRunDateMsk = date;
            return;
          }
        } catch (e) {
          console.warn('[badges] boot-проверка не удалась (миграция 112 ещё не применена?):', e instanceof Error ? e.message : e);
          return;
        }
      }

      if (hour < 3 || lastRunDateMsk === date) return;
      try {
        const { redisReady } = await import('./lib/cache/redis');
        const redis = await redisReady();
        if (redis) {
          const acquired = await redis.set(`badges:recompute:${date}`, '1', 'EX', 20 * 60 * 60, 'NX');
          if (acquired !== 'OK') { lastRunDateMsk = date; return; }
        }
      } catch (err) {
        // Redis настроен, но бросил — НЕ считаем это «Redis отсутствует» (тот
        // случай — `redis === null`, штатная ветка выше). Не уверены, свободен
        // ли лок → пропускаем тик и логируем; следующий тик через 15 мин
        // попробует снова (и в любом случае под защитой advisory-лока в БД).
        console.warn('[badges] Redis-лок не проверить (ошибка ниже), пропускаю тик:', err instanceof Error ? err.message : err);
        return;
      }
      await run('ночной');
      lastRunDateMsk = date;
    } catch (err) {
      console.error('[badges] пересчёт упал:', err);
    } finally {
      running = false;
    }
  };

  setTimeout(() => { void tick(); }, 30 * 1000); // ретро-чек через 30с после старта
  setInterval(() => { void tick(); }, 15 * 60 * 1000);
}

// Реестр сотрудников (задача 2654): суточный серверный детект переименований
// битрикс-логинов ВНЕ оргструктуры (sa.employees.full_name vs
// sa.employee_name_history, SCD2) — ОТКЛЮЧЁН как no-op с задачи 2820
// (источник sa.employees мёртв с 13.06, см. комментарий в
// features/employees/engine/registry.ts::detectRenames). Вызов и Redis-замок
// оставлены нетронутыми — на случай, если понадобится восстановить логику
// на другом источнике «внешних» логинов.
function scheduleEmployeeRenameCheck() {
  let lastRunDateMsk: string | null = null;

  const tick = async () => {
    try {
      const now = new Date();
      const msk = now.toLocaleString('sv-SE', { timeZone: 'Europe/Moscow' });
      const [date, time] = msk.split(' ');
      const hour = Number(time.slice(0, 2));
      if (hour < 5 || lastRunDateMsk === date) return; // окно: с 05:00 МСК, раз в день
      try {
        const { redisReady } = await import('./lib/cache/redis');
        const redis = await redisReady();
        if (redis) {
          const acquired = await redis.set(`employees:rename-check:${date}`, '1', 'EX', 20 * 60 * 60, 'NX');
          if (acquired !== 'OK') { lastRunDateMsk = date; return; }
        }
      } catch (err) {
        // Задача 2776: НЕ помечаем date как выполненную — ошибка Redis-лока
        // означает «не уверены», следующий тик (через 15 мин) попробует снова.
        console.warn('[employees] Redis-лок не проверить (ошибка), пропускаю тик:', err instanceof Error ? err.message : err);
        return;
      }
      const { detectRenames } = await import('./features/employees/engine/registry');
      const res = await detectRenames(true);
      lastRunDateMsk = date;
      console.log(`[employees] суточный детект переименований: seeded=${res.seeded} renamed=${res.renamed} skippedFlips=${res.skippedFlips}`);
    } catch (err) {
      console.error('[employees] суточный детект упал:', err);
    }
  };

  setInterval(() => { void tick(); }, 15 * 60 * 1000);
}

// Конструктор виджетов: матрица (6 метрик × отделы/филиалы/Россия × 5 периодов) в Redis
// (widget:metrics), раз в 10 мин. Redis-замок на тик — как у scheduleCallControl, чтобы
// соседние инстансы на общей БД не гоняли расчёт дважды. Конфиги виджетов расчёт не
// триггерят (только выбирают срез) — нагрузка постоянна независимо от числа виджетов.
function scheduleWidgetMetrics() {
  let running = false;

  const tick = async () => {
    if (running) return;
    running = true;
    try {
      try {
        const { redisReady } = await import('./lib/cache/redis');
        const redis = await redisReady();
        if (redis) {
          const acquired = await redis.set('widget:metrics:tick', '1', 'EX', 570, 'NX');
          if (acquired !== 'OK') return;
        }
      } catch (err) {
        console.warn('[widgetMetrics] Redis-лок не проверить (ошибка), пропускаю тик:', err instanceof Error ? err.message : err);
        return;
      }

      const { computeAndCacheWidgetMetrics } = await import('./lib/jobs/widgetMetrics');
      await computeAndCacheWidgetMetrics();
    } catch (err) {
      console.error('[widgetMetrics] цикл упал:', err);
    } finally {
      running = false;
    }
  };

  void tick();
  setInterval(() => { void tick(); }, 10 * 60 * 1000);
}

// Бот «Контроль звонков»: тик раз в минуту, движок в lib/bots/callControl.ts.
// Гейт — НЕ env, а call_control_settings.enabled в БД (правится в /settings/bots):
// на dev-стенде своя системная БД (junibaseone) со своим выключателем, дублей не будет.
// Redis-замок на тик — на случай перекрытия соседних инстансов одной БД.
// «Реализация → Ответы на запросы» (решение владельца 14.10): снимок данных Панели снабжения
// раз в 15 минут — чаще бессмысленно, панель сама обновляется раз в 15 минут. Только чтение
// по SSH (monolitika-ro@5.42.106.70, команды tables/sql), запись — gzip-файл в SUPPLY_PANEL_DIR.
// Без пишущих действий в БД и рассылок — поэтому разрешена и при рубильнике (BACKGROUND_JOBS_ALLOW).
// Первый прогон — сразу при старте, чтобы раздел не ждал 15 минут после деплоя.
// «Карта показателей» (миграция 276, владелец 23.11): ночной пересчёт снимков в 03:00–03:59 МСК,
// раз в сутки — замок в Redis на дату ставится ПОСЛЕ успешного прогона. Только чтение sa + запись
// своей таблицы metric_map_snapshots; рассылок нет. Как и снимок канбана, запускается только
// ключом metricMapNightly в BACKGROUND_JOBS_ALLOW.
function scheduleMetricMapNightly() {
  let running = false;
  const tick = async () => {
    if (running) return;
    const msk = new Date(Date.now() + 3 * 3600_000);
    if (msk.getUTCHours() !== 3) return;
    const date = msk.toISOString().slice(0, 10);
    running = true;
    try {
      const { redisReady } = await import('./lib/cache/redis');
      const redis = await redisReady();
      if (redis && await redis.get(`metric-map-nightly:done:${date}`)) return;
      if (redis && !(await redis.set(`metric-map-nightly:try:${date}`, '1', 'EX', 1800, 'NX'))) return;
      const { recomputeMetricMaps } = await import('./features/metric-map/engine/service');
      const started = Date.now();
      const r = await recomputeMetricMaps(false);
      console.log(`[metricMapNightly] ${date}: снимков ${r.count}, ${Math.round((Date.now() - started) / 1000)} с`);
      if (redis) await redis.set(`metric-map-nightly:done:${date}`, '1', 'EX', 3 * 86400);
    } catch (err) {
      console.error('[metricMapNightly] не удалось:', err instanceof Error ? err.message : err);
    } finally {
      running = false;
    }
  };
  setInterval(() => { void tick(); }, 5 * 60 * 1000);
}

// Ежедневный снимок канбана повторных продаж (миграция 231, владелец 20.10): в 23:30–23:59 МСК,
// раз в сутки — замок в Redis на дату ставится ПОСЛЕ успешного прогона (как у отчётов).
function scheduleRepeatKanbanSnapshot() {
  let running = false;
  const tick = async () => {
    if (running) return;
    const msk = new Date(Date.now() + 3 * 3600_000);
    if (msk.getUTCHours() !== 23 || msk.getUTCMinutes() < 30) return;
    const date = msk.toISOString().slice(0, 10);
    running = true;
    try {
      const { redisReady } = await import('./lib/cache/redis');
      const redis = await redisReady();
      if (redis && await redis.get(`repeat-kanban-snapshot:done:${date}`)) return;
      if (redis && !(await redis.set(`repeat-kanban-snapshot:try:${date}`, '1', 'EX', 1800, 'NX'))) return;
      const { buildDailySnapshot } = await import('./features/repeat-kanban/engine/snapshot');
      const r = await buildDailySnapshot(date);
      console.log(`[repeatKanbanSnapshot] ${r.date}: менеджеров ${r.managers}, записано ${r.written}, пропущено ${r.skipped}, ${Math.round(r.ms / 1000)} с`);
      if (redis) await redis.set(`repeat-kanban-snapshot:done:${date}`, '1', 'EX', 3 * 86400);
    } catch (err) {
      console.error('[repeatKanbanSnapshot] не удалось:', err instanceof Error ? err.message : err);
    } finally {
      running = false;
    }
  };
  setInterval(() => { void tick(); }, 5 * 60 * 1000);
}

// Очередь задач канбана повторных (миграция 237, владелец 22.10): раз в 2 минуты выдаёт позиции «до нормы»
// (рабочие часы МСК проверяет сам прогон). Пишет в Битрикс (сделки/задачи) — только по позициям, которые
// поставил РОП; Redis-замок — чтобы два процесса не выдали одно и то же.
function scheduleRepeatQueueIssue() {
  let running = false;
  const tick = async () => {
    if (running) return;
    running = true;
    try {
      const { redisReady } = await import('./lib/cache/redis');
      const redis = await redisReady();
      if (redis && !(await redis.set('repeat-queue:issue:lock', String(process.pid), 'EX', 300, 'NX'))) return;
      try {
        const { runQueueIssue } = await import('./features/repeat-kanban/engine/queue');
        const r = await runQueueIssue();
        if (r.issued || r.removed || r.failed) console.log(`[repeatQueueIssue] менеджеров ${r.managers}, выдано ${r.issued}, снято ${r.removed}, ошибок ${r.failed}`);
      } finally {
        if (redis) await redis.del('repeat-queue:issue:lock').catch(() => {});
      }
    } catch (err) {
      console.error('[repeatQueueIssue] не удалось:', err instanceof Error ? err.message : err);
    } finally {
      running = false;
    }
  };
  setInterval(() => { void tick(); }, 2 * 60 * 1000);
}

// Утро менеджера по повторным (миграция 238): будни, час из «Настройки → Боты → Аналитик» (по умолчанию 9).
// Функция repeat_morning выключена — прогон всё равно идёт и пишет сообщения в журнал (сухой прогон).
// Статусы задач канбана повторных из Битрикса, пока синк задач стоит (владелец 09.11: «включи», «вежливо»).
// Каждые 30 минут, будни 8–21 МСК; только незакрытые задачи, пачки по 25 с паузой (taskReview.ts). Только по allow-list.
function scheduleRepeatTaskStatus() {
  let running = false;
  const tick = async () => {
    if (running) return;
    const msk = new Date(Date.now() + 3 * 3600_000);
    const dow = msk.getUTCDay(), hour = msk.getUTCHours();
    if (dow === 0 || dow === 6 || hour < 8 || hour >= 21) return;
    running = true;
    try {
      const { redisReady } = await import('./lib/cache/redis');
      const redis = await redisReady();
      if (redis && !(await redis.set('repeat-task-status:lock', String(process.pid), 'EX', 25 * 60, 'NX'))) return;
      const { refreshOpenTaskStatuses } = await import('./features/repeat-kanban/engine/taskReview');
      const r = await refreshOpenTaskStatuses();
      console.log(`[repeatTaskStatus] спросили ${r.asked}, получили ${r.got}, закрыто ${r.closed}`);
      // Задачи группы 118, изменённые с прошлого прогона, — в т.ч. поставленные в Битриксе руками (10.11).
      const { syncChangedProjectTasks } = await import('./features/repeat-kanban/engine/taskReview');
      const s = await syncChangedProjectTasks();
      console.log(`[repeatTaskStatus] изменённых задач проекта: ${s.got} (страниц ${s.pages})`);
    } catch (err) {
      console.error('[repeatTaskStatus] прогон не удался:', err instanceof Error ? err.message : err);
    } finally { running = false; }
  };
  setTimeout(() => { void tick(); }, 2 * 60 * 1000);
  setInterval(() => { void tick(); }, 30 * 60 * 1000);
}

// Автобрак по фильтру колонки (миграция 265, владелец 13.11): будни 8:00 МСК — правила с «Применять автоматически»,
// каждое от имени автора по его зоне, партии по очереди с паузами (autoBrak.ts). На проде — в BACKGROUND_JOBS_ALLOW.
function scheduleRepeatAutoBrak() {
  let lastDate = '';
  let running = false;
  const tick = async () => {
    if (running) return;
    const msk = new Date().toLocaleString('sv-SE', { timeZone: 'Europe/Moscow' });
    const [date, time] = msk.split(' ');
    const hour = parseInt(time.slice(0, 2), 10);
    const dow = new Date(`${date}T12:00:00Z`).getUTCDay();
    if (dow === 0 || dow === 6 || lastDate === date || hour < 8 || hour > 10) return;
    running = true;
    try {
      const outcome = await runOnceADayMsk('repeat-auto-brak', date, async () => {
        const { runAutoBrakDaily } = await import('./features/repeat-kanban/engine/autoBrak');
        const r = await runAutoBrakDaily();
        console.log(`[repeatAutoBrak] ${date}: правил с авто ${r.rules}, партий ${r.batches}, заказчиков ${r.customers}`);
      });
      if (outcome !== 'busy' && outcome !== 'lock-error') lastDate = date;
    } catch (err) {
      console.error('[repeatAutoBrak] тик не удался:', err instanceof Error ? err.message : err);
    } finally { running = false; }
  };
  setInterval(() => { void tick(); }, 60 * 1000);
}

function scheduleRepeatMorning() {
  let lastDate = '';
  let running = false;
  const tick = async () => {
    if (running) return;
    const msk = new Date().toLocaleString('sv-SE', { timeZone: 'Europe/Moscow' });
    const [date, time] = msk.split(' ');
    const hour = parseInt(time.slice(0, 2), 10);
    const dow = new Date(`${date}T12:00:00Z`).getUTCDay();
    if (dow === 0 || dow === 6 || lastDate === date) return;
    running = true;
    try {
      const { getBotFunctionConfig } = await import('./lib/bitrix/notify');
      const at = (await getBotFunctionConfig('repeat_morning')).hour ?? 9;
      if (hour < at || hour > at + 2) return;
      const outcome = await runOnceADayMsk('repeat-morning', date, async () => {
        const { runRepeatMorning } = await import('./features/repeat-kanban/engine/morning');
        const r = await runRepeatMorning(date);
        console.log(`[repeatMorning] ${date}: сообщений ${r.built}, в журнал ${r.logged}, отправлено ${r.sent}, ошибок ${r.failed}${r.dryRun ? ' (сухой прогон — функция выключена)' : ''}`);
      });
      if (outcome !== 'busy' && outcome !== 'lock-error') lastDate = date;
    } catch (err) {
      console.error('[repeatMorning] тик не удался:', err instanceof Error ? err.message : err);
    } finally { running = false; }
  };
  setInterval(() => { void tick(); }, 60 * 1000);
}

// Состав очередей канбана запросов логистам = участники проектов Битрикса (решение владельца 19.11, миграция 268):
// раз в 6 часов sonet_group.user.get по каждой активной очереди (только чтение Битрикса). Один синк на кластер —
// pg_try_advisory_lock внутри. На проде — через BACKGROUND_JOBS_ALLOW=…,logistQueueMembers (включает отдельно владелец/оркестратор).
function scheduleLogistQueueMembers() {
  let running = false;
  const tick = async () => {
    if (running) return;
    running = true;
    try {
      const { syncQueueMembersFromBitrix } = await import('./features/logist-kanban/engine/requests/queues');
      const r = await syncQueueMembersFromBitrix('job:logistQueueMembers');
      if (r.skipped) return;
      console.log(`[logistQueueMembers] очередей ${r.queues}, обновлено ${r.synced}, участников ${r.members}, уволенных пропущено ${r.inactiveSkipped}`
        + (r.failed.length ? `, не прочитано ${r.failed.length}: ${r.failed.map(f => `${f.groupId} (${f.error})`).join('; ')}` : ''));
    } catch (err) {
      // до миграций 267/268 таблиц нет — молча ждём
      if ((err as { code?: string }).code !== '42P01' && (err as { code?: string }).code !== '42703') {
        console.error('[logistQueueMembers] не удалось:', err instanceof Error ? err.message : err);
      }
    } finally {
      running = false;
    }
  };
  setTimeout(() => { void tick(); }, 5 * 60 * 1000);
  setInterval(() => { void tick(); }, 6 * 60 * 60 * 1000);
}

// «Поставщики и закупки» в окне запроса логисту (миграция 326, владелец 10.12): ночная перезаливка копии Базы поставщиков —
// ssh-архив (учётка только на чтение) → supdb_* одной транзакцией (features/logist-kanban/engine/suppliers/archive.ts).
// Выключена, пока не заданы SUPPLIER_DB_SSH_TARGET и SUPPLIER_DB_SSH_KEY (ключ на VM кладёт владелец). На проде — ключ
// supplierDb в BACKGROUND_JOBS_ALLOW. Окно 06:00–07:59 МСК (архив собирается ночью); источник разрешает ≤12 скачиваний
// в сутки и банит IP за неудачные входы — поэтому не больше 2 попыток в сутки и не чаще раза в час, без повторов в цикле.
function scheduleSupplierDb() {
  let running = false;
  let warned = false;
  const mem = { date: '', tries: 0, done: false };
  const tick = async () => {
    if (running) return;
    const msk = new Date(Date.now() + 3 * 3600_000);
    const h = msk.getUTCHours();
    if (h < 6 || h > 7) return;
    const date = msk.toISOString().slice(0, 10);
    running = true;
    try {
      const { archiveConfig, fetchAndImport } = await import('./features/logist-kanban/engine/suppliers/archive');
      if (!archiveConfig()) {
        if (!warned) console.log('[supplierDb] выключена: не заданы SUPPLIER_DB_SSH_TARGET / SUPPLIER_DB_SSH_KEY');
        warned = true;
        return;
      }
      if (mem.date !== date) Object.assign(mem, { date, tries: 0, done: false });
      if (mem.done || mem.tries >= 2) return;
      const { redisReady } = await import('./lib/cache/redis');
      const redis = await redisReady().catch(() => null);
      if (redis) {
        if (await redis.get(`supplier-db:done:${date}`)) { mem.done = true; return; }
        if (Number(await redis.get(`supplier-db:tries:${date}`)) >= 2) return;
        if (!(await redis.set(`supplier-db:try:${date}`, '1', 'EX', 3600, 'NX'))) return;
        await redis.incr(`supplier-db:tries:${date}`);
        await redis.expire(`supplier-db:tries:${date}`, 2 * 86400);
      }
      mem.tries++;
      const { systemDb } = await import('./lib/db/clients');
      const r = await fetchAndImport(systemDb());
      mem.done = true;
      if (redis) await redis.set(`supplier-db:done:${date}`, '1', 'EX', 2 * 86400);
      console.log(`[supplierDb] ${date}: товаров ${r.products}, поставщиков ${r.suppliers}, закупок ${r.purchases}, котировок ${r.quotes}, ${r.ms} мс`);
    } catch (err) {
      if ((err as { code?: string }).code === '42P01') console.warn('[supplierDb] нет таблиц supdb_* — миграция 326 не накатана');
      else console.error('[supplierDb] не удалось:', err instanceof Error ? err.message : err);
    } finally {
      running = false;
    }
  };
  setInterval(() => { void tick(); }, 10 * 60 * 1000);
}

// Канбан запросов логистам, S4: повтор записи в дубль-задачи Битрикса (очередь logist_bx_outbox, бэкофф 1…60 мин).
// Сама запись за флагом LOGIST_BX_WRITE (по умолчанию выключена) — без него тик ничего не делает.
// «Задачник» (TASKER_SPEC.md): досылка в Битрикс (outbox) каждую минуту + автозамер задач с
// наступившей контрольной датой раз в 15 мин (features/tasker/engine/job.ts). На проде — имя
// «tasker» в BACKGROUND_JOBS_ALLOW. 42P01 — миграция 274 ещё не накачена: молчим.
// «Большой чек по газобетону» (14.12, v2 15.12, features/big-deals-kanban/gasbeton/job.ts): раз в 5 мин — новые задачи БЧ с
// суммой ≥ порога и основной группой «Газобетон» → задача менеджеру «Укажите адрес объекта»; адрес получен → задача по сделке
// отделу «Газобетон». Сообщения бота обоим. Пишет в Битрикс
// (через outbox Задачника) и в личку — на проде только ключом bigGasbeton в BACKGROUND_JOBS_ALLOW. 42P01/42703 — миграции
// 327/328 не накачены: молчим. Advisory lock внутри.
function scheduleBigGasbeton() {
  let running = false;
  const tick = async () => {
    if (running) return;
    running = true;
    try {
      const { bigGasbetonTick } = await import('./features/big-deals-kanban/gasbeton/job');
      const r = await bigGasbetonTick();
      if (r && (r.managerTasks || r.created || r.managerNotified || r.notified || r.errors.length)) {
        console.log(`[bigGasbeton] менеджерам (адрес): ${r.managerTasks}, отделу: ${r.created}, сообщений: ${r.managerNotified}+${r.notified}, ждут сделку: ${r.waiting}${r.errors.length ? `, ошибки: ${r.errors.join(' | ')}` : ''}`);
      }
    } catch (err) {
      if (!['42P01', '42703'].includes((err as { code?: string }).code ?? '')) console.error('[bigGasbeton] не удалось:', err instanceof Error ? err.message : err);
    } finally { running = false; }
  };
  setTimeout(() => { void tick(); }, 2 * 60 * 1000);
  setInterval(() => { void tick(); }, 5 * 60 * 1000);
}

// Стоп-лист номеров (21.12, features/phone-stoplist): страховка к событиям app/api/bitrix/crm-events — раз в 15 минут
// карточки, изменённые после отметки, сверяются со стоп-листом; совпадение → сообщение бота (phone_stoplist). На проде —
// ключ phoneStoplist в BACKGROUND_JOBS_ALLOW. Пустой стоп-лист — Битрикс не трогает. 42P01 — миграция 338 не накачена: молчим.
function schedulePhoneStoplist() {
  let running = false;
  const tick = async () => {
    if (running) return;
    running = true;
    try {
      const { phoneStoplistPollTick } = await import('./features/phone-stoplist/engine');
      const r = await phoneStoplistPollTick();
      if (r?.notified) console.log(`[phoneStoplist] проверено карточек: ${r.checked}, нарушений: ${r.notified}`);
    } catch (err) {
      if ((err as { code?: string }).code !== '42P01') console.error('[phoneStoplist] не удалось:', err instanceof Error ? err.message : err);
    } finally { running = false; }
  };
  setTimeout(() => { void tick(); }, 3 * 60 * 1000);
  setInterval(() => { void tick(); }, 15 * 60 * 1000);
}

function scheduleTasker() {
  let running = false;
  const tick = async () => {
    if (running) return;
    running = true;
    try {
      const { taskerTick } = await import('./features/tasker/engine/job');
      const r = await taskerTick();
      if (r && (r.drained || r.measured || r.failed)) console.log(`[tasker] досылка: ${r.drained}, замеров: ${r.measured}, сбоев замера: ${r.failed}`);
    } catch (err) {
      if ((err as { code?: string }).code !== '42P01') console.error('[tasker] не удалось:', err instanceof Error ? err.message : err);
    } finally { running = false; }
  };
  setTimeout(() => { void tick(); }, 90 * 1000);
  setInterval(() => { void tick(); }, 60 * 1000);
}

// Задачник — опрос участников-менеджеров после планёрки (ТЗ tz/2026-11-30_tasker.md п.8, features/tasker/meetings/polls/job.ts):
// тик раз в 2 мин — закрыть просроченные, создать опросы по прошедшим вхождениям, запустить очередь, одно напоминание.
// Гейт — функция бота tasker_meeting_polls (выключена миграцией 307), будни 09–19 МСК. Advisory lock внутри.
// На проде — ключ meetingPolls в BACKGROUND_JOBS_ALLOW. Нет таблиц 307 — молчит.
function scheduleMeetingPolls() {
  const tick = async () => {
    try {
      const { meetingPollsTick } = await import('./features/tasker/meetings/polls/job');
      const r = await meetingPollsTick();
      if (r && (r.closed || r.created || r.started || r.reminded)) {
        console.log(`[meetingPolls] закрыто: ${r.closed}, новых опросов: ${r.created}, начато: ${r.started}, напоминаний: ${r.reminded}`);
      }
    } catch (err) {
      console.error('[meetingPolls] не удалось:', err instanceof Error ? err.message : err);
    }
  };
  setTimeout(() => { void tick(); }, 2 * 60 * 1000);
  setInterval(() => { void tick(); }, 2 * 60 * 1000);
}

// «Большой брат» — сторож МОПов (lib/bots/idleWatch.ts): тик раз в 5 мин, бот «Аналитик» пишет менеджеру/РОПу,
// если в рабочем окне N минут нет звонков, движения сделок и задач. Гейт — idle_watch_settings.enabled в БД
// (из коробки выключен, dry_run). Один тик на кластер — pg_try_advisory_lock. 42P01 — миграция 295 не накачена.
// На проде — ключ idleWatch в BACKGROUND_JOBS_ALLOW.
function scheduleIdleWatch() {
  let running = false;
  const tick = async () => {
    if (running) return;
    running = true;
    const { systemDb } = await import('./lib/db/clients');
    const client = await systemDb().connect().catch(() => null);
    if (!client) { running = false; return; }
    try {
      const lock = await client.query<{ ok: boolean }>(`SELECT pg_try_advisory_lock(hashtext('idle_watch_job')) AS ok`);
      if (!lock.rows[0]?.ok) return;
      try {
        const { runIdleWatchCycle } = await import('./lib/bots/idleWatch');
        const summary = await runIdleWatchCycle();
        if (summary !== 'disabled') console.log(`[idleWatch] ${summary}`);
      } finally {
        await client.query(`SELECT pg_advisory_unlock(hashtext('idle_watch_job'))`).catch(() => {});
      }
    } catch (err) {
      if ((err as { code?: string }).code !== '42P01') console.error('[idleWatch] цикл упал:', err instanceof Error ? err.message : err);
    } finally {
      client.release();
      running = false;
    }
  };
  setTimeout(() => { void tick(); }, 3 * 60 * 1000);
  setInterval(() => { void tick(); }, 5 * 60 * 1000);
}

// «Большой брат», поток D — дневной агрегат activity_daily (features/big-brother/engine/daily/build.ts).
// Ночь 01:00–01:59 МСК, раз в сутки: вчерашний день начисто + досборка пропущенных дат за год (≤ 30 за ночь) +
// TTL-чистка подробной ленты (purgeOldActivity — activity_events / activity_minutes старше 90 дней; агрегат бессрочен).
// Днём раз в 15 мин — пересчёт «сегодня» (вкладка «Люди», календарь). Читает sa/va + system, пишет только activity_*;
// рассылок нет. На проде с рубильником — ключ activityDaily в BACKGROUND_JOBS_ALLOW. Нет таблиц (миграция 296 не
// накатана) — тихо ждём.
function scheduleActivityDaily() {
  let running = false;
  let lastNight = '';
  const quiet = (err: unknown) => (err as { code?: string }).code === '42P01';
  const tick = async () => {
    if (running) return;
    running = true;
    try {
      const msk = new Date(Date.now() + 3 * 3600_000);
      const date = msk.toISOString().slice(0, 10);
      if (msk.getUTCHours() === 1 && lastNight !== date) {
        const outcome = await runOnceADayMsk('activity-daily:nightly', date, async () => {
          const { runActivityDailyNightly } = await import('./features/big-brother/engine/daily/build');
          const { purgeOldActivity } = await import('./lib/activity/log');
          const log = await runActivityDailyNightly();
          const purged = await purgeOldActivity();
          console.log(`[activityDaily] ночь: ${log.join('; ')}; TTL: событий ${purged.events}, минут ${purged.minutes}`);
        });
        if (outcome === 'ran' || outcome === 'already') lastNight = date;
      } else {
        const { runActivityDailyToday } = await import('./features/big-brother/engine/daily/build');
        console.log(`[activityDaily] сегодня ${await runActivityDailyToday()}`);
      }
    } catch (err) {
      if (!quiet(err)) console.error('[activityDaily] не удалось:', err instanceof Error ? err.message : err);
    } finally {
      running = false;
    }
  };
  setTimeout(() => { void tick(); }, 4 * 60 * 1000);
  setInterval(() => { void tick(); }, 15 * 60 * 1000);
}

// «Большой брат», поток G — еженедельный дайджест директору ботом «Аналитик» (lib/jobs/bigBrotherDigest.ts).
// Понедельник, с часа из настроек (дефолт 9:00 МСК) в течение 3 часов — ретраи; раз в сутки (runOnceADayMsk). Включение,
// получатели и режим «предпросмотр» — bot_channels.big_brother_digest (вкладка «Сигналы»). Ключ bigBrotherDigest.
function scheduleBigBrotherDigest() {
  let running = false;
  let lastDate = '';
  const tick = async () => {
    if (running) return;
    const msk = new Date(Date.now() + 3 * 3600_000);
    const date = msk.toISOString().slice(0, 10);
    if (msk.getUTCDay() !== 1 || lastDate === date) return;
    running = true;
    try {
      const { loadDigestSettings } = await import('./features/big-brother/engine/signals/settings');
      const s = await loadDigestSettings();
      const h = msk.getUTCHours();
      if (!s.installed || !s.enabled || h < s.hour || h > s.hour + 2) return;
      const outcome = await runOnceADayMsk('bb-digest:weekly', date, async () => {
        const { runBigBrotherDigest } = await import('./lib/jobs/bigBrotherDigest');
        console.log(`[bigBrotherDigest] ${await runBigBrotherDigest()}`);
      });
      if (outcome === 'ran' || outcome === 'already') lastDate = date;
    } catch (err) {
      console.error('[bigBrotherDigest] не удалось:', err instanceof Error ? err.message : err);
    } finally {
      running = false;
    }
  };
  setInterval(() => { void tick(); }, 10 * 60 * 1000);
}

// «Висяки» канбана РОПа (lib/jobs/ropCycles.ts): отчёт директору по РОПам, рабочие дни, проверки 12:00/16:00/17:30 МСК,
// отправка с 15-минутной задержкой (звонки доезжают из Roan). Тик раз в 2 мин; повтор отправки исключён снимком
// rop_cycle_checks (UNIQUE day+check). Включение/получатели/режим — bot_channels.rop_cycles. Ключ ropCycles.
// Нет миграции 310 — 'disabled'/42P01, молчит.
function scheduleRopCycles() {
  let running = false;
  const tick = async () => {
    if (running) return;
    running = true;
    try {
      const { runRopCyclesTick } = await import('./lib/jobs/ropCycles');
      const r = await runRopCyclesTick();
      if (r !== 'not-due' && r !== 'disabled' && r !== 'already') console.log(`[ropCycles] ${r}`);
    } catch (err) {
      if ((err as { code?: string }).code !== '42P01') console.error('[ropCycles] не удалось:', err instanceof Error ? err.message : err);
    } finally {
      running = false;
    }
  };
  setInterval(() => { void tick(); }, 2 * 60 * 1000);
}

function scheduleLogistBxSync() {
  let running = false;
  const tick = async () => {
    const on = (v?: string) => ['1', 'true', 'on'].includes(v ?? '');
    // LOGIST_BX_FORM_TASK (16.12) — только создание задачи из формы; повтор неудавшегося создания — тоже здесь
    if (running || !(on(process.env.LOGIST_BX_WRITE) || on(process.env.LOGIST_BX_FORM_TASK))) return;
    running = true;
    try {
      const { drainAll } = await import('./features/logist-kanban/engine/bitrix/sync');
      const r = await drainAll();
      if (r.requests) console.log(`[logistBxSync] запросов ${r.requests}, выполнено шагов ${r.done}, с ошибкой ${r.errors}`);
    } catch (err) {
      if ((err as { code?: string }).code !== '42P01') console.error('[logistBxSync] не удалось:', err instanceof Error ? err.message : err);
    } finally {
      running = false;
    }
  };
  setInterval(() => { void tick(); }, 60 * 1000);
}

// Канбан запросов логистам, S5: раз в 10 минут — проверка SLA (бот «Аналитик»: «горит» логистам, «просрочен» РОПу;
// только в рабочее время, раз на цикл — журнал logist_request_notifications) и раз в час — исход сделок из sa.deals
// (syncDealOutcomes: продано/забраковано → deal_outcome, вкладка «Сделки», «Сумма продаж»). Отправка гейтится функциями
// бота logist_requests / logist_requests_staff и общим dry-run. Один тик на кластер — pg_try_advisory_lock.
// На проде — BACKGROUND_JOBS_ALLOW=…,logistRequests.
function scheduleLogistRequests() {
  let running = false;
  let lastOutcomes = 0;
  const tick = async () => {
    if (running) return;
    running = true;
    const { systemDb } = await import('./lib/db/clients');
    const client = await systemDb().connect().catch(() => null);
    if (!client) { running = false; return; }
    try {
      const lock = await client.query<{ ok: boolean }>(`SELECT pg_try_advisory_lock(hashtext('logist_requests_job')) AS ok`);
      if (!lock.rows[0]?.ok) return;
      try {
        const { sweepSla } = await import('./features/logist-kanban/engine/requests/notify');
        const s = await sweepSla();
        if (s.sent) console.log(`[logistRequests] SLA: на логисте ${s.checked}, горит ${s.hot}, просрочено ${s.overdue}, сообщений ${s.sent}`);
        if (Date.now() - lastOutcomes > 60 * 60 * 1000) {
          lastOutcomes = Date.now();
          const { syncDealOutcomes } = await import('./features/logist-kanban/engine/requests/repo');
          const o = await syncDealOutcomes();
          if (o.updated) console.log(`[logistRequests] исход сделок: проверено ${o.checked}, отмечено ${o.updated}`);
        }
      } finally {
        await client.query(`SELECT pg_advisory_unlock(hashtext('logist_requests_job'))`).catch(() => {});
      }
    } catch (err) {
      // до миграций 267/272 таблиц нет — молча ждём
      if ((err as { code?: string }).code !== '42P01') console.error('[logistRequests] не удалось:', err instanceof Error ? err.message : err);
    } finally {
      client.release();
      running = false;
    }
  };
  setTimeout(() => { void tick(); }, 2 * 60 * 1000);
  setInterval(() => { void tick(); }, 10 * 60 * 1000);
}

function scheduleSupplyPanelSync() {
  let running = false;
  const tick = async () => {
    if (running) return;
    running = true;
    try {
      const { refreshSnapshot } = await import('./lib/supplyPanel/snapshot');
      const r = await refreshSnapshot();
      console.log(`[supplyPanelSync] снимок ${r.builtAt}: задач ${r.tasks}, ${Math.round(r.bytes / 1024)} КБ, ${r.ms} мс`);
    } catch (err) {
      console.error('[supplyPanelSync] не удалось:', err instanceof Error ? err.message : err);
    } finally {
      running = false;
    }
  };
  void tick();
  setInterval(() => { void tick(); }, 15 * 60 * 1000);
}

function scheduleCallControl() {
  let running = false; // защита от наложения тиков внутри процесса

  const tick = async () => {
    if (running) return;
    running = true;
    try {
      try {
        const { redisReady } = await import('./lib/cache/redis');
        const redis = await redisReady();
        if (redis) {
          const acquired = await redis.set('call-control:tick', '1', 'EX', 55, 'NX');
          if (acquired !== 'OK') return;
        }
      } catch (err) {
        console.warn('[callControl] Redis-лок не проверить (ошибка), пропускаю тик:', err instanceof Error ? err.message : err);
        return;
      }

      const { runCallControlCycle } = await import('./lib/bots/callControl');
      const summary = await runCallControlCycle();
      if (summary !== 'disabled') console.log(`[callControl] ${summary}`);
    } catch (err) {
      console.error('[callControl] цикл упал:', err);
    } finally {
      running = false;
    }
  };

  setInterval(() => { void tick(); }, 60 * 1000);
}

// Ежедневный отчёт «МОСКВА» в личку владельца через бота «Аналитик» в 18:00 МСК.
// Включается только если задан DAILY_REPORT_BITRIX_USER_ID (на dev-машине не задаём,
// чтобы запущенный dev-сервер не слал дубли). Защита от повторной отправки после
// рестарта процесса — Redis SET NX; без Redis — in-memory флаг на дату.
interface DailyReportJob {
  /** Имя для логов: «dailyReport» / «osTeamsReport». */
  name: string;
  /** Префикс Redis-ключей замков — свой у каждого отчёта. */
  lockPrefix: string;
  /** Получатель (bitrix id). Пустой — джоба не запускается. */
  recipient: string | undefined;
  send: () => Promise<unknown>;
}

// Один планировщик на все ежедневные отчёты «план/факт» (задача 03.08: к отчёту
// «МОСКВА» добавился отчёт по командам Общестроя для Коваленко). Логика замков
// здесь выстрадана (см. историю правок 30.07 и задачи 2776) — дублировать её
// вторым экземпляром нельзя, поэтому джоба параметризована.
function scheduleMoscowReport() {
  scheduleDailyReport({
    name: 'dailyReport',
    lockPrefix: 'daily-report',
    recipient: process.env.DAILY_REPORT_BITRIX_USER_ID,
    send: async () => {
      const { sendDailyMoscowReport } = await import('./lib/jobs/dailyMoscowReport');
      return sendDailyMoscowReport();
    },
  });
}

function scheduleDailyReport(job: DailyReportJob) {
  // Получателей теперь резолвит сама send() (настройки функции → env), поэтому
  // отсутствие env больше не повод не запускать джобу (реестр функций 09.09).
  const recipient = job.recipient || '(из настроек функции)';

  // Окно отправки 18:00–19:59 МСК: тик раз в минуту, при неудаче — ПОВТОР на
  // следующем тике (правка 30.07 после реального пропуска: Битрикс оборвал
  // 10-мегабайтный ответ mlt.sales.list, отправка упала, а замок уже стоял —
  // отчёт молча потерялся за день). Замок в Redis теперь ставится ТОЛЬКО ПОСЛЕ
  // успешной отправки, до этого от гонки соседних инстансов защищает короткий
  // «замок попытки» (2 мин) — он же не даёт двум процессам слать одновременно.
  const SEND_HOUR_FROM = 18;
  const SEND_HOUR_TO = 19; // включительно — запас на ретраи
  let lastSentDate = '';   // in-memory fallback, если Redis недоступен
  let running = false;

  const tick = async () => {
    if (running) return;
    const msk = new Date().toLocaleString('sv-SE', { timeZone: 'Europe/Moscow' }); // 'YYYY-MM-DD HH:mm:ss'
    const [date, time] = msk.split(' ');
    const hour = parseInt(time.slice(0, 2), 10);
    if (hour < SEND_HOUR_FROM || hour > SEND_HOUR_TO || lastSentDate === date) return;

    running = true;
    // Задача 2776: раньше `running = true` мог повиснуть навсегда, если ниже
    // сработал ранний `return` (уже отправлено другим инстансом / занято) —
    // finally стоял только вокруг ВТОРОГО try (отправка), а не вокруг первого
    // (Redis-лок), и ни один из тех return'ов до него не доходил. На практике
    // это означало, что после первого же такого случая джоба переставала
    // тикать до перезапуска процесса. Теперь весь тик — один try/finally.
    try {
      let redis: Awaited<ReturnType<typeof import('./lib/cache/redis')['getRedis']>> = null;
      try {
        const { redisReady } = await import('./lib/cache/redis');
        redis = await redisReady();
        if (redis) {
          // Уже отправлен другим инстансом сегодня?
          if (await redis.get(`${job.lockPrefix}:sent:${date}`)) { lastSentDate = date; return; }
          // Замок ПОПЫТКИ: кто-то прямо сейчас собирает отчёт — не дублируем.
          const attempt = await redis.set(`${job.lockPrefix}:attempt:${date}`, '1', 'EX', 120, 'NX');
          if (attempt !== 'OK') return;
        }
      } catch (err) {
        // Ошибка Redis-лока ≠ «Redis не настроен» (redis===null — штатно, шлём
        // через in-memory `lastSentDate`). Не уверены, свободен ли лок —
        // пропускаем тик, следующий (через минуту) попробует снова.
        console.warn(`[${job.name}] Redis-лок не проверить (ошибка), пропускаю тик:`, err instanceof Error ? err.message : err);
        return;
      }

      try {
        await job.send();
        lastSentDate = date;
        if (redis) await redis.set(`${job.lockPrefix}:sent:${date}`, '1', 'EX', 24 * 3600).catch(() => {});
        console.log(`[${job.name}] отчёт за ${date} отправлен пользователю ${recipient}`);
      } catch (err) {
        // НЕ ставим флаг «отправлено» — следующий тик (через минуту) попробует снова,
        // пока не кончится окно 18:00–19:59.
        console.error(`[${job.name}] отправка не удалась, повтор через минуту:`, err);
        if (redis) await redis.del(`${job.lockPrefix}:attempt:${date}`).catch(() => {});
      }
    } finally {
      running = false;
    }
  };

  setInterval(() => { void tick(); }, 60 * 1000);
}
