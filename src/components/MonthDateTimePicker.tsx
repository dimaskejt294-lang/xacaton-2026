import { CalendarDays, ChevronLeft, ChevronRight, Clock } from 'lucide-react';
import React, { useMemo, useState } from 'react';
import { formatWeekdayDateRu, formatYearMonthRu } from '../utils/scheduleGroups.ts';

interface MonthDateTimePickerProps {
  mode: 'date' | 'datetime';
  /**
   * When mode === 'date': 'YYYY-MM-DD'
   * When mode === 'datetime': 'YYYY-MM-DDTHH:mm'
   */
  value: string;
  onChange: (nextValue: string) => void;
  /** Optional map of YYYY-MM-DD -> lesson count to show busy dates on the month grid */
  lessonCountByDate?: Record<string, number>;
  label?: string;
  compact?: boolean;
}

const WEEKDAY_HEADERS = ['ПН', 'ВТ', 'СР', 'ЧТ', 'ПТ', 'СБ', 'ВС'];
const TIME_PRESETS = ['10:00', '13:00', '16:00', '18:00'];
const HOUR_OPTIONS = Array.from({ length: 15 }, (_, idx) => String(idx + 8).padStart(2, '0'));
const MINUTE_OPTIONS = ['00', '15', '30', '45'];

