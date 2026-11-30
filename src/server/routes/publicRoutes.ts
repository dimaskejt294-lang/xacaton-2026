import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { Router } from 'express';
import { config } from '../config.ts';
import { getDb, HttpError, runInTransaction } from '../db.ts';
import {
  createRateLimiter,
  generateAccessToken,
  getSafeRequestOrigin,
  parsePositiveIntId,
  resolveFamilyByToken,
  sanitizePlainText,
} from '../security.ts';
import { createBooking } from '../services/bookingService.ts';
import {
  getLegalDocumentRow,
  getLegalUploadsDir,
  listLegalDocuments,
  parseLegalDocKey,
} from '../services/legalService.ts';
import { createMasterNotification, createNotification } from '../services/notificationService.ts';
import { createOnlinePaymentForTariff } from '../services/paymentService.ts';
import { createYooKassaPayment, fetchYooKassaPayment } from '../services/yookassaService.ts';
import { calculateCheckoutPricing } from '../../utils/pricing.ts';

export const publicRouter = Router();

const resolveLinkLimiter = createRateLimiter({
  windowMs: 60 * 1000,
  maxRequests: 30,
  message: 'Слишком много попыток входа. Пожалуйста, подождите минуту.',
});

const registerLimiter = createRateLimiter({
  windowMs: 10 * 60 * 1000,
  maxRequests: 15,
  message: 'Слишком много регистраций с одного устройства. Пожалуйста, подождите немного.',
});

publicRouter.get('/schedule', (_req, res, next) => {
  try {
    const db = getDb();
    const nowIso = new Date().toISOString();
    const lessons = db
      .prepare(
        `SELECT l.id, l.title, l.lesson_type, l.start_time, l.duration_minutes,
                l.capacity, l.single_price, l.description, l.is_canceled,
                (SELECT COUNT(*) FROM bookings b WHERE b.lesson_id = l.id AND b.status IN ('booked', 'attended')) AS booked_count,
                (SELECT COUNT(*) FROM waitlist w WHERE w.lesson_id = l.id AND w.status IN ('waiting', 'notified')) AS waitlist_count
         FROM lessons l
         WHERE l.is_canceled = 0 AND l.start_time > ?
         ORDER BY l.start_time ASC`
      )
      .all(nowIso) as Array<{
      id: number;
      title: string;
      lesson_type: 'group' | 'masterclass' | 'individual' | 'birthday';
      start_time: string;
      duration_minutes: number;
      capacity: number;
      single_price: number;
      description: string | null;
      is_canceled: number;
      booked_count: number;
      waitlist_count: number;
    }>;

    const tariffs = db
      .prepare(
        'SELECT id, title, lessons_count, price, validity_days FROM tariffs WHERE is_active = 1 ORDER BY lessons_count ASC, price ASC'
      )
      .all();

    const settings = db
      .prepare(
        `SELECT free_cancel_hours, charge_on_miss, charge_on_late_cancel,
                show_hero_age, hero_age_text, show_hero_duration, hero_duration_text,
                show_hero_groups, hero_groups_text, show_hero_free_cancel, default_group_capacity
         FROM workshop_settings WHERE id = 1`
      )
      .get();

    const reviews = db
      .prepare(
        `SELECT id, family_id, author_name, child_info, rating, text, is_published, created_at
         FROM reviews
         WHERE is_published = 1
         ORDER BY created_at DESC, id DESC`
      )
      .all();

    res.json({
      lessons: lessons.map((l) => ({
        ...l,
        free_spots: Math.max(0, l.capacity - l.booked_count),
      })),
      tariffs,
      settings,
      reviews,
      legal_documents: listLegalDocuments(),
    });
  } catch (err) {
    next(err);
  }
});

publicRouter.get('/resolve-link', resolveLinkLimiter, (req, res, next) => {
  try {
    const raw = String(req.query.input ?? '').trim();
    if (!raw) {
      throw new HttpError(400, 'Вставьте персональную ссылку или код доступа');
    }

    let token = raw;
    const match = raw.match(/\/lk\/([A-Za-z0-9_-]+)/);
    if (match?.[1]) {
      token = match[1];
    }

    const family = resolveFamilyByToken(token);
    res.json({ valid: true, token: family.access_token });
  } catch (err) {
    next(err);
  }
});

