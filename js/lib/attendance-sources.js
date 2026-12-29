/* ═══════════════════════════════════════════════════════════════════════════
   توحيد مصدري الحضور على مستوى الموظف واليوم.

   السجل الموحد مشتقّ للقراءة فقط. السجلات الأصلية تبقى مستقلة لأن الجوال
   يحمل الموقع والصورة، والجهاز هو دليل البصمة الفعلية. جمع sessions كما هي
   يضاعف الساعات؛ واختيار وثيقة واحدة يفقد خروجاً موجوداً في الأخرى.
   ═══════════════════════════════════════════════════════════════════════════ */

import { tsToDate } from './format.js';
import { REMOTE_LABEL } from './geo.js';

export const PAYROLL_ATTENDANCE_SOURCE = Object.freeze({
  PHYSICAL: 'physical', MOBILE: 'mobile', BOTH: 'both'
});

const sourceOr = (config, fallback) => {
  const value = config?.attendanceSource;
  return Object.values(PAYROLL_ATTENDANCE_SOURCE).includes(value) ? value : fallback;
};

/* ⚠️ قرار المالك ٢٠٢٦-١٢-٢٩: بصمة الجوال معتمدة إثبات حضور مثل جهاز المكتب،
   فغياب الإعداد يعني المصدرين معاً. كان يعني الجهاز وحده، فمن سجّل من جواله
   حُسب غائباً في المسير وحاضراً في كل شاشة أخرى. */
export function payrollAttendanceSource(config) {
  return sourceOr(config, PAYROLL_ATTENDANCE_SOURCE.BOTH);
}

export function payrollSourceLabel(config) {
  return {
    physical: 'البصمة الفعلية', mobile: 'بصمة الجوال', both: 'كلا المصدرين'
  }[payrollAttendanceSource(config)];
}

export function payrollConfigForRun(currentConfig, run) {
  if (!run) return { ...currentConfig, attendanceSource: payrollAttendanceSource(currentConfig) };
  /* ⚠️ لقطة بلا الحقل اعتُمدت يوم كان المسير من الجهاز وحده، فتبقى كذلك.
     قراءتها بالافتراضي الجديد تُظهر فروقاً وهمية على رواتب صُرفت. */
  return { ...currentConfig, ...(run.config || {}),
    attendanceSource: sourceOr(run.config, PAYROLL_ATTENDANCE_SOURCE.PHYSICAL) };
}

export function selectPayrollAttendance(users, config, physical, mobile) {
  const source = payrollAttendanceSource(config);
  if (source === PAYROLL_ATTENDANCE_SOURCE.MOBILE) return mobile || [];
  if (source === PAYROLL_ATTENDANCE_SOURCE.BOTH) {
    return mergeAttendanceSources(users, [
      { coll: 'zkAttendance', records: physical || [] },
      { coll: 'attendance', records: mobile || [] }
    ]);
  }
  return physical || [];
}

/* القراءة الفارغة نجاح مشروع، أما رفض/فشل مصدر مطلوب فيبقى rejection ولا
   يتحول إلى []. تستعمله الشاشات التي ستعرض مؤشرات نهائية من أكثر من مصدر. */
export async function loadRequiredAttendanceSources(loaders) {
  const entries = Object.entries(loaders || {}).filter(([, load]) => typeof load === 'function');
  const values = await Promise.all(entries.map(([, load]) => load()));
  return Object.fromEntries(entries.map(([key], i) => [key, values[i]]));
}

const sessionsOfRecord = (r) => {
  if (!r) return [];
  if (Array.isArray(r.sessions)) return r.sessions;
  return r.checkIn ? [{ in: r.checkIn, out: r.checkOut || null }] : [];
};

const sourceKindOf = (value) => {
  if (value === 'zkAttendance' || value === 'device' || value === 'physical') return 'physical';
  if (value === 'attendance' || value === 'web' || value === 'mobile') return 'mobile';
  return '';
};

export function attendanceSourceLabel(kind) {
  return kind === 'physical' ? 'جهاز البصمة'
    : kind === 'mobile' ? 'الجوال'
    : kind === 'both' ? 'جهاز البصمة + الجوال' : '';
}

