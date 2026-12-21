'use client';
// useReadOnly() — режим «только чтение» текущего пользователя (роль «Маркетолог», lib/auth/readOnly.ts).
// Провайдер ставит AppShell по сессии. Где дёшево — прятать кнопки изменения: `const readOnly = useReadOnly();`
// Сервер (proxy.ts) запрещает изменения и без этого хука — хук только убирает из UI заведомо отказные кнопки.
import { createContext, useContext } from 'react';

const ReadOnlyContext = createContext(false);

export const ReadOnlyProvider = ReadOnlyContext.Provider;

export function useReadOnly(): boolean {
  return useContext(ReadOnlyContext);
}
