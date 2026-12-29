import { attendanceDistribution, attendanceMetrics,
         dayBounds, noValidCheckIn, readDay } from '../js/lib/attendance-metrics.js';
import { checkInWindow } from '../js/lib/shifts.js';
import { attendanceDerivedSourcesReady,
         attendanceExportAvailable } from '../js/lib/attendance-export-state.js';

let pass = 0, fail = 0;
const eq = (name, expected, actual) => {
  const e = JSON.stringify(expected), a = JSON.stringify(actual);
  if (e === a) { pass++; console.log(`  \x1b[32m✓\x1b[0m ${name}`); }
  else { fail++; console.log(`  \x1b[31m✗\x1b[0m ${name}\n      توقّعنا ${e}\n      وجاء   ${a}`); }
};
const at = (hm) => new Date(`2026-08-18T${hm}:00`);
const row = (cls, over = {}) => ({ cls, ...over });
const present = (over = {}) => row('present', {
  firstIn: at('08:00'), lastOut: at('16:00'), hasAttendanceEvidence: true,
  punctualityLateMin: 0, punctualityEarlyMin: 0, ...over
});

console.log('\n\x1b[1m═══ دليل الحضور وحالة missingIn ═══\x1b[0m');

let b = dayBounds([{ in: null, out: at('16:00') }], { missedCheckIn: true });
eq('خروج معلّم بلا دخول يصل إلى missingIn', [null, '16:00', true],
   [b.firstIn, b.lastOut.toTimeString().slice(0, 5), b.hasAttendanceEvidence]);

b = dayBounds([{ in: null, out: at('16:00') }]);
eq('خروج بلا الوسم لا يُفترض تلقائياً missingIn', ['16:00', null],
   [b.firstIn.toTimeString().slice(0, 5), b.lastOut]);

b = dayBounds([{ in: null, out: null }], { missedCheckIn: true });
eq('Record معلّم لكن بلا timestamp ليس دليل حضور', [null, null, false],
   [b.firstIn, b.lastOut, b.hasAttendanceEvidence]);

b = dayBounds([{ in: at('08:10'), out: at('16:00') }], { missedCheckIn: true });
eq('إضافة دخول مصحح تعيد اليوم للمسار الطبيعي', ['08:10', '16:00', true],
   [b.firstIn.toTimeString().slice(0, 5), b.lastOut.toTimeString().slice(0, 5), b.hasAttendanceEvidence]);

b = dayBounds([
  { in: at('09:50'), out: at('10:47') }, { in: at('18:00'), out: null }
]);
eq('سلوك بصمات الجهاز غير المنتظمة محفوظ', ['09:50', '18:00'],
   [b.firstIn.toTimeString().slice(0, 5), b.lastOut.toTimeString().slice(0, 5)]);

console.log('\n\x1b[1m═══ أول بصمة بعد إغلاق نافذة الحضور (قرار ٢٠٢٦-١٢-٠٣) ═══\x1b[0m');

/* وردية ٠٩:٠٠–١٨:٠٠ → النافذة تُغلق ١٣:٠٠ */
const closes = at('13:00');
const hm5 = (d) => (d ? d.toTimeString().slice(0, 5) : null);

eq('بصمة جهاز وحيدة ٦ المساء (محفوظة دخولاً) = لا دخول صالح', true,
   noValidCheckIn([{ in: at('18:00'), out: null }], closes));
eq('بصمة وحيدة قبل الإغلاق تبقى دخولاً', false,
   noValidCheckIn([{ in: at('12:30'), out: null }], closes));
eq('بصمة في لحظة الإغلاق نفسها تبقى دخولاً — نفس حدّ زرّ الجوال', false,
   noValidCheckIn([{ in: at('13:00'), out: null }], closes));
eq('دخول ٩ وخروج ٦ — يوم عادي لا يتأثر', false,
   noValidCheckIn([{ in: at('09:00'), out: at('18:00') }], closes));
eq('دمج الجهاز والجوال بعد الإغلاق (دخول ١٨:٠٠ + خروج ١٨:٠١) = لا دخول صالح', true,
   noValidCheckIn([{ in: at('18:00'), out: at('18:01') }], closes));
eq('خروج جوال معلّم بلا دخول بعد الإغلاق = لا دخول صالح', true,
   noValidCheckIn([{ in: null, out: at('18:00') }], closes));