/* ═══ حدّا اليوم حين يكون له أكثر من سجل ═══
   أول بصمة دخول وآخر بصمة خروج. حسبة واحدة يستعملها الدمج وعمود «المصدر» في
   التقرير، وإلا ظهر وقت خروج بلا مصدره.

   ⚠️ كل مصدر يحفظ أول بصمة يراها «دخول» مهما كانت الساعة. فمن دخل بالجوال
   وطلع ببصمة الجهاز (أو العكس) له دخولان وبلا خروج، وكان الدمج يأخذ أبكرهما
   ويرمي الثاني — فيظهر «نسيان بصمة الخروج» وخروجه مسجّل فعلاً.

   ⚠️ ثلاث ساعات لا أقل: بصمة ثانية بعد ساعة أو ساعتين قد تكون وصولاً للمكتب
   بعد دخول من الجوال، وقراءتها خروجاً تخصم بقية اليوم. وفي دورة ديسمبر ٢٠٢٦
   كان أقصر دوام ضاع خروجه ٢١١ دقيقة. ما دون الحدّ يبقى يوماً بلا خروج، يراه
   الأدمن ويصحّحه.

   ⚠️ التصحيح المعتمد يغلب المصدر الآخر في الحدّين معاً: لو صحّح الأدمن دخول
   الجهاز إلى ٠٩:٣٠ وللجوال بصمة ٠٨:٥٥، فأخذُ الأبكر يُبطل تصحيحه بصمت. ولا
   يُقرأ دخول مصحَّح خروجاً. والمقارنة بحدّ السجل نفسه: تصحيح جلسة ثانية في
   اليوم لا يلغي دخول الجلسة الأولى.

   سجل واحد لا يُعاد تفسيره هنا: جلساته تبقى حرفياً (انظر الدمج أدناه). */
const LAST_IN_IS_OUT_MS = 3 * 60 * 60 * 1000;

const earlier = (a, b) => a < b;
const later = (a, b) => a > b;

function pickPunch(list, wins) {
  const corrected = list.filter((x) => x.adjusted);
  let best = null;
  for (const x of corrected.length ? corrected : list)
    if (!best || wins(x.date, best.date)) best = x;
  return best;
}

function dayBoundaries(items) {
  const ins = [], outs = [], rawIns = [];
  for (const { rec } of items) {
    let recIn = null, recOut = null;
    for (const s of sessionsOfRecord(rec)) {
      const i = tsToDate(s?.in), o = tsToDate(s?.out);
      if (i) {
        const x = { raw: s.in, date: i, adjusted: s.inAdjusted === true };
        if (!recIn || i < recIn.date) recIn = x;
        if (!x.adjusted) rawIns.push(x);
      }
      if (o && (!recOut || o > recOut.date))
        recOut = { raw: s.out, date: o, adjusted: s.outAdjusted === true };
    }
    if (recIn) ins.push(recIn);
    if (recOut) outs.push(recOut);
  }

  const firstIn = pickPunch(ins, earlier);
  const lastOut = pickPunch(outs, later);
  const lastIn = pickPunch(rawIns, later);
  const lastInIsOut = items.length > 1 && !lastOut?.adjusted && !!lastIn
    && lastIn.date - firstIn.date >= LAST_IN_IS_OUT_MS
    && (!lastOut || lastIn.date > lastOut.date);
  return { firstIn, lastOut: lastInIsOut ? lastIn : lastOut };
}

/* مصدر كل حدّ لا مصدر اليوم كله. في التقرير المدموج قد يأتي الدخول الأبكر
   من الجهاز والخروج الأحدث من الجوال، لذلك لا تكفي قيمة source='combined'.
   نقرأ السجلات التي حفظها mergeAttendanceSources للتدقيق، بلا إعادة دمج أو
   تغيير أي بصمة. وعند التطابق الحقيقي نذكر المصدرين بدلاً من اختيار أحدهما
   اعتباطاً.

   ⚠️ الحدّان يأتيان من صفّ اليوم المحسوب لا من الدمج: بصمة وحيدة بعد إغلاق
   نافذة الحضور محفوظة «دخولاً» ويقرؤها اليوم خروجاً، فمصدرها كان يُنسب لدخول
   غير موجود ويبقى الخروج بلا مصدر. */