publicRouter.post('/register', registerLimiter, (req, res, next) => {
  try {
    if (req.body?.personal_data_consent !== true) {
      throw new HttpError(400, 'Необходимо дать согласие на обработку персональных данных');
    }

    const rawChildren = Array.isArray(req.body?.children) ? req.body.children : [];
    const normalizedChildren: Array<{ name: string; age: number }> = [];

    for (const item of rawChildren.slice(0, 10)) {
      if (!item || typeof item !== 'object') continue;
      const name = sanitizePlainText((item as { name?: unknown }).name, 80);
      const rawChildAge = Number((item as { age?: unknown }).age ?? 10);
      const age = Number.isInteger(rawChildAge) && rawChildAge >= 3 && rawChildAge <= 99 ? rawChildAge : 10;
      if (name) {
        normalizedChildren.push({ name, age });
      }
    }

    const parentNameInput = sanitizePlainText(
      req.body?.parent_name ?? req.body?.full_name,
      120
    );
    const singleChildName = sanitizePlainText(req.body?.child_name, 80);
    const rawAge = req.body?.age !== undefined && req.body?.age !== '' ? Number(req.body.age) : 10;
    const singleAge = Number.isInteger(rawAge) && rawAge >= 3 && rawAge <= 99 ? rawAge : 10;

    if (normalizedChildren.length === 0) {
      const fallbackChildName = singleChildName || parentNameInput || 'Новый ученик';
      normalizedChildren.push({ name: fallbackChildName, age: singleAge });
    }

    const parentName =
      parentNameInput ||
      normalizedChildren[0]?.name ||
      'Новый ученик';

    const phone = sanitizePlainText(req.body?.phone, 30) || 'Не указан';
    const email = sanitizePlainText(req.body?.email, 120);
    const maxContact = sanitizePlainText(req.body?.max_contact, 120);

    const created = runInTransaction((db) => {
      const token = generateAccessToken();
      const nowIso = new Date().toISOString();
      const famRes = db
        .prepare(
          `INSERT INTO families (parent_name, phone, email, max_contact, access_token, money_balance, consented_at, created_at)
           VALUES (?, ?, ?, ?, ?, 0, ?, ?)`
        )
        .run(parentName, phone, email, maxContact, token, nowIso, nowIso);
      const familyId = Number(famRes.lastInsertRowid);

      const insertChildStmt = db.prepare(
        'INSERT INTO children (family_id, name, age, notes) VALUES (?, ?, ?, ?)'
      );
      for (const child of normalizedChildren) {
        insertChildStmt.run(familyId, child.name, child.age, null);
      }

      createNotification(
        familyId,
        'Личный кабинет ученика создан',
        'Добро пожаловать в мастерскую «Ясна»! Сохраните вашу персональную ссылку для входа — по ней вы всегда сможете записаться на занятия и управлять анкетой.',
        db
      );

      return { familyId, token };
    });

    res.status(201).json({
      ok: true,
      family_id: created.familyId,
      token: created.token,
    });
  } catch (err) {
    next(err);
  }
});

