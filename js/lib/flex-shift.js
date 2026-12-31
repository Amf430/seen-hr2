/* ═══════════════════════════════════════════════════════════════════════════
   حساب يوم الدوام المرن + بدل راحة الأسبوع — منطق نقي.

   قرار المالك ٢٠٢٦-١٢-٣١ للمبيعات:
     • اليوم من أول بصمة لآخر بصمة، والمطلوب ساعات الوردية لا وقت بدايتها.
     • من أسبوعه مسائي وحضر الصبح دوامه دوام الصباحي (بساعة البريك).
     • من داوم يوم راحته (الجمعة) فاليوم الذي يليه بدلٌ عنه.

   ⚠️ السجلات والمسير يستدعيان هذه الدوال نفسها. حسبتان للنقص تعنيان رقمين
   مختلفين لنفس الموظف، والموظف يُخصم على واحد منهما.

   ⚠️ وردية بلا `flex` تمر على الدوال الثابتة كما كانت بالحرف: dayWindow ترجع
   shiftWindowFor، وdayWorkTime تنادي permissionWorkTime بنفس معاملاتها.
   ═══════════════════════════════════════════════════════════════════════════ */

import { ymd, hmToDate, AR_DAYS } from './dates.js';
import { tsToDate } from './format.js';
import { shiftHours, shiftWindowFor, planById, shiftPlansOf, isFlexPlan, FLEX_OPENS_AT } from './shifts.js';
import { permissionWorkTime, permissionInterval, approvedTimePermissions,
         mergeIntervals } from './permission-work-time.js';

const DAY_MS = 86400000;

/* الدقيقة كما تظهر على الشاشة. الموظف يقرأ ٩:١٢ إلى ١٨:٠٥ ويطرح بنفسه، ورقم
   محسوب بالثواني يخالفه دقيقةً بلا سبب ظاهر. */
const minuteOf = (d) => (d ? new Date(Math.floor(d.getTime() / 60000) * 60000) : null);
const secsOf = (list) => list.reduce((n, x) => n + (x.end - x.start) / 1000, 0);

/* وردية اليوم بعد معرفة أول بصمة — تتغيّر فقط لمن أسبوعه مسائي وحضر الصبح. */
export function shiftForPunch(base, shift, firstIn) {
  const early = shift?.flex?.early;
  if (!early || !firstIn || !(firstIn < hmToDate(base, early.before))) return shift;
  return { ...shift, type: early.type, start: early.start, end: early.end,
    planId: early.planId, planName: early.planName, exLabel: 'خطة ' + early.planName, flex: {} };
}

/* حدّا اليوم الذي يُحاسَب عليه الموظف.
   المرن بعد أول بصمة: من بصمته ولمدة ساعات ورديته. وقبلها الوردية نفسها —
   لا بصمة نقيس منها، والغياب يُحكم به عند نهايتها. */
export function dayWindow(base, shift, firstIn) {
  const win = shiftWindowFor(base, shift);
  if (!win || !shift.flex || !firstIn) return win;
  const start = minuteOf(firstIn);
  return { start, end: new Date(start.getTime() + shiftHours(shift) * 3600000) };
}

/* أثر الدوام والاستئذان على اليوم، بنفس شكل permissionWorkTime.

   ⚠️ نقص المرن يخرج في lateUncoveredSecs لا في خانة رابعة: هو الدقائق الخاضعة
   للخصم في الملفات التي اعتمدها المالك، وكل شاشة ومسير يقرأ هذه الخانة أصلاً.

   ⚠️ الاستئذان يُحسب خارج فترة وجوده فقط. ساعةُ استئذان وهو موجود لا تزيده،
   لأن اليوم كله محسوب من أول بصمة لآخرها. */