export function attendanceBoundarySources(record, { firstIn = null, lastOut = null } = {}) {
  const kindAt = (date) => {
    const kinds = new Set(punchesAt(record, date).map((p) => sourceKindOf(p.coll)));
    return kinds.has('physical') && kinds.has('mobile') ? 'both'
      : kinds.has('physical') ? 'physical' : kinds.has('mobile') ? 'mobile' : '';
  };
  return { inSource: kindAt(firstIn), outSource: kindAt(lastOut) };
}

/* UID السجل الخام المقصود، لا UID الوثيقة الموحّدة. الدمج يطبع employeeUid
   إلى الحالي، لكن طلب التصحيح يجب أن يبقى فوق سجل المصدر التاريخي نفسه. */
export function sourceRecordUid(record, coll = 'zkAttendance') {
  const raw = Array.isArray(record?.__sourceRecords) ? record.__sourceRecords : [];
  const exact = raw.find((item) => item?.coll === coll && item?.rec?.employeeUid);
  if (exact) return exact.rec.employeeUid;
  const any = raw.find((item) => item?.rec?.employeeUid);
  return any?.rec?.employeeUid || record?.employeeUid || '';
}

/* أيّ جلسة يُكتب فيها «دخول» مُصحَّح ليوم نسيان بصمة الحضور (رقم من الصفر).

   ⚠️ قرار ٢٠٢٦-١٢-٠٣: جسر الجهاز يحفظ بصمة الخروج الوحيدة في خانة `in`.
   تصحيحٌ على الجلسة ٠ يكتب فوقها فيمسح وقت الخروج الحقيقي، ويتحوّل اليوم من
   «نسيان دخول» إلى «نسيان خروج». لذلك يُكتب الدخول في أول جلسة خانة دخولها
   فارغة، وإلا في جلسة جديدة — ويبقى للمسير أول بصمة وآخرها.

   التصحيح يُكتب على zkAttendance (انظر requests.js)، فالفهرس يُقرأ من سجل
   الجهاز الخام لا من السجل المدمج الذي تُعاد فيه بناء الجلسات. */
export function missingInSlot(record, coll = 'zkAttendance') {
  const raw = Array.isArray(record?.__sourceRecords) ? record.__sourceRecords : [];
  return emptyInSlot(raw.length ? (raw.find((x) => x?.coll === coll)?.rec || null) : record);
}

function emptyInSlot(rec) {
  const sessions = sessionsOfRecord(rec);
  const empty = sessions.findIndex((x) => !tsToDate(x?.in));
  return Math.min(11, empty >= 0 ? empty : sessions.length);
}

const sourceRecordsOf = (record) =>
  Array.isArray(record?.__sourceRecords) && record.__sourceRecords.length
    ? record.__sourceRecords
    : record ? [{ coll: record.source || '', rec: record }] : [];

/* ═══ من أين جاءت البصمة ═══
   اليوم الموحّد يعرض وقتين، والأدمن يحتاج أن يعرف أين سُجّل كل واحد: الجهاز،
   أو الجوال وفي أي موقع. فنرجع من الوقت المعروض إلى الجلسة الخام التي حملته.

   ⚠️ بالوقت لا بالدور: الخروج قد يكون محفوظاً «دخولاً» في مصدره. وعند تطابق
   المصدرين يُقدَّم الجوال لأنه وحده يحمل موقعاً وصورة. */
export function punchesAt(record, date) {
  const at = tsToDate(date)?.getTime();
  if (at == null) return [];
  return dayPunches(record).filter((p) => p.date.getTime() === at)
    .sort((a, b) => (sourceKindOf(a.coll) === 'mobile' ? 0 : 1) - (sourceKindOf(b.coll) === 'mobile' ? 0 : 1));
}

/* كل بصمات اليوم الخام من المصدرين بترتيب وقتها. */
export function dayPunches(record) {
  const out = [];
  for (const { coll, rec } of sourceRecordsOf(record)) {
    sessionsOfRecord(rec).forEach((session, sessionIdx) => {
      for (const field of ['in', 'out']) {
        const date = tsToDate(session?.[field]);
        if (date) out.push({ coll, rec, sessionIdx, field, session, date });
      }
    });
  }
  return out.sort((a, b) => a.date - b.date);
}