publicRouter.post('/book-and-register', registerLimiter, async (req, res, next) => {
  try {
    if (req.body?.personal_data_consent !== true) {
      throw new HttpError(
        400,
        'Для записи необходимо дать согласие на обработку персональных данных и ознакомиться с документами'
      );
    }

    const lessonId = parsePositiveIntId(req.body?.lesson_id, 'Выберите занятие для записи');
    const tariffId = parsePositiveIntId(req.body?.tariff_id, 'Выберите тариф к оплате');

    const rawChildren = Array.isArray(req.body?.children) ? req.body.children : [];
    const normalizedChildren: Array<{ name: string; age: number }> = [];

    for (const item of rawChildren.slice(0, 10)) {
      if (!item || typeof item !== 'object') continue;
      const name = sanitizePlainText((item as { name?: unknown }).name, 80);
      const rawChildAge = Number((item as { age?: unknown }).age ?? 10);
      const age =
        Number.isInteger(rawChildAge) && rawChildAge >= 3 && rawChildAge <= 99 ? rawChildAge : 10;
      if (name) {
        normalizedChildren.push({ name, age });
      }
    }

    if (normalizedChildren.length === 0) {
      throw new HttpError(400, 'Укажите имя и фамилию ребёнка');
    }

    const parentName = sanitizePlainText(req.body?.parent_name, 120);
    if (!parentName) {
      throw new HttpError(400, 'Укажите имя и фамилию родителя');
    }

    const phone = sanitizePlainText(req.body?.phone, 30);
    if (!phone || phone.replace(/\D/g, '').length < 6) {
      throw new HttpError(400, 'Укажите корректный номер телефона');
    }

    const email = sanitizePlainText(req.body?.email, 120);
    const maxContact = sanitizePlainText(req.body?.max_contact, 120);

    const created = runInTransaction((db) => {
      const lesson = db
        .prepare(
          `SELECT id, title, start_time, capacity, is_canceled
           FROM lessons WHERE id = ?`
        )
        .get(lessonId) as
        | { id: number; title: string; start_time: string; capacity: number; is_canceled: number }
        | undefined;

      if (!lesson) {
        throw new HttpError(404, 'Выбранное занятие не найдено');
      }
      if (lesson.is_canceled) {
        throw new HttpError(409, 'Это занятие было отменено мастером');
      }
      if (new Date(lesson.start_time).getTime() <= Date.now()) {
        throw new HttpError(400, 'Нельзя записаться на уже прошедшее занятие');
      }

      const bookedRow = db
        .prepare(
          "SELECT COUNT(*) AS cnt FROM bookings WHERE lesson_id = ? AND status IN ('booked', 'attended')"
        )
        .get(lesson.id) as { cnt: number };
      const freeSpots = Math.max(0, lesson.capacity - bookedRow.cnt);
      if (freeSpots < normalizedChildren.length) {
        throw new HttpError(
          409,
          freeSpots === 0
            ? 'К сожалению, в этой группе уже не осталось свободных мест'
            : `В группе осталось только ${freeSpots} мест(а)`
        );
      }

      const tariff = db
        .prepare('SELECT id, title, lessons_count, price FROM tariffs WHERE id = ? AND is_active = 1')
        .get(tariffId) as
        | { id: number; title: string; lessons_count: number; price: number }
        | undefined;
      if (!tariff) {
        throw new HttpError(404, 'Выбранный тариф не найден');
      }

      const token = generateAccessToken();
      const nowIso = new Date().toISOString();
      const famRes = db
        .prepare(
          `INSERT INTO families (parent_name, phone, email, max_contact, access_token, money_balance, consented_at, created_at)
           VALUES (?, ?, ?, ?, ?, 0, ?, ?)`
        )
        .run(parentName, phone, email, maxContact, token, nowIso, nowIso);
      const familyId = Number(famRes.lastInsertRowid);

      const childIds: number[] = [];
      const insertChildStmt = db.prepare(
        'INSERT INTO children (family_id, name, age, notes) VALUES (?, ?, ?, ?)'
      );
      for (const child of normalizedChildren) {
        const cRes = insertChildStmt.run(familyId, child.name, child.age, null);
        childIds.push(Number(cRes.lastInsertRowid));
      }

      createNotification(
        familyId,
        'Личный кабинет создан',
        'Сохраните вашу персональную ссылку для входа — по ней вы сможете видеть дату занятия, уведомления, чеки и докупать абонементы.',
        db
      );

      return { familyId, token, childIds, tariff, lessonTitle: lesson.title };
    });

    const bookingIds: number[] = [];
    for (const childId of created.childIds) {
      const b = createBooking({
        lessonId,
        childId,
        familyIdConstraint: created.familyId,
      });
      bookingIds.push(b.bookingId);
    }

    let paymentId: number | null = null;
    let confirmationUrl: string | null = null;
    const hasYooKassa = Boolean(config.yookassaShopId && config.yookassaSecretKey);

    if (hasYooKassa) {
      try {
        const payment = await createOnlinePaymentForTariff({
          familyId: created.familyId,
          familyToken: created.token,
          tariffId,
          baseUrl: getSafeRequestOrigin(req),
          consentedAt: new Date().toISOString(),
        });
        paymentId = payment.paymentId;
        confirmationUrl = payment.confirmationUrl;
      } catch (payErr) {
        console.warn('[PublicRoutes] Не удалось сразу создать платёж ЮKassa при регистрации:', payErr);
      }
    }

    if (paymentId === null) {
      const db = getDb();
      const nowIso = new Date().toISOString();
      const pRes = db
        .prepare(
          `INSERT INTO payments (family_id, tariff_id, external_payment_id, amount, lessons_count, payment_method, status, created_at, consented_at)
           VALUES (?, ?, NULL, ?, ?, 'transfer', 'pending', ?, ?)`
        )
        .run(
          created.familyId,
          created.tariff.id,
          created.tariff.price,
          created.tariff.lessons_count,
          nowIso,
          nowIso
        );
      paymentId = Number(pRes.lastInsertRowid);

      createNotification(
        created.familyId,
        'Выбран тариф к оплате',
        `Оформлена заявка на тариф «${created.tariff.title}» (${created.tariff.price.toFixed(0)} ₽). Оплата и чек появятся в разделе «Оплаты и чеки».`
      );
      createMasterNotification(
        'payment',
        `Новая заявка на оплату: ${created.tariff.price.toFixed(0)} ₽`,
        `${parentName} (${phone}) выбрал(а) тариф «${created.tariff.title}» (${created.tariff.price.toFixed(0)} ₽).`
      );
    }

    res.status(201).json({
      ok: true,
      family_id: created.familyId,
      token: created.token,
      booking_ids: bookingIds,
      payment_id: paymentId,
      confirmation_url: confirmationUrl,
      tariff_title: created.tariff.title,
      tariff_price: created.tariff.price,
    });
  } catch (err) {
    next(err);
  }
});

