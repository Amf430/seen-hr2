/* الدوام المرن وبدل الراحة — وحدة نقيّة بلا Firebase (قرار المالك ٢٠٢٦-١٢-٣١). */
import { setSettings } from '../js/lib/state.js';
import { resolveShift, checkInWindow, checkInAllowed, shiftText, shiftWindowFor, shiftHours,
         planUsage, isFlexPlan } from '../js/lib/shifts.js';
import { setApprovedRosterEntries, clearApprovedRosterEntries } from '../js/lib/weekly-roster.js';
import { readDay } from '../js/lib/attendance-metrics.js';
import { permissionWorkTime } from '../js/lib/permission-work-time.js';
import { shiftForPunch, dayWindow, dayWorkTime, restWorkedBefore,
         attendanceFetchRange } from '../js/lib/flex-shift.js';

let pass = 0, fail = 0;
const eq = (name, expected, actual) => {
  const e = JSON.stringify(expected), a = JSON.stringify(actual), ok = e === a;
  ok ? pass++ : fail++;
  console.log(`  ${ok ? '\x1b[32m✓\x1b[0m' : '\x1b[31m✗\x1b[0m'} ${name}`
    + (ok ? '' : `\n      توقّعنا ${e}\n      وجاء   ${a}`));
};
const group = (name) => console.log(`\n\x1b[1m═══ ${name} ═══\x1b[0m`);

const days = (type, start, end) => Object.fromEntries([0, 1, 2, 3, 4].map((d) => [d, { type, start, end }])
  .concat([[5, { type: 'off', start: '', end: '' }], [6, { type: 'evening', start: '13:00', end: '19:00' }]]));
const FROM = '2026-11-26';
const am = { id: 'am', name: 'صباحي', active: true, days: days('morning', '09:00', '18:00'), flex: { from: FROM } };
const pm = { id: 'pm', name: 'مسائي', active: true, days: days('evening', '14:00', '22:00'),
  flex: { from: FROM, earlyBefore: '12:00', earlyPlanId: 'am' } };
const co = { id: 'co', name: 'الشركة', active: true, days: days('morning', '09:00', '18:00') };
const use = (over = {}) => setSettings({ shifts: {}, shiftPlans: [am, pm, co], defaultShiftPlanId: 'co',
  departments: [], dateExceptions: [], payroll: { graceMinutes: 15 }, ...over });
use();

/* ٢٠٢٦-١٢-٠٧ اثنين · ١٢-١١ جمعة · ١٢-١٢ سبت · ١٢-١٣ أحد */
const D = '2026-12-07', FRI = '2026-12-11', SAT = '2026-12-12', SUN = '2026-12-13';
const base = (ds) => new Date(`${ds}T00:00:00`);
const at = (hm, ds = D) => new Date(`${ds}T${hm}:00`);
const hm = (d) => (d ? d.toTimeString().slice(0, 5) : null);
const planOf = (id, ds = D) => resolveShift(ds, base(ds).getDay(), '', { id: 'u1', shiftPlanId: id });
/* يوم كامل بنفس ترتيب السجلات والمسير */
function day(plan, times, { ds = D, requests = [], now = at('23:59', '2026-12-30') } = {}) {
  const planned = planOf(plan, ds);
  const sessions = times.length ? [{ in: at(times[0], ds), out: times[1] ? at(times[1], ds) : null }] : [];
  const { firstIn, lastOut, spanSecs } = readDay(sessions,
    { gate: checkInWindow(base(ds), planned), now, strictWindow: !planned.flex });
  const shift = shiftForPunch(base(ds), planned, firstIn), window = dayWindow(base(ds), shift, firstIn);
  const r = dayWorkTime({ base: base(ds), shift, window, requests, employee: { id: 'u1' }, dateStr: ds,
    sessions, firstIn, lastOut, baseSecs: spanSecs });
  return { firstIn, lastOut, shift, window, ...r, short: Math.round(r.lateUncoveredSecs / 60) };
}
const perm = (category, permissionKind, startTime, endTime, over = {}) => ({ id: category, type: 'permission',
  status: 'approved', employeeUid: 'u1', date: D, category, categoryLabel: category, permissionKind, startTime, endTime, ...over });

