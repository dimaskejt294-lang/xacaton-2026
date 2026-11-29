import {
  ArrowRight,
  Calendar,
  CalendarDays,
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  Clock,
  Copy,
  CreditCard,
  ExternalLink,
  Hammer,
  LogOut,
  MapPin,
  MessageSquare,
  Phone,
  Plus,
  Sparkles,
  Star,
  Trash2,
  User,
  Users,
  X,
} from 'lucide-react';
import { AnimatePresence, motion } from 'motion/react';
import React, { useEffect, useMemo, useState } from 'react';
import craftFormatsImg from '../assets/images/yasna_craft_formats_1794650010759.jpg';
import workshopHeroImg from '../assets/images/yasna_workshop_hero_1794650010140.jpg';
import type {
  ChildProfile,
  LegalDocKey,
  LegalDocumentItem,
  ParentBooking,
  PublicLesson,
  ReviewItem,
  Tariff,
  WaitlistEntry,
  WorkshopSettings,
} from '../types.ts';
import {
  ensureRuPhonePrefix,
  formatDateRu,
  formatDateTimeRu,
  formatMoney,
  formatRuPhoneInput,
  formatSurgutTime,
  lessonTypeLabel,
  pluralizeLessons,
} from '../utils/format.ts';
import { calculateCheckoutPricing } from '../utils/pricing.ts';
import {
  buildMonthCalendarCells,
  formatShortDateRu,
  formatWeekdayDateRu,
  formatYearMonthRu,
  getAvailableCalendarMonths,
  groupWeekendSlots,
} from '../utils/scheduleGroups.ts';
import { LegalDocumentModal } from './LegalDocumentModal.tsx';

interface PublicSchedulePageProps {
  onNavigate: (path: string) => void;
  savedFamilyToken: string | null;
  onTokenValid?: (token: string) => void;
  onTokenInvalid?: () => void;
  onLogout?: () => void;
}

interface PublicScheduleResponse {
  lessons: PublicLesson[];
  tariffs: Tariff[];
  settings: WorkshopSettings;
  reviews: ReviewItem[];
  legal_documents?: LegalDocumentItem[];
}

type PublicFilterType = 'all' | 'group' | 'masterclass';

function pluralizeChildren(count: number): string {
  const mod10 = count % 10;
  const mod100 = count % 100;
  if (mod10 === 1 && mod100 !== 11) return `${count} ребёнок`;
  if (mod10 >= 2 && mod10 <= 4 && (mod100 < 12 || mod100 > 14)) return `${count} ребёнка`;
  return `${count} детей`;
}

interface PendingCheckoutState {
  checkoutId: string;
  paymentMode: 'yookassa' | 'transfer';
  confirmationUrl: string | null;
  amount: number;
  baseAmount: number;
  discountAmount: number;
  childrenCount: number;
  tariffTitle: string;
  lessonsCount: number;
  lessonTitle: string;
  lessonStartTime: string;
  lessonDurationMinutes: number;
}

interface CompletedCheckoutState {
  token: string;
  childrenCount: number;
  lessonTitle: string;
  lessonStartTime: string;
  lessonDurationMinutes: number;
  tariffTitle: string;
  tariffPrice: number;
}