// Phase 1 of public booking funnel: validate data & create pending checkout (NO LK link yet!)
publicRouter.post('/checkout/init', registerLimiter, async (req, res, next) => {
  try {
    const consentRaw = req.body?.personal_data_consent;
    if (consentRaw !== true && consentRaw !== 'true' && consentRaw !== 1) {
      throw new HttpError(
        400,
        'Для записи необходимо дать согласие на обработку персональных данных и ознакомиться с документами'
      );
    }

    const lessonId = parsePositiveIntId(req.body?.lesson_id, 'lesson_id');
    const tariffId = parsePositiveIntId(req.body?.tariff_id, 'tariff_id');

    const rawChildren = Array.isArray(req.body?.children) ? req.body.children : [];
    const normalizedChildren: Array<{ name: string; age: number }> = [];
    for (const item of rawChildren.slice(0, 10)) {
      if (!item || typeof item !== 'object') continue;
      const obj = item as { name?: unknown; age?: unknown };
      const cName = sanitizePlainText(obj.name, 120);
      if (!cName) continue;
      const parsedAge = Number(obj.age);
      const cAge = Number.isInteger(parsedAge) && parsedAge >= 3 && parsedAge <= 99 ? parsedAge : 10;
      normalizedChildren.push({ name: cName, age: cAge });
    }
    if (normalizedChildren.length === 0) {
      throw new HttpError(400, 'Укажите имя и возраст ребёнка');
    }

    const parentName = sanitizePlainText(req.body?.parent_name, 120);
    if (!parentName) {
      throw new HttpError(400, 'Укажите ФИО родителя');
    }

    const phone = sanitizePlainText(req.body?.phone, 30);
    if (!phone || phone.replace(/\D/g, '').length < 6) {
      throw new HttpError(400, 'Укажите корректный номер телефона');
    }

    const email = sanitizePlainText(req.body?.email, 120);
    const maxContact = sanitizePlainText(req.body?.max_contact, 120);

    const db = getDb();
    const lesson = db
      .prepare(
        `SELECT id, title, start_time, duration_minutes, capacity, is_canceled
         FROM lessons WHERE id = ?`
      )
      .get(lessonId) as
      | {
          id: number;
          title: string;
          start_time: string;
          duration_minutes: number;
          capacity: number;
          is_canceled: number;
        }
      | undefined;

    if (!lesson) {
      throw new HttpError(404, 'Выбранное занятие не найдено');
    }
    if (lesson.is_canceled) {
      throw new HttpError(409, 'Это занятие было отменено мастером');
    }
    if (new Date(lesson.start_time).getTime() <= Date.now()) {
      throw new HttpError(400, 'Нельзя записаться на уже прошедшее занятие');
    }

    const bookedRow = db
      .prepare(
        "SELECT COUNT(*) AS cnt FROM bookings WHERE lesson_id = ? AND status IN ('booked', 'attended')"
      )
      .get(lesson.id) as { cnt: number };
    const freeSpots = Math.max(0, lesson.capacity - bookedRow.cnt);
    if (freeSpots < normalizedChildren.length) {
      throw new HttpError(
        409,
        freeSpots === 0
          ? 'К сожалению, в этой группе уже не осталось свободных мест'
          : `В группе осталось только ${freeSpots} мест(а)`
      );
    }

    const tariff = db
      .prepare(
        'SELECT id, title, lessons_count, price, validity_days FROM tariffs WHERE id = ? AND is_active = 1'
      )
      .get(tariffId) as
      | { id: number; title: string; lessons_count: number; price: number; validity_days: number }
      | undefined;
    if (!tariff) {
      throw new HttpError(404, 'Выбранный тариф не найден');
    }

    const pricing = calculateCheckoutPricing(tariff, normalizedChildren.length);
    const childrenCount = pricing.childrenCount;
    const totalAmount = pricing.finalTotalPrice;
    const totalLessonsCount = pricing.totalLessons;

    const checkoutId = crypto.randomBytes(18).toString('base64url');
    const nowIso = new Date().toISOString();
    const hasYooKassa = Boolean(config.yookassaShopId && config.yookassaSecretKey);

    let paymentMode: 'yookassa' | 'transfer' = 'transfer';
    let externalPaymentId: string | null = null;
    let confirmationUrl: string | null = null;

    if (hasYooKassa) {
      try {
        const origin = getSafeRequestOrigin(req);
        const returnUrl = `${origin}/schedule?checkout_id=${encodeURIComponent(checkoutId)}`;
        const remote = await createYooKassaPayment({
          amountRub: totalAmount,
          description: `${tariff.title}${childrenCount > 1 ? ` × ${childrenCount}` : ''} — Школа труда «Ясна» (Сургут)`,
          returnUrl,
          metadata: {
            checkout_id: checkoutId,
            lesson_id: String(lesson.id),
            tariff_id: String(tariff.id),
            children_count: String(childrenCount),
            discount_amount: String(pricing.totalDiscount),
          },
          idempotenceKey: `yasna-checkout-${checkoutId}`,
        });
        if (remote.confirmation?.confirmation_url?.startsWith('https://')) {
          paymentMode = 'yookassa';
          externalPaymentId = remote.id;
          confirmationUrl = remote.confirmation.confirmation_url;
        }
      } catch (payErr) {
        console.warn('[PublicRoutes] Не удалось создать платёж ЮKassa, переходим к оплате переводом:', payErr);
      }
    }

    db.prepare(
      `INSERT INTO pending_checkouts
         (id, lesson_id, tariff_id, parent_name, phone, email, max_contact, children_json, amount, payment_mode, external_payment_id, confirmation_url, status, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'pending', ?)`
    ).run(
      checkoutId,
      lesson.id,
      tariff.id,
      parentName,
      phone,
      email,
      maxContact,
      JSON.stringify(normalizedChildren),
      totalAmount,
      paymentMode,
      externalPaymentId,
      confirmationUrl,
      nowIso
    );

    res.status(201).json({
      ok: true,
      checkout_id: checkoutId,
      payment_mode: paymentMode,
      confirmation_url: confirmationUrl,
      amount: totalAmount,
      base_amount: pricing.baseTotalPrice,
      discount_amount: pricing.totalDiscount,
      unit_price: pricing.discountedUnitPrice,
      base_unit_price: pricing.baseUnitPrice,
      children_count: childrenCount,
      tariff_title: tariff.title,
      lessons_count: totalLessonsCount,
      lesson_title: lesson.title,
      lesson_start_time: lesson.start_time,
      lesson_duration_minutes: lesson.duration_minutes,
    });
  } catch (err) {
    next(err);
  }
});

