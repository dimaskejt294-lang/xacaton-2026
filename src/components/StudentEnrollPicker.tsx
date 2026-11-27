import { Check, ChevronDown, Search, Sparkles, X } from 'lucide-react';
import React, { useEffect, useMemo, useRef, useState } from 'react';

export interface EnrollableStudentOption {
  id: number;
  family_id: number;
  name: string;
  age: number | null;
  parent_name: string;
  phone: string;
  vk_contact?: string;
  email?: string;
  notes?: string | null;
  remaining_lessons: number;
  is_active: boolean;
  active_reason?: string;
}

interface StudentEnrollPickerProps {
  students: EnrollableStudentOption[];
  value: string;
  onChange: (childId: string) => void;
  alreadyBookedChildIds?: Set<number>;
  placeholder?: string;
}

function normalizeSearch(str: string): string {
  return str.toLowerCase().replace(/ё/g, 'е').trim();
}

export const StudentEnrollPicker: React.FC<StudentEnrollPickerProps> = ({
  students,
  value,
  onChange,
  alreadyBookedChildIds,
  placeholder = 'Найти и выбрать ученика...',
}) => {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState('');
  const containerRef = useRef<HTMLDivElement | null>(null);
  const searchInputRef = useRef<HTMLInputElement | null>(null);

  const selectedStudent = useMemo(
    () => (value ? students.find((s) => String(s.id) === String(value)) ?? null : null),
    [students, value]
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
        ? students
        : students.filter((s) => {
            const phoneDigits = (s.phone || '').replace(/\D/g, '');
            const haystack = normalizeSearch(
              [
                s.name,
                s.parent_name,
                s.phone,
                phoneDigits,
                s.vk_contact ?? '',
                s.email ?? '',
                s.notes ?? '',
              ].join(' ')
            );
            return tokens.every((tok) => {
              if (haystack.includes(tok)) return true;
              const digits = tok.replace(/\D/g, '');
              if (digits.length >= 3 && phoneDigits.includes(digits)) return true;
              return false;
            });
          });

    const active: EnrollableStudentOption[] = [];
    const other: EnrollableStudentOption[] = [];
    for (const s of matched) {
      if (s.is_active) active.push(s);
      else other.push(s);
    }

    return {
      activeFiltered: active,
      otherFiltered: other,
      totalMatched: matched.length,
    };
  }, [students, query]);

  const MAX_RENDERED = 60;
  const activeSlice = activeFiltered.slice(0, MAX_RENDERED);
  const remainingSlots = Math.max(0, MAX_RENDERED - activeSlice.length);
  const otherSlice = otherFiltered.slice(0, remainingSlots);
  const hiddenCount = totalMatched - (activeSlice.length + otherSlice.length);

  const handleSelect = (student: EnrollableStudentOption) => {
    if (alreadyBookedChildIds?.has(student.id)) return;
    onChange(String(student.id));
    setOpen(false);
    setQuery('');
  };

  const renderOption = (s: EnrollableStudentOption) => {
    const isBooked = Boolean(alreadyBookedChildIds?.has(s.id));
    const isSelected = String(s.id) === String(value);

    return (
      <button
        key={s.id}
        type="button"
        disabled={isBooked}
        onClick={() => handleSelect(s)}
        className={`flex min-h-[44px] w-full items-center justify-between gap-2 px-3 py-2 text-left text-sm transition-colors ${
          isBooked
            ? 'cursor-not-allowed bg-[#F9FAFB] opacity-55'
            : isSelected
              ? 'cursor-pointer bg-[#FDF4ED] text-[#9A3412]'
              : 'cursor-pointer hover:bg-[#F9FAFB]'
        }`}
      >
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-1.5">
            <span className="truncate font-medium text-[#111827]">{s.name}</span>
            {s.age !== null && (
              <span className="text-[11px] text-[#6B7280] tabular-nums">{s.age} л.</span>
            )}
            {s.is_active && s.active_reason && (
              <span className="rounded bg-[#ECFDF5] px-1.5 py-0.5 text-[10px] font-medium text-[#065F46]">
                {s.active_reason}
              </span>
            )}
          </div>
          {(s.parent_name || s.phone) && (
            <div className="mt-0.5 truncate text-[11px] text-[#6B7280]">
              {s.parent_name || 'Родитель не указан'}
              {s.phone ? ` · ${s.phone}` : ''}
            </div>
          )}
        </div>

        {isBooked ? (
          <span className="shrink-0 rounded bg-[#F3F4F6] px-2 py-0.5 text-[10px] font-medium text-[#6B7280]">
            Уже записан
          </span>
        ) : isSelected ? (
          <Check className="h-4 w-4 shrink-0 text-[#C86D2D]" strokeWidth={2} />
        ) : null}
      </button>
    );
  };

  return (
    <div ref={containerRef} className="relative flex-1 sm:max-w-sm">
      <div className="flex items-center">
        <button
          type="button"
          onClick={() => setOpen((prev) => !prev)}
          aria-expanded={open}
          className="flex min-h-[44px] w-full cursor-pointer items-center justify-between gap-2 rounded-xl border border-[#E5E7EB] bg-[#F9FAFB] px-3 text-left text-sm transition-colors hover:border-[#D1D5DB] focus:border-[#C86D2D] focus:bg-white focus:outline-none"
        >
          <span className="flex min-w-0 items-center gap-2">
            <Search className="h-4 w-4 shrink-0 text-[#9CA3AF]" strokeWidth={1.75} />
            {selectedStudent ? (
              <span className="truncate font-medium text-[#111827]">
                {selectedStudent.name}
                {selectedStudent.parent_name ? ` (${selectedStudent.parent_name})` : ''}
              </span>
            ) : (
              <span className="truncate text-[#6B7280]">{placeholder}</span>
            )}
          </span>
          <span className="flex shrink-0 items-center gap-1">
            {selectedStudent && (
              <span
                role="button"
                tabIndex={-1}
                aria-label="Сбросить выбор ученика"
                onClick={(e) => {
                  e.stopPropagation();
                  onChange('');
                }}
                className="inline-flex h-6 w-6 items-center justify-center rounded-md text-[#9CA3AF] hover:bg-[#E5E7EB] hover:text-[#111827]"
              >
                <X className="h-3.5 w-3.5" strokeWidth={1.75} />
              </span>
            )}
            <ChevronDown
              className={`h-4 w-4 text-[#6B7280] transition-transform ${open ? 'rotate-180' : ''}`}
              strokeWidth={1.75}
            />
          </span>
        </button>
      </div>

      {open && (
        <div className="absolute left-0 right-0 z-40 mt-1.5 overflow-hidden rounded-xl border border-[#E5E7EB] bg-white shadow-xl">
          {/* Search input inside dropdown */}
          <div className="border-b border-[#E5E7EB] bg-[#F9FAFB] p-2">
            <div className="relative">
              <Search
                className="pointer-events-none absolute left-2.5 top-1/2 h-4 w-4 -translate-y-1/2 text-[#9CA3AF]"
                strokeWidth={1.75}
              />
              <input
                ref={searchInputRef}
                type="text"
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                placeholder="Имя, фамилия, родитель или телефон..."
                className="min-h-[38px] w-full rounded-lg border border-[#E5E7EB] bg-white pl-8 pr-8 text-sm text-[#111827] placeholder:text-[#9CA3AF] focus:border-[#C86D2D] focus:outline-none"
              />
              {query && (
                <button
                  type="button"
                  onClick={() => setQuery('')}
                  aria-label="Очистить поиск"
                  className="absolute right-1.5 top-1/2 inline-flex h-6 w-6 -translate-y-1/2 cursor-pointer items-center justify-center rounded text-[#6B7280] hover:bg-[#F3F4F6] hover:text-[#111827]"
                >
                  <X className="h-3.5 w-3.5" strokeWidth={1.75} />
                </button>
              )}
            </div>
          </div>

          {/* Scrollable grouped list */}
          <div className="max-h-72 overflow-y-auto divide-y divide-[#F3F4F6]">
            {totalMatched === 0 ? (
              <div className="px-3 py-5 text-center text-xs text-[#6B7280]">
                Ученик по запросу «{query}» не найден
              </div>
            ) : (
              <>
                {activeSlice.length > 0 && (
                  <div>
                    <div className="sticky top-0 z-10 flex items-center gap-1.5 border-b border-[#E5E7EB] bg-[#ECFDF5] px-3 py-1.5 text-[11px] font-semibold text-[#065F46]">
                      <Sparkles className="h-3 w-3" strokeWidth={2} />
                      <span>Активные за 3 мес. или с оплатой ({activeFiltered.length})</span>
                    </div>
                    <div className="divide-y divide-[#F3F4F6]">
                      {activeSlice.map(renderOption)}
                    </div>
                  </div>
                )}

                {otherSlice.length > 0 && (
                  <div>
                    <div className="sticky top-0 z-10 border-b border-[#E5E7EB] bg-[#F9FAFB] px-3 py-1.5 text-[11px] font-semibold text-[#6B7280]">
                      Остальные по алфавиту ({otherFiltered.length})
                    </div>
                    <div className="divide-y divide-[#F3F4F6]">
                      {otherSlice.map(renderOption)}
                    </div>
                  </div>
                )}

                {hiddenCount > 0 && (
                  <div className="bg-[#F9FAFB] px-3 py-2 text-center text-[11px] text-[#6B7280]">
                    Ещё {hiddenCount} уч. — введите пару букв фамилии или имени для уточнения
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