eq('يوم راحة (بلا نافذة) لا يُقيَّد', false,
   noValidCheckIn([{ in: at('18:00'), out: null }], null));
eq('يوم بلا بصمات = لا حكم', false, noValidCheckIn([], closes));

b = dayBounds([{ in: at('18:00'), out: null }], { noValidIn: true });
eq('noValidIn: البصمة الوحيدة تصير خروجاً بلا دخول', [null, '18:00', 0, true],
   [b.firstIn, hm5(b.lastOut), b.spanSecs, b.hasAttendanceEvidence]);

b = dayBounds([{ in: at('18:00'), out: at('18:01') }], { noValidIn: true });
eq('noValidIn: آخر بصمة هي الخروج', [null, '18:01'], [b.firstIn, hm5(b.lastOut)]);

b = dayBounds([{ in: at('18:00'), out: null }]);
eq('بلا noValidIn يبقى السلوك القديم حرفياً (دخول بلا خروج)', ['18:00', null],
   [hm5(b.firstIn), b.lastOut]);

console.log('\n\x1b[1m═══ قراءة اليوم: البصمة الوحيدة (قرار ٢٠٢٦-١٢-٢٩) ═══\x1b[0m');

/* وردية الشركة الفعلية: ٠٩–١٨ وقفل التسجيل المحفوظ ٢٠:٠٠. القفل كان يوقف
   قاعدة «البصمة الوحيدة خروج» إلى الثامنة مساءً. */
const gate = checkInWindow(at('00:00'), { type: 'morning', start: '09:00', end: '18:00', checkInCutoff: '20:00' });
const evening = checkInWindow(at('00:00'), { type: 'evening', start: '14:00', end: '22:00', checkInCutoff: '23:00' });
const night = at('23:30');
const read = (sessions, over = {}) => {
  const r = readDay(sessions, { gate, now: night, ...over });
  return [hm5(r.firstIn), hm5(r.lastOut)];
};
const lone = (hm) => [{ in: at(hm), out: null }];

eq('القفل الصريح يمدّ التسجيل ولا يمدّ حدّ السياسة', ['20:00', '13:00', '18:00'],
   [hm5(gate.closesAt), hm5(gate.policyClosesAt), hm5(gate.shiftEnd)]);
eq('بصمة وحيدة ١٨:٠٥ والقفل ٢٠:٠٠ = خروج بلا دخول', [null, '18:05'], read(lone('18:05')));
eq('بصمة وحيدة ١٧:٤٣ قبل نهاية الوردية = خروج بلا دخول', [null, '17:43'], read(lone('17:43')));
eq('بصمة وحيدة ٠٩:٠٥ تبقى دخولاً بلا خروج', ['09:05', null], read(lone('09:05')));
eq('بصمة وحيدة في حدّ السياسة نفسه تبقى دخولاً', ['13:00', null], read(lone('13:00')));
eq('الوردية المسائية: بصمة وحيدة ١٤:١٠ دخول', ['14:10', null], read(lone('14:10'), { gate: evening }));
eq('والوردية المسائية: بصمة وحيدة ٢١:٥٥ خروج', [null, '21:55'], read(lone('21:55'), { gate: evening }));
eq('أثناء الوردية لا نحكم: بصمة ١٤:٣٠ والساعة ١٥:٠٠ دخول', ['14:30', null],
   read(lone('14:30'), { now: at('15:00') }));
eq('بصمة مكرّرة ١٧:٥٠ و١٧:٥٢ = بصمة واحدة، خروج', [null, '17:52'],
   read([{ in: at('17:50'), out: at('17:52') }]));
eq('بصمة مكرّرة ٠٩:٠٠ و٠٩:٠٢ = دخول بلا خروج لا دوام دقيقتين', ['09:00', null],
   read([{ in: at('09:00'), out: at('09:02') }]));
eq('مدة البصمة المكرّرة صفر', 0,
   readDay([{ in: at('09:00'), out: at('09:02') }], { gate, now: night }).spanSecs);
eq('١١ دقيقة ليست تكراراً', ['09:00', '09:11'], read([{ in: at('09:00'), out: at('09:11') }]));
eq('دخول ١٨:١٨ وخروج ٢٢:٢٧ يبقى يوماً بدخوله', ['18:18', '22:27'],
   read([{ in: at('18:18'), out: at('22:27') }]));
