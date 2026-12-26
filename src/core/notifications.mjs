import { getDb } from './db.mjs';
import { ENDED } from '../shared/run-status.mjs';

export const NOTIFICATION_SEVERITIES = ['problem', 'info'];
export const NOTIFICATION_RETENTION_DAYS = 90;

const listeners = new Set();

export function onNotification(fn) {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

function rowToNotification(r) {
  if (!r) return null;
  return {
    id: r.id,
    scope: r.scope,
    kind: r.kind,
    severity: r.severity,
    scheduleId: r.schedule_id || null,
    ticketId: r.ticket_id || null,
    pipelineId: r.pipeline_id || null,
    projectDir: r.project_dir || null,
    title: r.title || null,
    message: r.message,
    createdAt: r.created_at,
    readAt: r.read_at || r.reader_read_at || null,
    resolvedAt: r.resolved_at || null,
    unread: !r.read_at && !r.reader_read_at && r.severity === 'problem' && !r.resolved_at,
  };
}

export function addNotification({
  scope = 'schedule', kind, severity = 'problem', scheduleId = null, ticketId = null,
  pipelineId = null, projectDir = null, title = null, message, now = new Date(),
}) {
  if (!kind || !message) throw new Error('addNotification: kind and message are required');
  const sev = NOTIFICATION_SEVERITIES.includes(severity) ? severity : 'problem';
  const ts = now.toISOString();
  const info = getDb().prepare(`
    INSERT INTO notifications (scope, kind, severity, schedule_id, ticket_id, pipeline_id, project_dir, title, message, created_at, read_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `).run(scope, kind, sev, scheduleId, ticketId, pipelineId, projectDir, title, String(message), ts, sev === 'info' ? ts : null);
  const row = rowToNotification(getDb().prepare('SELECT * FROM notifications WHERE id = ?').get(Number(info.lastInsertRowid)));
  for (const fn of listeners) {
    // Why: A throw from a listener would stop the scheduler before it plans the next occurrence.
    try { fn(row); } catch {}
  }
  return row;
}

export function listNotifications({ scope = 'schedule', unread = false, problems = false, scheduleId = null, limit = 200, reader = null } = {}) {
  const where = ['n.scope = ?'];
  const args = [scope];
  if (unread) where.push(`n.read_at IS NULL AND n.severity = 'problem' AND n.resolved_at IS NULL${reader ? ' AND r.read_at IS NULL' : ''}`);
  if (problems) where.push("n.severity = 'problem' AND n.resolved_at IS NULL");
  if (scheduleId) { where.push('n.schedule_id = ?'); args.push(scheduleId); }
  const lim = Math.max(1, Math.min(1000, Number(limit) || 200));
  const join = reader ? 'LEFT JOIN notification_reads r ON r.notification_id = n.id AND r.reader = ?' : '';
  const cols = reader ? 'n.*, r.read_at AS reader_read_at' : 'n.*';
  return getDb().prepare(`SELECT ${cols} FROM notifications n ${join} WHERE ${where.join(' AND ')} ORDER BY n.id DESC LIMIT ${lim}`)
    .all(...(reader ? [reader] : []), ...args).map(rowToNotification);
}

export function unreadCount(scope = 'schedule', { reader = null } = {}) {
  if (reader) {
    return getDb().prepare(`SELECT COUNT(*) AS n FROM notifications n
      LEFT JOIN notification_reads r ON r.notification_id = n.id AND r.reader = ?
      WHERE n.scope = ? AND n.read_at IS NULL AND n.severity = 'problem' AND n.resolved_at IS NULL AND r.read_at IS NULL`).get(reader, scope).n;
  }
  return getDb().prepare("SELECT COUNT(*) AS n FROM notifications WHERE scope = ? AND read_at IS NULL AND severity = 'problem' AND resolved_at IS NULL").get(scope).n;
}

export function latestNotificationId() {
  return getDb().prepare('SELECT COALESCE(MAX(id), 0) AS n FROM notifications').get().n;
}

export function markRead(id, { read = true, now = new Date(), reader = null } = {}) {
  if (reader) {
    const exists = getDb().prepare('SELECT 1 FROM notifications WHERE id = ?').get(Number(id));
    if (!exists) return false;
    if (read) getDb().prepare('INSERT OR REPLACE INTO notification_reads (notification_id, reader, read_at) VALUES (?, ?, ?)').run(Number(id), reader, now.toISOString());
    else getDb().prepare('DELETE FROM notification_reads WHERE notification_id = ? AND reader = ?').run(Number(id), reader);
    return true;
  }
  const info = getDb().prepare('UPDATE notifications SET read_at = ? WHERE id = ?').run(read ? now.toISOString() : null, Number(id));
  return info.changes > 0;
}

export function markAllRead(scope = 'schedule', { now = new Date(), reader = null } = {}) {
  if (reader) {
    return getDb().prepare(`INSERT OR IGNORE INTO notification_reads (notification_id, reader, read_at)
      SELECT id, ?, ? FROM notifications WHERE scope = ? AND read_at IS NULL`).run(reader, now.toISOString(), scope).changes;
  }
  return getDb().prepare('UPDATE notifications SET read_at = ? WHERE scope = ? AND read_at IS NULL').run(now.toISOString(), scope).changes;
}

export function resolveNotifications({ ticketId = null, scheduleId = null, kinds = null, now = new Date() } = {}) {
  if (!ticketId && !scheduleId) return 0;
  const where = ["severity = 'problem'", 'resolved_at IS NULL'];
  const args = [];
  if (ticketId) { where.push('ticket_id = ?'); args.push(ticketId); }
  if (scheduleId) { where.push('schedule_id = ?'); args.push(scheduleId); }
  if (Array.isArray(kinds) && kinds.length) { where.push(`kind IN (${kinds.map(() => '?').join(', ')})`); args.push(...kinds); }
  const ts = now.toISOString();
  return getDb().prepare(`UPDATE notifications SET resolved_at = ?, read_at = COALESCE(read_at, ?) WHERE ${where.join(' AND ')}`)
    .run(ts, ts, ...args).changes;
}

export function resolveNotificationById(id, { now = new Date() } = {}) {
  const ts = now.toISOString();
  return getDb().prepare("UPDATE notifications SET resolved_at = ?, read_at = COALESCE(read_at, ?) WHERE id = ? AND severity = 'problem' AND resolved_at IS NULL")
    .run(ts, ts, Number(id)).changes;
}

export function resolveNotificationsByIds(ids, { now = new Date() } = {}) {
  const list = [...new Set((Array.isArray(ids) ? ids : []).map(Number).filter(Number.isSafeInteger))];
  if (!list.length) return 0;
  const ts = now.toISOString();
  return getDb().prepare(`UPDATE notifications SET resolved_at = ?, read_at = COALESCE(read_at, ?)
    WHERE id IN (${list.map(() => '?').join(', ')}) AND severity = 'problem' AND resolved_at IS NULL`).run(ts, ts, ...list).changes;
}

export function resolveEndedPauses({ now = new Date() } = {}) {
  const ts = now.toISOString();
  return getDb().prepare(`UPDATE notifications SET resolved_at = ?, read_at = COALESCE(read_at, ?)
    WHERE severity = 'problem' AND resolved_at IS NULL AND kind = 'run_paused'
      AND pipeline_id IN (SELECT id FROM pipelines WHERE status IN (${ENDED.map(() => '?').join(', ')}))`).run(ts, ts, ...ENDED).changes;
}

export function purgeNotifications({ days = NOTIFICATION_RETENTION_DAYS, now = new Date() } = {}) {
  const cutoff = new Date(now.getTime() - days * 86400000).toISOString();
  try { getDb().prepare('DELETE FROM notification_reads WHERE notification_id IN (SELECT id FROM notifications WHERE created_at < ?)').run(cutoff); } catch {}
  return getDb().prepare('DELETE FROM notifications WHERE created_at < ?').run(cutoff).changes;
}
