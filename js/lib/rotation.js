/* ═══════════════════════════════════════════════════════════════════════════
   دورة الشفتات الأسبوعية للقسم + تبديل يوم بين زميلين — منطق نقي.

   قرار المالك ٢٠٢٦-١٢-٠٣: المبيعات فريقان، صباحي ومسائي، يتبادلان كل أسبوع.
   كان المدير يعبّي الجدول الأسبوعي كل أسبوع ويعتمده الأدمن — لخبطة. الآن
   تُعرَّف الدورة مرّة واحدة على القسم، والأسبوع يحدّد مَن على أيّ خطة.

   الشكل (settings/config.departments[i].rotation — الأدمن وحده يكتبه):
     { planA, planB, startWeek: 'YYYY-MM-DD' (أحد), from?: 'YYYY-MM-DD',
       members: { [uid]: { team: 'A'|'B', name } } }

   أسبوع startWeek: فريق A على planA وفريق B على planB، والأسبوع الذي يليه
   بالعكس، وهكذا.

   ⚠️ لماذا الأعضاء في الإعدادات لا في ملف الموظف: الموظف لا يقرأ ملفات زملائه
   (users rule)، ولا بد أن يرى من في الفريق الآخر ليطلب التبديل معه. والقاعدة
   تتحقّق من الفريقين من نفس المكان، فلا يقدر أحد يدّعي فريقاً.

   ⚠️ غياب rotation = لا شيء يتغيّر بالحرف: rotationPlanIdOn ترجع '' فيسقط
   resolveShift لخطة الموظف ثم القسم كما كان.
   ═══════════════════════════════════════════════════════════════════════════ */

import { weekStartOf, weekEndOf } from './weekly-roster.js';

export const ROTATION_TEAMS = Object.freeze(['A', 'B']);
export const TEAM_LABEL = Object.freeze({ A: 'الفريق أ', B: 'الفريق ب' });
/* نفس نافذة القاعدة swapDateOk — يوم من اليوم إلى ٦٠ يوماً قدّام */
export const SWAP_MAX_AHEAD_DAYS = 60;

export const SWAP_STATUS = Object.freeze({
  PENDING_PARTNER: 'pendingPartner', PENDING_MANAGER: 'pendingManager',
  APPROVED: 'approved', REJECTED: 'rejected', DECLINED: 'declined', CANCELLED: 'cancelled'
});
export const SWAP_STATUS_LABEL = Object.freeze({
  pendingPartner: 'بانتظار الزميل', pendingManager: 'بانتظار المدير',
  approved: 'معتمد', rejected: 'مرفوض من المدير', declined: 'اعتذر الزميل', cancelled: 'مسحوب'
});

const YMD = /^\d{4}-\d{2}-\d{2}$/;
const DAY_MS = 86400000;
const utc = (s) => new Date(`${s}T00:00:00Z`).getTime();
const flip = (t) => (t === 'A' ? 'B' : 'A');

export const employeeUidsOf = (emp) => [...new Set([
  emp?.id, emp?.uid, ...(Array.isArray(emp?.previousUids) ? emp.previousUids : [])
].filter(Boolean))];

/* دورة صالحة أو null. أي نقص يفشل مغلقاً إلى السلوك القديم بدل أن يخترع دواماً. */
export function rotationOf(dept) {
  const r = dept?.rotation;
  if (!r || typeof r !== 'object') return null;
  if (typeof r.planA !== 'string' || !r.planA || typeof r.planB !== 'string' || !r.planB) return null;
  if (r.planA === r.planB) return null;
  if (!weekEndOf(r.startWeek)) return null;           /* لازم يكون أحداً صحيحاً */
  if (!r.members || typeof r.members !== 'object') return null;
  return r;
}

export function rotationTeamOf(dept, emp) {
  const r = rotationOf(dept);
  if (!r) return null;
  for (const uid of employeeUidsOf(emp)) {
    const t = r.members[uid]?.team;
    if (ROTATION_TEAMS.includes(t)) return t;
  }
  return null;
}

/* رقم الأسبوع منذ بداية الدورة — null قبل بدايتها: ما قبل الدورة يبقى على
   ما كان، فلا تُعاد كتابة أيام مضت حين يُفعّل الأدمن الدورة اليوم. */