export function punchPlace(punch) {
  if (!punch) return null;
  const { coll, rec, session, field } = punch;
  const kind = sourceKindOf(coll);
  const base = { kind, source: attendanceSourceLabel(kind),
    adjusted: session?.[field + 'Adjusted'] === true };
  if (kind !== 'mobile') return { ...base, place: '', outside: false, loc: null, dist: null, photo: false };
  const place = session?.[field + 'BranchName'] || rec?.branchName || '';
  return { ...base, place, outside: place === REMOTE_LABEL,
    loc: session?.[field + 'Loc'] || null,
    dist: session?.[field + 'Dist'] ?? null,
    photo: session?.[field + 'Photo'] === true };
}

/* نص واحد لمكان البصمة — في الجدول والإكسل. */
export function punchPlaceText(punch) {
  const p = punchPlace(punch);
  return p ? [p.source, p.place].filter(Boolean).join(' — ') : '';
}

/* ═══ أين يُكتب تصحيح يوم موحّد ═══
   التصحيح يُحفظ على جلسة في مصدرها لا على اليوم المشتقّ. فالحدّ الموجود يُصحَّح
   في جلسته نفسها، والخروج الناقص يُكتب على جلسة الدخول.

   ⚠️ الدخول الناقص في أول خانة فارغة لا فوق الجلسة: بصمة الجهاز الوحيدة محفوظة
   «دخولاً» وهي الخروج الفعلي، والكتابة فوقها تمسحه (انظر missingInSlot). */
export function correctionTarget(record, field, { firstIn = null, lastOut = null } = {}) {
  const slot = (p, sessionIdx = p.sessionIdx) => ({ coll: p.coll, rec: p.rec, sessionIdx });
  const own = punchesAt(record, field === 'in' ? firstIn : lastOut)[0];
  if (own) return slot(own);
  const other = punchesAt(record, field === 'in' ? lastOut : firstIn)[0];
  if (!other) return null;
  return field === 'out' ? slot(other) : slot(other, emptyInSlot(other.rec));
}

/* صفوف العرض التفصيلي: كل جلسة كما سجّلها مصدرها، بلا دمج. `uid` هو الهوية
   الموحّدة حتى لا يختفي سجل حساب سابق عند الفرز بالموظف. */
export function sourceSessionRows(records) {
  const rows = [];
  for (const day of records || []) {
    for (const { coll, rec } of sourceRecordsOf(day)) {
      const sessions = sessionsOfRecord(rec);
      if (!sessions.length) rows.push({ uid: day.employeeUid, coll, r: rec, idx: 0, s: null });
      sessions.forEach((s, idx) => rows.push({ uid: day.employeeUid, coll, r: rec, idx, s }));
    }
  }
  const at = (x) => (tsToDate(x.s?.in) || tsToDate(x.s?.out))?.getTime() || 0;
  return rows.sort((a, b) =>
    (a.r.employeeName || '').localeCompare(b.r.employeeName || '')
    || a.r.date.localeCompare(b.r.date) || at(a) - at(b));
}

/* حالة الحضور الحيّ ودلالة مصدره — نقيّة ولا تعرف Dashboard أو DOM.

   ⚠️ `both` لا تُستنتج من كون السجل `combined`: لا يدخل المصدر إلا إذا كان
   له record خام لليوم نفسه وفيه دخول صالح فعلاً. Record فارغ من أحد المصدرين
   لا يحوّل «بصمة» إلى «بصمة + جوال».

   ⚠️ تعريف «داخل الآن» يبقى مطابقاً للسلوك القائم: وجود جلسة ذات دخول صالح
   بلا خروج. عند بيانات متناقضة (أكثر من جلسة مفتوحة مثلاً) لا نزاوج ولا نخترع
   خروجاً؛ نبقيه داخل العمل كما كان `workedSecs()` يفعل، ونأخذ بداية آخر جلسة
   في السجل كما كانت `todayAttendance()` تفعل. */
