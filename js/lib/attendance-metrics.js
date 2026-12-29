/* ═══════════════════════════════════════════════════════════════════════════
   مؤشرا الحضور والانضباط — منطق نقي لا يعرف Firebase ولا الواجهة.

   Attendance Rate يجيب: هل وُجد الموظف فعلياً في يوم العمل؟
   Commitment Rate يجيب: هل كان اليوم الحاضر منضبطاً زمنياً بالكامل؟

   ⚠️ لا أوزان جزئية. اليوم المنضبط إمّا كامل أو غير منضبط، والإجازة المعتمدة
   خارج المقام. إبقاء القرار هنا يمنع كل شاشة من اختراع معنى مختلف للنسبة.
   ═══════════════════════════════════════════════════════════════════════════ */

import { tsToDate } from './format.js';

const pct = (n, d) => (d > 0 ? Math.round((n / d) * 100) : null);

/* توزيع الحالات كما يظهر في صفحة «أدائي».
   ⚠️ هذا عدٌّ للعرض فقط؛ لا يغيّر معنى الحضور أو الالتزام أدناه. إبقاؤه
   نقيّاً يمنع نسيان حالة من الرسم بينما تبقى داخلة في إجمالي الأيام. */
const DISTRIBUTION_CLASSES = ['present', 'late', 'absent', 'leave', 'missing', 'missingIn'];
export function attendanceDistribution(rows) {
  const counts = Object.fromEntries(DISTRIBUTION_CLASSES.map((cls) => [cls, 0]));
  for (const row of rows || []) {
    if (Object.hasOwn(counts, row?.cls)) counts[row.cls]++;
  }
  return {
    counts,
    total: (rows || []).length,
    counted: Object.values(counts).reduce((sum, n) => sum + n, 0)
  };
}

/* حدّا اليوم مع دعم حالة «انصراف فقط» المعلَّمة صراحةً.

   ⚠️ لا نستنتج missingIn من أي timestamp منفرد **داخل نافذة الحضور**: سجلات
   الجهاز قد تحمل بصمة واحدة هي دخول فعلي. الدليل الدلالي هو missedCheckIn
   الذي تحرسه قواعد Firestore. وإذا أضاف تصحيحٌ معتمَد وقت الدخول، يعود اليوم
   للمسار العادي.

   الاستثناء الوحيد `noValidIn` (قرار المالك ٢٠٢٦-١٢-٠٣، انظر noValidCheckIn):
   أول بصمة جاءت بعد إغلاق نافذة الحضور، فلا يمكن أن تكون دخولاً أصلاً — قرار
   ٢٠٢٦-٠٨-١٣ يمنع أي حضور بعد النافذة. كل بصمات اليوم حينها انصراف، وآخرها هو
   الخروج. */
export function dayBounds(sessions, opts = {}) {
  const ins = [], outs = [], all = [];
  for (const s of sessions || []) {
    const i = tsToDate(s?.in), o = tsToDate(s?.out);
    if (i) { ins.push(i); all.push(i); }
    if (o) { outs.push(o); all.push(o); }
  }

  const outOnly = (opts.noValidIn === true && all.length) ? all
    : (opts.missedCheckIn === true && !ins.length && outs.length) ? outs : null;
  if (outOnly) {
    const lastOut = outOnly.reduce((a, b) => (a > b ? a : b));
    return { firstIn: null, lastOut, spanSecs: 0, hasAttendanceEvidence: true };
  }

  let first = null, last = null;
  for (const t of all) {
    if (!first || t < first) first = t;
    if (!last || t > last) last = t;
  }
  return {
    firstIn: first,
    lastOut: (first && last && last > first) ? last : null,
    spanSecs: (first && last && last > first) ? (last - first) / 1000 : 0,
    hasAttendanceEvidence: !!first
  };
}

/* هل أول بصمة في اليوم جاءت بعد إغلاق نافذة الحضور؟

   ⚠️ قرار المالك ٢٠٢٦-١٢-٠٣: «أول بصمة دخول وآخر بصمة خروج» — لكن يوماً فيه
   بصمة وحدة بعد إغلاق النافذة كان يُقرأ دخولاً. جسر الجهاز يحفظ أول بصمة في
   اليوم «دخول» مهما كانت الساعة، فمن نسي الدخول وبصم ٦ المساء ظهر «دخل ٦:٠٠»
   بتأخير يوم كامل. والدمج يأخذ أبكر دخول من المصدرين، فبصمة الجهاز تغطّي
   انصراف الجوال الصحيح أيضاً.

   ⚠️ تقرأ in وout معاً لا in وحده: الجهاز يقلب الأدوار (بصمة ثانية = خروج)،
   والدمج يجمع دخول الجهاز مع خروج الجوال في جلسة واحدة. المعيار وقت البصمة
   لا الدور الذي حفظها به الجسر.

   closesAt من checkInWindow في shifts.js — نفس حدّ زرّ الجوال بالحرف، حتى لا
   يُسمح بشيء في شاشة ويُرفض في الحساب. بلا نافذة (يوم راحة) → false: يوم
   الراحة مفتوح للعمل كما هو. */
