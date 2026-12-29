import {
  PAYROLL_ATTENDANCE_SOURCE, mergeAttendanceSources, payrollAttendanceSource,
  payrollConfigForRun, selectPayrollAttendance, liveAttendanceInfo, sourceRecordUid, missingInSlot,
  loadRequiredAttendanceSources, attendanceBoundarySources, attendanceSourceLabel,
  punchesAt, dayPunches, punchPlace, punchPlaceText, correctionTarget, sourceSessionRows
} from '../js/lib/attendance-sources.js';
import {
  applyAllAttendanceAdjustments, adjustedPayrollAttendance, adjustedUnifiedAttendance,
  missingPunchPenaltyState, penaltyTarget, validMissingPunchPenalty
} from '../js/lib/attendance-pipeline.js';
import { payrollRowsForView, payrollRowForEmployee, payrollTotals } from '../js/lib/payroll-view.js';
import { readFileSync } from 'node:fs';

let pass = 0, fail = 0;
const eq = (name, expected, actual) => {
  const e = JSON.stringify(expected), a = JSON.stringify(actual);
  if (e === a) { pass++; console.log(`  \x1b[32m✓\x1b[0m ${name}`); }
  else { fail++; console.log(`  \x1b[31m✗\x1b[0m ${name}\n      توقّعنا ${e}\n      وجاء   ${a}`); }
};
const at = (hm) => new Date(`2026-08-18T${hm}:00`);
const rec = (uid, source, sessions, over = {}) => ({
  id: `${uid}_2026-08-18`, employeeUid: uid, employeeName: 'سالم',
  date: '2026-08-18', source, sessions, ...over
});
const users = [{ id: 'newUid', previousUids: ['oldUid'], name: 'سالم' }];
const sourcesOf = (day) => attendanceBoundarySources(day,
  { firstIn: day.sessions[0].in, lastOut: day.sessions[0].out });