// Phase 2 of public booking funnel: confirm payment -> ONLY THEN create LK, booking, subscription & return personal link
publicRouter.post('/checkout/:checkoutId/confirm', registerLimiter, async (req, res, next) => {
  try {
    const checkoutId = sanitizePlainText(req.params.checkoutId, 80);
    if (!checkoutId || checkoutId.length < 10) {
      throw new HttpError(400, 'Некорректный идентификатор оплаты');
    }

    const db = getDb();
    const checkout = db
      .prepare(
        `SELECT pc.*, l.title AS lesson_title, l.start_time AS lesson_start_time,
                l.duration_minutes AS lesson_duration_minutes, l.capacity AS lesson_capacity, l.is_canceled AS lesson_is_canceled,
                t.title AS tariff_title, t.price AS tariff_unit_price, t.lessons_count AS tariff_lessons_count, t.validity_days AS tariff_validity_days
         FROM pending_checkouts pc
         JOIN lessons l ON l.id = pc.lesson_id
         JOIN tariffs t ON t.id = pc.tariff_id
         WHERE pc.id = ?`
      )
      .get(checkoutId) as
      | {
          id: string;
          lesson_id: number;
          tariff_id: number;
          parent_name: string;
          phone: string;
          email: string;
          max_contact: string;
          children_json: string;
          amount: number;
          payment_mode: 'yookassa' | 'transfer';
          external_payment_id: string | null;
          confirmation_url: string | null;
          status: 'pending' | 'succeeded' | 'canceled';
          family_token: string | null;
          lesson_title: string;
          lesson_start_time: string;
          lesson_duration_minutes: number;
          lesson_capacity: number;
          lesson_is_canceled: number;
          tariff_title: string;
          tariff_unit_price: number;
          tariff_lessons_count: number;
          tariff_validity_days: number;
        }
      | undefined;

    if (!checkout) {
      throw new HttpError(404, 'Сессия оплаты не найдена');
    }

    const parsedChildren = JSON.parse(checkout.children_json) as Array<{ name: string; age: number }>;
    const childrenCount = Math.max(1, parsedChildren.length);
    const totalLessonsCount = checkout.tariff_lessons_count * childrenCount;
    const baseAmount = checkout.tariff_unit_price * childrenCount;
    const discountAmount = Math.max(0, baseAmount - checkout.amount);

    // Idempotent return if already completed
    if (checkout.status === 'succeeded' && checkout.family_token) {
      res.json({
        ok: true,
        status: 'succeeded',
        token: checkout.family_token,
        children_count: childrenCount,
        lessons_count: totalLessonsCount,
        base_amount: baseAmount,
        discount_amount: discountAmount,
        lesson_title: checkout.lesson_title,
        lesson_start_time: checkout.lesson_start_time,
        lesson_duration_minutes: checkout.lesson_duration_minutes,
        tariff_title: checkout.tariff_title,
        tariff_price: checkout.amount,
      });
      return;
    }

    if (checkout.status === 'canceled') {
      throw new HttpError(400, 'Платёж был отменён. Оформите запись повторно.');
    }

    // If real YooKassa payment was initialized, strictly verify payment status BEFORE creating LK
    if (checkout.payment_mode === 'yookassa' && checkout.external_payment_id) {
      const remote = await fetchYooKassaPayment(checkout.external_payment_id);
      if (remote.status === 'canceled') {
        db.prepare("UPDATE pending_checkouts SET status = 'canceled' WHERE id = ?").run(checkout.id);
        throw new HttpError(400, 'Платёж в ЮKassa был отменён. Попробуйте оплатить ещё раз.');
      }
      if (remote.status !== 'succeeded') {
        res.status(200).json({
          ok: false,
          status: remote.status,
          checkout_id: checkout.id,
          payment_mode: checkout.payment_mode,
          confirmation_url: checkout.confirmation_url,
          amount: checkout.amount,
          base_amount: baseAmount,
          discount_amount: discountAmount,
          children_count: childrenCount,
          tariff_title: checkout.tariff_title,
          lessons_count: totalLessonsCount,
          lesson_title: checkout.lesson_title,
          lesson_start_time: checkout.lesson_start_time,
          lesson_duration_minutes: checkout.lesson_duration_minutes,
          error: 'Оплата ещё не подтверждена банком. Завершите оплату в ЮKassa и нажмите «Проверить оплату».',
        });
        return;
      }
    }

    const finalized = runInTransaction((txDb) => {
      const fresh = txDb
        .prepare('SELECT status, family_token FROM pending_checkouts WHERE id = ?')
        .get(checkout.id) as { status: string; family_token: string | null } | undefined;

      if (fresh?.status === 'succeeded' && fresh.family_token) {
        return { token: fresh.family_token, familyId: 0, childIds: [] as number[], alreadyDone: true };
      }

      if (checkout.lesson_is_canceled) {
        throw new HttpError(409, 'Это занятие было отменено мастером');
      }

      const bookedRow = txDb
        .prepare(
          "SELECT COUNT(*) AS cnt FROM bookings WHERE lesson_id = ? AND status IN ('booked', 'attended')"
        )
        .get(checkout.lesson_id) as { cnt: number };
      const freeSpots = Math.max(0, checkout.lesson_capacity - bookedRow.cnt);
      if (freeSpots < parsedChildren.length) {
        throw new HttpError(
          409,
          'К сожалению, свободные места в группе уже закончились. Свяжитесь с мастером +7 (912) 412-00-05.'
        );
      }

      const token = generateAccessToken();
      const now = new Date();
      const nowIso = now.toISOString();

      const famRes = txDb
        .prepare(
          `INSERT INTO families (parent_name, phone, email, max_contact, access_token, money_balance, consented_at, created_at)
           VALUES (?, ?, ?, ?, ?, 0, ?, ?)`
        )
        .run(
          checkout.parent_name,
          checkout.phone,
          checkout.email,
          checkout.max_contact,
          token,
          nowIso,
          nowIso
        );
      const familyId = Number(famRes.lastInsertRowid);

      const childIds: number[] = [];
      const insertChildStmt = txDb.prepare(
        'INSERT INTO children (family_id, name, age, notes) VALUES (?, ?, ?, ?)'
      );
      for (const child of parsedChildren) {
        const cRes = insertChildStmt.run(familyId, child.name, child.age, null);
        childIds.push(Number(cRes.lastInsertRowid));
      }

      // Record succeeded payment & credit subscription immediately (scaled by childrenCount)
      txDb
        .prepare(
          `INSERT INTO payments (family_id, tariff_id, external_payment_id, amount, lessons_count, payment_method, status, confirmation_url, created_at, paid_at, consented_at)
           VALUES (?, ?, ?, ?, ?, ?, 'succeeded', ?, ?, ?, ?)`
        )
        .run(
          familyId,
          checkout.tariff_id,
          checkout.external_payment_id,
          checkout.amount,
          totalLessonsCount,
          checkout.payment_mode,
          checkout.confirmation_url,
          nowIso,
          nowIso,
          nowIso
        );

      const expiresAt = new Date(
        now.getTime() + (checkout.tariff_validity_days || 45) * 24 * 60 * 60 * 1000
      ).toISOString();
      const subscriptionTitle =
        childrenCount > 1 ? `${checkout.tariff_title} (×${childrenCount})` : checkout.tariff_title;
      txDb
        .prepare(
          `INSERT INTO subscriptions (family_id, tariff_id, title, total_lessons, remaining_lessons, expires_at, created_at)
           VALUES (?, ?, ?, ?, ?, ?, ?)`
        )
        .run(
          familyId,
          checkout.tariff_id,
          subscriptionTitle,
          totalLessonsCount,
          totalLessonsCount,
          expiresAt,
          nowIso
        );

      createNotification(
        familyId,
        'Оплата подтверждена',
        `Оплачен тариф «${subscriptionTitle}» (${checkout.amount.toFixed(0)} ₽, +${totalLessonsCount} зан.). Чек появится в разделе «Оплаты и чеки».`,
        txDb
      );

      createNotification(
        familyId,
        'Личный кабинет создан',
        'Сохраните вашу персональную ссылку для входа — в кабинете видна дата записи, приходят уведомления, чеки и можно докупить абонемент.',
        txDb
      );

      createMasterNotification(
        'payment',
        `Новая оплата: ${checkout.amount.toFixed(0)} ₽`,
        `${checkout.parent_name} (${checkout.phone}) оплатил(а) «${subscriptionTitle}» (${
          checkout.payment_mode === 'yookassa' ? 'ЮKassa' : 'перевод'
        }, ${checkout.amount.toFixed(0)} ₽). Не забудьте прикрепить чек из «Мой налог».`,
        txDb
      );

      txDb
        .prepare(
          `UPDATE pending_checkouts
           SET status = 'succeeded', family_token = ?, completed_at = ?
           WHERE id = ?`
        )
        .run(token, nowIso, checkout.id);

      return { token, familyId, childIds, alreadyDone: false };
    });

    if (!finalized.alreadyDone) {
      for (const childId of finalized.childIds) {
        createBooking({
          lessonId: checkout.lesson_id,
          childId,
          familyIdConstraint: finalized.familyId,
        });
      }
    }

    res.json({
      ok: true,
      status: 'succeeded',
      token: finalized.token,
      children_count: childrenCount,
      lessons_count: totalLessonsCount,
      base_amount: baseAmount,
      discount_amount: discountAmount,
      lesson_title: checkout.lesson_title,
      lesson_start_time: checkout.lesson_start_time,
      lesson_duration_minutes: checkout.lesson_duration_minutes,
      tariff_title: checkout.tariff_title,
      tariff_price: checkout.amount,
    });
  } catch (err) {
    next(err);
  }
});