export function liveAttendanceInfo(record) {
  if (!record) return { open: false, since: null, sourceKind: '', sourceLabel: '' };

  const sessions = sessionsOfRecord(record);
  const open = sessions.some((s) => !!tsToDate(s?.in) && !tsToDate(s?.out));
  const since = open && sessions.length ? tsToDate(sessions[sessions.length - 1]?.in) : null;

  const raw = Array.isArray(record.__sourceRecords) && record.__sourceRecords.length
    ? record.__sourceRecords
    : [{ coll: record.source || '', rec: record }];
  const kinds = new Set();
  for (const item of raw) {
    const rec = item?.rec;
    if (!rec || rec.date !== record.date) continue;
    if (!sessionsOfRecord(rec).some((s) => !!tsToDate(s?.in))) continue;
    const kind = sourceKindOf(item.coll || rec.source || '');
    if (kind) kinds.add(kind);
  }

  const sourceKind = kinds.has('physical') && kinds.has('mobile') ? 'both'
    : kinds.has('physical') ? 'physical'
    : kinds.has('mobile') ? 'mobile' : '';
  const sourceLabel = sourceKind === 'both' ? 'بصمة + جوال'
    : sourceKind === 'physical' ? 'بصمة'
    : sourceKind === 'mobile' ? 'جوال' : '';
  return { open, since, sourceKind, sourceLabel };
}

const aliasesOf = (users) => {
  const out = new Map();
  for (const u of users || []) {
    if (!u?.id) continue;
    out.set(u.id, u.id);
    for (const old of u.previousUids || []) if (old) out.set(old, u.id);
  }
  return out;
};

export function mergeAttendanceSources(users, sourceGroups) {
  const aliases = aliasesOf(users);
  const byDay = new Map();

  for (const group of sourceGroups || []) {
    for (const rec of group?.records || []) {
      if (!rec?.employeeUid || !rec?.date) continue;
      const canonicalUid = aliases.get(rec.employeeUid) || rec.employeeUid;
      const key = canonicalUid + '_' + rec.date;
      const cur = byDay.get(key) || { canonicalUid, date: rec.date, records: [] };
      cur.records.push({ coll: group.coll || rec.source || '', rec });
      byDay.set(key, cur);
    }
  }

  return [...byDay.values()].map(({ canonicalUid, date, records }) => {
    /* مصدر واحد لا يحتاج دمجاً: إبقاء sessions حرفياً يحفظ الفواصل والجلسة
       المفتوحة والشكل القديم. إعادة بنائه بلا داعٍ تغيّر السلوك القائم. */
    if (records.length === 1) {
      const { coll, rec } = records[0];
      return {
        ...rec,
        id: canonicalUid + '_' + date,
        employeeUid: canonicalUid,
        source: coll || rec.source || '',
        __sources: [coll || rec.source || ''].filter(Boolean),
        __sourceRecords: records
      };
    }

    const { firstIn, lastOut } = dayBoundaries(records);

    const preferred = records.find((x) => x.rec.employeeUid === canonicalUid)?.rec || records[0].rec;
    const missedCheckIn = records.some(({ rec }) => rec.missedCheckIn === true);
    const sessions = firstIn ? [{
      in: firstIn.raw,
      out: lastOut && lastOut.date > firstIn.date ? lastOut.raw : null,
      /* يبقى الوسم بعد الدمج: readDay لا تقرأ دخولاً مصحَّحاً خروجاً. */
      ...(firstIn.adjusted ? { inAdjusted: true } : {}),
      source: records.length > 1 ? 'combined' : (records[0].coll || preferred.source || '')
    }] : (missedCheckIn && lastOut ? [{
      in: null, out: lastOut.raw, source: records.length > 1 ? 'combined' : records[0].coll
    }] : []);

    return {
      ...preferred,
      id: canonicalUid + '_' + date,
      employeeUid: canonicalUid,
      date,
      source: records.length > 1 ? 'combined' : (records[0].coll || preferred.source || ''),
      sessions,
      ...(missedCheckIn ? { missedCheckIn: true } : {}),
      __sources: [...new Set(records.map((x) => x.coll).filter(Boolean))],
      __sourceRecords: records
    };
  }).sort((a, b) => a.employeeUid.localeCompare(b.employeeUid) || a.date.localeCompare(b.date));
}