group('الخطة: متى تصير مرنة');
eq('خطة بلا flex ثابتة بالحرف', { type: 'morning', start: '09:00', end: '18:00', src: 'empPlan', planId: 'co',
  planName: 'الشركة', exLabel: 'خطة الشركة' }, planOf('co'));
eq('الخطة المرنة تحمل flex', {}, planOf('am').flex);
eq('قبل تاريخ البداية ثابتة', undefined, planOf('am', '2026-11-25').flex);
eq('ويوم البداية نفسه مرن', {}, planOf('am', FROM).flex);
eq('يوم الراحة لا يحمل flex', undefined, planOf('am', FRI).flex);
eq('flex بلا تاريخ لا يعمل', false, isFlexPlan({ flex: { earlyBefore: '12:00' } }));
eq('وتاريخ غير صالح لا يعمل', false, isFlexPlan({ flex: { from: '26-11-2026' } }));
eq('المسائي يحمل دوام الصباحي لمن حضر الصبح', { before: '12:00', type: 'morning', start: '09:00', end: '18:00',
  planId: 'am', planName: 'صباحي' }, planOf('pm').flex.early);
eq('والسبت يحمل ساعات سبت الصباحي', '13:00', planOf('pm', SAT).flex.early.start);
use({ shiftPlans: [{ ...am, active: false }, pm, co] });
eq('خطة صباحية معطّلة: يبقى مرناً على خطته', {}, planOf('pm').flex);
use({ shiftPlans: [pm, co] });
eq('خطة صباحية محذوفة: يبقى مرناً على خطته', {}, planOf('pm').flex);
use({ shiftPlans: [{ ...pm, flex: { ...pm.flex, earlyPlanId: 'pm' } }, co] });
eq('خطة ترجع لنفسها تُتجاهل', {}, planOf('pm').flex);
use({ dateExceptions: [{ date: D, type: 'hours', start: '10:00', end: '15:00', label: 'خاص' }] });
eq('الدوام الخاص بتاريخ يتقدّم على المرن', [undefined, 'exception'], [planOf('am').flex, planOf('am').src]);
use();
const roster = (shiftPlanId) => setApprovedRosterEntries([{ weekStart: '2026-12-06', employeeUid: 'u1',
  departmentId: 'sales', approvedDays: { 1: { kind: 'shift', shiftPlanId, planName: 'لقطة', type: 'morning',
    start: '09:00', end: '18:00' } } }]);
roster('am');
eq('الجدول الأسبوعي يأخذ المرونة من خطته', ['weeklyRoster', {}], [planOf('co').src, planOf('co').flex]);
roster('co');
eq('وجدول على خطة ثابتة يبقى ثابتاً', ['weeklyRoster', undefined], [planOf('pm').src, planOf('pm').flex]);
clearApprovedRosterEntries();
eq('اسم الوردية يقول إنها مرنة', 'مسائي مرن 14:00–22:00', shiftText(planOf('pm')));
eq('والثابتة كما كانت', 'صباحي 09:00–18:00', shiftText(planOf('co')));

group('نافذة بصمة الجوال');
const win = (id, ds = D) => { const w = checkInWindow(base(ds), planOf(id, ds));
  return [w.opensAt, w.closesAt, w.policyClosesAt].map(hm); };
eq('المسائي المرن يفتح من السادسة ويُغلق مع الوردية', ['06:00', '22:00', '18:00'], win('pm'));
eq('الصباحي المرن: البصمة الوحيدة خروج بعد الرابعة', ['06:00', '18:00', '16:00'], win('am'));
eq('السبت المرن', ['06:00', '19:00', '17:00'], win('am', SAT));
eq('الثابت لا يتغيّر', ['08:00', '13:00', '13:00'], win('co'));
eq('من أسبوعه مسائي يبصم ١٠ الصبح', true, checkInAllowed(at('10:00'), planOf('pm'), {}).ok);
eq('وقبل السادسة لا', 'early', checkInAllowed(at('05:30'), planOf('pm'), {}).reason);
eq('والثابت ٧:٣٠ ما زال مبكراً', 'early', checkInAllowed(at('07:30'), planOf('co'), {}).reason);

