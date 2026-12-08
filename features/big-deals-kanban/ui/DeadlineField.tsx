// Пикер срока переехал в общий components/task-window/DeadlineField (ТЗ единого канбана, 08.12).
// Реэкспорт — для веток, которые ещё импортируют старый путь.
export { DeadlineField, mskInputToIso, quickDeadline, defaultDeadline } from '@/components/task-window/DeadlineField';