export const PublicSchedulePage: React.FC<PublicSchedulePageProps> = ({
  onNavigate,
  savedFamilyToken,
  onTokenValid,
  onTokenInvalid,
  onLogout,
}) => {
  const [data, setData] = useState<PublicScheduleResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [filterType, setFilterType] = useState<PublicFilterType>('all');

  const [previewLegalDoc, setPreviewLegalDoc] = useState<LegalDocumentItem | null>(null);

  // Authenticated family state (when returning parent already has saved token)
  const [familyParentName, setFamilyParentName] = useState<string | null>(null);
  const [familyChildren, setFamilyChildren] = useState<ChildProfile[]>([]);
  const [familyBookings, setFamilyBookings] = useState<ParentBooking[]>([]);
  const [familyWaitlist, setFamilyWaitlist] = useState<WaitlistEntry[]>([]);
  const [busyLessonId, setBusyLessonId] = useState<number | null>(null);
  const [pickingChildLessonId, setPickingChildLessonId] = useState<number | null>(null);
  const [bookingMessages, setBookingMessages] = useState<
    Record<number, { type: 'success' | 'error'; text: string }>
  >({});

  // Booking + Registration + Payment Modal state (3-step payment-first flow)
  const [bookingModalLesson, setBookingModalLesson] = useState<PublicLesson | null>(null);
  const [regParentName, setRegParentName] = useState('');
  const [regPhone, setRegPhone] = useState('');
  const [regEmail, setRegEmail] = useState('');
  const [regMax, setRegMax] = useState('');
  const [regChildren, setRegChildren] = useState<Array<{ name: string; age: string }>>([
    { name: '', age: '10' },
  ]);
  const [selectedTariffId, setSelectedTariffId] = useState<number | null>(null);
  const [regConsent, setRegConsent] = useState(false);
  const [checkoutError, setCheckoutError] = useState<string | null>(null);
  const [submittingCheckout, setSubmittingCheckout] = useState(false);
  const [pendingCheckout, setPendingCheckout] = useState<PendingCheckoutState | null>(null);
  const [confirmingPayment, setConfirmingPayment] = useState(false);
  const [copiedPaymentPhone, setCopiedPaymentPhone] = useState(false);
  const [completedCheckout, setCompletedCheckout] = useState<CompletedCheckoutState | null>(null);
  const [copiedLkLink, setCopiedLkLink] = useState(false);

  // Schedule UI state
  const [expandedGroupKey, setExpandedGroupKey] = useState<string | null>(null);
  const [selectedCalendarMonth, setSelectedCalendarMonth] = useState<string>('');
  const [selectedCalendarDateKey, setSelectedCalendarDateKey] = useState<string | null>(null);
  const [mobileGroupDay, setMobileGroupDay] = useState<'all' | 'sat' | 'sun'>('all');
  const [showFullAbout, setShowFullAbout] = useState(false);
  const [showMobileFormats, setShowMobileFormats] = useState(false);
  const [showAllMobileReviews, setShowAllMobileReviews] = useState(false);

  const [heroImgFailed, setHeroImgFailed] = useState(false);
  const [craftImgFailed, setCraftImgFailed] = useState(false);

  const loadSchedule = async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await fetch('/api/public/schedule');
      if (!res.ok) {
        throw new Error('Не удалось загрузить расписание мастерской');
      }
      const json = (await res.json()) as PublicScheduleResponse;
      setData(json);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Ошибка загрузки расписания');
    } finally {
      setLoading(false);
    }
  };

  const loadFamilySummary = async (token: string): Promise<ChildProfile[] | null> => {
    try {
      const res = await fetch(`/api/lk/${encodeURIComponent(token)}`);
      if (res.status === 404) {
        onTokenInvalid?.();
        setFamilyParentName(null);
        setFamilyChildren([]);
        setFamilyBookings([]);
        setFamilyWaitlist([]);
        return null;
      }
      if (!res.ok) {
        return null;
      }
      const json = (await res.json()) as {
        family?: { parent_name?: string | null };
        children?: ChildProfile[];
        bookings?: ParentBooking[];
        waitlist?: WaitlistEntry[];
      };
      const loadedChildren = json.children ?? [];
      setFamilyParentName(json.family?.parent_name?.trim() || null);
      setFamilyChildren(loadedChildren);
      setFamilyBookings(json.bookings ?? []);
      setFamilyWaitlist(json.waitlist ?? []);
      return loadedChildren;
    } catch (err) {
      console.warn('[PublicSchedulePage] Не удалось загрузить профиль семьи:', err);
      return null;
    }
  };

  useEffect(() => {
    void loadSchedule();
  }, []);

  useEffect(() => {
    if (savedFamilyToken) {
      void loadFamilySummary(savedFamilyToken);
    } else {
      setFamilyParentName(null);
      setFamilyChildren([]);
      setFamilyBookings([]);
      setFamilyWaitlist([]);
      setPickingChildLessonId(null);
      setBookingMessages({});
    }
  }, [savedFamilyToken]);

  // Default tariff selection when tariffs load
  useEffect(() => {
    const tariffs = data?.tariffs ?? [];
    if (tariffs.length > 0 && selectedTariffId === null) {
      const trial = tariffs.find((t) => /пробн/i.test(t.title));
      setSelectedTariffId((trial ?? tariffs[0]).id);
    }
  }, [data?.tariffs, selectedTariffId]);

  const [nowMs, setNowMs] = useState<number>(() => Date.now());
  useEffect(() => {
    const id = window.setInterval(() => setNowMs(Date.now()), 60_000);
    return () => window.clearInterval(id);
  }, []);

  // Public schedule shows ONLY upcoming (future) groups and masterclasses
  const publicLessons = useMemo(
    () =>
      (data?.lessons ?? []).filter((lesson) => {
        if (lesson.lesson_type !== 'group' && lesson.lesson_type !== 'masterclass') {
          return false;
        }
        const startMs = Date.parse(lesson.start_time);
        return Number.isFinite(startMs) && startMs > nowMs;
      }),
    [data?.lessons, nowMs]
  );

  const calendarMonths = useMemo(
    () => getAvailableCalendarMonths(publicLessons),
    [publicLessons]
  );

  useEffect(() => {
    if (calendarMonths.length > 0 && !calendarMonths.includes(selectedCalendarMonth)) {
      setSelectedCalendarMonth(calendarMonths[0]);
    }
  }, [calendarMonths, selectedCalendarMonth]);

  const calendarCells = useMemo(() => {
    if (!selectedCalendarMonth) return [];
    return buildMonthCalendarCells(selectedCalendarMonth, publicLessons);
  }, [selectedCalendarMonth, publicLessons]);

  const slotGroups = useMemo(() => groupWeekendSlots(publicLessons, nowMs), [publicLessons, nowMs]);

  const masterclassLessons = useMemo(
    () => publicLessons.filter((lesson) => lesson.lesson_type === 'masterclass'),
    [publicLessons]
  );

  const selectedTariff = useMemo(() => {
    const tariffs = data?.tariffs ?? [];
    return tariffs.find((t) => t.id === selectedTariffId) ?? tariffs[0] ?? null;
  }, [data?.tariffs, selectedTariffId]);

  const openLegalDocByKey = (key: LegalDocKey) => {
    const doc = data?.legal_documents?.find((d) => d.doc_key === key);
    if (doc) {
      setPreviewLegalDoc(doc);
      return;
    }
    window.open(`/api/public/legal/${encodeURIComponent(key)}/file?inline=1`, '_blank', 'noopener');
  };

  const openBookingWizard = (lesson: PublicLesson) => {
    setBookingModalLesson(lesson);
    setPendingCheckout(null);
    setCompletedCheckout(null);
    setCheckoutError(null);
    setCopiedLkLink(false);
    setCopiedPaymentPhone(false);
    if (selectedTariffId === null && (data?.tariffs?.length ?? 0) > 0) {
      const trial = data!.tariffs.find((t) => /пробн/i.test(t.title));
      setSelectedTariffId((trial ?? data!.tariffs[0]).id);
    }
  };

  const closeBookingWizard = () => {
    setBookingModalLesson(null);
    setPendingCheckout(null);
    setCompletedCheckout(null);
    setCheckoutError(null);
    setCopiedPaymentPhone(false);
  };

  const handleAddRegChild = () => {
    if (regChildren.length >= 10) return;
    setRegChildren((prev) => [...prev, { name: '', age: '10' }]);
  };

  const handleUpdateRegChild = (index: number, patch: Partial<{ name: string; age: string }>) => {
    setRegChildren((prev) =>
      prev.map((item, idx) => (idx === index ? { ...item, ...patch } : item))
    );
  };

  const handleRemoveRegChild = (index: number) => {
    if (regChildren.length <= 1) return;
    setRegChildren((prev) => prev.filter((_, idx) => idx !== index));
  };

  // Step 1 -> Step 2: Validate registration & tariff and initiate payment (NO LK link created yet)
  const handleSubmitBookingAndPayment = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!bookingModalLesson) return;
    setCheckoutError(null);

    if (!regConsent) {
      setCheckoutError(
        'Необходимо дать согласие на обработку персональных данных и ознакомиться с документами'
      );
      return;
    }

    const parentTrimmed = regParentName.trim();
    if (!parentTrimmed) {
      setCheckoutError('Укажите ФИО родителя');
      return;
    }

    const phoneTrimmed = regPhone.trim();
    if (phoneTrimmed.replace(/\D/g, '').length < 6) {
      setCheckoutError('Укажите корректный номер телефона');
      return;
    }

    const hasEmptyChild = regChildren.some((c) => !c.name.trim());
    if (hasEmptyChild) {
      setCheckoutError('Укажите имя каждого добавленного ребёнка или удалите лишнюю строку');
      return;
    }

    const cleanChildren = regChildren
      .map((c) => ({ name: c.name.trim(), age: Number(c.age) || 10 }))
      .filter((c) => c.name.length > 0);
    if (cleanChildren.length === 0) {
      setCheckoutError('Укажите имя и возраст ребёнка');
      return;
    }

    const tariffToUse = selectedTariff;
    if (!tariffToUse) {
      setCheckoutError('Выберите тариф или абонемент к оплате');
      return;
    }

    setSubmittingCheckout(true);
    try {
      const res = await fetch('/api/public/checkout/init', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          lesson_id: bookingModalLesson.id,
          tariff_id: tariffToUse.id,
          parent_name: parentTrimmed,
          phone: phoneTrimmed,
          email: regEmail.trim(),
          max_contact: regMax.trim(),
          children: cleanChildren,
          personal_data_consent: true,
        }),
      });
      const body = (await res.json()) as {
        ok?: boolean;
        checkout_id?: string;
        payment_mode?: 'yookassa' | 'transfer';
        confirmation_url?: string | null;
        amount?: number;
        base_amount?: number;
        discount_amount?: number;
        children_count?: number;
        tariff_title?: string;
        lessons_count?: number;
        lesson_title?: string;
        lesson_start_time?: string;
        lesson_duration_minutes?: number;
        error?: string;
      };
      if (!res.ok || !body.checkout_id) {
        setCheckoutError(body.error || 'Не удалось перейти к оплате');
        return;
      }

      const fallbackPricing = calculateCheckoutPricing(tariffToUse, cleanChildren.length);
      const confirmedChildrenCount = body.children_count ?? fallbackPricing.childrenCount;
      setPendingCheckout({
        checkoutId: body.checkout_id,
        paymentMode: body.payment_mode === 'yookassa' ? 'yookassa' : 'transfer',
        confirmationUrl: body.confirmation_url ?? null,
        amount: body.amount ?? fallbackPricing.finalTotalPrice,
        baseAmount: body.base_amount ?? fallbackPricing.baseTotalPrice,
        discountAmount: body.discount_amount ?? fallbackPricing.totalDiscount,
        childrenCount: confirmedChildrenCount,
        tariffTitle: body.tariff_title || tariffToUse.title,
        lessonsCount: body.lessons_count ?? fallbackPricing.totalLessons,
        lessonTitle: body.lesson_title || bookingModalLesson.title,
        lessonStartTime: body.lesson_start_time || bookingModalLesson.start_time,
        lessonDurationMinutes: body.lesson_duration_minutes ?? bookingModalLesson.duration_minutes,
      });
    } catch (err) {
      console.warn('[PublicSchedulePage] Ошибка инициализации оплаты:', err);
      setCheckoutError('Ошибка сети. Проверьте подключение и попробуйте снова.');
    } finally {
      setSubmittingCheckout(false);
    }
  };

  // Step 2 -> Step 3: Confirm payment -> ONLY THEN create LK and reveal personal link
  const handleConfirmCheckoutPayment = async (checkoutIdOverride?: string) => {
    const targetCheckoutId = checkoutIdOverride ?? pendingCheckout?.checkoutId;
    if (!targetCheckoutId) return;

    setConfirmingPayment(true);
    setCheckoutError(null);
    try {
      const res = await fetch(
        `/api/public/checkout/${encodeURIComponent(targetCheckoutId)}/confirm`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
        }
      );
      const body = (await res.json()) as {
        ok?: boolean;
        status?: string;
        token?: string;
        checkout_id?: string;
        payment_mode?: 'yookassa' | 'transfer';
        confirmation_url?: string | null;
        amount?: number;
        base_amount?: number;
        discount_amount?: number;
        children_count?: number;
        lessons_count?: number;
        lesson_title?: string;
        lesson_start_time?: string;
        lesson_duration_minutes?: number;
        tariff_title?: string;
        tariff_price?: number;
        error?: string;
      };

      if (!res.ok || body.ok === false || !body.token) {
        if (body.checkout_id && !pendingCheckout) {
          setPendingCheckout({
            checkoutId: body.checkout_id,
            paymentMode: body.payment_mode === 'yookassa' ? 'yookassa' : 'transfer',
            confirmationUrl: body.confirmation_url ?? null,
            amount: body.amount ?? 0,
            baseAmount: body.base_amount ?? body.amount ?? 0,
            discountAmount: body.discount_amount ?? 0,
            childrenCount: body.children_count ?? 1,
            tariffTitle: body.tariff_title || 'Абонемент',
            lessonsCount: body.lessons_count ?? 1,
            lessonTitle: body.lesson_title || 'Занятие в мастерской «Ясна»',
            lessonStartTime: body.lesson_start_time || new Date().toISOString(),
            lessonDurationMinutes: body.lesson_duration_minutes ?? 120,
          });
        }
        setCheckoutError(
          body.error || 'Оплата пока не подтверждена. Завершите оплату и нажмите кнопку проверки.'
        );
        return;
      }

      onTokenValid?.(body.token);
      const finalChildrenCount = body.children_count ?? pendingCheckout?.childrenCount ?? 1;
      setPendingCheckout(null);
      setCompletedCheckout({
        token: body.token,
        childrenCount: finalChildrenCount,
        lessonTitle: body.lesson_title || pendingCheckout?.lessonTitle || bookingModalLesson?.title || 'Занятие',
        lessonStartTime:
          body.lesson_start_time ||
          pendingCheckout?.lessonStartTime ||
          bookingModalLesson?.start_time ||
          new Date().toISOString(),
        lessonDurationMinutes:
          body.lesson_duration_minutes ??
          pendingCheckout?.lessonDurationMinutes ??
          bookingModalLesson?.duration_minutes ??
          120,
        tariffTitle: body.tariff_title || pendingCheckout?.tariffTitle || 'Абонемент',
        tariffPrice: body.tariff_price ?? pendingCheckout?.amount ?? 0,
      });

      await Promise.all([loadSchedule(), loadFamilySummary(body.token)]);
    } catch (err) {
      console.warn('[PublicSchedulePage] Ошибка подтверждения оплаты:', err);
      setCheckoutError('Ошибка сети при проверке оплаты. Попробуйте ещё раз.');
    } finally {
      setConfirmingPayment(false);
    }
  };

  // Detect return from YooKassa (?checkout_id=...) and verify payment before showing LK link
  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    const returnedCheckoutId = params.get('checkout_id');
    if (!returnedCheckoutId) return;
    window.history.replaceState({}, '', window.location.pathname || '/schedule');
    void handleConfirmCheckoutPayment(returnedCheckoutId);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const handleCopyPaymentPhone = async () => {
    try {
      await navigator.clipboard.writeText('+79124120005');
      setCopiedPaymentPhone(true);
      setTimeout(() => setCopiedPaymentPhone(false), 2500);
    } catch (err) {
      console.warn('[PublicSchedulePage] Не удалось скопировать номер телефона:', err);
    }
  };

  const handleCopyLkLink = async (tokenToCopy: string) => {
    const fullUrl = `${window.location.origin}/lk/${encodeURIComponent(tokenToCopy)}`;
    try {
      await navigator.clipboard.writeText(fullUrl);
      setCopiedLkLink(true);
      setTimeout(() => setCopiedLkLink(false), 2500);
    } catch (err) {
      console.warn('[PublicSchedulePage] Не удалось скопировать ссылку ЛК:', err);
    }
  };

  const executeBookingForChild = async (
    lesson: PublicLesson,
    childId: number,
    tokenOverride?: string
  ) => {
    const activeToken = tokenOverride ?? savedFamilyToken;
    if (!activeToken) return;

    const isFull = lesson.free_spots === 0;
    setBusyLessonId(lesson.id);
    setPickingChildLessonId(null);

    try {
      const endpoint = isFull
        ? `/api/lk/${encodeURIComponent(activeToken)}/waitlist`
        : `/api/lk/${encodeURIComponent(activeToken)}/bookings`;

      const res = await fetch(endpoint, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ lesson_id: lesson.id, child_id: childId }),
      });
      const body = (await res.json()) as { error?: string };
      if (!res.ok) {
        setBookingMessages((prev) => ({
          ...prev,
          [lesson.id]: {
            type: 'error',
            text: body.error || 'Не удалось выполнить запись',
          },
        }));
        return;
      }

      setBookingMessages((prev) => ({
        ...prev,
        [lesson.id]: {
          type: 'success',
          text: isFull
            ? `Вы записаны в лист ожидания (${formatShortDateRu(lesson.start_time)})!`
            : `Вы записаны на ${formatWeekdayDateRu(lesson.start_time)}, ${formatSurgutTime(lesson.start_time)}!`,
        },
      }));
      await Promise.all([loadSchedule(), loadFamilySummary(activeToken)]);
    } catch (err) {
      console.warn('[PublicSchedulePage] Ошибка записи на занятие:', err);
      setBookingMessages((prev) => ({
        ...prev,
        [lesson.id]: {
          type: 'error',
          text: 'Ошибка соединения. Попробуйте ещё раз.',
        },
      }));
    } finally {
      setBusyLessonId(null);
    }
  };

  const handleBookFromSchedule = async (lesson?: PublicLesson) => {
    if (!lesson) {
      if (savedFamilyToken) {
        onNavigate(`/lk/${savedFamilyToken}`);
      } else {
        document.getElementById('schedule-section')?.scrollIntoView({ behavior: 'smooth' });
      }
      return;
    }

    if (!savedFamilyToken) {
      openBookingWizard(lesson);
      return;
    }

    let kids = familyChildren;
    if (kids.length === 0) {
      const loaded = await loadFamilySummary(savedFamilyToken);
      if (!loaded || loaded.length === 0) {
        openBookingWizard(lesson);
        return;
      }
      kids = loaded;
    }

    const activeBookedChildIds = new Set(
      familyBookings
        .filter((b) => b.lesson_id === lesson.id && b.status !== 'canceled')
        .map((b) => b.child_id)
    );
    const activeWaitlistChildIds = new Set(
      familyWaitlist
        .filter((w) => w.lesson_id === lesson.id)
        .map((w) => w.child_id)
    );

    const availableKids = kids.filter(
      (c) => !activeBookedChildIds.has(c.id) && !activeWaitlistChildIds.has(c.id)
    );

    if (availableKids.length === 0) {
      setBookingMessages((prev) => ({
        ...prev,
        [lesson.id]: {
          type: 'success',
          text: 'Вы уже записаны на это занятие.',
        },
      }));
      return;
    }

    if (availableKids.length === 1) {
      await executeBookingForChild(lesson, availableKids[0].id);
      return;
    }

    setPickingChildLessonId((prev) => (prev === lesson.id ? null : lesson.id));
  };

  const getLessonStatusForFamily = (lesson: PublicLesson) => {
    const lessonBookings = familyBookings.filter(
      (b) => b.lesson_id === lesson.id && b.status !== 'canceled'
    );
    const lessonWaitlist = familyWaitlist.filter((w) => w.lesson_id === lesson.id);
    const isAlreadyBooked =
      familyChildren.length > 0 && lessonBookings.length >= familyChildren.length;
    const isAlreadyWaitlisted =
      familyChildren.length > 0 &&
      lessonWaitlist.length > 0 &&
      lessonBookings.length + lessonWaitlist.length >= familyChildren.length;
    return { lessonBookings, lessonWaitlist, isAlreadyBooked, isAlreadyWaitlisted };
  };

  const selectedCalendarCell = useMemo(() => {
    if (!selectedCalendarDateKey) return null;
    return calendarCells.find((c) => c.dateKey === selectedCalendarDateKey) ?? null;
  }, [calendarCells, selectedCalendarDateKey]);

  const monthIdx = calendarMonths.indexOf(selectedCalendarMonth);

  // Build configurable Hero fact cards: ONLY Возраст (От 6 лет) & Длительность (2 часа)
  const factCards = useMemo(() => {
    const s = data?.settings;
    const cards: Array<{ label: string; value: string }> = [];
    if ((s?.show_hero_age ?? 1) === 1) {
      cards.push({ label: 'Возраст', value: s?.hero_age_text || 'От 6 лет' });
    }
    if ((s?.show_hero_duration ?? 1) === 1) {
      cards.push({ label: 'Длительность', value: s?.hero_duration_text || '2 часа' });
    }
    return cards;
  }, [data?.settings]);

  return (
    <div className="mx-auto w-full max-w-6xl overflow-x-clip px-3 py-4 sm:px-6 sm:py-8">
      {/* Compact Workshop Intro Header */}
      <motion.section
        initial={{ opacity: 0, y: 10 }}
        animate={{ opacity: 1, y: 0 }}
        transition={{ duration: 0.22, ease: [0.16, 1, 0.3, 1] }}
        className="rounded-2xl border border-[#E5E7EB] bg-white p-4 shadow-[0_1px_3px_rgba(0,0,0,0.04)] sm:p-6"
      >
        <div className="min-w-0">
          <h1 className="font-display text-xl font-bold tracking-tight text-[#111827] sm:text-3xl [text-wrap:balance]">
            Ясна — столярная мастерская и школа труда в Сургуте ☀️
          </h1>

          <div className="mt-2.5 max-w-3xl space-y-2 text-xs leading-relaxed text-[#374151] sm:mt-3 sm:text-sm">
            <p className="text-[#6B7280]">
              Мы верим, что труд — это не что-то скучное и формальное, а живой и интересный
              процесс, через который человек учится понимать мир и свои возможности.
            </p>
            {showFullAbout && (
              <>
                <p>
                  В мастерской проходят групповые занятия для детей 6+. Здесь ребята знакомятся с
                  инструментами, учатся работать с деревом, доводить начатое до результата и видеть
                  ценность своего труда.
                </p>
                <p className="font-medium text-[#111827]">
                  «Ясна» — это пространство, где можно работать руками, ошибаться, пробовать и
                  видеть реальный результат своей работы. Сюда приходят за навыком, за опытом, за
                  ощущением «я сделал это сам» — и часто возвращаются снова.
                </p>
              </>
            )}
          </div>

          <button
            type="button"
            onClick={() => setShowFullAbout((prev) => !prev)}
            className="mt-2 inline-flex cursor-pointer items-center gap-1 text-xs font-semibold text-[#C86D2D] hover:text-[#B05B20]"
          >
            <span>{showFullAbout ? 'Свернуть описание' : 'Развернуть описание'}</span>
            <ChevronDown
              className={`h-3.5 w-3.5 transition-transform ${showFullAbout ? 'rotate-180' : ''}`}
              strokeWidth={1.75}
            />
          </button>

          <div className="mt-3 flex flex-wrap items-center justify-between gap-2 border-t border-[#F3F4F6] pt-2.5">
            <div className="flex flex-wrap items-center gap-1.5 text-[11px] font-medium text-[#6B7280] sm:gap-2 sm:text-xs">
              <MapPin className="h-3.5 w-3.5 text-[#C86D2D]" strokeWidth={1.5} />
              <span>г. Сургут, ул. 30 лет Победы, 21/3</span>
              <span aria-hidden="true" className="hidden sm:inline">
                ·
              </span>
              <span className="hidden sm:inline">Руководитель Денис Авимский</span>
            </div>

            {factCards.length > 0 && (
              <div className="flex flex-wrap items-center gap-1.5">
                {factCards.map((card) => (
                  <div
                    key={card.label}
                    className="inline-flex items-center gap-1 rounded-lg border border-[#E5E7EB] bg-[#F9FAFB] px-2 py-1 text-[11px] tabular-nums sm:text-xs"
                  >
                    <span className="text-[#6B7280]">{card.label}:</span>
                    <span className="font-semibold text-[#111827]">{card.value}</span>
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>
      </motion.section>

      {/* IMMEDIATELY VISIBLE: Schedule & Groups Section */}
      <section id="schedule-section" className="mt-5 sm:mt-7">
        <div className="space-y-2.5">
          <h2 className="font-display text-xl font-bold text-[#111827] sm:text-2xl">
            Групповые занятия и расписание
          </h2>

          <p className="max-w-2xl text-xs leading-relaxed text-[#6B7280] sm:text-sm">
            Выберите удобную группу ниже и нажмите «Записаться» — после выбора абонемента и оплаты
            вы получите ссылку для входа в личный кабинет.
          </p>

          {savedFamilyToken && (
            <div className="flex flex-col gap-2.5 rounded-2xl border border-[#F3D2B3] bg-[#FDF4ED] p-3.5 sm:flex-row sm:items-center sm:justify-between sm:px-4">
              <div className="flex items-start gap-2.5 text-xs leading-relaxed text-[#4B5563]">
                <User className="mt-0.5 h-4 w-4 shrink-0 text-[#C86D2D]" strokeWidth={1.75} />
                <div>
                  Вы вошли как{' '}
                  <span className="font-semibold text-[#111827]">
                    {familyParentName || 'родитель'}
                  </span>
                  . Нажатие «Записаться» сразу запишет вашу семью. Чтобы записать другого ученика
                  или просматривать сайт без входа, выйдите из аккаунта.
                </div>
              </div>
              <div className="flex shrink-0 flex-wrap items-center gap-2">
                <button
                  type="button"
                  onClick={() => onNavigate(`/lk/${savedFamilyToken}`)}
                  className="min-h-[36px] cursor-pointer rounded-xl border border-[#C86D2D]/30 bg-white px-3 text-xs font-semibold text-[#C86D2D] transition-colors hover:bg-[#FFF9F4]"
                >
                  В кабинет
                </button>
                {onLogout && (
                  <button
                    type="button"
                    onClick={onLogout}
                    className="inline-flex min-h-[36px] cursor-pointer items-center gap-1.5 rounded-xl border border-[#E5E7EB] bg-white px-3 text-xs font-semibold text-[#374151] transition-colors hover:border-[#FECACA] hover:bg-[#FEF2F2] hover:text-[#991B1B]"
                  >
                    <LogOut className="h-3.5 w-3.5" strokeWidth={1.75} />
                    <span>Выйти</span>
                  </button>
                )}
              </div>
            </div>
          )}

          {/* Filter tabs: ONLY Все | Группы | Мастер-классы */}
          <div className="inline-flex flex-wrap gap-1 rounded-xl border border-[#E5E7EB] bg-white p-1">
            {(
              [
                { id: 'all', label: 'Все' },
                { id: 'group', label: 'Группы' },
                { id: 'masterclass', label: 'Мастер-классы' },
              ] as const
            ).map((tab) => (
              <button
                key={tab.id}
                type="button"
                onClick={() => setFilterType(tab.id)}
                className={`min-h-[36px] cursor-pointer whitespace-nowrap rounded-lg px-3 text-xs font-medium transition-colors sm:min-h-[40px] sm:px-4 sm:text-sm ${
                  filterType === tab.id
                    ? 'bg-[#C86D2D] text-white shadow-sm'
                    : 'text-[#6B7280] hover:text-[#111827]'
                }`}
              >
                {tab.label}
              </button>
            ))}
          </div>
        </div>

        {loading && (
          <div className="mt-4 grid grid-cols-1 gap-3 md:grid-cols-2 lg:grid-cols-3">
            {[1, 2, 3, 4, 5, 6].map((skeleton) => (
              <div
                key={skeleton}
                className="h-44 animate-pulse rounded-2xl border border-[#E5E7EB] bg-white p-5"
              />
            ))}
          </div>
        )}

        {error && (
          <div className="mt-4 rounded-2xl border border-[#FECACA] bg-[#FEF2F2] p-5 text-sm text-[#991B1B]">
            <p>{error}</p>
            <button
              type="button"
              onClick={() => void loadSchedule()}
              className="mt-3 min-h-[44px] cursor-pointer rounded-xl bg-white px-4 py-2 font-medium text-[#111827] shadow-sm"
            >
              Повторить загрузку
            </button>
          </div>
        )}

        {/* 6 Recurring Group Slots */}
        {!loading && !error && (filterType === 'all' || filterType === 'group') && (
          <div className="mt-4 sm:mt-5">
            {slotGroups.length === 0 ? (
              <div className="rounded-2xl border border-[#E5E7EB] bg-white p-6 text-center sm:p-8">
                <Calendar className="mx-auto h-7 w-7 text-[#6B7280]" strokeWidth={1.5} />
                <div className="mt-2 font-display text-base font-semibold text-[#111827]">
                  Предстоящих групповых занятий пока нет
                </div>
                <p className="mt-1 text-sm text-[#6B7280]">
                  Скоро мастер добавит новые даты в расписание.
                </p>
              </div>
            ) : (
              <>
                {/* Mobile quick weekday filter (Все / Суббота / Воскресенье) */}
                <div className="mb-3 flex gap-1.5 sm:hidden">
                  {(
                    [
                      { id: 'all', label: `Все (${slotGroups.length})` },
                      { id: 'sat', label: 'Суббота' },
                      { id: 'sun', label: 'Воскресенье' },
                    ] as const
                  ).map((d) => (
                    <button
                      key={d.id}
                      type="button"
                      onClick={() => setMobileGroupDay(d.id)}
                      className={`min-h-[36px] flex-1 cursor-pointer rounded-xl border px-2.5 text-xs font-semibold transition-colors ${
                        mobileGroupDay === d.id
                          ? 'border-[#C86D2D] bg-[#FDF4ED] text-[#C86D2D]'
                          : 'border-[#E5E7EB] bg-white text-[#6B7280]'
                      }`}
                    >
                      {d.label}
                    </button>
                  ))}
                </div>

                <div className="grid grid-cols-1 gap-3 sm:gap-4 md:grid-cols-2 lg:grid-cols-3">
                  {slotGroups
                    .filter((g) => {
                      if (mobileGroupDay === 'sat') return g.dow === 6;
                      if (mobileGroupDay === 'sun') return g.dow === 0;
                      return true;
                    })
                    .map((group) => {
                      const targetLesson = group.nearestOpen ?? group.nearestLesson;
                      const {
                        lessonBookings,
                        lessonWaitlist,
                        isAlreadyBooked,
                        isAlreadyWaitlisted,
                      } = getLessonStatusForFamily(targetLesson);
                      const isBusy = busyLessonId === targetLesson.id;
                      const isPickingChild = pickingChildLessonId === targetLesson.id;
                      const isExpanded = expandedGroupKey === group.key;
                      const targetFull = targetLesson.free_spots === 0;
                      const msg = bookingMessages[targetLesson.id];

                      return (
                        <article
                          key={group.key}
                          id={`schedule-lesson-${targetLesson.id}`}
                          className="flex flex-col justify-between rounded-2xl border border-[#E5E7EB] bg-white p-4 shadow-[0_1px_3px_rgba(0,0,0,0.04)] sm:p-5"
                        >
                          <div>
                            <div className="flex items-start justify-between gap-2">
                              <div>
                                <div className="text-xs font-medium text-[#C86D2D]">
                                  Групповое занятие · {group.durationMinutes} мин ·{' '}
                                  {formatMoney(group.singlePrice)}
                                </div>
                                <h3 className="mt-0.5 font-display text-base font-bold text-[#111827] sm:mt-1 sm:text-lg">
                                  {group.weekdayLabel} · {group.timeRange}
                                </h3>
                              </div>
                              <span
                                className={`shrink-0 rounded-lg px-2 py-0.5 text-xs font-semibold tabular-nums sm:px-2.5 sm:py-1 ${
                                  targetFull
                                    ? 'bg-[#FEF2F2] text-[#991B1B]'
                                    : targetLesson.free_spots === 1
                                      ? 'bg-[#FFFBEB] text-[#92400E]'
                                      : 'bg-[#ECFDF5] text-[#065F46]'
                                }`}
                              >
                                {targetFull
                                  ? 'Мест нет'
                                  : `${targetLesson.free_spots} из ${targetLesson.capacity} мест`}
                              </span>
                            </div>

                            <div className="mt-2.5 flex items-center justify-between gap-2 rounded-xl border border-[#E5E7EB] bg-[#F9FAFB] px-3 py-2 text-xs sm:mt-3 sm:py-2.5">
                              <span className="text-[#6B7280]">Ближайшее:</span>
                              <span className="font-semibold text-[#111827] tabular-nums">
                                {formatWeekdayDateRu(targetLesson.start_time)}
                              </span>
                            </div>
                          </div>

                          <div className="mt-3 space-y-2 sm:mt-4 sm:space-y-2.5">
                            <div className="flex flex-wrap gap-2">
                              {isAlreadyBooked && familyChildren.length <= 1 ? (
                                <span className="inline-flex min-h-[40px] flex-1 items-center justify-center rounded-xl bg-[#ECFDF5] px-3 text-xs font-semibold text-[#065F46] sm:min-h-[44px]">
                                  Вы записаны ({formatShortDateRu(targetLesson.start_time)}) ✓
                                </span>
                              ) : isAlreadyWaitlisted && familyChildren.length <= 1 ? (
                                <span className="inline-flex min-h-[40px] flex-1 items-center justify-center rounded-xl bg-[#FFFBEB] px-3 text-xs font-semibold text-[#92400E] sm:min-h-[44px]">
                                  В листе ожидания ✓
                                </span>
                              ) : (
                                <button
                                  type="button"
                                  disabled={isBusy}
                                  onClick={() => void handleBookFromSchedule(targetLesson)}
                                  className={`min-h-[40px] flex-1 cursor-pointer rounded-xl px-3 text-xs font-semibold transition-all duration-150 active:scale-[0.98] disabled:opacity-60 sm:min-h-[44px] sm:px-3.5 ${
                                    targetFull
                                      ? 'border border-[#E5E7EB] bg-[#F9FAFB] text-[#111827] hover:bg-[#F3F4F6]'
                                      : 'bg-[#C86D2D] text-white shadow-sm hover:bg-[#B05B20]'
                                  }`}
                                >
                                  {isBusy
                                    ? 'Записываем...'
                                    : targetFull
                                      ? 'Лист ожидания'
                                      : 'Записаться'}
                                </button>
                              )}

                              <button
                                type="button"
                                onClick={() =>
                                  setExpandedGroupKey((prev) =>
                                    prev === group.key ? null : group.key
                                  )
                                }
                                className="inline-flex min-h-[40px] cursor-pointer items-center justify-center gap-1 rounded-xl border border-[#E5E7EB] bg-white px-3 text-xs font-semibold text-[#111827] hover:bg-[#F9FAFB] sm:min-h-[44px]"
                              >
                                <span>Выбрать дату ({group.dates.length})</span>
                                <ChevronDown
                                  className={`h-3.5 w-3.5 transition-transform ${
                                    isExpanded ? 'rotate-180' : ''
                                  }`}
                                  strokeWidth={1.75}
                                />
                              </button>
                            </div>

                            {isPickingChild && familyChildren.length > 1 && (
                              <div className="flex flex-wrap items-center gap-2 rounded-xl border border-[#E5E7EB] bg-[#F9FAFB] p-2.5">
                                <span className="text-xs font-medium text-[#6B7280]">
                                  Кого записать:
                                </span>
                                {familyChildren.map((child) => {
                                  const childBooked = lessonBookings.some(
                                    (b) => b.child_id === child.id
                                  );
                                  const childWaiting = lessonWaitlist.some(
                                    (w) => w.child_id === child.id
                                  );
                                  return (
                                    <button
                                      key={child.id}
                                      type="button"
                                      disabled={childBooked || childWaiting || isBusy}
                                      onClick={() =>
                                        void executeBookingForChild(targetLesson, child.id)
                                      }
                                      className={`min-h-[34px] cursor-pointer rounded-lg px-3 text-xs font-semibold ${
                                        childBooked || childWaiting
                                          ? 'border border-[#A7F3D0] bg-[#ECFDF5] text-[#065F46]'
                                          : 'bg-[#C86D2D] text-white hover:bg-[#B05B20]'
                                      }`}
                                    >
                                      {child.name}
                                      {childBooked
                                        ? ' (Записан)'
                                        : childWaiting
                                          ? ' (Ожидание)'
                                          : ''}
                                    </button>
                                  );
                                })}
                              </div>
                            )}

                            {msg && (
                              <div
                                className={`flex flex-wrap items-center justify-between gap-2 rounded-xl px-3 py-2 text-xs font-medium ${
                                  msg.type === 'success'
                                    ? 'border border-[#A7F3D0] bg-[#ECFDF5] text-[#065F46]'
                                    : 'border border-[#FECACA] bg-[#FEF2F2] text-[#991B1B]'
                                }`}
                              >
                                <span>{msg.text}</span>
                                {savedFamilyToken && msg.type === 'success' && (
                                  <button
                                    type="button"
                                    onClick={() => onNavigate(`/lk/${savedFamilyToken}`)}
                                    className="cursor-pointer font-semibold underline underline-offset-2"
                                  >
                                    Открыть ЛК →
                                  </button>
                                )}
                              </div>
                            )}

                            {/* Expandable inline dates list with weekday labels */}
                            {isExpanded && (
                              <div className="space-y-1.5 border-t border-[#F3F4F6] pt-2.5">
                                <div className="text-[11px] font-medium text-[#6B7280]">
                                  Доступные даты группы ({group.weekdayLabel}, {group.startTime}):
                                </div>
                                {group.dates.map((dateLesson) => {
                                  const dStatus = getLessonStatusForFamily(dateLesson);
                                  const dFull = dateLesson.free_spots === 0;
                                  const dBusy = busyLessonId === dateLesson.id;
                                  const dPicking = pickingChildLessonId === dateLesson.id;
                                  const dMsg = bookingMessages[dateLesson.id];

                                  return (
                                    <div
                                      key={dateLesson.id}
                                      className="rounded-xl border border-[#E5E7EB] bg-[#F9FAFB] px-3 py-2"
                                    >
                                      <div className="flex items-center justify-between gap-2">
                                        <div className="min-w-0">
                                          <div className="text-xs font-semibold text-[#111827] tabular-nums">
                                            {formatWeekdayDateRu(dateLesson.start_time)}
                                          </div>
                                          <div className="text-[11px] text-[#6B7280] tabular-nums">
                                            {dFull
                                              ? 'Мест нет (лист ожидания)'
                                              : `Свободно ${dateLesson.free_spots} из ${dateLesson.capacity}`}
                                          </div>
                                        </div>

                                        {dStatus.isAlreadyBooked && familyChildren.length <= 1 ? (
                                          <span className="rounded-lg bg-[#ECFDF5] px-2.5 py-1 text-[11px] font-semibold text-[#065F46]">
                                            Записан ✓
                                          </span>
                                        ) : (
                                          <button
                                            type="button"
                                            disabled={dBusy}
                                            onClick={() => void handleBookFromSchedule(dateLesson)}
                                            className={`min-h-[34px] shrink-0 cursor-pointer rounded-lg px-2.5 text-xs font-semibold ${
                                              dFull
                                                ? 'border border-[#E5E7EB] bg-white text-[#111827]'
                                                : 'bg-[#C86D2D] text-white hover:bg-[#B05B20]'
                                            }`}
                                          >
                                            {dBusy
                                              ? '...'
                                              : dFull
                                                ? 'Ожидание'
                                                : 'Записаться'}
                                          </button>
                                        )}
                                      </div>

                                      {dPicking && familyChildren.length > 1 && (
                                        <div className="mt-2 flex flex-wrap gap-1.5 border-t border-[#E5E7EB] pt-2">
                                          {familyChildren.map((child) => {
                                            const cBooked = dStatus.lessonBookings.some(
                                              (b) => b.child_id === child.id
                                            );
                                            return (
                                              <button
                                                key={child.id}
                                                type="button"
                                                disabled={cBooked || dBusy}
                                                onClick={() =>
                                                  void executeBookingForChild(dateLesson, child.id)
                                                }
                                                className={`min-h-[30px] cursor-pointer rounded-md px-2.5 text-[11px] font-semibold ${
                                                  cBooked
                                                    ? 'bg-[#ECFDF5] text-[#065F46]'
                                                    : 'bg-[#C86D2D] text-white'
                                                }`}
                                              >
                                                {child.name}
                                                {cBooked ? ' ✓' : ''}
                                              </button>
                                            );
                                          })}
                                        </div>
                                      )}

                                      {dMsg && (
                                        <div
                                          className={`mt-1.5 text-[11px] font-medium ${
                                            dMsg.type === 'success'
                                              ? 'text-[#065F46]'
                                              : 'text-[#991B1B]'
                                          }`}
                                        >
                                          {dMsg.text}
                                        </div>
                                      )}
                                    </div>
                                  );
                                })}
                              </div>
                            )}
                          </div>
                        </article>
                      );
                    })}
                </div>
              </>
            )}
          </div>
        )}

        {/* Masterclasses only (no individual/birthdays in schedule) */}
        {!loading &&
          !error &&
          (filterType !== 'group' && masterclassLessons.length > 0 ? (
            <div className="mt-7">
              {filterType === 'all' && (
                <h3 className="mb-3 font-display text-lg font-bold text-[#111827]">
                  Мастер-классы
                </h3>
              )}
              <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
                {masterclassLessons.map((lesson, index) => {
                  const isFull = lesson.free_spots === 0;
                  const isAlmostFull = lesson.free_spots === 1;
                  const isBusy = busyLessonId === lesson.id;
                  const isPickingChild = pickingChildLessonId === lesson.id;
                  const msg = bookingMessages[lesson.id];
                  const {
                    lessonBookings,
                    lessonWaitlist,
                    isAlreadyBooked,
                    isAlreadyWaitlisted,
                  } = getLessonStatusForFamily(lesson);

                  const spotBadgeClass = isFull
                    ? 'bg-[#FEF2F2] text-[#991B1B]'
                    : isAlmostFull
                      ? 'bg-[#FFFBEB] text-[#92400E]'
                      : 'bg-[#ECFDF5] text-[#065F46]';

                  return (
                    <motion.article
                      key={lesson.id}
                      id={`schedule-lesson-${lesson.id}`}
                      initial={{ opacity: 0, y: 10 }}
                      animate={{ opacity: 1, y: 0 }}
                      transition={{
                        duration: 0.2,
                        delay: Math.min(index * 0.04, 0.2),
                        ease: [0.16, 1, 0.3, 1],
                      }}
                      className="flex flex-col justify-between rounded-2xl border border-[#E5E7EB] bg-white p-5 shadow-[0_1px_3px_rgba(0,0,0,0.04)]"
                    >
                      <div>
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <div className="flex items-center gap-2 text-xs font-medium text-[#6B7280]">
                            <span>{lessonTypeLabel(lesson.lesson_type)}</span>
                            <span aria-hidden="true">·</span>
                            <span className="inline-flex items-center gap-1 tabular-nums">
                              <Clock className="h-3.5 w-3.5" strokeWidth={1.5} />
                              {lesson.duration_minutes} мин
                            </span>
                          </div>

                          <span
                            className={`inline-flex items-center rounded-lg px-2.5 py-1 text-xs font-semibold tabular-nums ${spotBadgeClass}`}
                          >
                            {isFull
                              ? 'Мест нет'
                              : `Осталось мест: ${lesson.free_spots} из ${lesson.capacity}`}
                          </span>
                        </div>

                        <h3 className="mt-3 font-display text-lg font-semibold text-[#111827]">
                          {lesson.title}
                        </h3>

                        {lesson.description && (
                          <p className="mt-1.5 text-sm leading-relaxed text-[#6B7280]">
                            {lesson.description}
                          </p>
                        )}
                      </div>

                      <div className="mt-5 border-t border-[#F3F4F6] pt-4">
                        <div className="flex flex-wrap items-center justify-between gap-3">
                          <div>
                            <div className="text-sm font-semibold text-[#111827] tabular-nums">
                              {formatWeekdayDateRu(lesson.start_time)},{' '}
                              {formatSurgutTime(lesson.start_time)}
                            </div>
                            <div className="text-xs text-[#6B7280] tabular-nums">
                              Стоимость: {formatMoney(lesson.single_price)}
                            </div>
                          </div>

                          {isAlreadyBooked && familyChildren.length <= 1 ? (
                            <span className="inline-flex min-h-[44px] items-center rounded-xl bg-[#ECFDF5] px-4 py-2 text-sm font-semibold text-[#065F46]">
                              Вы записаны ✓
                            </span>
                          ) : isAlreadyWaitlisted && familyChildren.length <= 1 ? (
                            <span className="inline-flex min-h-[44px] items-center rounded-xl bg-[#FFFBEB] px-4 py-2 text-sm font-semibold text-[#92400E]">
                              В листе ожидания ✓
                            </span>
                          ) : (
                            <button
                              type="button"
                              disabled={isBusy}
                              onClick={() => void handleBookFromSchedule(lesson)}
                              className={`min-h-[44px] cursor-pointer whitespace-nowrap rounded-xl px-4 py-2 text-sm font-medium transition-all duration-150 active:scale-[0.98] disabled:opacity-60 ${
                                isFull
                                  ? 'border border-[#E5E7EB] bg-[#F9FAFB] text-[#111827] hover:bg-[#F3F4F6]'
                                  : 'bg-[#C86D2D] text-white shadow-sm hover:bg-[#B05B20]'
                              }`}
                            >
                              {isBusy
                                ? 'Записываем...'
                                : isFull
                                  ? 'Лист ожидания'
                                  : 'Записаться'}
                            </button>
                          )}
                        </div>

                        {isPickingChild && familyChildren.length > 1 && (
                          <div className="mt-3 flex flex-wrap items-center gap-2 rounded-xl border border-[#E5E7EB] bg-[#F9FAFB] p-2.5">
                            <span className="text-xs font-medium text-[#6B7280]">
                              Кого записать:
                            </span>
                            {familyChildren.map((child) => {
                              const childBooked = lessonBookings.some(
                                (b) => b.child_id === child.id
                              );
                              const childWaiting = lessonWaitlist.some(
                                (w) => w.child_id === child.id
                              );
                              return (
                                <button
                                  key={child.id}
                                  type="button"
                                  disabled={childBooked || childWaiting || isBusy}
                                  onClick={() => void executeBookingForChild(lesson, child.id)}
                                  className={`min-h-[34px] cursor-pointer rounded-lg px-3 text-xs font-semibold transition-colors ${
                                    childBooked || childWaiting
                                      ? 'border border-[#A7F3D0] bg-[#ECFDF5] text-[#065F46]'
                                      : 'bg-[#C86D2D] text-white hover:bg-[#B05B20]'
                                  }`}
                                >
                                  {child.name}
                                  {childBooked
                                    ? ' (Записан)'
                                    : childWaiting
                                      ? ' (В ожидании)'
                                      : ''}
                                </button>
                              );
                            })}
                          </div>
                        )}

                        {msg && (
                          <div
                            className={`mt-2.5 flex flex-wrap items-center justify-between gap-2 rounded-xl px-3 py-2 text-xs font-medium ${
                              msg.type === 'success'
                                ? 'border border-[#A7F3D0] bg-[#ECFDF5] text-[#065F46]'
                                : 'border border-[#FECACA] bg-[#FEF2F2] text-[#991B1B]'
                            }`}
                          >
                            <span>{msg.text}</span>
                            {savedFamilyToken && msg.type === 'success' && (
                              <button
                                type="button"
                                onClick={() => onNavigate(`/lk/${savedFamilyToken}`)}
                                className="cursor-pointer font-semibold underline underline-offset-2"
                              >
                                Открыть кабинет →
                              </button>
                            )}
                          </div>
                        )}
                      </div>
                    </motion.article>
                  );
                })}
              </div>
            </div>
          ) : filterType === 'masterclass' && masterclassLessons.length === 0 ? (
            <div className="mt-5 rounded-2xl border border-[#E5E7EB] bg-white p-8 text-center">
              <Calendar className="mx-auto h-7 w-7 text-[#6B7280]" strokeWidth={1.5} />
              <div className="mt-2 font-display text-base font-semibold text-[#111827]">
                Открытых мастер-классов пока нет
              </div>
              <p className="mt-1 text-sm text-[#6B7280]">
                Переключите фильтр на «Группы» или напишите руководителю мастерской.
              </p>
            </div>
          ) : null)}

        {/* Always-Expanded Full-Month Calendar (weekends & weekdays immediately visible on mobile + desktop) */}
        {!loading && !error && calendarCells.length > 0 && (
          <div className="mt-5 rounded-2xl border border-[#E5E7EB] bg-white p-4 shadow-[0_1px_3px_rgba(0,0,0,0.04)] sm:mt-8 sm:p-6">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div className="flex items-center gap-2">
                <CalendarDays className="h-5 w-5 text-[#C86D2D]" strokeWidth={1.75} />
                <div>
                  <h3 className="font-display text-base font-bold text-[#111827]">
                    Календарь занятий — {formatYearMonthRu(selectedCalendarMonth)}
                  </h3>
                  <p className="text-xs text-[#6B7280]">
                    Нажмите на любую дату с занятиями, чтобы увидеть время и записаться
                  </p>
                </div>
              </div>

              {calendarMonths.length > 1 && (
                <div className="flex items-center gap-1.5">
                  <button
                    type="button"
                    disabled={monthIdx <= 0}
                    onClick={() => {
                      if (monthIdx > 0) {
                        setSelectedCalendarMonth(calendarMonths[monthIdx - 1]);
                        setSelectedCalendarDateKey(null);
                      }
                    }}
                    aria-label="Предыдущий месяц"
                    className="inline-flex min-h-[36px] min-w-[36px] cursor-pointer items-center justify-center rounded-xl border border-[#E5E7EB] bg-[#F9FAFB] text-[#111827] hover:bg-[#F3F4F6] disabled:cursor-not-allowed disabled:opacity-40"
                  >
                    <ChevronLeft className="h-4 w-4" strokeWidth={1.75} />
                  </button>
                  <button
                    type="button"
                    disabled={monthIdx >= calendarMonths.length - 1}
                    onClick={() => {
                      if (monthIdx < calendarMonths.length - 1) {
                        setSelectedCalendarMonth(calendarMonths[monthIdx + 1]);
                        setSelectedCalendarDateKey(null);
                      }
                    }}
                    aria-label="Следующий месяц"
                    className="inline-flex min-h-[36px] min-w-[36px] cursor-pointer items-center justify-center rounded-xl border border-[#E5E7EB] bg-[#F9FAFB] text-[#111827] hover:bg-[#F3F4F6] disabled:cursor-not-allowed disabled:opacity-40"
                  >
                    <ChevronRight className="h-4 w-4" strokeWidth={1.75} />
                  </button>
                </div>
              )}
            </div>

            <div className="mt-4 grid grid-cols-7 gap-1 text-center text-[11px] font-semibold sm:gap-2">
              {['ПН', 'ВТ', 'СР', 'ЧТ', 'ПТ', 'СБ', 'ВС'].map((day, idx) => (
                <div
                  key={day}
                  className={`py-1 ${idx >= 5 ? 'text-[#C86D2D]' : 'text-[#6B7280]'}`}
                >
                  {day}
                </div>
              ))}
            </div>

            <div className="grid grid-cols-7 gap-1 sm:gap-2">
              {calendarCells.map((cell) => {
                const hasLessons = cell.lessons.length > 0;
                const isSelected = selectedCalendarDateKey === cell.dateKey;
                const isClickable = cell.inMonth && (hasLessons || cell.isNoLessonsWeekend);

                return (
                  <button
                    key={cell.dateKey}
                    type="button"
                    disabled={!isClickable}
                    onClick={() =>
                      setSelectedCalendarDateKey((prev) =>
                        prev === cell.dateKey ? null : cell.dateKey
                      )
                    }
                    className={`flex min-h-[58px] min-w-0 flex-col items-start justify-between overflow-hidden rounded-xl border p-1.5 text-left transition-colors sm:min-h-[76px] sm:p-2 ${
                      !cell.inMonth
                        ? 'border-transparent bg-transparent opacity-30'
                        : isSelected
                          ? 'cursor-pointer border-[#C86D2D] bg-[#FDF4ED] ring-1 ring-[#C86D2D]'
                          : hasLessons
                            ? 'cursor-pointer border-[#F3E2D3] bg-[#FDF4ED]/55 hover:border-[#C86D2D]'
                            : cell.isNoLessonsWeekend
                              ? 'cursor-pointer border-[#FECACA] bg-[#FEF2F2]'
                              : 'border-[#F3F4F6] bg-white text-[#9CA3AF]'
                    }`}
                  >
                    <span
                      className={`text-xs font-bold tabular-nums ${
                        cell.isNoLessonsWeekend
                          ? 'text-[#991B1B]'
                          : hasLessons
                            ? 'text-[#111827]'
                            : 'text-[#6B7280]'
                      }`}
                    >
                      {cell.dayNumber}
                    </span>

                    {cell.inMonth && hasLessons && (
                      <div className="mt-1 w-full space-y-0.5 text-[10px] leading-tight font-medium text-[#374151] tabular-nums">
                        {cell.lessons.slice(0, 3).map((l) => (
                          <div key={l.id} className="truncate">
                            {formatSurgutTime(l.start_time)}
                          </div>
                        ))}
                        {cell.lessons.length > 3 && (
                          <div className="text-[9px] text-[#C86D2D]">
                            +{cell.lessons.length - 3}
                          </div>
                        )}
                      </div>
                    )}

                    {cell.isNoLessonsWeekend && (
                      <span className="mt-1 text-[9px] leading-tight font-semibold text-[#991B1B] sm:text-[10px]">
                        Нет занятий
                      </span>
                    )}
                  </button>
                );
              })}
            </div>

            {selectedCalendarCell && (
              <div className="mt-4 rounded-xl border border-[#E5E7EB] bg-[#F9FAFB] p-4">
                <div className="flex items-center justify-between gap-2">
                  <div className="text-sm font-bold text-[#111827]">
                    {formatWeekdayDateRu(selectedCalendarCell.dateKey)}
                  </div>
                  <button
                    type="button"
                    onClick={() => setSelectedCalendarDateKey(null)}
                    className="cursor-pointer text-xs font-medium text-[#6B7280] hover:text-[#111827]"
                  >
                    Закрыть
                  </button>
                </div>

                {selectedCalendarCell.lessons.length === 0 ? (
                  <p className="mt-1.5 text-xs font-medium text-[#991B1B]">
                    В этот день занятий нет.
                  </p>
                ) : (
                  <div className="mt-2.5 grid grid-cols-1 gap-2 sm:grid-cols-3">
                    {selectedCalendarCell.lessons.map((dayLesson) => {
                      const dStatus = getLessonStatusForFamily(dayLesson);
                      const dFull = dayLesson.free_spots === 0;
                      const dBusy = busyLessonId === dayLesson.id;

                      return (
                        <div
                          key={dayLesson.id}
                          className="flex items-center justify-between gap-2 rounded-xl border border-[#E5E7EB] bg-white px-3 py-2.5"
                        >
                          <div className="min-w-0">
                            <div className="text-xs font-bold text-[#111827] tabular-nums">
                              {formatSurgutTime(dayLesson.start_time)} ·{' '}
                              {dayLesson.lesson_type === 'group'
                                ? 'Группа'
                                : lessonTypeLabel(dayLesson.lesson_type)}
                            </div>
                            <div className="truncate text-[11px] text-[#6B7280]">
                              {dFull
                                ? 'Мест нет'
                                : `Мест: ${dayLesson.free_spots} из ${dayLesson.capacity}`}
                            </div>
                          </div>

                          {dStatus.isAlreadyBooked && familyChildren.length <= 1 ? (
                            <span className="rounded-lg bg-[#ECFDF5] px-2.5 py-1 text-[11px] font-semibold text-[#065F46]">
                              Записан ✓
                            </span>
                          ) : (
                            <button
                              type="button"
                              disabled={dBusy}
                              onClick={() => void handleBookFromSchedule(dayLesson)}
                              className="min-h-[34px] shrink-0 cursor-pointer rounded-lg bg-[#C86D2D] px-3 text-xs font-semibold text-white hover:bg-[#B05B20]"
                            >
                              {dFull ? 'Ожидание' : 'Записаться'}
                            </button>
                          )}
                        </div>
                      );
                    })}
                  </div>
                )}
              </div>
            )}
          </div>
        )}
      </section>

      {/* BELOW SCHEDULE: Tariffs & Formats Section */}
      <motion.section
        id="formats-section"
        initial={{ opacity: 0, y: 12 }}
        animate={{ opacity: 1, y: 0 }}
        transition={{ duration: 0.25, delay: 0.04, ease: [0.16, 1, 0.3, 1] }}
        className="mt-7 grid grid-cols-1 gap-4 sm:mt-10 sm:gap-6 lg:grid-cols-12"
      >
        <div className="hidden overflow-hidden rounded-2xl border border-[#E5E7EB] bg-white shadow-[0_1px_3px_rgba(0,0,0,0.04)] sm:block lg:col-span-4">
          <div className="aspect-[4/3] w-full overflow-hidden bg-[#F5F6F8]">
            {!craftImgFailed ? (
              <img
                src={craftFormatsImg}
                alt="Готовые изделия из дерева: скворечник, подставка и подсвечник"
                referrerPolicy="no-referrer"
                onError={() => setCraftImgFailed(true)}
                className="h-full w-full object-cover"
              />
            ) : (
              <div className="flex h-full items-center justify-center bg-[#F9F4EE]">
                <Sparkles className="h-10 w-10 text-[#C86D2D]" strokeWidth={1.5} />
              </div>
            )}
          </div>
          <div className="p-5">
            <h2 className="font-display text-lg font-semibold text-[#111827]">
              Тарифы и форматы занятий
            </h2>
            <p className="mt-1.5 text-sm leading-relaxed text-[#6B7280]">
              Все материалы, заготовки, крепёж и средства защиты уже включены в стоимость разового
              занятия и абонементов.
            </p>
          </div>
        </div>

        <div className="flex flex-col justify-between gap-3 sm:gap-4 lg:col-span-8">
          {/* Tariffs Strip FIRST on mobile & desktop */}
          <div className="rounded-2xl border border-[#E5E7EB] bg-white p-4 shadow-[0_1px_3px_rgba(0,0,0,0.04)] sm:p-5">
            <div className="flex flex-wrap items-center justify-between gap-1.5 sm:gap-2">
              <h3 className="font-display text-base font-bold text-[#111827] sm:text-lg">
                Тарифы и абонементы
              </h3>
              <span className="text-[11px] text-[#6B7280] sm:text-xs">
                Срок абонемента согласовывается с мастером
              </span>
            </div>

            <div className="mt-3 grid grid-cols-1 gap-2 sm:mt-4 sm:grid-cols-3 sm:gap-3">
              {(data?.tariffs ?? []).map((tariff) => (
                <div
                  key={tariff.id}
                  className="flex items-center justify-between rounded-xl border border-[#E5E7EB] bg-[#F9FAFB] px-3.5 py-2.5 sm:flex-col sm:items-start sm:gap-1 sm:px-4 sm:py-3"
                >
                  <div>
                    <div className="text-sm font-semibold text-[#111827]">{tariff.title}</div>
                    <div className="text-xs text-[#6B7280] tabular-nums">
                      {pluralizeLessons(tariff.lessons_count)}
                    </div>
                  </div>
                  <div className="font-display text-base font-bold text-[#111827] tabular-nums sm:mt-1">
                    {formatMoney(tariff.price)}
                  </div>
                </div>
              ))}
            </div>
          </div>

          {/* Mobile compact toggle for formats */}
          <div className="sm:hidden">
            <button
              type="button"
              onClick={() => setShowMobileFormats((prev) => !prev)}
              className="flex w-full cursor-pointer items-center justify-between gap-2 rounded-2xl border border-[#E5E7EB] bg-white px-4 py-3 text-left shadow-[0_1px_3px_rgba(0,0,0,0.04)]"
            >
              <div>
                <div className="text-xs font-semibold text-[#111827]">
                  Форматы: группы, МК, индивидуально, дни рождения
                </div>
                <div className="text-[11px] text-[#6B7280]">
                  Все материалы и защита включены в стоимость
                </div>
              </div>
              <ChevronDown
                className={`h-4 w-4 shrink-0 text-[#C86D2D] transition-transform ${
                  showMobileFormats ? 'rotate-180' : ''
                }`}
                strokeWidth={1.75}
              />
            </button>
          </div>

          <div
            className={`${
              showMobileFormats ? 'grid' : 'hidden'
            } grid-cols-1 gap-3 sm:grid sm:grid-cols-3 sm:gap-4`}
          >
            <div className="rounded-2xl border border-[#E5E7EB] bg-white p-4 shadow-[0_1px_3px_rgba(0,0,0,0.04)] sm:p-5">
              <div className="flex h-8 w-8 items-center justify-center rounded-xl bg-[#FDF4ED] text-[#C86D2D] sm:h-9 sm:w-9">
                <Users className="h-4 w-4" strokeWidth={1.5} />
              </div>
              <h3 className="mt-2.5 font-display text-sm font-semibold text-[#111827] sm:mt-3 sm:text-base">
                Группы и индивидуально
              </h3>
              <p className="mt-1 text-xs leading-relaxed text-[#6B7280] sm:mt-1.5">
                Взрослые и дети от 6 лет. Группы по выходным в 10:00, 13:00 и 16:00 (2 часа) или
                индивидуально 1 на 1 по личной записи.
              </p>
            </div>

            <div className="rounded-2xl border border-[#E5E7EB] bg-white p-4 shadow-[0_1px_3px_rgba(0,0,0,0.04)] sm:p-5">
              <div className="flex h-8 w-8 items-center justify-center rounded-xl bg-[#FDF4ED] text-[#C86D2D] sm:h-9 sm:w-9">
                <Sparkles className="h-4 w-4" strokeWidth={1.5} />
              </div>
              <h3 className="mt-2.5 font-display text-sm font-semibold text-[#111827] sm:mt-3 sm:text-base">
                Семейные МК и дни рождения
              </h3>
              <p className="mt-1 text-xs leading-relaxed text-[#6B7280] sm:mt-1.5">
                Совместное творчество родителей и детей, а также праздники в мастерской по личной
                записи у руководителя.
              </p>
            </div>

            <div className="rounded-2xl border border-[#E5E7EB] bg-white p-4 shadow-[0_1px_3px_rgba(0,0,0,0.04)] sm:p-5">
              <div className="flex h-8 w-8 items-center justify-center rounded-xl bg-[#FDF4ED] text-[#C86D2D] sm:h-9 sm:w-9">
                <User className="h-4 w-4" strokeWidth={1.5} />
              </div>
              <h3 className="mt-2.5 font-display text-sm font-semibold text-[#111827] sm:mt-3 sm:text-base">
                Мастер-классы для компаний
              </h3>
              <p className="mt-1 text-xs leading-relaxed text-[#6B7280] sm:mt-1.5">
                Командные столярные встречи и тимбилдинги: живая работа руками и готовый результат
                для каждого участника.
              </p>
            </div>
          </div>
        </div>
      </motion.section>

      {/* Workshop Photo Banner (About text moved to Hero) */}
      <motion.section
        initial={{ opacity: 0, y: 12 }}
        animate={{ opacity: 1, y: 0 }}
        transition={{ duration: 0.25, delay: 0.06, ease: [0.16, 1, 0.3, 1] }}
        className="mt-6 sm:mt-10"
      >
        <div className="relative h-48 min-w-0 overflow-hidden rounded-2xl border border-[#E5E7EB] bg-white shadow-[0_1px_3px_rgba(0,0,0,0.04)] sm:h-64">
          {!heroImgFailed ? (
            <img
              src={workshopHeroImg}
              alt="Верстак и столярные инструменты в школе труда Ясна"
              referrerPolicy="no-referrer"
              onError={() => setHeroImgFailed(true)}
              className="h-full w-full object-cover transition-transform duration-500 hover:scale-[1.02]"
            />
          ) : (
            <div className="flex h-full flex-col items-center justify-center bg-gradient-to-br from-[#F9F4EE] to-[#EDE5DA] p-6 text-center">
              <div className="flex h-12 w-12 items-center justify-center rounded-2xl bg-[#FDF4ED] text-[#C86D2D] shadow-sm">
                <Hammer className="h-6 w-6" strokeWidth={1.75} />
              </div>
              <div className="mt-2 font-display text-base font-semibold text-[#111827]">
                Школа труда «Ясна»
              </div>
            </div>
          )}
          <div className="pointer-events-none absolute inset-x-0 bottom-0 bg-gradient-to-t from-black/75 via-black/30 to-transparent p-3.5 sm:p-5">
            <div className="text-[11px] font-medium text-white/85 sm:text-xs">
              Живая практика с первого урока
            </div>
            <div className="mt-0.5 text-xs font-semibold text-white sm:text-sm">
              Учимся работать руками и доводить задуманное до результата
            </div>
          </div>
        </div>
      </motion.section>

      {/* Parent Reviews Section */}
      {!loading && (data?.reviews?.length ?? 0) > 0 && (
        <section className="mt-8 border-t border-[#E5E7EB] pt-6 sm:mt-12 sm:pt-8">
          <div className="flex flex-col justify-between gap-3 sm:flex-row sm:items-end">
            <div>
              <div className="inline-flex items-center gap-1.5 text-xs font-medium text-[#C86D2D]">
                <MessageSquare className="h-3.5 w-3.5" strokeWidth={1.5} />
                <span>Обратная связь семей</span>
              </div>
              <h2 className="mt-1 font-display text-xl font-bold text-[#111827] sm:text-2xl">
                Отзывы родителей
              </h2>
            </div>

            <div className="flex flex-wrap items-center gap-2 sm:gap-3">
              <div className="inline-flex items-center gap-1.5 rounded-xl border border-[#E5E7EB] bg-white px-3 py-1.5 text-xs font-medium text-[#111827] shadow-sm sm:gap-2 sm:px-3.5 sm:py-2">
                <Star className="h-4 w-4 fill-[#C86D2D] text-[#C86D2D]" strokeWidth={1.5} />
                <span className="font-display text-sm font-bold tabular-nums">
                  {(
                    (data?.reviews ?? []).reduce((sum, r) => sum + r.rating, 0) /
                    Math.max(1, (data?.reviews ?? []).length)
                  ).toFixed(1)}
                </span>
                <span className="text-[#6B7280] tabular-nums">
                  ({data?.reviews.length} отзывов)
                </span>
              </div>
              {savedFamilyToken && (
                <button
                  type="button"
                  onClick={() => onNavigate(`/lk/${savedFamilyToken}`)}
                  className="min-h-[38px] cursor-pointer rounded-xl border border-[#E5E7EB] bg-white px-3 text-xs font-medium text-[#111827] hover:bg-[#F9FAFB] sm:min-h-[40px] sm:px-3.5"
                >
                  Оставить отзыв
                </button>
              )}
            </div>
          </div>

          <div className="mt-4 grid grid-cols-1 gap-3 sm:mt-5 md:grid-cols-3 md:gap-4">
            {(data?.reviews ?? []).map((review, idx) => (
              <motion.article
                key={review.id}
                initial={{ opacity: 0, y: 10 }}
                animate={{ opacity: 1, y: 0 }}
                transition={{
                  duration: 0.2,
                  delay: Math.min(idx * 0.05, 0.2),
                  ease: [0.16, 1, 0.3, 1],
                }}
                className={`${
                  !showAllMobileReviews && idx >= 2 ? 'hidden md:flex' : 'flex'
                } flex-col justify-between rounded-2xl border border-[#E5E7EB] bg-white p-4 shadow-[0_1px_3px_rgba(0,0,0,0.04)] sm:p-5`}
              >
                <div>
                  <div className="flex items-center justify-between gap-2">
                    <div
                      className="flex items-center gap-0.5"
                      aria-label={`Оценка ${review.rating} из 5`}
                    >
                      {[1, 2, 3, 4, 5].map((star) => (
                        <Star
                          key={star}
                          className={`h-4 w-4 ${
                            star <= review.rating
                              ? 'fill-[#C86D2D] text-[#C86D2D]'
                              : 'text-[#E5E7EB]'
                          }`}
                          strokeWidth={1.5}
                        />
                      ))}
                    </div>
                    <span className="text-xs text-[#9CA3AF] tabular-nums">
                      {formatDateRu(review.created_at)}
                    </span>
                  </div>

                  <p className="mt-2.5 text-sm leading-relaxed text-[#374151] sm:mt-3">
                    {review.text}
                  </p>
                </div>

                <div className="mt-3 border-t border-[#F3F4F6] pt-2.5 sm:mt-4 sm:pt-3">
                  <div className="text-sm font-semibold text-[#111827]">{review.author_name}</div>
                  {review.child_info && (
                    <div className="text-xs text-[#6B7280]">{review.child_info}</div>
                  )}
                </div>
              </motion.article>
            ))}
          </div>

          {(data?.reviews?.length ?? 0) > 2 && (
            <div className="mt-3 md:hidden">
              <button
                type="button"
                onClick={() => setShowAllMobileReviews((prev) => !prev)}
                className="min-h-[40px] w-full cursor-pointer rounded-xl border border-[#E5E7EB] bg-white px-4 text-xs font-semibold text-[#111827] hover:bg-[#F9FAFB]"
              >
                {showAllMobileReviews
                  ? 'Скрыть часть отзывов'
                  : `Показать все отзывы (${data?.reviews.length ?? 0})`}
              </button>
            </div>
          )}
        </section>
      )}

      {/* 3-Step Booking -> Payment -> Personal LK Link Modal */}
      <AnimatePresence>
        {(bookingModalLesson || pendingCheckout || completedCheckout) && (
          <motion.div
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            className="fixed inset-0 z-50 flex items-center justify-center bg-black/55 p-3 backdrop-blur-xs sm:p-4"
            role="dialog"
            aria-modal="true"
            aria-label="Запись на занятие и оплата"
            onClick={(e) => {
              if (e.target === e.currentTarget && !submittingCheckout && !confirmingPayment) {
                closeBookingWizard();
              }
            }}
          >
            <motion.div
              initial={{ opacity: 0, scale: 0.96, y: 10 }}
              animate={{ opacity: 1, scale: 1, y: 0 }}
              exit={{ opacity: 0, scale: 0.96, y: 10 }}
              className="flex max-h-[92dvh] w-full max-w-xl flex-col overflow-hidden rounded-2xl border border-[#E5E7EB] bg-white shadow-2xl"
            >
              {/* Modal Header + 3-step indicator */}
              <div className="border-b border-[#E5E7EB] bg-[#F9FAFB] px-4 py-3.5 sm:px-6 sm:py-4">
                <div className="flex items-start justify-between gap-3">
                  <div className="min-w-0">
                    <div className="text-xs font-semibold text-[#C86D2D]">
                      {completedCheckout
                        ? 'Шаг 3 из 3 · Оплата прошла, ЛК готов'
                        : pendingCheckout
                          ? 'Шаг 2 из 3 · Оплата абонемента'
                          : 'Шаг 1 из 3 · Запись на занятие'}
                    </div>
                    <h3 className="mt-0.5 truncate font-display text-base font-bold text-[#111827] sm:text-lg">
                      {completedCheckout?.lessonTitle ??
                        pendingCheckout?.lessonTitle ??
                        bookingModalLesson?.title ??
                        'Занятие'}
                    </h3>
                    <div className="mt-0.5 text-xs font-medium text-[#6B7280] tabular-nums">
                      {formatWeekdayDateRu(
                        completedCheckout?.lessonStartTime ??
                          pendingCheckout?.lessonStartTime ??
                          bookingModalLesson?.start_time ??
                          new Date().toISOString()
                      )}{' '}
                      ·{' '}
                      {formatSurgutTime(
                        completedCheckout?.lessonStartTime ??
                          pendingCheckout?.lessonStartTime ??
                          bookingModalLesson?.start_time ??
                          new Date().toISOString()
                      )}{' '}
                      (
                      {completedCheckout?.lessonDurationMinutes ??
                        pendingCheckout?.lessonDurationMinutes ??
                        bookingModalLesson?.duration_minutes ??
                        120}{' '}
                      мин)
                    </div>
                  </div>
                  <button
                    type="button"
                    onClick={closeBookingWizard}
                    disabled={submittingCheckout || confirmingPayment}
                    aria-label="Закрыть окно записи"
                    className="inline-flex h-9 w-9 shrink-0 cursor-pointer items-center justify-center rounded-xl border border-[#E5E7EB] bg-white text-[#6B7280] hover:bg-[#F3F4F6] disabled:opacity-50"
                  >
                    <X className="h-4 w-4" strokeWidth={1.75} />
                  </button>
                </div>

                {/* Crisp 3-step progress bar */}
                {!(bookingModalLesson && bookingModalLesson.free_spots === 0 && !pendingCheckout && !completedCheckout) && (
                  <div className="mt-3 grid grid-cols-3 gap-1.5 text-[11px] font-semibold">
                    {[
                      { step: 1, label: '1. Данные' },
                      { step: 2, label: '2. Оплата' },
                      { step: 3, label: '3. Ссылка ЛК' },
                    ].map((item) => {
                      const currentStep = completedCheckout ? 3 : pendingCheckout ? 2 : 1;
                      const isDone = currentStep > item.step;
                      const isActive = currentStep === item.step;
                      return (
                        <div
                          key={item.step}
                          className={`rounded-lg px-2 py-1.5 text-center transition-colors ${
                            isActive
                              ? 'bg-[#C86D2D] text-white'
                              : isDone
                                ? 'bg-[#ECFDF5] text-[#065F46]'
                                : 'bg-[#E5E7EB]/70 text-[#6B7280]'
                          }`}
                        >
                          {item.label}
                        </div>
                      );
                    })}
                  </div>
                )}
              </div>

              {/* Modal Body */}
              <div className="flex-1 overflow-y-auto p-4 sm:p-6">
                {completedCheckout ? (
                  /* STEP 3 (AFTER PAYMENT): Confirmation + Personal LK Link + Copy + "Далее" */
                  <div className="space-y-4">
                    <div className="flex items-start gap-3 rounded-2xl border border-[#A7F3D0] bg-[#ECFDF5] p-4">
                      <CheckCircle2 className="mt-0.5 h-5 w-5 shrink-0 text-[#065F46]" strokeWidth={2} />
                      <div className="min-w-0 text-xs leading-relaxed text-[#065F46] sm:text-sm">
                        <div className="font-bold">
                          Оплата подтверждена · Вы записаны на{' '}
                          {formatWeekdayDateRu(completedCheckout.lessonStartTime)},{' '}
                          {formatSurgutTime(completedCheckout.lessonStartTime)}!
                        </div>
                        <div className="mt-1">
                          Оплачен тариф:{' '}
                          <strong>
                            {completedCheckout.tariffTitle}
                            {completedCheckout.childrenCount > 1
                              ? ` × ${completedCheckout.childrenCount}`
                              : ''}
                          </strong>{' '}
                          ({formatMoney(completedCheckout.tariffPrice)}
                          {completedCheckout.childrenCount > 1
                            ? `, ${pluralizeChildren(completedCheckout.childrenCount)}`
                            : ''}
                          ). Личный кабинет создан автоматически.
                        </div>
                      </div>
                    </div>

                    {/* Personal Link Box */}
                    <div className="rounded-2xl border border-[#F3E2D3] bg-[#FDF4ED] p-4">
                      <div className="text-sm font-bold text-[#111827]">
                        Ваша персональная ссылка на личный кабинет
                      </div>
                      <p className="mt-1 text-xs leading-relaxed text-[#374151]">
                        <strong>Скопируйте и сохраните эту ссылку</strong> для входа в свой личный
                        кабинет. В нём отображается дата записи, приходят уведомления, чеки и можно
                        докупить абонемент.
                      </p>

                      <div className="mt-3 break-all rounded-xl border border-[#F3E2D3] bg-white px-3.5 py-2.5 font-mono text-xs text-[#111827] select-all">
                        {`${window.location.origin}/lk/${completedCheckout.token}`}
                      </div>

                      <div className="mt-3 flex flex-wrap gap-2">
                        <button
                          type="button"
                          onClick={() => void handleCopyLkLink(completedCheckout.token)}
                          className="inline-flex min-h-[42px] flex-1 cursor-pointer items-center justify-center gap-2 rounded-xl border border-[#C86D2D] bg-white px-4 text-xs font-semibold text-[#C86D2D] hover:bg-[#FFF9F4] sm:text-sm"
                        >
                          {copiedLkLink ? (
                            <>
                              <Check className="h-4 w-4 text-[#065F46]" strokeWidth={2} />
                              <span className="text-[#065F46]">Ссылка скопирована!</span>
                            </>
                          ) : (
                            <>
                              <Copy className="h-4 w-4" strokeWidth={1.75} />
                              <span>Скопировать ссылку</span>
                            </>
                          )}
                        </button>
                      </div>

                      <p className="mt-2.5 text-[11px] text-[#6B7280]">
                        Если потеряете ссылку — руководитель мастерской Денис Авимский (
                        <a href="tel:+79124120005" className="font-semibold text-[#C86D2D] underline">
                          +7 (912) 412-00-05
                        </a>
                        ) всегда сможет отправить её вам повторно.
                      </p>
                    </div>

                    <button
                      type="button"
                      onClick={() => {
                        const targetToken = completedCheckout.token;
                        closeBookingWizard();
                        onNavigate(`/lk/${targetToken}`);
                      }}
                      className="inline-flex min-h-[48px] w-full cursor-pointer items-center justify-center gap-2 rounded-xl bg-[#C86D2D] px-5 text-sm font-semibold text-white shadow-sm hover:bg-[#B05B20]"
                    >
                      <span>Далее — перейти в личный кабинет</span>
                      <ArrowRight className="h-4 w-4" strokeWidth={2} />
                    </button>
                  </div>
                ) : pendingCheckout ? (
                  /* STEP 2: PAYMENT FIRST (NO personal LK link exists or is shown yet!) */
                  <div className="space-y-4">
                    {/* Order Summary */}
                    <div className="rounded-2xl border border-[#E5E7EB] bg-[#F9FAFB] p-4">
                      <div className="text-xs font-bold uppercase tracking-wider text-[#6B7280]">
                        К оплате
                      </div>
                      <div className="mt-2 space-y-1.5 text-sm text-[#111827]">
                        <div className="flex items-start justify-between gap-3">
                          <span className="text-xs text-[#6B7280]">Занятие</span>
                          <span className="text-right text-xs font-semibold text-[#111827]">
                            {pendingCheckout.lessonTitle}
                          </span>
                        </div>
                        <div className="flex items-start justify-between gap-3">
                          <span className="text-xs text-[#6B7280]">Дата и время</span>
                          <span className="text-right text-xs font-semibold text-[#111827] tabular-nums">
                            {formatWeekdayDateRu(pendingCheckout.lessonStartTime)},{' '}
                            {formatSurgutTime(pendingCheckout.lessonStartTime)}
                          </span>
                        </div>
                        <div className="flex items-start justify-between gap-3">
                          <span className="text-xs text-[#6B7280]">Количество детей</span>
                          <span className="text-right text-xs font-semibold text-[#111827] tabular-nums">
                            {pluralizeChildren(pendingCheckout.childrenCount)}
                          </span>
                        </div>
                        <div className="flex items-start justify-between gap-3">
                          <span className="text-xs text-[#6B7280]">Тариф</span>
                          <span className="text-right text-xs font-semibold text-[#111827]">
                            {pendingCheckout.tariffTitle}
                            {pendingCheckout.childrenCount > 1
                              ? ` × ${pendingCheckout.childrenCount}`
                              : ''}{' '}
                            ({pluralizeLessons(pendingCheckout.lessonsCount)})
                          </span>
                        </div>
                        {pendingCheckout.discountAmount > 0 && (
                          <div className="flex items-start justify-between gap-3">
                            <span className="text-xs font-medium text-[#065F46]">
                              Скидка (2+ детей, −
                              {formatMoney(
                                Math.round(
                                  pendingCheckout.discountAmount /
                                    Math.max(1, pendingCheckout.childrenCount)
                                )
                              )}
                              /реб.)
                            </span>
                            <span className="text-right text-xs font-bold text-[#065F46] tabular-nums">
                              −{formatMoney(pendingCheckout.discountAmount)}
                            </span>
                          </div>
                        )}
                        <div className="mt-2 flex items-center justify-between border-t border-[#E5E7EB] pt-2.5">
                          <span className="text-sm font-bold text-[#111827]">Итого к оплате</span>
                          <div className="flex items-baseline gap-2">
                            {pendingCheckout.discountAmount > 0 && (
                              <span className="text-xs text-[#9CA3AF] line-through tabular-nums">
                                {formatMoney(pendingCheckout.baseAmount)}
                              </span>
                            )}
                            <span className="font-display text-xl font-bold text-[#C86D2D] tabular-nums">
                              {formatMoney(pendingCheckout.amount)}
                            </span>
                          </div>
                        </div>
                      </div>
                    </div>

                    <div className="rounded-xl border border-[#F3E2D3] bg-[#FDF4ED] px-3.5 py-2.5 text-xs leading-relaxed text-[#7C3F13]">
                      Сначала завершите оплату — сразу после этого создастся ваш личный кабинет и
                      откроется персональная ссылка для входа.
                    </div>

                    {pendingCheckout.paymentMode === 'yookassa' && pendingCheckout.confirmationUrl ? (
                      <div className="space-y-2.5">
                        <a
                          href={pendingCheckout.confirmationUrl}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="inline-flex min-h-[48px] w-full items-center justify-center gap-2 rounded-xl bg-[#C86D2D] px-5 text-sm font-semibold text-white shadow-sm hover:bg-[#B05B20]"
                        >
                          <CreditCard className="h-4 w-4" strokeWidth={1.75} />
                          <span>Оплатить {formatMoney(pendingCheckout.amount)} через ЮKassa</span>
                          <ExternalLink className="h-4 w-4" strokeWidth={1.75} />
                        </a>

                        <button
                          type="button"
                          disabled={confirmingPayment}
                          onClick={() => void handleConfirmCheckoutPayment()}
                          className="inline-flex min-h-[44px] w-full cursor-pointer items-center justify-center gap-2 rounded-xl border border-[#C86D2D] bg-white px-4 text-sm font-semibold text-[#C86D2D] hover:bg-[#FFF9F4] disabled:cursor-not-allowed disabled:opacity-60"
                        >
                          <CheckCircle2 className="h-4 w-4" strokeWidth={1.75} />
                          <span>
                            {confirmingPayment
                              ? 'Проверяем оплату...'
                              : 'Я оплатил — проверить и получить ссылку в ЛК'}
                          </span>
                        </button>
                      </div>
                    ) : (
                      <div className="space-y-3">
                        <div className="rounded-2xl border border-[#E5E7EB] bg-white p-4">
                          <div className="text-xs font-bold uppercase tracking-wider text-[#6B7280]">
                            Оплата по СБП / переводом
                          </div>
                          <div className="mt-2 flex flex-wrap items-center justify-between gap-2 rounded-xl border border-[#E5E7EB] bg-[#F9FAFB] px-3.5 py-2.5">
                            <div>
                              <div className="text-[11px] text-[#6B7280]">Номер для перевода (СБП)</div>
                              <div className="font-mono text-sm font-bold text-[#111827] tabular-nums">
                                +7 (912) 412-00-05
                              </div>
                            </div>
                            <button
                              type="button"
                              onClick={() => void handleCopyPaymentPhone()}
                              className="inline-flex min-h-[34px] cursor-pointer items-center gap-1.5 rounded-lg border border-[#C86D2D] bg-white px-3 text-xs font-semibold text-[#C86D2D] hover:bg-[#FDF4ED]"
                            >
                              {copiedPaymentPhone ? (
                                <>
                                  <Check className="h-3.5 w-3.5 text-[#065F46]" strokeWidth={2} />
                                  <span className="text-[#065F46]">Скопировано</span>
                                </>
                              ) : (
                                <>
                                  <Copy className="h-3.5 w-3.5" strokeWidth={1.75} />
                                  <span>Скопировать</span>
                                </>
                              )}
                            </button>
                          </div>
                          <div className="mt-2 text-xs text-[#6B7280]">
                            Получатель: <strong className="text-[#111827]">ИП Авимский Денис Вадимович</strong> · Сумма:{' '}
                            <strong className="text-[#111827] tabular-nums">
                              {formatMoney(pendingCheckout.amount)}
                            </strong>
                          </div>
                        </div>

                        <button
                          type="button"
                          disabled={confirmingPayment}
                          onClick={() => void handleConfirmCheckoutPayment()}
                          className="inline-flex min-h-[48px] w-full cursor-pointer items-center justify-center gap-2 rounded-xl bg-[#C86D2D] px-5 text-sm font-semibold text-white shadow-sm transition-all hover:bg-[#B05B20] active:scale-[0.99] disabled:cursor-not-allowed disabled:opacity-60"
                        >
                          <CreditCard className="h-4 w-4" strokeWidth={1.75} />
                          <span>
                            {confirmingPayment
                              ? 'Подтверждаем оплату и создаём ЛК...'
                              : `Оплатить ${formatMoney(pendingCheckout.amount)} и получить ссылку в ЛК`}
                          </span>
                        </button>
                      </div>
                    )}

                    {checkoutError && (
                      <div
                        role="alert"
                        className="rounded-xl border border-[#FECACA] bg-[#FEF2F2] px-3.5 py-2.5 text-xs font-medium text-[#991B1B]"
                      >
                        {checkoutError}
                      </div>
                    )}

                    <button
                      type="button"
                      disabled={confirmingPayment}
                      onClick={() => {
                        setPendingCheckout(null);
                        setCheckoutError(null);
                      }}
                      className="inline-flex min-h-[40px] w-full cursor-pointer items-center justify-center rounded-xl border border-[#E5E7EB] bg-white px-4 text-xs font-semibold text-[#6B7280] hover:bg-[#F9FAFB] hover:text-[#111827] disabled:opacity-50"
                    >
                      ← Вернуться и изменить данные или тариф
                    </button>
                  </div>
                ) : bookingModalLesson && bookingModalLesson.free_spots === 0 ? (
                  /* Lesson is full for a guest */
                  <div className="space-y-4">
                    <div className="rounded-xl border border-[#FECACA] bg-[#FEF2F2] p-4 text-sm text-[#991B1B]">
                      К сожалению, на выбранную дату (
                      <strong>{formatWeekdayDateRu(bookingModalLesson.start_time)}</strong>) все
                      места уже заняты. Выберите другую свободную дату в расписании или свяжитесь с
                      мастером.
                    </div>
                    <div className="flex flex-wrap items-center gap-2">
                      <a
                        href="tel:+79124120005"
                        className="inline-flex min-h-[42px] items-center gap-1.5 rounded-xl bg-[#C86D2D] px-4 text-xs font-semibold text-white hover:bg-[#B05B20]"
                      >
                        <Phone className="h-4 w-4" strokeWidth={1.75} />
                        +7 (912) 412-00-05
                      </a>
                      <button
                        type="button"
                        onClick={closeBookingWizard}
                        className="min-h-[42px] cursor-pointer rounded-xl border border-[#E5E7EB] bg-white px-4 text-xs font-semibold text-[#111827] hover:bg-[#F9FAFB]"
                      >
                        Выбрать другую дату
                      </button>
                    </div>
                  </div>
                ) : (
                  /* STEP 1: Registration + Tariff Selection + Consent -> Proceed to Payment */
                  <form onSubmit={handleSubmitBookingAndPayment} className="space-y-4">
                    {/* 1. Parent Info */}
                    <div className="space-y-2.5">
                      <div className="text-xs font-bold uppercase tracking-wider text-[#6B7280]">
                        1. Контакты родителя
                      </div>
                      <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
                        <div>
                          <label className="block text-xs font-medium text-[#374151]">
                            ФИО родителя *
                          </label>
                          <input
                            type="text"
                            required
                            value={regParentName}
                            onChange={(e) => setRegParentName(e.target.value)}
                            placeholder="Иванова Мария Сергеевна"
                            className="mt-1 min-h-[42px] w-full rounded-xl border border-[#E5E7EB] bg-[#F9FAFB] px-3 text-sm text-[#111827] placeholder-[#9CA3AF] focus:border-[#C86D2D] focus:bg-white focus:outline-none"
                          />
                        </div>
                        <div>
                          <label className="block text-xs font-medium text-[#374151]">
                            Номер телефона *
                          </label>
                          <input
                            type="tel"
                            inputMode="tel"
                            autoComplete="tel"
                            maxLength={18}
                            required
                            value={regPhone}
                            onFocus={() => setRegPhone((prev) => ensureRuPhonePrefix(prev))}
                            onChange={(e) =>
                              setRegPhone((prev) => formatRuPhoneInput(e.target.value, prev))
                            }
                            placeholder="+7 (922) 000-00-00"
                            className="mt-1 min-h-[42px] w-full rounded-xl border border-[#E5E7EB] bg-[#F9FAFB] px-3 text-sm text-[#111827] placeholder-[#9CA3AF] focus:border-[#C86D2D] focus:bg-white focus:outline-none"
                          />
                        </div>
                      </div>
                      <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
                        <input
                          type="email"
                          value={regEmail}
                          onChange={(e) => setRegEmail(e.target.value)}
                          placeholder="Почта Email (необязательно)"
                          className="min-h-[40px] w-full rounded-xl border border-[#E5E7EB] bg-[#F9FAFB] px-3 text-xs text-[#111827] placeholder-[#9CA3AF] focus:border-[#C86D2D] focus:bg-white focus:outline-none"
                        />
                        <input
                          type="text"
                          value={regMax}
                          onChange={(e) => setRegMax(e.target.value)}
                          placeholder="Мессенджер MAX (необязательно)"
                          className="min-h-[40px] w-full rounded-xl border border-[#E5E7EB] bg-[#F9FAFB] px-3 text-xs text-[#111827] placeholder-[#9CA3AF] focus:border-[#C86D2D] focus:bg-white focus:outline-none"
                        />
                      </div>
                    </div>

                    {/* 2. Child(ren) Info */}
                    <div className="space-y-2 rounded-xl border border-[#E5E7EB] bg-[#F9FAFB] p-3">
                      <div className="flex items-center justify-between gap-2">
                        <span className="text-xs font-bold uppercase tracking-wider text-[#6B7280]">
                          2. Данные ребёнка
                        </span>
                        {regChildren.length < 10 && (
                          <button
                            type="button"
                            onClick={handleAddRegChild}
                            className="inline-flex cursor-pointer items-center gap-1 text-xs font-semibold text-[#C86D2D] hover:text-[#B05B20]"
                          >
                            <Plus className="h-3.5 w-3.5" strokeWidth={2} />
                            Добавить ребёнка
                          </button>
                        )}
                      </div>

                      {regChildren.map((child, idx) => (
                        <div key={idx} className="flex flex-col gap-2 sm:flex-row sm:items-center">
                          <input
                            type="text"
                            required
                            value={child.name}
                            onChange={(e) => handleUpdateRegChild(idx, { name: e.target.value })}
                            placeholder={
                              regChildren.length > 1
                                ? `Имя и фамилия ребёнка ${idx + 1} *`
                                : 'Имя и фамилия ребёнка *'
                            }
                            className="min-h-[42px] flex-1 rounded-xl border border-[#E5E7EB] bg-white px-3 text-sm text-[#111827] placeholder-[#9CA3AF] focus:border-[#C86D2D] focus:outline-none"
                          />
                          <div className="flex items-center gap-2">
                            <input
                              type="number"
                              required
                              min={3}
                              max={99}
                              value={child.age}
                              onChange={(e) => handleUpdateRegChild(idx, { age: e.target.value })}
                              placeholder="Возраст"
                              title="Возраст ребёнка"
                              className="min-h-[42px] w-24 rounded-xl border border-[#E5E7EB] bg-white px-3 text-sm text-[#111827] tabular-nums focus:border-[#C86D2D] focus:outline-none"
                            />
                            <span className="text-xs text-[#6B7280]">лет</span>
                            {regChildren.length > 1 && (
                              <button
                                type="button"
                                onClick={() => handleRemoveRegChild(idx)}
                                aria-label="Удалить ребёнка"
                                className="inline-flex min-h-[38px] min-w-[38px] cursor-pointer items-center justify-center rounded-lg border border-[#FECACA] bg-white text-[#991B1B] hover:bg-[#FEF2F2]"
                              >
                                <Trash2 className="h-4 w-4" strokeWidth={1.5} />
                              </button>
                            )}
                          </div>
                        </div>
                      ))}
                    </div>

                    {/* 3. Tariff / Subscription selection */}
                    <div className="space-y-2">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <div className="text-xs font-bold uppercase tracking-wider text-[#6B7280]">
                          3. Выберите тариф или абонемент к оплате
                        </div>
                        {regChildren.length > 1 && (
                          <span className="rounded-lg bg-[#ECFDF5] px-2.5 py-0.5 text-[11px] font-semibold text-[#065F46] tabular-nums">
                            {pluralizeChildren(regChildren.length)} · скидка −200 ₽ (пробное/разовое) · −1 000 ₽ (абонемент)
                          </span>
                        )}
                      </div>
                      <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                        {(data?.tariffs ?? []).map((tariff) => {
                          const isSelected = selectedTariff?.id === tariff.id;
                          const pricing = calculateCheckoutPricing(tariff, regChildren.length);
                          return (
                            <button
                              key={tariff.id}
                              type="button"
                              onClick={() => setSelectedTariffId(tariff.id)}
                              className={`flex cursor-pointer items-center justify-between gap-2 rounded-xl border px-3.5 py-3 text-left transition-all ${
                                isSelected
                                  ? 'border-[#C86D2D] bg-[#FDF4ED] ring-1 ring-[#C86D2D]'
                                  : 'border-[#E5E7EB] bg-white hover:border-[#C86D2D]/50'
                              }`}
                            >
                              <div className="min-w-0">
                                <div className="text-sm font-semibold text-[#111827]">
                                  {tariff.title}
                                </div>
                                <div className="text-xs text-[#6B7280] tabular-nums">
                                  {pluralizeLessons(pricing.totalLessons)}
                                  {pricing.childrenCount > 1 && (
                                    <span className="ml-1 text-[#C86D2D]">
                                      ({formatMoney(pricing.discountedUnitPrice)} × {pricing.childrenCount})
                                    </span>
                                  )}
                                </div>
                                {pricing.hasMultiChildDiscount && (
                                  <div className="mt-0.5 text-[11px] font-semibold text-[#065F46] tabular-nums">
                                    Скидка −{formatMoney(pricing.totalDiscount)} (−
                                    {formatMoney(pricing.discountPerChild)}/реб.)
                                  </div>
                                )}
                              </div>
                              <div className="shrink-0 text-right tabular-nums">
                                {pricing.hasMultiChildDiscount && (
                                  <div className="text-[11px] font-medium text-[#9CA3AF] line-through">
                                    {formatMoney(pricing.baseTotalPrice)}
                                  </div>
                                )}
                                <div className="font-display text-sm font-bold text-[#111827]">
                                  {formatMoney(pricing.finalTotalPrice)}
                                </div>
                              </div>
                            </button>
                          );
                        })}
                      </div>
                    </div>

                    {/* 4. Single Compact Consent Checkbox */}
                    <div className="rounded-xl border border-[#E5E7EB] bg-[#F9FAFB] px-3.5 py-3 text-xs text-[#374151] transition-colors hover:border-[#C86D2D]/50">
                      <label className="flex cursor-pointer items-start gap-2.5">
                        <input
                          type="checkbox"
                          required
                          checked={regConsent}
                          onChange={(e) => {
                            setRegConsent(e.target.checked);
                            if (e.target.checked) setCheckoutError(null);
                          }}
                          className="mt-0.5 h-4 w-4 shrink-0 cursor-pointer rounded border-[#D1D5DB] text-[#C86D2D] focus:ring-[#C86D2D]"
                        />
                        <span className="leading-relaxed">
                          Я даю{' '}
                          <button
                            type="button"
                            onClick={(e) => {
                              e.preventDefault();
                              openLegalDocByKey('personal_data');
                            }}
                            className="cursor-pointer font-semibold text-[#C86D2D] underline underline-offset-2 hover:text-[#B05B20]"
                          >
                            согласие на обработку персональных данных
                          </button>{' '}
                          и ознакомлен(а) с{' '}
                          <button
                            type="button"
                            onClick={(e) => {
                              e.preventDefault();
                              openLegalDocByKey('privacy');
                            }}
                            className="cursor-pointer font-semibold text-[#C86D2D] underline underline-offset-2 hover:text-[#B05B20]"
                          >
                            Политикой конфиденциальности
                          </button>{' '}
                          и{' '}
                          <button
                            type="button"
                            onClick={(e) => {
                              e.preventDefault();
                              openLegalDocByKey('offer');
                            }}
                            className="cursor-pointer font-semibold text-[#C86D2D] underline underline-offset-2 hover:text-[#B05B20]"
                          >
                            Публичной офертой
                          </button>
                          .
                        </span>
                      </label>
                    </div>

                    {checkoutError && (
                      <div
                        role="alert"
                        className="rounded-xl border border-[#FECACA] bg-[#FEF2F2] px-3.5 py-2.5 text-xs font-medium text-[#991B1B]"
                      >
                        {checkoutError}
                      </div>
                    )}

                    {/* 5. Proceed to Payment Button */}
                    {(() => {
                      const selectedPricing = selectedTariff
                        ? calculateCheckoutPricing(selectedTariff, regChildren.length)
                        : null;
                      return (
                        <button
                          type="submit"
                          disabled={submittingCheckout || !regConsent}
                          className="inline-flex min-h-[48px] w-full cursor-pointer items-center justify-center gap-2 rounded-xl bg-[#C86D2D] px-5 text-sm font-semibold text-white shadow-sm transition-all hover:bg-[#B05B20] active:scale-[0.99] disabled:cursor-not-allowed disabled:opacity-60"
                        >
                          <CreditCard className="h-4 w-4" strokeWidth={1.75} />
                          <span>
                            {submittingCheckout
                              ? 'Переходим к оплате...'
                              : selectedPricing
                                ? `Перейти к оплате ${formatMoney(selectedPricing.finalTotalPrice)}${
                                    selectedPricing.hasMultiChildDiscount
                                      ? ` (скидка −${formatMoney(selectedPricing.totalDiscount)})`
                                      : selectedPricing.childrenCount > 1
                                        ? ` (${pluralizeChildren(selectedPricing.childrenCount)})`
                                        : ''
                                  }`
                                : 'Перейти к оплате'}
                          </span>
                        </button>
                      );
                    })()}
                  </form>
                )}
              </div>
            </motion.div>
          </motion.div>
        )}
      </AnimatePresence>

      {/* Legal Document Viewer Modal */}
      <LegalDocumentModal doc={previewLegalDoc} onClose={() => setPreviewLegalDoc(null)} />
    </div>
  );
};
