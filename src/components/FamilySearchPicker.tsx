import { Check, ChevronDown, Search, Sparkles, X } from 'lucide-react';
import React, { useEffect, useMemo, useRef, useState } from 'react';
import type { MasterFamily } from '../types.ts';
import { pluralizeLessons } from '../utils/format.ts';

interface FamilySearchPickerProps {
  families: MasterFamily[];
  activeFamilyIds?: Set<number>;
  value: string;
  onChange: (familyId: string) => void;
  placeholder?: string;
}

function normalizeSearch(str: string): string {
  return str.toLowerCase().replace(/ё/g, 'е').trim();
}

function getFamilyDisplayTitle(f: MasterFamily): string {
  const kids = f.children.map((c) => c.name).filter(Boolean).join(', ');
  if (f.parent_name && kids) {
    return `${f.parent_name} (${kids})`;
  }
  return f.parent_name || kids || `Семья #${f.id}`;
}

export const FamilySearchPicker: React.FC<FamilySearchPickerProps> = ({
  families,
  activeFamilyIds,
  value,
  onChange,
  placeholder = 'Найти семью или ребёнка...',
}) => {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState('');
  const containerRef = useRef<HTMLDivElement | null>(null);
  const searchInputRef = useRef<HTMLInputElement | null>(null);

  const selectedFamily = useMemo(
    () => (value ? families.find((f) => String(f.id) === String(value)) ?? null : null),
    [families, value]
  );

  useEffect(() => {
    if (!open) return;
    const timer = window.setTimeout(() => {
      searchInputRef.current?.focus();
    }, 20);
    const handleOutside = (e: MouseEvent | TouchEvent) => {
      if (containerRef.current && !containerRef.current.contains(e.target as Node)) {
        setOpen(false);
      }
    };
    const handleEsc = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setOpen(false);
      }
    };
    document.addEventListener('mousedown', handleOutside);
    document.addEventListener('touchstart', handleOutside);
    document.addEventListener('keydown', handleEsc);
    return () => {
      window.clearTimeout(timer);
      document.removeEventListener('mousedown', handleOutside);
      document.removeEventListener('touchstart', handleOutside);
      document.removeEventListener('keydown', handleEsc);
    };
  }, [open]);

  const { activeFiltered, otherFiltered, totalMatched } = useMemo(() => {
    const tokens = normalizeSearch(query).split(/\s+/).filter(Boolean);

    const matched =
      tokens.length === 0
        ? families
        : families.filter((f) => {
            const phoneDigits = (f.phone || '').replace(/\D/g, '');
            const childrenText = f.children
              .map((c) => `${c.name} ${c.notes ?? ''}`)
              .join(' ');
            const haystack = normalizeSearch(
              [
                f.parent_name,
                childrenText,
                f.phone,
                phoneDigits,
                f.vk_contact,
                f.email,
                f.max_contact,
              ].join(' ')
            );
            return tokens.every((tok) => {
              if (haystack.includes(tok)) return true;
              const digits = tok.replace(/\D/g, '');
              if (digits.length >= 3 && phoneDigits.includes(digits)) return true;
              return false;
            });
          });

    const sortByName = (a: MasterFamily, b: MasterFamily) => {
      const nameA = (a.children[0]?.name || a.parent_name || '').trim();
      const nameB = (b.children[0]?.name || b.parent_name || '').trim();
      return nameA.localeCompare(nameB, 'ru', { sensitivity: 'base' });
    };

    const active: MasterFamily[] = [];
    const other: MasterFamily[] = [];
    for (const f of matched) {
      const isActive =
        Boolean(activeFamilyIds?.has(f.id)) || f.remaining_lessons > 0;
      if (isActive) active.push(f);
      else other.push(f);
    }

    active.sort(sortByName);
    other.sort(sortByName);

    return {
      activeFiltered: active,
      otherFiltered: other,
      totalMatched: matched.length,
    };
  }, [families, activeFamilyIds, query]);

  const MAX_RENDERED = 60;
  const activeSlice = activeFiltered.slice(0, MAX_RENDERED);
  const remainingSlots = Math.max(0, MAX_RENDERED - activeSlice.length);
  const otherSlice = otherFiltered.slice(0, remainingSlots);
  const hiddenCount = totalMatched - (activeSlice.length + otherSlice.length);

  const renderFamilyRow = (f: MasterFamily) => {
    const isSelected = String(f.id) === String(value);
    const kidsNames = f.children.map((c) => c.name).filter(Boolean).join(', ');
    return (
      <button
        key={f.id}
        type="button"
        onClick={() => {
          onChange(String(f.id));
          setOpen(false);
          setQuery('');
        }}
        className={`flex min-h-[44px] w-full cursor-pointer items-center justify-between gap-2 px-3 py-2 text-left text-sm transition-colors ${
          isSelected ? 'bg-[#FDF4ED] text-[#9A3412]' : 'hover:bg-[#F9FAFB]'
        }`}
      >
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-1.5">
            <span className="truncate font-medium text-[#111827]">
              {kidsNames || f.parent_name || `Семья #${f.id}`}
            </span>
            {f.remaining_lessons > 0 && (
              <span className="rounded bg-[#ECFDF5] px-1.5 py-0.5 text-[10px] font-medium text-[#065F46]">
                Ост. {pluralizeLessons(f.remaining_lessons)}
              </span>
            )}
          </div>
          <div className="mt-0.5 truncate text-[11px] text-[#6B7280] tabular-nums">
            {f.parent_name || 'Родитель не указан'}
            {f.phone ? ` · ${f.phone}` : ''}
          </div>
        </div>
        {isSelected && <Check className="h-4 w-4 shrink-0 text-[#C86D2D]" strokeWidth={2} />}
      </button>
    );
  };

  return (
    <div ref={containerRef} className="relative mt-1">
      <button
        type="button"
        onClick={() => setOpen((prev) => !prev)}
        aria-expanded={open}
        className="flex min-h-[44px] w-full cursor-pointer items-center justify-between gap-2 rounded-xl border border-[#E5E7EB] bg-[#F9FAFB] px-3 text-left text-sm transition-colors hover:border-[#D1D5DB] focus:border-[#C86D2D] focus:bg-white focus:outline-none"
      >
        <span className="flex min-w-0 items-center gap-2">
          <Search className="h-4 w-4 shrink-0 text-[#9CA3AF]" strokeWidth={1.75} />
          {selectedFamily ? (
            <span className="truncate font-medium text-[#111827]">
              {getFamilyDisplayTitle(selectedFamily)}
            </span>
          ) : (
            <span className="truncate text-[#6B7280]">{placeholder}</span>
          )}
        </span>
        <ChevronDown
          className={`h-4 w-4 shrink-0 text-[#6B7280] transition-transform ${open ? 'rotate-180' : ''}`}
          strokeWidth={1.75}
        />
      </button>

      {open && (
        <div className="absolute left-0 right-0 z-40 mt-1.5 overflow-hidden rounded-xl border border-[#E5E7EB] bg-white shadow-xl">
          <div className="border-b border-[#E5E7EB] bg-[#F9FAFB] p-2">
            <div className="relative">
              <Search
                className="pointer-events-none absolute top-1/2 left-2.5 h-4 w-4 -translate-y-1/2 text-[#9CA3AF]"
                strokeWidth={1.75}
              />
              <input
                ref={searchInputRef}
                type="text"
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                placeholder="Фамилия, имя ребёнка, родитель, телефон..."
                className="min-h-[38px] w-full rounded-lg border border-[#E5E7EB] bg-white pr-8 pl-8 text-sm text-[#111827] placeholder:text-[#9CA3AF] focus:border-[#C86D2D] focus:outline-none"
              />
              {query && (
                <button
                  type="button"
                  onClick={() => setQuery('')}
                  aria-label="Очистить поиск"
                  className="absolute top-1/2 right-1.5 inline-flex h-6 w-6 -translate-y-1/2 cursor-pointer items-center justify-center rounded text-[#6B7280] hover:bg-[#F3F4F6] hover:text-[#111827]"
                >
                  <X className="h-3.5 w-3.5" strokeWidth={1.75} />
                </button>
              )}
            </div>
          </div>

          <div className="max-h-72 divide-y divide-[#F3F4F6] overflow-y-auto">
            {totalMatched === 0 ? (
              <div className="px-3 py-5 text-center text-xs text-[#6B7280]">
                По запросу «{query}» семьи не найдены
              </div>
            ) : (
              <>
                {activeSlice.length > 0 && (
                  <div>
                    <div className="sticky top-0 z-10 flex items-center gap-1.5 border-b border-[#E5E7EB] bg-[#ECFDF5] px-3 py-1.5 text-[11px] font-semibold text-[#065F46]">
                      <Sparkles className="h-3 w-3" strokeWidth={2} />
                      <span>Активные клиенты ({activeFiltered.length})</span>
                    </div>
                    <div className="divide-y divide-[#F3F4F6]">
                      {activeSlice.map(renderFamilyRow)}
                    </div>
                  </div>
                )}

                {otherSlice.length > 0 && (
                  <div>
                    <div className="sticky top-0 z-10 border-b border-[#E5E7EB] bg-[#F9FAFB] px-3 py-1.5 text-[11px] font-semibold text-[#6B7280]">
                      Остальные по алфавиту ({otherFiltered.length})
                    </div>
                    <div className="divide-y divide-[#F3F4F6]">
                      {otherSlice.map(renderFamilyRow)}
                    </div>
                  </div>
                )}

                {hiddenCount > 0 && (
                  <div className="bg-[#F9FAFB] px-3 py-2 text-center text-[11px] text-[#6B7280]">
                    Ещё {hiddenCount} — введите пару букв фамилии, имени или телефона
                  </div>
                )}
              </>
            )}
          </div>
        </div>
      )}
    </div>
  );
};
