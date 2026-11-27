import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

const tempDbPath = path.join(os.tmpdir(), `yasna-test-payment-${Date.now()}.db`);
process.env.DATABASE_PATH = tempDbPath;
process.env.YOOKASSA_SHOP_ID = '999999';
process.env.YOOKASSA_SECRET_KEY = 'test_mock_secret_key_for_vitest';

const { getDb } = await import('../src/server/db.ts');
const { seedInitialDataIfEmpty } = await import('../src/server/seed.ts');
const { getActiveLessonsRemaining } = await import('../src/server/services/bookingService.ts');
const {
  attachReceiptFile,
  attachReceiptUrl,
  createManualPayment,
  createOnlinePaymentForTariff,
  verifyAndApplyYooKassaPayment,
} = await import('../src/server/services/paymentService.ts');
const { exportClientsCsv, createDatabaseBackupFile } = await import(
  '../src/server/services/exportService.ts'
);
const { calculateCheckoutPricing } = await import('../src/utils/pricing.ts');

describe('YooKassa payment creation, verification, idempotency & exports', () => {
  beforeAll(() => {
    getDb();
    seedInitialDataIfEmpty();
  });

  afterAll(() => {
    vi.restoreAllMocks();
    for (const suffix of ['', '-wal', '-shm']) {
      if (fs.existsSync(`${tempDbPath}${suffix}`)) {
        fs.unlinkSync(`${tempDbPath}${suffix}`);
      }
    }
  });

  it('credits 4 lessons once and ignores duplicate YooKassa webhook calls', async () => {
    const db = getDb();
    const fam = db
      .prepare("SELECT id, access_token FROM families WHERE parent_name = 'Елена Смирнова'")
      .get() as { id: number; access_token: string };
    const tariff4 = db
      .prepare('SELECT id, price FROM tariffs WHERE lessons_count = 4 LIMIT 1')
      .get() as { id: number; price: number };

    const externalId = '2d9b8c10-000f-5000-8000-1234567890ab';

    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      const url = typeof input === 'string' ? input : input.toString();
      if (url === 'https://api.yookassa.ru/v3/payments' && init?.method === 'POST') {
        return new Response(
          JSON.stringify({
            id: externalId,
            status: 'pending',
            paid: false,
            amount: { value: tariff4.price.toFixed(2), currency: 'RUB' },
            confirmation: {
              type: 'redirect',
              confirmation_url: `https://yoomoney.ru/checkout/payments/v2/contract?orderId=${externalId}`,
            },
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }
      if (url === `https://api.yookassa.ru/v3/payments/${externalId}`) {
        return new Response(
          JSON.stringify({
            id: externalId,
            status: 'succeeded',
            paid: true,
            amount: { value: tariff4.price.toFixed(2), currency: 'RUB' },
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }
      return new Response('Not found', { status: 404 });
    });

    const created = await createOnlinePaymentForTariff({
      familyId: fam.id,
      familyToken: fam.access_token,
      tariffId: tariff4.id,
      baseUrl: 'https://yasna.example',
    });

    expect(created.externalPaymentId).toBe(externalId);
    expect(created.confirmationUrl).toContain('yoomoney.ru');
    expect(getActiveLessonsRemaining(db, fam.id)).toBe(0);

    // First webhook verification -> credits 4 lessons
    const firstWebhook = await verifyAndApplyYooKassaPayment(externalId);
    expect(firstWebhook).toEqual({ status: 'succeeded', alreadyProcessed: false });
    expect(getActiveLessonsRemaining(db, fam.id)).toBe(4);

    // Second duplicate webhook -> strict idempotency, balance stays 4
    const duplicateWebhook = await verifyAndApplyYooKassaPayment(externalId);
    expect(duplicateWebhook).toEqual({ status: 'succeeded', alreadyProcessed: true });
    expect(getActiveLessonsRemaining(db, fam.id)).toBe(4);
    expect(fetchSpy).toHaveBeenCalled();

    // Unknown external_payment_id must reject with 404 locally BEFORE hitting YooKassa API
    const callsBeforeUnknown = fetchSpy.mock.calls.length;
    await expect(verifyAndApplyYooKassaPayment('nonexistent-payment-id-9999')).rejects.toThrow(
      'Платёж не найден в базе мастерской'
    );
    expect(fetchSpy.mock.calls.length).toBe(callsBeforeUnknown);
  });

  it('attaches Moy Nalog receipt URL and file to payment and notifies family', () => {
    const db = getDb();
    const fam = db
      .prepare("SELECT id FROM families WHERE parent_name = 'Марина Козлова'")
      .get() as { id: number };
    const { paymentId } = createManualPayment({
      familyId: fam.id,
      amount: 1200,
      lessonsCount: 1,
      paymentMethod: 'cash',
    });

    expect(() => attachReceiptUrl(paymentId, 'not-a-valid-url')).toThrow();

    attachReceiptUrl(paymentId, 'https://lknpd.nalog.ru/api/v1/receipt/test-123');
    attachReceiptFile(paymentId, 'test-receipt-file.pdf', 'Чек_Ясна.pdf');

    const row = db
      .prepare('SELECT receipt_url, receipt_file_path, receipt_original_name FROM payments WHERE id = ?')
      .get(paymentId) as {
      receipt_url: string | null;
      receipt_file_path: string | null;
      receipt_original_name: string | null;
    };

    expect(row.receipt_url).toBe('https://lknpd.nalog.ru/api/v1/receipt/test-123');
    expect(row.receipt_file_path).toBe('test-receipt-file.pdf');
    expect(row.receipt_original_name).toBe('Чек_Ясна.pdf');
  });

  it('exports UTF-8 BOM semicolon CSV and creates valid SQLite backup file', () => {
    const csv = exportClientsCsv();
    expect(csv.startsWith('\uFEFF')).toBe(true);
    expect(csv).toContain('Елена Смирнова;');

    const backup = createDatabaseBackupFile();
    try {
      expect(fs.existsSync(backup.filePath)).toBe(true);
      expect(fs.statSync(backup.filePath).size).toBeGreaterThan(4096);
    } finally {
      backup.cleanup();
    }
  });

  it('applies -200 RUB per child discount on Trial and Single tariffs for 2+ children', () => {
    const trial = { title: 'Пробное занятие', price: 1000, lessons_count: 1 };
    const single = { title: 'Разовое занятие', price: 1600, lessons_count: 1 };
    const sub4 = { title: 'Абонемент на 4 занятия', price: 5500, lessons_count: 4 };

    // 1 child -> no discount
    expect(calculateCheckoutPricing(trial, 1)).toMatchObject({
      finalTotalPrice: 1000,
      totalDiscount: 0,
      hasMultiChildDiscount: false,
    });
    expect(calculateCheckoutPricing(single, 1)).toMatchObject({
      finalTotalPrice: 1600,
      totalDiscount: 0,
      hasMultiChildDiscount: false,
    });

    // 2 children -> -200 RUB per child on Trial & Single
    expect(calculateCheckoutPricing(trial, 2)).toMatchObject({
      baseTotalPrice: 2000,
      discountPerChild: 200,
      discountedUnitPrice: 800,
      totalDiscount: 400,
      finalTotalPrice: 1600,
      totalLessons: 2,
      hasMultiChildDiscount: true,
    });
    expect(calculateCheckoutPricing(single, 2)).toMatchObject({
      baseTotalPrice: 3200,
      discountPerChild: 200,
      discountedUnitPrice: 1400,
      totalDiscount: 400,
      finalTotalPrice: 2800,
      totalLessons: 2,
      hasMultiChildDiscount: true,
    });

    // 3 children -> -200 RUB per child on Trial & Single
    expect(calculateCheckoutPricing(trial, 3)).toMatchObject({
      baseTotalPrice: 3000,
      discountPerChild: 200,
      discountedUnitPrice: 800,
      totalDiscount: 600,
      finalTotalPrice: 2400,
      totalLessons: 3,
      hasMultiChildDiscount: true,
    });

    // Subscription 4 -> -1000 RUB per child (4500 instead of 5500 -> 9000 for 2 children, 13500 for 3 children)
    expect(calculateCheckoutPricing(sub4, 1)).toMatchObject({
      baseTotalPrice: 5500,
      discountPerChild: 0,
      totalDiscount: 0,
      finalTotalPrice: 5500,
      totalLessons: 4,
      hasMultiChildDiscount: false,
    });
    expect(calculateCheckoutPricing(sub4, 2)).toMatchObject({
      baseTotalPrice: 11000,
      discountPerChild: 1000,
      discountedUnitPrice: 4500,
      totalDiscount: 2000,
      finalTotalPrice: 9000,
      totalLessons: 8,
      hasMultiChildDiscount: true,
    });
    expect(calculateCheckoutPricing(sub4, 3)).toMatchObject({
      baseTotalPrice: 16500,
      discountPerChild: 1000,
      discountedUnitPrice: 4500,
      totalDiscount: 3000,
      finalTotalPrice: 13500,
      totalLessons: 12,
      hasMultiChildDiscount: true,
    });
  });
});
