'use client';
// Телефон клиента: звонок в один тап (tel:) и копирование. Из окна задачи больших (РОП 18.11); крупный вариант — окно
// задачи повторки (ТЗ 03.12, п. 2, Лёня: «номер огромными буквами рядом с фамилией»): клик по номеру на компьютере —
// копирование с «Скопировано», на таче — звонок (tel:), рядом всегда кнопка «копировать».
import { useState } from 'react';
import { Check, Copy, Phone } from 'lucide-react';
import { useIsTouch } from '@/lib/hooks/useMediaQuery';

const small = 'inline-flex min-h-11 items-center gap-1 rounded-md border border-[var(--color-border)] px-3 text-xs hover:bg-[var(--color-bg-hover)] sm:min-h-8';

async function copyText(s: string): Promise<boolean> {
  try { await navigator.clipboard.writeText(s); return true; } catch { window.prompt('Скопируйте телефон', s); return false; }
}

export function PhoneLink({ phone, size = 'sm' }: { phone: string; size?: 'sm' | 'lg' }) {
  const [copied, setCopied] = useState(false);
  const touch = useIsTouch();
  const tel = `tel:${phone.replace(/[^\d+]/g, '')}`;
  const copy = async () => { if (await copyText(phone)) { setCopied(true); setTimeout(() => setCopied(false), 1500); } };
  if (size === 'lg') {
    const num = 'inline-flex min-h-11 items-center gap-1.5 rounded-lg px-1.5 text-[20px] font-bold tabular-nums leading-none tracking-tight text-[var(--color-text)] hover:bg-[var(--color-bg-hover)] sm:text-[22px]';
    return (
      <span className="relative inline-flex min-w-0 items-center gap-0.5">
        {touch
          ? <a href={tel} className={num} title="Позвонить клиенту"><Phone size={18} aria-hidden />{phone}</a>
          : <button type="button" onClick={copy} className={num} title="Скопировать номер (один клик)"><Phone size={18} aria-hidden />{phone}</button>}
        <button type="button" onClick={copy} aria-label="Скопировать телефон" title="Скопировать телефон"
          className="tap-target inline-flex h-9 w-9 items-center justify-center rounded-md text-[var(--color-text-secondary)] hover:bg-[var(--color-bg-hover)]">
          {copied ? <Check size={16} className="text-[var(--color-positive)]" /> : <Copy size={16} />}
        </button>
        {copied && <span role="status" className="absolute left-0 top-full z-10 mt-1 whitespace-nowrap rounded-md bg-[var(--color-text)] px-2 py-1 text-[12px] font-medium text-[var(--color-bg)] shadow">Скопировано</span>}
      </span>
    );
  }
  return (
    <span className="inline-flex items-stretch">
      <a href={tel} className={`${small} rounded-r-none font-medium text-[var(--color-text)]`} title="Позвонить клиенту">
        <Phone size={12} /> {phone}
      </a>
      <button type="button" onClick={copy} aria-label="Скопировать телефон" title="Скопировать телефон" className={`${small} -ml-px rounded-l-none px-2`}>
        {copied ? <Check size={13} className="text-[var(--color-positive)]" /> : <Copy size={13} />}
      </button>
    </span>
  );
}
