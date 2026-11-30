import type { DatabaseSync } from 'node:sqlite';
import { getDb } from '../db.ts';
import { sendPushToFamily, sendPushToMasters } from './pushService.ts';

export type MasterNotificationCategory =
  | 'booking'
  | 'payment'
  | 'cancel'
  | 'subscription'
  | 'birthday'
  | 'general';

export function createNotification(
  familyId: number,
  title: string,
  message: string,
  dbOverride?: DatabaseSync,
  options?: { skipPush?: boolean }
): number {
  const db = dbOverride ?? getDb();
  const now = new Date().toISOString();
  const result = db
    .prepare(
      `INSERT INTO notifications (family_id, title, message, is_read, created_at)
       VALUES (?, ?, ?, 0, ?)`
    )
    .run(familyId, title, message, now);
  const notificationId = Number(result.lastInsertRowid);

  // Only schedule async Web Push if the family actually has at least one registered device
  if (!options?.skipPush) {
    const hasPush = db
      .prepare('SELECT 1 FROM push_subscriptions WHERE family_id = ? LIMIT 1')
      .get(familyId);
    if (hasPush) {
      setImmediate(() => {
        void sendPushToFamily(familyId, {
          title,
          body: message,
          tag: `yasna-notif-${notificationId}`,
        }).catch((err) => {
          console.warn('[NotificationService] Ошибка отправки push-уведомления:', err);
        });
      });
    }
  }

  return notificationId;
}

export function createMasterNotification(
  category: MasterNotificationCategory,
  title: string,
  message: string,
  dbOverride?: DatabaseSync,
  options?: { dedupeKey?: string; skipPush?: boolean }
): number | null {
  const db = dbOverride ?? getDb();
  const now = new Date().toISOString();
  const dedupeKey = options?.dedupeKey ?? null;

  const result = dedupeKey
    ? db
        .prepare(
          `INSERT OR IGNORE INTO master_notifications (category, title, message, dedupe_key, is_read, created_at)
           VALUES (?, ?, ?, ?, 0, ?)`
        )
        .run(category, title, message, dedupeKey, now)
    : db
        .prepare(
          `INSERT INTO master_notifications (category, title, message, dedupe_key, is_read, created_at)
           VALUES (?, ?, ?, NULL, 0, ?)`
        )
        .run(category, title, message, now);

  if (result.changes === 0) {
    return null;
  }

  const notificationId = Number(result.lastInsertRowid);

  if (!options?.skipPush) {
    const hasMasterPush = db
      .prepare('SELECT 1 FROM master_push_subscriptions LIMIT 1')
      .get();
    if (hasMasterPush) {
      setImmediate(() => {
        void sendPushToMasters({
          title,
          body: message,
          url: '/master',
          tag: `yasna-master-${category}-${notificationId}`,
        }).catch((err) => {
          console.warn('[NotificationService] Ошибка отправки push мастеру:', err);
        });
      });
    }
  }

  return notificationId;
}

export function markNotificationRead(notificationId: number, familyId: number): void {
  const db = getDb();
  db.prepare('UPDATE notifications SET is_read = 1 WHERE id = ? AND family_id = ?').run(
    notificationId,
    familyId
  );
}

export function markAllNotificationsRead(familyId: number): void {
  const db = getDb();
  db.prepare('UPDATE notifications SET is_read = 1 WHERE family_id = ? AND is_read = 0').run(
    familyId
  );
}

export function markMasterNotificationRead(notificationId: number): void {
  const db = getDb();
  db.prepare('UPDATE master_notifications SET is_read = 1 WHERE id = ?').run(notificationId);
}

export function markAllMasterNotificationsRead(): void {
  const db = getDb();
  db.prepare('UPDATE master_notifications SET is_read = 1 WHERE is_read = 0').run();
}