export function noValidCheckIn(sessions, closesAt) {
  if (!(closesAt instanceof Date) || Number.isNaN(closesAt.getTime())) return false;
  let first = null;
  for (const s of sessions || []) {
    for (const t of [tsToDate(s?.in), tsToDate(s?.out)]) {
      if (t && (!first || t < first)) first = t;
    }
  }
  return !!first && first > closesAt;
}

/* كل بصمات اليوم داخل هذه الدقائق = بصمة واحدة: الموظف كرّرها، أو بصم على
   الجهاز والجوال معاً. في دورة ديسمبر ٢٠٢٦ كان أطول تكرار ٣٫٧ دقيقة، وأقصر
   فترة عمل حقيقية ٨٢. */
export const LONE_PUNCH_SPAN_MIN = 10;

/* ═══ قراءة يوم الموظف — القرار الوحيد للسجلات والمسير معاً ═══

   يقرّر أي بصمات اليوم دخول وأيها خروج، ثم يعطي الحدّين من dayBounds.

   ⚠️ قرار المالك: «البصمة الوحيدة بعد وقت الدخول تنحسب خروج مع نسيان بصمة
   الدخول». كانت مربوطة بقفل التسجيل وحده، والقفل المحفوظ ٢٠:٠٠ — فمن نسي
   الدخول وبصم ١٨:٠٥ قُرئ «دخل ١٨:٠٥» وخُصم عليه أكثر من يوم غياب كامل.

   اليوم بلا دخول في حالتين:
     • بصمة وحيدة بعد حدّ السياسة، والوردية انتهت. أثناء الوردية قد يكون وصل
       متأخراً وما زال يعمل، فلا نحكم قبل نهايتها.
     • أول بصمة بعد قفل التسجيل (قرار ٢٠٢٦-١٢-٠٣، انظر noValidCheckIn).

   ⚠️ الحالة الأولى للبصمة الوحيدة فقط. من بصم ١٨:١٨ ثم ٢٢:٢٧ له دخول وخروج
   معروفان، وقراءته بلا دخول تمسح تأخيره كله (وقعت مرتين في ديسمبر ٢٠٢٦).

   ⚠️ دخول صحّحه الأدمن يبقى دخولاً مهما كان وقته. بلا هذا الشرط يصحّح دخول من
   وصل ٢ الظهر، فتقرؤه القاعدة خروجاً ويختفي تصحيحه بصمت.

   ⚠️ `strictWindow: false` يوقف الحالة الثانية، ويمرّرها المسير حين لا يوجد
   خصم معتمد: من وصل بعد القفل وله بصمة خروج داوم جزءاً معروفاً من يومه، وقراءته
   بلا دخول تُسقط تأخيره كله من الخصم. */
export function readDay(sessions, { missedCheckIn = false, gate = null,
  now = new Date(), strictWindow = true } = {}) {
  const times = [];
  for (const s of sessions || []) {
    for (const t of [tsToDate(s?.in), tsToDate(s?.out)]) if (t) times.push(t.getTime());
  }
  const first = Math.min(...times), last = Math.max(...times);
  const lone = times.length > 0 && last - first <= LONE_PUNCH_SPAN_MIN * 60000;
  const confirmedIn = (sessions || []).some((s) => s?.inAdjusted === true && tsToDate(s.in));
  const noValidIn = times.length > 0 && !!gate && !confirmedIn && (
    (lone && now >= gate.shiftEnd && first > gate.policyClosesAt.getTime())
    || (strictWindow && noValidCheckIn(sessions, gate.closesAt)));

  const day = dayBounds(sessions, { missedCheckIn, noValidIn });
  return lone && day.firstIn ? { ...day, lastOut: null, spanSecs: 0 } : day;
}

const isFullDayExcused = (r) => r?.cls === 'leave' || r?.fullDayExcused === true;
const hasEvidence = (r) => {
  if (!r) return false;
  if (typeof r.hasAttendanceEvidence === 'boolean') return r.hasAttendanceEvidence;
  return !!(r.firstIn || r.lastOut);
};
const violationMinutes = (r, preferred, fallback) => {
  const value = r?.[preferred] ?? r?.[fallback] ?? 0;
  return Number.isFinite(Number(value)) ? Math.max(0, Number(value)) : 0;
};

export function attendanceMetrics(rows) {
  const eligible = (rows || []).filter((r) => r?.cls && !isFullDayExcused(r));
  const attended = eligible.filter(hasEvidence);
  const committed = attended.filter((r) => {
    if (r.cls === 'missing' || r.cls === 'missingIn' || r.cls === 'absent') return false;
    if (r.cls === 'late') return false;
    if (violationMinutes(r, 'punctualityLateMin', 'lateMin') > 0) return false;
    if (violationMinutes(r, 'punctualityEarlyMin', 'earlyMin') > 0) return false;
    return true;
  });

  return {
    eligibleDays: eligible.length,
    attendanceDays: attended.length,
    committedDays: committed.length,
    excludedDays: (rows || []).filter(isFullDayExcused).length,
    attendanceRate: pct(attended.length, eligible.length),
    commitmentRate: pct(committed.length, eligible.length)
  };
}