publicRouter.get('/guide-pdf', (_req, res, next) => {
  try {
    const pdfPath = path.resolve(process.cwd(), 'docs/yasna-guide.pdf');
    if (!fs.existsSync(pdfPath)) {
      throw new HttpError(404, 'PDF-документация не найдена на сервере');
    }
    res.setHeader('Content-Type', 'application/pdf');
    res.download(pdfPath, 'yasna-documentation-v1.pdf');
  } catch (err) {
    next(err);
  }
});

publicRouter.get('/legal', (_req, res, next) => {
  try {
    res.json({ documents: listLegalDocuments() });
  } catch (err) {
    next(err);
  }
});

const LEGAL_MIME_BY_EXT: Record<string, string> = {
  '.pdf': 'application/pdf',
  '.docx': 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  '.txt': 'text/plain; charset=utf-8',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
};

publicRouter.get('/legal/:docKey/file', (req, res, next) => {
  try {
    const docKey = parseLegalDocKey(req.params.docKey);
    const doc = getLegalDocumentRow(docKey);
    const inline = req.query.inline === '1';

    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Content-Security-Policy', 'sandbox');
    res.setHeader('Cache-Control', 'private, max-age=300');

    if (doc.file_path) {
      const legalDir = path.resolve(getLegalUploadsDir());
      const safeName = path.basename(doc.file_path);
      const fullPath = path.resolve(legalDir, safeName);
      if (!fullPath.startsWith(`${legalDir}${path.sep}`) || !fs.existsSync(fullPath)) {
        throw new HttpError(404, 'Файл документа не найден на сервере');
      }

      const ext = path.extname(safeName).toLowerCase();
      const canInline = ext === '.pdf' || ext === '.png' || ext === '.jpg' || ext === '.jpeg' || ext === '.webp' || ext === '.txt';
      const downloadName = (doc.original_name || `${doc.doc_key}${ext || '.pdf'}`)
        .replace(/[\r\n\u0000-\u001F\u007F]/g, '_')
        .slice(0, 200);

      const resolvedMime = LEGAL_MIME_BY_EXT[ext] ?? 'application/octet-stream';
      res.setHeader('Content-Type', resolvedMime);

      if (inline && canInline) {
        res.setHeader(
          'Content-Disposition',
          `inline; filename*=UTF-8''${encodeURIComponent(downloadName)}`
        );
        res.sendFile(fullPath);
        return;
      }

      res.download(fullPath, downloadName);
      return;
    }

    const fallbackFilename = `${doc.doc_key}.txt`;
    res.setHeader('Content-Type', 'text/plain; charset=utf-8');
    res.setHeader(
      'Content-Disposition',
      `${inline ? 'inline' : 'attachment'}; filename*=UTF-8''${encodeURIComponent(fallbackFilename)}`
    );
    res.send(doc.content_text);
  } catch (err) {
    next(err);
  }
});