eq('يوم عادي لا يتأثر', ['09:00', '18:00'], read([{ in: at('09:00'), out: at('18:00') }]));
eq('خروج جوال معلّم بلا دخول', [null, '20:29'],
   read([{ in: null, out: at('20:29') }], { missedCheckIn: true }));
eq('دخول صحّحه الأدمن لا يُقرأ خروجاً', ['14:30', null],
   read([{ in: at('14:30'), out: null, inAdjusted: true }]));
eq('بعد القفل ببصمتين: السجلات تقرؤه بلا دخول', [null, '23:00'],
   read([{ in: at('20:30'), out: at('23:00') }]));
eq('والمسير بلا خصم معتمد يبقيه دخولاً متأخراً', ['20:30', '23:00'],
   read([{ in: at('20:30'), out: at('23:00') }], { strictWindow: false }));
eq('يوم بلا وردية لا يُعاد تفسيره', ['18:05', null], read(lone('18:05'), { gate: null }));
eq('يوم بلا بصمات', [null, null, false],
   [...read([]), readDay([], { gate, now: night }).hasAttendanceEvidence]);

console.log('\n\x1b[1m═══ توزيع حالات الدورة ═══\x1b[0m');

const distributionRows = [
  present(),
  row('late', { hasAttendanceEvidence: true }),
  row('absent'),
  row('leave'),
  row('missing', { hasAttendanceEvidence: true }),
  row('missingIn', { hasAttendanceEvidence: true })
];
const distribution = attendanceDistribution(distributionRows);
eq('missingIn يُحتسب داخل التوزيع', 1, distribution.counts.missingIn);
eq('مجموع أعداد التوزيع لا يفقد يوم missingIn',
   distribution.total, distribution.counted);
eq('إضافة missingIn للتوزيع لا تغيّر حساب الحضور والالتزام', [80, 20],
   (() => { const x = attendanceMetrics(distributionRows);
     return [x.attendanceRate, x.commitmentRate]; })());

console.log('\n\x1b[1m═══ Attendance Rate وCommitment Rate ═══\x1b[0m');

eq('موظف ملتزم بالكامل',
   { eligibleDays: 5, attendanceDays: 5, committedDays: 5, excludedDays: 0,
     attendanceRate: 100, commitmentRate: 100 },
   attendanceMetrics(Array.from({ length: 5 }, () => present())));

eq('الحاضر المتأخر يومياً: حضور 100 والتزام 0', [100, 0],
   (() => { const x = attendanceMetrics(Array.from({ length: 5 }, () =>
     row('late', { firstIn: at('08:30'), lastOut: at('17:00'), hasAttendanceEvidence: true,
       punctualityLateMin: 30, punctualityEarlyMin: 0 })));
     return [x.attendanceRate, x.commitmentRate]; })());

eq('البقاء بعد الدوام لا يمحو التأخير من الالتزام', [100, 0],
   (() => { const x = attendanceMetrics([present({
     cls: 'present', lateMin: 0, compMin: 60, punctualityLateMin: 60,
     firstIn: at('09:00'), lastOut: at('17:00')
   })]); return [x.attendanceRate, x.commitmentRate]; })());

eq('تأخير غطاه الاستئذان بالكامل ينجح', [100, 100],
   (() => { const x = attendanceMetrics([present({ firstIn: at('08:30'), punctualityLateMin: 0 })]);
     return [x.attendanceRate, x.commitmentRate]; })());

eq('استئذان يغطي جزءاً فقط يبقي اليوم غير منضبط', [100, 0],
   (() => { const x = attendanceMetrics([row('late', {
     firstIn: at('08:45'), lastOut: at('16:00'), hasAttendanceEvidence: true,
     punctualityLateMin: 15, punctualityEarlyMin: 0
   })]); return [x.attendanceRate, x.commitmentRate]; })());

eq('الخروج المبكر غير المغطى يفشل الالتزام', [100, 0],
   (() => { const x = attendanceMetrics([present({ lastOut: at('15:30'), punctualityEarlyMin: 30 })]);
     return [x.attendanceRate, x.commitmentRate]; })());

eq('الخروج المبكر المغطى بالكامل ينجح', [100, 100],
   (() => { const x = attendanceMetrics([present({ lastOut: at('15:30'), punctualityEarlyMin: 0 })]);
     return [x.attendanceRate, x.commitmentRate]; })());