export function rotationWeekIndex(startWeek, dateStr) {
  if (!weekEndOf(startWeek) || !YMD.test(dateStr || '')) return null;
  const ws = weekStartOf(dateStr);
  if (!ws) return null;
  const n = Math.round((utc(ws) - utc(startWeek)) / (7 * DAY_MS));
  return n >= 0 ? n : null;
}

/* الفريق الفعلي في يوم — بعد التبديل إن وُجد */
export function effectiveTeamOn(dept, emp, dateStr, swapped = false) {
  const team = rotationTeamOf(dept, emp);
  if (!team) return null;
  return swapped ? flip(team) : team;
}

/* معرّف الخطة التي يعمل عليها الموظف ذلك اليوم، أو '' لو لا دورة تخصّه. */
export function rotationPlanIdOn(dept, emp, dateStr, swapped = false) {
  const r = rotationOf(dept);
  /* ⚠️ from أول يوم تعمل فيه الدورة فعلاً، وقد يقع وسط أسبوع البداية: دورة
     الرواتب تبدأ ٢٦ والأسبوع يبدأ الأحد، فبلا هذا الحدّ تغيّر الدورةُ أيام
     ٢٢–٢٥ وهي من شهر صُرف. غيابه = من أول أسبوع البداية كما كان. */
  if (r && YMD.test(r.from || '') && dateStr < r.from) return '';
  const idx = r ? rotationWeekIndex(r.startWeek, dateStr) : null;
  const team = effectiveTeamOn(dept, emp, dateStr, swapped);
  if (idx === null || !team) return '';
  const aOnA = idx % 2 === 0;
  return (team === 'A') === aOnA ? r.planA : r.planB;
}

/* زملاء الفريق الآخر — من يصلح للتبديل معه */
export function swapCandidates(dept, me) {
  const r = rotationOf(dept);
  const mine = rotationTeamOf(dept, me);
  if (!r || !mine) return [];
  const ids = new Set(employeeUidsOf(me));
  return Object.entries(r.members)
    .filter(([uid, m]) => !ids.has(uid) && ROTATION_TEAMS.includes(m?.team) && m.team !== mine)
    .map(([uid, m]) => ({ uid, name: typeof m.name === 'string' ? m.name : '', team: m.team }))
    .sort((a, b) => a.name.localeCompare(b.name, 'ar'));
}

export function swapDateAllowed(dateStr, todayStr) {
  if (!YMD.test(dateStr || '') || !YMD.test(todayStr || '')) return false;
  const diff = (utc(dateStr) - utc(todayStr)) / DAY_MS;
  return diff >= 0 && diff <= SWAP_MAX_AHEAD_DAYS;
}

export function swapRoleOf(swap, me) {
  const ids = employeeUidsOf(me);
  if (ids.includes(swap?.requesterUid)) return 'requester';
  if (ids.includes(swap?.partnerUid)) return 'partner';
  return null;
}

const OPEN = new Set([SWAP_STATUS.PENDING_PARTNER, SWAP_STATUS.PENDING_MANAGER, SWAP_STATUS.APPROVED]);
/* هل لأحد الطرفين تبديل قائم (معلّق أو معتمد) في نفس اليوم؟ القاعدة لا تقدر
   تمنع التكرار، فالواجهة تمنعه من هنا. */
export function swapConflict(list, dateStr, uids) {
  const set = new Set(uids || []);
  return (list || []).find((s) => s?.date === dateStr && OPEN.has(s.status)
    && (set.has(s.requesterUid) || set.has(s.partnerUid))) || null;
}

/* ═══ كاش التبديلات المعتمدة — يقرأه resolveShift محلياً ═══ */
let SWAPPED = new Set();

export function setApprovedSwaps(list) {
  const next = new Set();
  for (const s of list || []) {
    if (s?.status !== SWAP_STATUS.APPROVED || !YMD.test(s.date || '')) continue;
    if (s.requesterUid) next.add(`${s.date}_${s.requesterUid}`);
    if (s.partnerUid) next.add(`${s.date}_${s.partnerUid}`);
  }
  SWAPPED = next;
}
export const clearApprovedSwaps = () => { SWAPPED = new Set(); };

/* ⚠️ لا يقلب مرّتين: أي تبديل معتمد في اليوم = الفريق الآخر. تبديلان معتمدان
   لنفس الشخص في نفس اليوم (لا تمنعه القاعدة) لا يرجعانه لفريقه بصمت. */
export function isSwappedOn(emp, dateStr) {
  return employeeUidsOf(emp).some((uid) => SWAPPED.has(`${dateStr}_${uid}`));
}