export function dayWorkTime({ base, shift, window: win, ...args }) {
  if (!shift?.flex) {
    return permissionWorkTime({ ...args,
      shiftStart: win ? win.start : null, shiftEnd: win ? win.end : null });
  }
  const { requests, employee, dateStr, firstIn, lastOut, baseSecs = 0 } = args;
  const approved = approvedTimePermissions(requests, employee, dateStr);
  const plan = shiftWindowFor(base, shift);
  const inAt = minuteOf(firstIn), outAt = minuteOf(lastOut);

  /* الإطار أوسع من الوردية: من دخل ١١ دوامه إلى ٨ المساء، واستئذانُه من ٦ إلى ٨
     يقع بعد نهاية وردية الخطة ويغطّيه فعلاً. */
  const frameStart = new Date(Math.min(...[plan.start, inAt].filter(Boolean)));
  const frameEnd = new Date(Math.max(...[plan.end, win?.end, outAt].filter(Boolean)));
  const coveredIntervals = mergeIntervals(approved
    .map((p) => permissionInterval(p, frameStart, frameEnd)).filter(Boolean));

  let creditedSecs = 0, shortSecs = 0;
  if (inAt && outAt && outAt > inAt) {
    const present = [{ start: inAt, end: outAt }];
    const missing = Math.max(0, shiftHours(shift) * 3600 - secsOf(present));
    const outside = secsOf(mergeIntervals([...present, ...coveredIntervals])) - secsOf(present);
    creditedSecs = Math.min(missing, outside);
    shortSecs = missing - creditedSecs;
  }
  const secs = Math.max(0, Number(baseSecs) || 0);
  return {
    approved, coveredIntervals,
    actualIn: firstIn || null, actualOut: lastOut || null, effectiveOut: lastOut || null,
    actualSecs: secs, effectiveSecs: secs + creditedSecs, creditedSecs,
    lateCoveredSecs: creditedSecs, lateUncoveredSecs: shortSecs,
    earlyCoveredSecs: 0, earlyUncoveredSecs: 0,
    midGapSecs: 0, midCoveredSecs: 0, midUncoveredSecs: 0,
    usesCompletedSessions: false, midFallback: false, adjusted: creditedSecs > 0
  };
}

/* ═══ بدل الراحة ═══

   من داوم يوم راحة خطته، فاليوم الذي بعده بدلٌ عنه: لا غياب ولا نقص. والجمعة
   المجدولة بلا بصمة لا تُحسب عليه — هي يوم راحة في خطته أصلاً.

   → اسم اليوم الذي داومه، أو '' إن لم يكن اليوم بدلاً.
   sessionsOn(dateStr) تعطي جلسات الموظف في يوم.

   ⚠️ بصمة قبل السادسة لا تثبت دوام الجمعة: هي انصراف متأخر من سهرة الخميس،
   واحتسابُها يعطيه سبتاً لم يستحقه. */
export function restWorkedBefore(base, shift, sessionsOn) {
  if (!shift?.flex) return '';
  const prev = new Date(base.getTime()); prev.setDate(prev.getDate() - 1);
  if (planById(shift.planId)?.days?.[prev.getDay()]?.type !== 'off') return '';
  const from = hmToDate(prev, FLEX_OPENS_AT);
  const worked = (sessionsOn(ymd(prev)) || []).some((s) =>
    [tsToDate(s?.in), tsToDate(s?.out)].some((t) => t && t >= from));
  return worked ? AR_DAYS[prev.getDay()] : '';
}

/* مدى جلب السجلات لحساب دورة.

   ⚠️ بدل الراحة يحتاج يوم الجمعة ولو وقع في الدورة السابقة: دورة تبدأ السبت
   ٢٦ لا تجلب جمعة ٢٥، فيظهر من داومها غائباً في أول يوم من شهره. اليوم الزائد
   يُجلب فقط حين يسبق بدايةَ الدورة يومُ راحة في خطة مرنة، وإلا رجعت الدورة
   نفسها — لا قراءة زائدة ولا تغيّر لمن لا خطة مرنة عنده. */
export function attendanceFetchRange(cycle) {
  const prev = new Date(cycle.start.getTime() - DAY_MS);
  const needed = shiftPlansOf().some((p) => isFlexPlan(p) && ymd(cycle.start) >= p.flex.from
    && p.days?.[prev.getDay()]?.type === 'off');
  return needed ? { ...cycle, start: prev } : cycle;
}