eq('missingIn دليل حضور لكنه غير منضبط', [100, 0],
   (() => { const x = attendanceMetrics([row('missingIn', {
     firstIn: null, lastOut: at('16:00'), hasAttendanceEvidence: true
   })]); return [x.attendanceRate, x.commitmentRate]; })());

eq('missingOut دليل حضور لكنه غير منضبط', [100, 0],
   (() => { const x = attendanceMetrics([row('missing', {
     firstIn: at('08:00'), lastOut: null, hasAttendanceEvidence: true
   })]); return [x.attendanceRate, x.commitmentRate]; })());

eq('missingOut المصحح يعاد تصنيفه كحضور منضبط', [100, 100],
   (() => { const x = attendanceMetrics([present({ firstIn: at('08:00'), lastOut: at('16:00') })]);
     return [x.attendanceRate, x.commitmentRate]; })());

eq('missingIn المصحح يعاد تصنيفه كحضور منضبط', [100, 100],
   (() => { const x = attendanceMetrics([present({ firstIn: at('08:00'), lastOut: at('16:00') })]);
     return [x.attendanceRate, x.commitmentRate]; })());

eq('سجل ناقص بلا دليل لا يرفع Attendance Rate', [0, 0],
   (() => { const x = attendanceMetrics([row('missingIn', { hasAttendanceEvidence: false })]);
     return [x.attendanceRate, x.commitmentRate]; })());

eq('الغياب يدخل المقام ولا البسط', [0, 0],
   (() => { const x = attendanceMetrics([row('absent', { hasAttendanceEvidence: false })]);
     return [x.attendanceRate, x.commitmentRate]; })());

eq('الإجازة المعتمدة خارج البسط والمقام',
   { eligibleDays: 1, attendanceDays: 1, committedDays: 1, excludedDays: 1,
     attendanceRate: 100, commitmentRate: 100 },
   attendanceMetrics([present(), row('leave')]));

eq('يوم رسمي معفى بالكامل خارج المقام', [1, 1],
   (() => { const x = attendanceMetrics([present(), row('officialExcuse', { fullDayExcused: true })]);
     return [x.eligibleDays, x.excludedDays]; })());

eq('لا أيام محتسبة يعيد null لا نسبة مضللة', [null, null],
   (() => { const x = attendanceMetrics([row('leave')]);
     return [x.attendanceRate, x.commitmentRate]; })());

eq('التقريب موحد لأقرب عدد صحيح', [67, 33],
   (() => { const x = attendanceMetrics([
     present(),
     row('late', { firstIn: at('08:30'), lastOut: at('16:00'), hasAttendanceEvidence: true,
       punctualityLateMin: 30 }),
     row('absent', { hasAttendanceEvidence: false })
   ]); return [x.attendanceRate, x.commitmentRate]; })());

console.log('\n\x1b[1m═══ اكتمال مصدر تصدير الحضور ═══\x1b[0m');
eq('التقرير اليومي المكتمل قابل للتصدير', true,
   attendanceExportAvailable({ mode: 'daily', requestsReady: true, adjustmentsReady: true }));
eq('فشل الطلبات يمنع تصدير تقرير يومي ناقص', false,
   attendanceExportAvailable({ mode: 'daily', requestsReady: false, adjustmentsReady: true }));
eq('فشل التصحيحات يمنع تصدير تقرير يومي بأوقات خام', false,
   attendanceExportAvailable({ mode: 'daily', requestsReady: true, adjustmentsReady: false }));
eq('سجل الجلسات الخام لا يعتمد على الطلبات أو التصحيحات', true,
   attendanceExportAvailable({ mode: 'sessions', requestsReady: false, adjustmentsReady: false }));
eq('لا تُثبّت الدورة في الكاش إذا كان مصدر مشتق ناقصاً', false,
   attendanceDerivedSourcesReady({ requestsReady: true, adjustmentsReady: false }));
eq('تُثبّت الدورة في الكاش بعد اكتمال المصدرين فقط', true,
   attendanceDerivedSourcesReady({ requestsReady: true, adjustmentsReady: true }));

console.log(`\n\x1b[1m═══ النتيجة: ${pass} ناجح، ${fail} فاشل ═══\x1b[0m`);
if (fail) process.exit(1);