group('الساعات المطلوبة من أول بصمة');
eq('مسائي حضر الظهر: ٨ ساعات', 8, shiftHours(day('pm', ['14:10', '22:10']).shift));
eq('مسائي حضر الصبح: ٩ ساعات', 9, shiftHours(day('pm', ['10:00', '19:00']).shift));
eq('١١:٥٩ صباحي', 9, shiftHours(day('pm', ['11:59', '20:59']).shift));
eq('١٢:٠٠ مسائي', 8, shiftHours(day('pm', ['12:00', '20:00']).shift));
eq('صباحي حضر بعد الظهر يبقى عليه ٩', 9, shiftHours(day('am', ['12:30', '20:00']).shift));
eq('السبت ٦ ولو حضر الصبح', 6, shiftHours(day('pm', ['11:00', '17:00'], { ds: SAT }).shift));

group('النقص');
eq('تأخر ساعتين وكمّل ساعاته: لا نقص', 0, day('am', ['11:00', '20:00']).short);
eq('زيادة الساعات لا تنقص شيئاً', 0, day('am', ['08:00', '21:00']).short);
eq('ناقص دقيقة تُحسب دقيقة', 1, day('am', ['09:00', '17:59']).short);
eq('مسائي ٥ ساعات من ٨', 180, day('pm', ['15:00', '20:00']).short);
eq('مسائي حضر ١٠ وطلع ١٨: ناقص ساعة من ٩', 60, day('pm', ['10:00', '18:00']).short);
eq('السبت ناقص نصف ساعة', 30, day('am', ['13:00', '18:30'], { ds: SAT }).short);
eq('النقص خانة واحدة: لا خروج مبكر ولا نقص وسط اليوم', [0, 0],
  [day('am', ['09:00', '15:00']).earlyUncoveredSecs, day('am', ['09:00', '15:00']).midUncoveredSecs]);
{
  const s = { in: new Date('2026-12-07T09:00:50'), out: new Date('2026-12-07T18:00:10') };
  const planned = planOf('am'), w = dayWindow(base(D), planned, s.in);
  eq('الثواني لا تصنع نقصاً لا يراه الموظف', 0, dayWorkTime({ base: base(D), shift: planned, window: w,
    requests: [], employee: { id: 'u1' }, dateStr: D, sessions: [s], firstIn: s.in, lastOut: s.out }).lateUncoveredSecs);
}
eq('حضر متأخراً جداً وله انصراف: حضور ناقص لا نسيان دخول', ['18:18', 291],
  [hm(day('am', ['18:18', '22:27']).firstIn), day('am', ['18:18', '22:27']).short]);

group('بصمة وحيدة');
eq('١٥:٢٤ دخول', ['15:24', null], [hm(day('am', ['15:24']).firstIn), hm(day('am', ['15:24']).lastOut)]);
eq('١٦:٣٠ خروج للصباحي', [null, '16:30'], [hm(day('am', ['16:30']).firstIn), hm(day('am', ['16:30']).lastOut)]);
eq('و١٧:٣٠ ما زالت دخولاً للمسائي', ['17:30', null], [hm(day('pm', ['17:30']).firstIn), hm(day('pm', ['17:30']).lastOut)]);
eq('بلا خروج لا نقص محسوب', 0, day('am', ['09:00']).short);
eq('وبلا دخول لا نقص محسوب', 0, day('am', ['17:00']).short);
eq('غياب كامل لا نقص محسوب', 0, day('am', []).short);

group('نهاية اليوم');
eq('المرن ينتهي بعد ساعاته من دخوله', ['11:00', '20:00'],
  [hm(day('am', ['11:00', '20:00']).window.start), hm(day('am', ['11:00', '20:00']).window.end)]);
eq('وبلا بصمة نهاية الخطة', '22:00', hm(dayWindow(base(D), planOf('pm'), null).end));
eq('والثابت نهاية ورديته مهما كان دخوله', '18:00', hm(dayWindow(base(D), planOf('co'), at('11:00')).end));

group('الاستئذان المعتمد');
eq('تأخير معتمد يغطّي النقص', [0, 120], [day('am', ['11:00', '18:00'],
  { requests: [perm('تأخير عن الدوام', 'late', '09:00', '11:00')] }).short, day('am', ['11:00', '18:00'],
  { requests: [perm('تأخير عن الدوام', 'late', '09:00', '11:00')] }).creditedSecs / 60]);
eq('خروج مبكر معتمد يغطّي جزءاً', 60, day('am', ['09:00', '15:00'],
  { requests: [perm('خروج مبكر', 'early', '16:00', '18:00')] }).short);