console.log('\n\x1b[1m═══ عقد وحدات تصحيحات الحضور ═══\x1b[0m');
const adjustmentModule = readFileSync(
  new URL('../js/lib/adjustments.js', import.meta.url), 'utf8'
);
const employeeHome = readFileSync(
  new URL('../js/pages/home-employee.js', import.meta.url), 'utf8'
);
eq('رئيسية الموظف لا تستورد adjustmentsForUsers بلا export مطابق', true,
  /import\s*\{[^}]*\badjustmentsForUsers\b[^}]*\}\s*from\s*['"]\.\.\/lib\/adjustments\.js['"]/.test(employeeHome)
  && /export\s+async\s+function\s+adjustmentsForUsers\s*\(/.test(adjustmentModule));

console.log('\n\x1b[1m═══ توحيد مصدري الحضور ═══\x1b[0m');

let out = mergeAttendanceSources(users, [{ coll: 'zkAttendance', records: [
  rec('newUid', 'device', [{ in: at('08:00'), out: at('16:00') }])
]}]);
eq('مصدر واحد يبقى يوماً واحداً', 1, out.length);
eq('مصدر واحد يحتفظ بحدّيه', ['08:00', '16:00'],
   [out[0].sessions[0].in.toTimeString().slice(0, 5), out[0].sessions[0].out.toTimeString().slice(0, 5)]);
const split = rec('newUid', 'device', [
  { in: at('08:00'), out: at('12:00') }, { in: at('13:00'), out: null }
]);
out = mergeAttendanceSources(users, [{ coll: 'zkAttendance', records: [split] }]);
eq('مصدر واحد يحتفظ بجلساته بلا إعادة بناء', 2, out[0].sessions.length);
eq('والجلسة المفتوحة تبقى مفتوحة', null, out[0].sessions[1].out);

out = mergeAttendanceSources(users, [
  { coll: 'zkAttendance', records: [rec('newUid', 'device', [{ in: at('07:55'), out: at('15:50') }])] },
  { coll: 'attendance', records: [rec('newUid', 'web', [{ in: at('08:20'), out: at('16:10') }])] }
]);
eq('المصدران لا يصيران يومين', 1, out.length);
eq('الدخول الأبكر والخروج الأحدث يكتملان من المصدرين', ['07:55', '16:10'],
   [out[0].sessions[0].in.toTimeString().slice(0, 5), out[0].sessions[0].out.toTimeString().slice(0, 5)]);
eq('هوية المصدر المركبة معلنة', ['zkAttendance', 'attendance'], out[0].__sources);
eq('السجلات الخام محفوظة للتدقيق', 2, out[0].__sourceRecords.length);
eq('التقرير يحفظ مصدر الدخول الأبكر والخروج الأحدث كلٌ على حدة',
   { inSource:'physical', outSource:'mobile' }, sourcesOf(out[0]));
eq('تسميات مصادر التقرير إدارية وواضحة', ['جهاز البصمة','الجوال'],
   ['physical','mobile'].map(attendanceSourceLabel));

out = mergeAttendanceSources(users, [
  { coll: 'zkAttendance', records: [rec('newUid', 'device', [{ in: at('08:10'), out: at('17:10') }])] },
  { coll: 'attendance', records: [rec('newUid', 'web', [{ in: at('08:00'), out: at('17:00') }])] }
]);
eq('الدخول من الجوال والخروج من الجهاز يُنسبان إلى مصدريهما',
   { inSource:'mobile', outSource:'physical' }, sourcesOf(out[0]));

out = mergeAttendanceSources(users, [
  { coll: 'zkAttendance', records: [rec('newUid', 'device', [{ in: at('08:00'), out: at('17:00') }])] },
  { coll: 'attendance', records: [rec('newUid', 'web', [{ in: at('08:00'), out: at('17:00') }])] }
]);
eq('تطابق الوقت لا يكرر اليوم ويثبت المصدرين للحدين',
   { rows:1, inSource:'both', outSource:'both' }, {
     rows:out.length, ...sourcesOf(out[0])
   });

out = mergeAttendanceSources(users, [
  { coll: 'zkAttendance', records: [rec('oldUid', 'device', [{ in: at('08:00'), out: null }])] },
  { coll: 'attendance', records: [rec('newUid', 'web', [{ in: at('08:05'), out: at('16:00') }])] }
]);
eq('UID القديم والحالي يندمجان تحت الهوية الحالية', ['newUid', 1], [out[0].employeeUid, out.length]);
eq('خروج المصدر الآخر يكمل الجلسة المفتوحة', '16:00', out[0].sessions[0].out.toTimeString().slice(0, 5));
eq('تصحيح المصدر الفعلي يحتفظ بـUID السجل التاريخي', 'oldUid',
   sourceRecordUid(out[0], 'zkAttendance'));
eq('ولا يأخذ UID الجوال الحالي بدلاً منه', 'newUid',
   sourceRecordUid(out[0], 'attendance'));

out = mergeAttendanceSources(users, [{ coll: 'attendance', records: [{
  employeeUid: 'newUid', date: '2026-08-18', checkIn: at('09:00'), checkOut: at('17:00')
}] }]);
eq('الشكل القديم checkIn/checkOut يبقى بلا إعادة كتابة', ['09:00', '17:00'],
   [out[0].checkIn.toTimeString().slice(0, 5), out[0].checkOut.toTimeString().slice(0, 5)]);

out = mergeAttendanceSources(users, [
  { coll: 'zkAttendance', records: [rec('newUid', 'device', [])] },
  { coll: 'attendance', records: [rec('newUid', 'web', [{ in: at('08:10'), out: null }])] }
]);
eq('سجل فارغ لا يهزم دخولاً صالحاً', '08:10', out[0].sessions[0].in.toTimeString().slice(0, 5));
eq('بلا خروج تبقى الجلسة مفتوحة', null, out[0].sessions[0].out);

out = mergeAttendanceSources(users, [
  { coll: 'attendance', records: [rec('newUid', 'web',
    [{ in: null, out: at('16:00') }], { missedCheckIn: true })] },
  { coll: 'zkAttendance', records: [rec('newUid', 'device', [])] }
]);
eq('دمج المصدرين يحفظ دليل الخروج المعلّم', [true, null, '16:00'],
   [out[0].missedCheckIn, out[0].sessions[0].in,
    out[0].sessions[0].out.toTimeString().slice(0, 5)]);

console.log('\n\x1b[1m═══ خروج محفوظ «دخول» في المصدر الآخر ═══\x1b[0m');
{
  const zkR = (sessions, over) => ({ coll: 'zkAttendance', records: [rec('newUid', 'device', sessions, over)] });
  const webR = (sessions, over) => ({ coll: 'attendance', records: [rec('newUid', 'web', sessions, over)] });
  const hm = (d) => d ? d.toTimeString().slice(0, 5) : null;
  const day = (...groups) => mergeAttendanceSources(users, groups)[0];
  const bounds = (d) => [hm(d.sessions[0].in), hm(d.sessions[0].out)];

  let d = day(zkR([{ in: at('18:05'), out: null }]), webR([{ in: at('09:00'), out: null }]));
  eq('دخل بالجوال وطلع من الجهاز → الخروج يُحفظ', ['09:00', '18:05'], bounds(d));
  eq('ومصدر كل حدّ صحيح في التقرير', { inSource: 'mobile', outSource: 'physical' }, sourcesOf(d));
  eq('ولا يبقى «داخل الآن» بعد خروجه', false, liveAttendanceInfo(d).open);
  eq('وجلسة واحدة لا جلستان', 1, d.sessions.length);
  eq('والسجل الخام لم يُلمس', null, d.__sourceRecords[0].rec.sessions[0].out);

  d = day(zkR([{ in: at('09:00'), out: null }]), webR([{ in: at('18:05'), out: null }]));
  eq('والعكس: دخل من الجهاز وطلع بالجوال', ['09:00', '18:05'], bounds(d));
  eq('ومصدراه معكوسان', { inSource: 'physical', outSource: 'mobile' }, sourcesOf(d));

  d = day(zkR([{ in: at('09:04'), out: null }]), webR([{ in: at('09:00'), out: null }]));
  eq('بصمتان عند الوصول بينهما دقائق ليستا خروجاً', ['09:00', null], bounds(d));
  eq('ويبقى داخل العمل', true, liveAttendanceInfo(d).open);
  eq('ولا مصدر لخروج غير موجود', '', sourcesOf(d).outSource);

  d = day(zkR([{ in: at('11:59'), out: null }]), webR([{ in: at('09:00'), out: null }]));
  eq('وصول للمكتب قبل ثلاث ساعات ليس خروجاً', ['09:00', null], bounds(d));
  d = day(zkR([{ in: at('12:00'), out: null }]), webR([{ in: at('09:00'), out: null }]));
  eq('وعند الثلاث ساعات تماماً يصير خروجاً', ['09:00', '12:00'], bounds(d));

  d = day(zkR([{ in: at('13:00'), out: at('18:00') }]), webR([{ in: at('09:00'), out: null }]));
  eq('خروج حقيقي أحدث يغلب بصمة وسط الدوام', ['09:00', '18:00'], bounds(d));
  d = day(zkR([{ in: at('18:05'), out: null }]), webR([{ in: at('09:00'), out: at('13:00') }]));
  eq('آخر بصمة تغلب خروجاً أقدم في المصدر الآخر', ['09:00', '18:05'], bounds(d));
  eq('ومصدرها هو المصدر الأحدث وحده', 'physical', sourcesOf(d).outSource);

  d = day(zkR([{ in: at('18:05'), out: at('17:30'), outAdjusted: true }]), webR([{ in: at('09:00'), out: null }]));
  eq('خروج صحّحه الأدمن لا تزيحه بصمة خام أحدث', ['09:00', '17:30'], bounds(d));
  d = day(zkR([{ in: at('13:00'), out: null, inAdjusted: true }]), webR([{ in: at('09:00'), out: null }]));
  eq('ودخول مصحَّح لا يُقرأ خروجاً، ويغلب الدخول الخام', ['13:00', null], bounds(d));

  d = day(zkR([{ in: at('09:30'), out: at('18:00'), inAdjusted: true }]), webR([{ in: at('08:55'), out: at('18:10') }]));
  eq('دخول صحّحه الأدمن لا يزيحه دخول خام أبكر في المصدر الآخر', ['09:30', '18:10'], bounds(d));
  d = day(zkR([{ in: at('09:00'), out: at('17:30'), outAdjusted: true }]), webR([{ in: at('09:02'), out: at('18:10') }]));
  eq('ولا خروجه خروج خام أحدث', ['09:00', '17:30'], bounds(d));
  d = day(zkR([{ in: at('08:00'), out: at('12:00') }, { in: at('13:05'), out: at('17:00'), inAdjusted: true }]),
    webR([{ in: at('07:55'), out: null }]));
  eq('تصحيح جلسة ثانية لا يلغي دخول أول اليوم', ['07:55', '17:00'], bounds(d));

  d = mergeAttendanceSources(users, [{ coll: 'zkAttendance', records: [
    rec('oldUid', 'device', [{ in: at('09:43'), out: null }]),
    rec('newUid', 'device', [{ in: at('20:14'), out: null }])
  ] }])[0];
  eq('سجلّا جهاز بهويتين لنفس الموظف يكتملان', ['09:43', '20:14'], bounds(d));

  d = day(zkR([{ in: at('09:00'), out: null }, { in: at('18:00'), out: null }]));
  eq('سجل واحد تبقى جلساته حرفياً', [2, null], [d.sessions.length, d.sessions[1].out]);
}

console.log('\n\x1b[1m═══ أين سُجّلت كل بصمة، وأين يُكتب تصحيحها ═══\x1b[0m');
{
  const zkRec = (sessions, uid = 'newUid') => rec(uid, 'device', sessions);
  const webRec = (sessions, over) => rec('newUid', 'web', sessions, over);
  const merge = (zk, web) => mergeAttendanceSources(users, [
    { coll: 'zkAttendance', records: zk }, { coll: 'attendance', records: web }]);
  const slot = (t) => t && [t.coll, t.sessionIdx, t.rec.employeeUid];
  const loc = { lat: 24.7, lng: 46.6 };

  let d = merge([zkRec([{ in: at('18:05'), out: null }])],
    [webRec([{ in: at('09:00'), out: null, inLoc: loc, inDist: 40, inBranchName: 'المكتب', inPhoto: true }])])[0];
  let b = { firstIn: at('09:00'), lastOut: at('18:05') };
  eq('الدخول من الجوال بمكانه', 'الجوال — المكتب', punchPlaceText(punchesAt(d, b.firstIn)[0]));
  eq('ومعه الموقع والمسافة والصورة', [loc, 40, true, false],
     (({ loc: l, dist, photo, outside }) => [l, dist, photo, outside])(punchPlace(punchesAt(d, b.firstIn)[0])));
  eq('والخروج من الجهاز رغم أنه محفوظ «دخولاً»', 'جهاز البصمة', punchPlaceText(punchesAt(d, b.lastOut)[0]));
  eq('وكل بصمات اليوم مرتّبة بوقتها', ['mobile:09:00', 'physical:18:05'],
     dayPunches(d).map((p) => punchPlace(p).kind + ':' + p.date.toTimeString().slice(0, 5)));
  eq('تصحيح الدخول على جلسة الجوال', ['attendance', 0, 'newUid'], slot(correctionTarget(d, 'in', b)));
  eq('وتصحيح الخروج على جلسة الجهاز', ['zkAttendance', 0, 'newUid'], slot(correctionTarget(d, 'out', b)));

  d = merge([], [webRec([{ in: at('09:00'), out: null, inBranchName: 'عن بُعد', inLoc: loc }])])[0];
  eq('من سجّل بعيداً عن الفروع يظهر خارج النطاق', true, punchPlace(punchesAt(d, at('09:00'))[0]).outside);
  eq('خروج ناقص يُكتب على جلسة الدخول', ['attendance', 0, 'newUid'],
     slot(correctionTarget(d, 'out', { firstIn: at('09:00') })));

  d = merge([zkRec([{ in: at('18:00'), out: null }])], [])[0];
  eq('⚠️ دخول ناقص لا يُكتب فوق بصمة الخروج الوحيدة', ['zkAttendance', 1, 'newUid'],
     slot(correctionTarget(d, 'in', { lastOut: at('18:00') })));
  d = merge([], [webRec([{ in: null, out: at('18:00') }], { missedCheckIn: true })])[0];
  eq('وانصراف الجوال بلا دخول يُكمل في خانته الفارغة', ['attendance', 0, 'newUid'],
     slot(correctionTarget(d, 'in', { lastOut: at('18:00') })));

  d = merge([zkRec([{ in: at('09:43'), out: null }], 'oldUid')], [webRec([{ in: at('20:14'), out: null }])])[0];
  eq('التصحيح يتبع الحساب السابق حين يحمل البصمة', ['zkAttendance', 0, 'oldUid'],
     slot(correctionTarget(d, 'in', { firstIn: at('09:43'), lastOut: at('20:14') })));
  d = merge([zkRec([{ in: at('18:00'), out: null }])], [])[0];
  eq('⚠️ بصمة وحيدة يقرؤها اليوم خروجاً: مصدرها للخروج لا لدخول غير موجود', { inSource: '', outSource: 'physical' },
     attendanceBoundarySources(d, { firstIn: null, lastOut: at('18:00') }));
  eq('يوم بلا بصمات لا هدف لتصحيحه', null, correctionTarget(merge([zkRec([])], [])[0], 'out', {}));
  eq('بصمتان في نفس اللحظة: الجوال أولاً لأنه يحمل الموقع', ['attendance', 'zkAttendance'],
     punchesAt(merge([zkRec([{ in: at('09:00'), out: null }])], [webRec([{ in: at('09:00'), out: null }])])[0],
       at('09:00')).map((p) => p.coll));

  const rows = sourceSessionRows(merge([zkRec([{ in: at('18:05'), out: null }], 'oldUid')],
    [webRec([{ in: at('09:00'), out: null }])]));
  eq('التفصيلي يعرض جلسات المصدرين في قائمة واحدة بترتيب الوقت',
     [['newUid', 'attendance'], ['newUid', 'zkAttendance']], rows.map((x) => [x.uid, x.coll]));

  /* الدورة كاملة: تصحيح الأدمن من الشاشة الموحّدة يغيّر اليوم فعلاً */
  const zk = [zkRec([{ in: at('09:20'), out: null }])], web = [webRec([{ in: at('09:00'), out: at('18:10') }])];
  const day0 = merge(zk, web)[0];
  const t = correctionTarget(day0, 'out', { firstIn: at('09:00'), lastOut: at('18:10') });
  const fixed = adjustedUnifiedAttendance(users, zk, web, [{ id: 'a', employeeUid: t.rec.employeeUid,
    date: day0.date, coll: t.coll, sessionIdx: t.sessionIdx, field: 'out', value: at('17:00'),
    at: { toMillis: () => 1 } }])[0];
  eq('وتصحيح الخروج يغلب الخام في اليوم الموحّد', at('17:00').getTime(), fixed.sessions[0].out.getTime());

  const penalty = (coll, uid) => [{ id: 'p', adjustmentType: 'missingPunchPenalty', employeeUid: uid,
    date: day0.date, coll, sessionIdx: 0, field: 'out', action: 'apply', penaltyMinutes: 60, at: { toMillis: () => 1 } }];
  const open = [webRec([{ in: at('09:00'), out: null }])], openZk = [zkRec([{ in: at('09:20'), out: null }])];
  eq('خصم جديد يُسجَّل على جلسة الدخول', ['attendance', 0, 'newUid'],
     slot(penaltyTarget(merge(openZk, open)[0], 'out', { firstIn: at('09:00') })));
  eq('⚠️ وعكس خصم قائم يعود إلى مصدره هو', ['zkAttendance', 0, 'newUid'],
     slot(penaltyTarget(adjustedUnifiedAttendance(users, openZk, open, penalty('zkAttendance', 'newUid'))[0],
       'out', { firstIn: at('09:00') })));
}

console.log('\n\x1b[1m═══ الموجودون داخل العمل ودلالة المصدر ═══\x1b[0m');

out = mergeAttendanceSources(users, [{ coll: 'zkAttendance', records: [
  rec('newUid', 'device', [{ in: at('08:00'), out: null }])
]}]);
eq('Physical only يظهر ببصمة', [true, 'physical', 'بصمة', '08:00'],
   (() => { const x = liveAttendanceInfo(out[0]);
     return [x.open, x.sourceKind, x.sourceLabel, x.since.toTimeString().slice(0, 5)]; })());

out = mergeAttendanceSources(users, [{ coll: 'attendance', records: [
  rec('newUid', 'web', [{ in: at('08:05'), out: null }])
]}]);
eq('Mobile only يظهر بجوال', [true, 'mobile', 'جوال'],
   (() => { const x = liveAttendanceInfo(out[0]);
     return [x.open, x.sourceKind, x.sourceLabel]; })());

out = mergeAttendanceSources(users, [
  { coll: 'zkAttendance', records: [rec('newUid', 'device', [{ in: at('08:00'), out: null }])] },
  { coll: 'attendance', records: [rec('newUid', 'web', [{ in: at('08:05'), out: null }])] }
]);
eq('Both ينتج موظفاً واحداً ودلالة المصدرين', [1, true, 'both', 'بصمة + جوال'],
   (() => { const x = liveAttendanceInfo(out[0]);
     return [out.length, x.open, x.sourceKind, x.sourceLabel]; })());

out = mergeAttendanceSources(users, [{ coll: 'zkAttendance', records: [
  rec('newUid', 'device', [{ in: at('08:00'), out: at('16:00') }])
]}]);
eq('Check-out مكتمل لا يظهر داخل العمل', false, liveAttendanceInfo(out[0]).open);
eq('لا حضور اليوم لا يظهر', { open: false, since: null, sourceKind: '', sourceLabel: '' },
   liveAttendanceInfo(null));

out = mergeAttendanceSources(users, [
  { coll: 'zkAttendance', records: [rec('oldUid', 'device', [{ in: at('08:00'), out: null }])] },
  { coll: 'zkAttendance', records: [rec('newUid', 'device', [{ in: at('08:02'), out: null }])] }
]);
eq('previousUids لا يكرر الموظف أو المصدر', [1, 'physical', 'بصمة'],
   [out.length, liveAttendanceInfo(out[0]).sourceKind, liveAttendanceInfo(out[0]).sourceLabel]);

out = mergeAttendanceSources(users, [{ coll: 'attendance', records: [
  rec('newUid', 'web', [{ in: at('08:00'), out: null }]),
  rec('newUid', 'web', [{ in: at('08:10'), out: null }], { id: 'duplicate' })
]}]);
eq('عدة سجلات من المصدر نفسه لا تكرر الموظف ولا تصنع both', [1, 'mobile', 'جوال'],
   [out.length, liveAttendanceInfo(out[0]).sourceKind, liveAttendanceInfo(out[0]).sourceLabel]);

out = mergeAttendanceSources(users, [
  { coll: 'zkAttendance', records: [rec('newUid', 'device', [{ in: at('08:00'), out: null }])] },
  { coll: 'attendance', records: [rec('newUid', 'web', [])] }
]);
eq('Record موحد فارغ من الجوال لا يصنع both', ['physical', 'بصمة'],
   [liveAttendanceInfo(out[0]).sourceKind, liveAttendanceInfo(out[0]).sourceLabel]);

eq('Record بتاريخ آخر لا يثبت مصدراً لهذا اليوم', ['', ''],
   (() => { const merged = { employeeUid: 'newUid', date: '2026-08-18',
       sessions: [{ in: at('08:00'), out: null }],
       __sourceRecords: [{ coll: 'zkAttendance', rec: rec('newUid', 'device',
         [{ in: at('08:00'), out: null }], { date: '2026-08-17' }) }] };
     const x = liveAttendanceInfo(merged); return [x.sourceKind, x.sourceLabel]; })());

eq('جلستان مفتوحتان متناقضتان تتبعان السلوك الآمن الحالي بلا تخمين إغلاق',
   [true, '09:00'],
   (() => { const x = liveAttendanceInfo(rec('newUid', 'device', [
       { in: at('08:00'), out: null }, { in: at('09:00'), out: null }
     ])); return [x.open, x.since.toTimeString().slice(0, 5)]; })());

console.log('\n\x1b[1m═══ مصدر الحضور للمسير ═══\x1b[0m');
eq('غياب الإعداد يعني الجهاز والجوال معاً (قرار ٢٠٢٦-١٢-٢٩)', PAYROLL_ATTENDANCE_SOURCE.BOTH,
   payrollAttendanceSource({}));
eq('وقيمة غير معروفة كذلك', PAYROLL_ATTENDANCE_SOURCE.BOTH, payrollAttendanceSource({ attendanceSource: 'x' }));
eq('من سجّل من جواله وحده يدخل المسير', ['web'],
   selectPayrollAttendance(users, {}, [], [rec('newUid', 'web', [{ in: at('09:00'), out: at('18:00') }])])
     .map((r) => r.__sourceRecords[0].rec.source));
eq('physical يختار الجهاز وحده', 'device',
   selectPayrollAttendance(users, { attendanceSource: 'physical' },
     [rec('newUid', 'device', [])], [rec('newUid', 'web', [])])[0].source);
eq('mobile يختار الجوال وحده', 'web',
   selectPayrollAttendance(users, { attendanceSource: 'mobile' },
     [rec('newUid', 'device', [])], [rec('newUid', 'web', [])])[0].source);
eq('both يوحّد اليوم ولا يكرره', 1,
   selectPayrollAttendance(users, { attendanceSource: 'both' },
     [rec('newUid', 'device', [{ in: at('08:00'), out: at('16:00') }])],
     [rec('newUid', 'web', [{ in: at('08:05'), out: at('16:05') }])]).length);
eq('both يعمل حين يوجد مصدر واحد فقط', 1,
   selectPayrollAttendance(users, { attendanceSource: 'both' },
     [rec('newUid', 'device', [])], []).length);

const companyA = { attendanceSource: 'mobile' };
const companyB = {};
eq('إعداد مستقل لا يسرّب إلى إعداد آخر', ['mobile', 'both'],
   [payrollAttendanceSource(companyA), payrollAttendanceSource(companyB)]);
eq('المسير غير المعتمد يستعمل إعداد اليوم', 'mobile',
   payrollConfigForRun(companyA, null).attendanceSource);
eq('المسير المعتمد يستعمل مصدر Snapshot', 'physical',
   payrollConfigForRun(companyA, { config: { attendanceSource: 'physical' } }).attendanceSource);
eq('Snapshot قديم بلا الحقل يرجع للجهاز لا لإعداد اليوم', 'physical',
   payrollConfigForRun(companyA, { config: { hoursPerDay: 8 } }).attendanceSource);
eq('ولقطة بلا config أصلاً كذلك', 'physical', payrollConfigForRun(companyA, { rows: [] }).attendanceSource);

console.log('\n\x1b[1m═══ Overlay التصحيحات بلا سجل خام ═══\x1b[0m');
const adj = (field, value, over = {}) => ({
  employeeUid: 'newUid', employeeName: 'سالم', date: '2026-08-18',
  coll: 'zkAttendance', sessionIdx: 0, field, value, status: 'approved',
  at: { toMillis: () => field === 'in' ? 1 : 2 }, ...over
});

let overlaid = applyAllAttendanceAdjustments([], [
  adj('in', at('08:00')), adj('out', at('16:00'))
], 'zkAttendance');
eq('بلا raw وتصحيح دخول/خروج ينشئ يوماً مشتقاً واحداً', [1, true, '08:00', '16:00'],
   [overlaid.length, overlaid[0].__derivedFromAdjustments,
    overlaid[0].sessions[0].in.toTimeString().slice(0, 5),
    overlaid[0].sessions[0].out.toTimeString().slice(0, 5)]);

overlaid = applyAllAttendanceAdjustments([], [adj('in', at('08:00'))], 'zkAttendance');
eq('بلا raw ودخول فقط يبقى بلا خروج', ['08:00', null, false],
   [overlaid[0].sessions[0].in.toTimeString().slice(0, 5),
    overlaid[0].sessions[0].out, overlaid[0].missedCheckIn]);

overlaid = applyAllAttendanceAdjustments([], [adj('out', at('16:00'))], 'zkAttendance');
eq('بلا raw وخروج فقط يحفظ دليل missingIn', [null, '16:00', true],
   [overlaid[0].sessions[0].in,
    overlaid[0].sessions[0].out.toTimeString().slice(0, 5), overlaid[0].missedCheckIn]);

eq('تصحيح timestamp غير صالح لا ينشئ يوماً', 0,
   applyAllAttendanceAdjustments([], [adj('in', 'not-a-date')], 'zkAttendance').length);
eq('تصحيح مرفوض أو ملغى لا ينشئ يوماً', 0,
   applyAllAttendanceAdjustments([], [
     adj('in', at('08:00'), { status: 'rejected' }),
     adj('out', at('16:00'), { status: 'cancelled' })
   ], 'zkAttendance').length);

const rawDay = rec('newUid', 'device', [{ in: at('08:30'), out: at('16:00') }]);
overlaid = applyAllAttendanceAdjustments([rawDay], [adj('in', at('08:00'))], 'zkAttendance');
eq('raw + adjustment يبقى يوماً واحداً ويطبق مرة واحدة', [1, 1, '08:00'],
   [overlaid.length, overlaid[0].__adjustments.length,
    overlaid[0].sessions[0].in.toTimeString().slice(0, 5)]);

eq('Pipeline المسير يطبق التصحيح ثم يختار physical', '08:00',
   adjustedPayrollAttendance(users, { attendanceSource: 'physical' }, [rawDay], [],
     [adj('in', at('08:00'))])[0].sessions[0].in.toTimeString().slice(0, 5));

console.log('\n\x1b[1m═══ القيد العكسي لتصحيح وقت ═══\x1b[0m');
{
  const hm = (v) => (v ? v.toTimeString().slice(0, 5) : null);
  const fix = adj('out', at('18:00'), { id: 'fix', at: { toMillis: () => 5 } });
  const undo = (over = {}) => ({
    id: 'fix_reversal', adjustmentType: 'timeCorrectionReversal', reversesId: 'fix',
    employeeUid: 'newUid', employeeName: 'سالم', date: '2026-08-18',
    coll: 'zkAttendance', sessionIdx: 0, field: 'out', at: { toMillis: () => 9 }, ...over
  });
  const day = rec('newUid', 'device', [{ in: at('08:00'), out: null }]);
  const outOf = (list, recs = [day]) => applyAllAttendanceAdjustments(recs, list, 'zkAttendance');

  eq('قبل الإلغاء: الخروج مصحَّح',               '18:00', hm(outOf([fix])[0].sessions[0].out));
  eq('⚠️ بعد الإلغاء: الخروج ناقص كما سُجّل',     null, hm(outOf([fix, undo()])[0].sessions[0].out));
  eq('وترتيب وصول القيدين لا يغيّر النتيجة',      null, hm(outOf([undo(), fix])[0].sessions[0].out));
  eq('والدخول الأصلي لا يُمسّ',                   '08:00', hm(outOf([fix, undo()])[0].sessions[0].in));
  eq('⚠️ ويوم بلا سجل لا يبقى له يوم فارغ',       0, outOf([fix, undo()], []).length);
  eq('تصحيح أحدث لنفس البصمة يبقى نافذاً',        '17:30',
     hm(outOf([fix, undo(), adj('out', at('17:30'), { id: 'later', at: { toMillis: () => 7 } })])[0].sessions[0].out));
  eq('وتصحيح أقدم يعود نافذاً',                  '17:00',
     hm(outOf([adj('out', at('17:00'), { id: 'older', at: { toMillis: () => 1 } }), fix, undo()])[0].sessions[0].out));
  eq('وقيد عكسي لتصحيح آخر لا أثر له هنا',        '18:00', hm(outOf([fix, undo({ reversesId: 'x' })])[0].sessions[0].out));
  eq('وعكس التصحيح لا يُسقط خصم البصمة الناقصة',  60,
     missingPunchPenaltyState(outOf([fix, undo(), {
       id: 'pen', adjustmentType: 'missingPunchPenalty', employeeUid: 'newUid', date: '2026-08-18',
       coll: 'zkAttendance', sessionIdx: 0, field: 'out', action: 'apply', penaltyMinutes: 60,
       at: { toMillis: () => 3 } }])[0]).minutes);
  eq('والمسير يقرأ اليوم بلا التصحيح الملغى',      null,
     hm(adjustedPayrollAttendance(users, { attendanceSource: 'both' }, [day], [], [fix, undo()])[0].sessions[0].out));
}

console.log('\n\x1b[1m═══ خصم البصمة الناقصة append-only ═══\x1b[0m');
const penalty = (field, minutes, over = {}) => ({
  id: over.id || `p-${field}-${minutes}`,
  adjustmentType: 'missingPunchPenalty', employeeUid: 'newUid', employeeName: 'سالم',
  date: '2026-08-18', coll: 'zkAttendance', sessionIdx: 0, field,
  action: minutes ? 'apply' : 'reverse', penaltyMinutes: minutes,
  at: { toMillis: () => over.ms ?? 1 }, ...over
});
const missingOutRaw = rec('newUid', 'device', [{ in: at('08:00'), out: null }]);
overlaid = applyAllAttendanceAdjustments([missingOutRaw], [penalty('out', 120)], 'zkAttendance');
eq('خصم ساعتين يضاف كقيد بلا إنشاء بصمة خروج', [120, null, 1], [
  missingPunchPenaltyState(overlaid[0]).minutes,
  overlaid[0].sessions[0].out,
  overlaid[0].__penaltyAdjustments.length
]);
eq('السجل الخام نفسه لم يتغير', null, missingOutRaw.sessions[0].out);
eq('قيد خصم بلا raw لا ينشئ سجل حضور', 0,
  applyAllAttendanceAdjustments([], [penalty('out', 60)], 'zkAttendance').length);
eq('العقد النقي يرفض ساعات غير معتمدة', [true, true, true, false],
  [60, 120, 180, 90].map((m) => validMissingPunchPenalty(penalty('out', m))));

const repeated = [
  penalty('out', 120, { id:'b', ms:2 }),
  penalty('out', 180, { id:'a', ms:2 }),
  penalty('out', 60, { id:'z', ms:1 })
];
const stateForward = missingPunchPenaltyState(
  applyAllAttendanceAdjustments([missingOutRaw], repeated, 'zkAttendance')[0]);
const stateReverseInput = missingPunchPenaltyState(
  applyAllAttendanceAdjustments([missingOutRaw], [...repeated].reverse(), 'zkAttendance')[0]);
eq('آخر Apply وحده يفوز بترتيب at ثم id مهما كان ترتيب Firestore', [120, 120],
  [stateForward.minutes, stateReverseInput.minutes]);

const reversedPenalty = applyAllAttendanceAdjustments([missingOutRaw], [
  penalty('out', 120, { id:'apply', ms:1 }),
  penalty('out', 0, { id:'reverse', ms:2, action:'reverse' })
], 'zkAttendance')[0];
eq('Reverse لاحق يصفر الأثر ويبقي القيدين في التاريخ', [0, 2], [
  missingPunchPenaltyState(reversedPenalty).minutes,
  missingPunchPenaltyState(reversedPenalty).history.length
]);

console.log('\n\x1b[1m═══ القراءة المطلوبة والـSnapshot ═══\x1b[0m');
const emptyRead = await loadRequiredAttendanceSources({ physical: async () => [] });
eq('قراءة ناجحة بلا بيانات تبقى []', [], emptyRead.physical);
let readFailed = false;
try {
  await loadRequiredAttendanceSources({ physical: async () => { throw new Error('denied'); } });
} catch (_e) { readFailed = true; }
eq('فشل المصدر المطلوب يبقى فشلاً ولا يتحول إلى []', true, readFailed);

const frozenRun = {
  config: { attendanceSource: 'physical' },
  rows: [{ uid: 'newUid', name: 'سالم', salary: 9000, net: 8700, total: 300,
           lateMin: 10, earlyMin: 0, absentDays: 1, missingOut: 0 }]
};
const freshChanged = [{ u: users[0], salary: 9000, net: 9000, total: 0 }];
eq('Snapshot المجمد يتقدم على حساب حديث مختلف', [8700, true],
   (() => { const row = payrollRowsForView(frozenRun, freshChanged, users)[0];
     return [row.net, row.__snapshot]; })());
eq('هوية العرض من Snapshot لا من بروفايل عُدّل لاحقاً', 'سالم',
   payrollRowsForView(frozenRun, freshChanged, [{ ...users[0], name: 'اسم جديد' }])[0].u.name);
eq('بروفايل الموظف يجد صف Snapshot عبر previousUid ولا يعيد الحساب', 8700,
   payrollRowForEmployee({ ...frozenRun, rows: [{ ...frozenRun.rows[0], uid: 'oldUid' }] },
     freshChanged[0], users[0]).net);

eq('أيام «بلا بصمة دخول» تُجمع، ولقطة أقدم بلا الحقل = صفر', [3, 0],
   [payrollTotals([{ missingIn: 1 }, { missingIn: 2 }]).missingIn,
    payrollTotals(payrollRowsForView(frozenRun, [], users)).missingIn]);
{
  const lateIn = rec('newUid', 'device', [{ in: at('14:02'), out: null }]);
  const mobileIn = rec('newUid', 'mobile', [{ in: at('14:00'), out: null, inAdjusted: true }]);
  eq('وسم الدخول المصحَّح يبقى بعد دمج المصدرين', true,
     mergeAttendanceSources(users, [{ coll: 'zkAttendance', records: [lateIn] },
       { coll: 'attendance', records: [mobileIn] }])[0].sessions[0].inAdjusted);
}

console.log('\n\x1b[1m═══ خانة تصحيح الدخول المنسي (قرار ٢٠٢٦-١٢-٠٣) ═══\x1b[0m');
{
  const zk = (sessions) => ({ __sourceRecords: [{ coll: 'zkAttendance', rec: { sessions } }] });
  eq('بصمة جهاز وحيدة محفوظة دخولاً → الدخول المصحَّح في جلسة جديدة لا فوقها', 1,
     missingInSlot(zk([{ in: at('18:00'), out: null }])));
  eq('خروج بلا دخول (in:null) → يُكتب في نفس الجلسة', 0,
     missingInSlot(zk([{ in: null, out: at('18:00') }])));
  eq('لا سجل جهاز لليوم → الجلسة الأولى', 0,
     missingInSlot({ __sourceRecords: [{ coll: 'attendance', rec: { sessions: [{ in: null, out: at('18:00') }] } }] }));
  eq('سجل خام بلا دمج يُقرأ مباشرة', 1, missingInSlot({ sessions: [{ in: at('18:00'), out: null }] }));
}

console.log(`\n\x1b[1m═══ النتيجة: ${pass} ناجح، ${fail} فاشل ═══\x1b[0m`);
if (fail) process.exit(1);
