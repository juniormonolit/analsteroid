'use client';
// Сменили менеджера в форме — его имя в уже набранном тексте меняется на имя нового (22.12: в «Сообщении менеджеру»
// оставалось «это manager147 из компании…», хотя выбрали Софью Захарову). Имена — те же, что подставляют шаблоны
// ({{Менеджер}}, {{Имя менеджера}}): спрашиваем сервер тем же рендером. Замена — swapManagerName.
import { useEffect, useRef, useState } from 'react';
import { swapManagerName, type ManagerNames } from '@/features/repeat-kanban/engine/templatePlaceholders';
import { renderTemplateText } from './useTemplateLibrary';

const cache = new Map<string, Promise<ManagerNames>>();
function managerNames(managerId: string, mock: boolean): Promise<ManagerNames> {
  const key = `${managerId}:${mock}`;
  let p = cache.get(key);
  if (!p) {
    p = renderTemplateText('[{{manager}}|{{manager_first_name}}]', { managerId }, mock).then(t => {
      const m = /^\[([^|]*)\|([^\]]*)\]$/.exec(t.trim());
      if (!m) throw new Error('Не удалось узнать имя менеджера');
      return { full: m[1].trim(), first: m[2].trim() };
    });
    cache.set(key, p);
    p.catch(() => cache.delete(key));
  }
  return p;
}

/**
 * managerId — кому уйдёт текст сейчас; writtenFor — для кого написан сохранённый черновик (по умолчанию — тот же).
 * onSwap получает функцию замены (применять к СВЕЖЕМУ тексту, через функциональный setState) и id нового менеджера.
 * busy — имя ещё меняется, отправлять рано; failed — не вышло, текст прежний.
 */
export function useManagerNameInText({ managerId, writtenFor, text, onSwap, mock = false }: {
  managerId: string; writtenFor?: string; text: string; onSwap: (swap: (t: string) => string, managerId: string) => void; mock?: boolean;
}): { busy: boolean; failed: boolean } {
  const current = useRef(writtenFor ?? managerId);
  const [state, setState] = useState<'idle' | 'busy' | 'failed'>('idle');
  const live = useRef({ text, onSwap });
  live.current = { text, onSwap };
  useEffect(() => {
    const from = current.current;
    if (from === managerId) { setState('idle'); return; }
    if (!live.current.text.trim()) { current.current = managerId; live.current.onSwap(t => t, managerId); setState('idle'); return; }
    let off = false;
    setState('busy');
    Promise.all([managerNames(from, mock), managerNames(managerId, mock)]).then(([a, b]) => {
      if (off) return;
      current.current = managerId;
      live.current.onSwap(t => swapManagerName(t, a, b), managerId);
      setState('idle');
    }, () => { if (!off) setState('failed'); });
    return () => { off = true; };
  }, [managerId, mock]);
  return { busy: state === 'busy', failed: state === 'failed' };
}

export const NAME_SWAP_FAILED = 'Имя менеджера в тексте не обновилось — проверьте его перед отправкой.';