eq('واستئذان وهو موجود لا يزيده', 60, day('am', ['09:00', '17:00'],
  { requests: [perm('استئذان أثناء الدوام', 'mid', '12:00', '14:00')] }).short);
eq('واستئذان غير معتمد لا يُحسب', 120, day('am', ['11:00', '18:00'],
  { requests: [perm('تأخير عن الدوام', 'late', '09:00', '11:00', { status: 'pending' })] }).short);
eq('ولا يُحتسب أكثر من النقص', 60, day('am', ['10:00', '18:00'],
  { requests: [perm('تأخير عن الدوام', 'late', '07:00', '10:00')] }).creditedSecs / 60);

group('الوردية الثابتة تمرّ بلا تغيير');
{
  const args = { requests: [], employee: { id: 'u1' }, dateStr: D, sessions: [{ in: at('09:40'), out: at('17:30') }],
    firstIn: at('09:40'), lastOut: at('17:30'), baseSecs: 28200, lateGraceMinutes: 15 };
  const sh = planOf('co'), w = shiftWindowFor(base(D), sh);
  eq('نفس نتيجة permissionWorkTime حرفياً', permissionWorkTime({ ...args, shiftStart: w.start, shiftEnd: w.end }),
    dayWorkTime({ base: base(D), shift: sh, window: dayWindow(base(D), sh, args.firstIn), ...args }));
  eq('وshiftForPunch ترجعها نفسها', true, shiftForPunch(base(D), sh, at('09:40')) === sh);
}

group('بدل الراحة');
const swap = (id, ds, sessions) => restWorkedBefore(base(ds), planOf(id, ds), (d) => (d === FRI ? sessions : []));
const friday = [{ in: at('17:00', FRI), out: at('22:00', FRI) }];
eq('داوم الجمعة: السبت بدل عنها', 'الجمعة', swap('pm', SAT, friday));
eq('وللصباحي مثله', 'الجمعة', swap('am', SAT, friday));
eq('بصمة واحدة تكفي', 'الجمعة', swap('pm', SAT, [{ in: null, out: at('21:00', FRI) }]));
eq('ما داوم الجمعة: السبت يوم عمل', '', swap('pm', SAT, []));
eq('بصمة بعد منتصف الليل ليست دوام جمعة', '', swap('pm', SAT, [{ in: at('00:40', FRI), out: null }]));
eq('الأحد ليس بدلاً', '', swap('pm', SUN, friday));
eq('الدوام الثابت لا بدل له', '', swap('co', SAT, friday));
eq('قبل تاريخ البداية لا بدل', '', restWorkedBefore(base('2026-11-21'), planOf('pm', '2026-11-21'), () => friday));

group('مدى جلب السجلات');
const cyc = (a, b) => ({ start: base(a), end: new Date(`${b}T23:59:59`), key: 'k' });
const startOf = (c) => attendanceFetchRange(c).start.toDateString();
eq('دورة تبدأ السبت تجلب جمعتها', base('2026-12-25').toDateString(), startOf(cyc('2026-12-26', '2027-01-25')));
eq('ودورة تبدأ الخميس كما هي', base('2026-11-26').toDateString(), startOf(cyc('2026-11-26', '2026-12-25')));
eq('والنهاية والمفتاح لا يتغيّران', 'k', attendanceFetchRange(cyc('2026-12-26', '2027-01-25')).key);
{
  use({ shiftPlans: [co] });
  const c = cyc('2026-12-26', '2027-01-25');
  eq('بلا خطة مرنة لا قراءة زائدة', true, attendanceFetchRange(c) === c);
  use();
}

group('حراسة حذف الخطة');
use({ departments: [{ name: 'المبيعات', rotation: { planA: 'pm', planB: 'am' } }] });
eq('خطة الدورة لها متبعون', { depts: 1, employees: 0, deptNames: ['المبيعات'], planNames: [] }, planUsage('pm', []));
eq('والصباحي ترجع له المسائية أيضاً', ['مسائي'], planUsage('am', []).planNames);
use();

console.log(`\n${fail ? '\x1b[31m' : '\x1b[32m'}النتيجة: ${pass} ناجح، ${fail} فاشل\x1b[0m`);
process.exit(fail ? 1 : 0);