function parseDatePart(value: string): string {
  const match = /^(\d{4}-\d{2}-\d{2})/.exec(value.trim());
  if (match) return match[1];
  const now = new Date();
  const y = now.getFullYear();
  const m = String(now.getMonth() + 1).padStart(2, '0');
  const d = String(now.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

function parseTimePart(value: string): string {
  const match = /T(\d{2}:\d{2})/.exec(value.trim());
  return match ? match[1] : '10:00';
}

function shiftYearMonth(ym: string, delta: number): string {
  const [y, m] = ym.split('-').map(Number);
  if (!y || !m) return ym;
  const dt = new Date(Date.UTC(y, m - 1 + delta, 1, 12, 0, 0));
  const nextY = dt.getUTCFullYear();
  const nextM = String(dt.getUTCMonth() + 1).padStart(2, '0');
  return `${nextY}-${nextM}`;
}

interface DayCell {
  dateKey: string;
  dayNumber: number;
  inMonth: boolean;
  isWeekend: boolean;
}

function buildCalendarGrid(yearMonth: string): DayCell[] {
  const [year, month] = yearMonth.split('-').map(Number);
  if (!year || !month) return [];

  const firstDayDow = new Date(Date.UTC(year, month - 1, 1, 12, 0, 0)).getUTCDay();
  const leadingOffset = (firstDayDow + 6) % 7; // Monday = 0 .. Sunday = 6
  const daysInMonth = new Date(Date.UTC(year, month, 0, 12, 0, 0)).getUTCDate();
  const totalCells = Math.ceil((leadingOffset + daysInMonth) / 7) * 7;

  const cells: DayCell[] = [];
  for (let i = 0; i < totalCells; i += 1) {
    const dayNum = i - leadingOffset + 1;
    const dt = new Date(Date.UTC(year, month - 1, dayNum, 12, 0, 0));
    const yStr = String(dt.getUTCFullYear());
    const mStr = String(dt.getUTCMonth() + 1).padStart(2, '0');
    const dStr = String(dt.getUTCDate()).padStart(2, '0');
    const dow = dt.getUTCDay();
    cells.push({
      dateKey: `${yStr}-${mStr}-${dStr}`,
      dayNumber: dt.getUTCDate(),
      inMonth: dt.getUTCFullYear() === year && dt.getUTCMonth() + 1 === month,
      isWeekend: dow === 0 || dow === 6,
    });
  }
  return cells;
}

export const MonthDateTimePicker: React.FC<MonthDateTimePickerProps> = ({
  mode,
  value,
  onChange,
  lessonCountByDate,
  label,
  compact = false,
}) => {
  const selectedDateKey = value ? parseDatePart(value) : '';
  const selectedTime = mode === 'datetime' ? parseTimePart(value) : '10:00';
  const [hourStr, minuteStr] = selectedTime.split(':');

  const initialMonth = (selectedDateKey || parseDatePart('')).slice(0, 7);
  const [visibleMonth, setVisibleMonth] = useState<string>(initialMonth);

  const cells = useMemo(() => buildCalendarGrid(visibleMonth), [visibleMonth]);

  const handleSelectDate = (dateKey: string) => {
    setVisibleMonth(dateKey.slice(0, 7));
    if (mode === 'date') {
      onChange(dateKey);
    } else {
      onChange(`${dateKey}T${selectedTime}`);
    }
  };

  const handleSelectTime = (nextTime: string) => {
    const dateKey = selectedDateKey || parseDatePart('');
    onChange(`${dateKey}T${nextTime}`);
  };

  return (
    <div className="rounded-2xl border border-[#E5E7EB] bg-[#F9FAFB] p-3 sm:p-4">
      {/* Header with selected date + month switcher */}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="min-w-0">
          {label && <div className="text-xs font-medium text-[#6B7280]">{label}</div>}
          <div className="mt-0.5 flex items-center gap-1.5 text-sm font-bold text-[#111827]">
            <CalendarDays className="h-4 w-4 shrink-0 text-[#C86D2D]" strokeWidth={1.75} />
            <span className="truncate">
              {selectedDateKey
                ? mode === 'datetime'
                  ? `${formatWeekdayDateRu(selectedDateKey)} · ${selectedTime}`
                  : formatWeekdayDateRu(selectedDateKey)
                : 'Выберите дату в календаре'}
            </span>
          </div>
        </div>

        <div className="flex items-center gap-1">
          <button
            type="button"
            onClick={() => setVisibleMonth((prev) => shiftYearMonth(prev, -1))}
            aria-label="Предыдущий месяц"
            className="inline-flex h-8 w-8 cursor-pointer items-center justify-center rounded-lg border border-[#E5E7EB] bg-white text-[#111827] hover:bg-[#F3F4F6]"
          >
            <ChevronLeft className="h-4 w-4" strokeWidth={1.75} />
          </button>
          <span className="min-w-[110px] text-center text-xs font-semibold text-[#111827]">
            {formatYearMonthRu(visibleMonth)}
          </span>
          <button
            type="button"
            onClick={() => setVisibleMonth((prev) => shiftYearMonth(prev, 1))}
            aria-label="Следующий месяц"
            className="inline-flex h-8 w-8 cursor-pointer items-center justify-center rounded-lg border border-[#E5E7EB] bg-white text-[#111827] hover:bg-[#F3F4F6]"
          >
            <ChevronRight className="h-4 w-4" strokeWidth={1.75} />
          </button>
        </div>
      </div>

      {/* Weekday headers (Sat/Sun accented so weekends are visually obvious) */}
      <div className="mt-3 grid grid-cols-7 gap-1 text-center text-[11px] font-semibold">
        {WEEKDAY_HEADERS.map((day, idx) => (
          <div
            key={day}
            className={`py-1 ${idx >= 5 ? 'text-[#C86D2D]' : 'text-[#6B7280]'}`}
          >
            {day}
          </div>
        ))}
      </div>

      {/* Full Month Day Grid */}
      <div className="grid grid-cols-7 gap-1">
        {cells.map((cell) => {
          const isSelected = selectedDateKey === cell.dateKey;
          const count = lessonCountByDate?.[cell.dateKey] ?? 0;

          return (
            <button
              key={cell.dateKey}
              type="button"
              onClick={() => handleSelectDate(cell.dateKey)}
              className={`flex cursor-pointer flex-col items-center justify-center rounded-xl border transition-colors ${
                compact ? 'min-h-[38px] py-1' : 'min-h-[42px] py-1.5'
              } ${
                isSelected
                  ? 'border-[#C86D2D] bg-[#C86D2D] font-bold text-white shadow-xs'
                  : !cell.inMonth
                    ? 'border-transparent bg-transparent text-[#9CA3AF] opacity-40 hover:opacity-75'
                    : cell.isWeekend
                      ? 'border-[#F3E2D3] bg-[#FDF4ED] font-semibold text-[#111827] hover:border-[#C86D2D]'
                      : 'border-[#E5E7EB] bg-white text-[#111827] hover:border-[#C86D2D]/60'
              }`}
            >
              <span className="text-xs tabular-nums leading-none">{cell.dayNumber}</span>
              {count > 0 && cell.inMonth && (
                <span
                  className={`mt-1 text-[9px] font-semibold leading-none tabular-nums ${
                    isSelected ? 'text-white/90' : 'text-[#C86D2D]'
                  }`}
                >
                  {count} зан.
                </span>
              )}
            </button>
          );
        })}
      </div>

      {/* Legend */}
      <div className="mt-2 flex flex-wrap items-center gap-3 text-[11px] text-[#6B7280]">
        <span className="inline-flex items-center gap-1.5">
          <span className="h-2.5 w-2.5 rounded-sm border border-[#F3E2D3] bg-[#FDF4ED]" />
          Выходные (СБ, ВС)
        </span>
        {lessonCountByDate && (
          <span className="inline-flex items-center gap-1.5">
            <span className="font-semibold text-[#C86D2D]">3 зан.</span>— уже есть в расписании
          </span>
        )}
      </div>

      {/* Time Picker Row (for datetime mode) */}
      {mode === 'datetime' && (
        <div className="mt-3 border-t border-[#E5E7EB] pt-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="inline-flex items-center gap-1.5 text-xs font-medium text-[#6B7280]">
              <Clock className="h-3.5 w-3.5 text-[#C86D2D]" strokeWidth={1.75} />
              <span>Время начала (Сургут):</span>
            </div>
            <div className="flex flex-wrap items-center gap-1.5">
              {TIME_PRESETS.map((preset) => (
                <button
                  key={preset}
                  type="button"
                  onClick={() => handleSelectTime(preset)}
                  className={`min-h-[32px] cursor-pointer rounded-lg border px-2.5 text-xs font-semibold tabular-nums transition-colors ${
                    selectedTime === preset
                      ? 'border-[#C86D2D] bg-[#C86D2D] text-white'
                      : 'border-[#E5E7EB] bg-white text-[#111827] hover:border-[#C86D2D]'
                  }`}
                >
                  {preset}
                </button>
              ))}
            </div>
          </div>

          <div className="mt-2.5 flex items-center gap-2">
            <span className="text-xs text-[#6B7280]">Точно:</span>
            <select
              aria-label="Часы начала занятия"
              value={HOUR_OPTIONS.includes(hourStr) ? hourStr : '10'}
              onChange={(e) => handleSelectTime(`${e.target.value}:${minuteStr || '00'}`)}
              className="min-h-[36px] rounded-lg border border-[#E5E7EB] bg-white px-2.5 text-xs font-semibold text-[#111827] tabular-nums focus:border-[#C86D2D] focus:outline-none"
            >
              {HOUR_OPTIONS.map((h) => (
                <option key={h} value={h}>
                  {h} ч
                </option>
              ))}
            </select>
            <span className="text-xs font-bold text-[#6B7280]">:</span>
            <select
              aria-label="Минуты начала занятия"
              value={MINUTE_OPTIONS.includes(minuteStr) ? minuteStr : '00'}
              onChange={(e) => handleSelectTime(`${hourStr || '10'}:${e.target.value}`)}
              className="min-h-[36px] rounded-lg border border-[#E5E7EB] bg-white px-2.5 text-xs font-semibold text-[#111827] tabular-nums focus:border-[#C86D2D] focus:outline-none"
            >
              {MINUTE_OPTIONS.map((m) => (
                <option key={m} value={m}>
                  {m} мин
                </option>
              ))}
            </select>
          </div>
        </div>
      )}
    </div>
  );
};
