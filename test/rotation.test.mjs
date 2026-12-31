import { setSettings } from '../js/lib/state.js';
import { resolveShift } from '../js/lib/shifts.js';
import { setApprovedRosterEntries, clearApprovedRosterEntries } from '../js/lib/weekly-roster.js';
import {
  rotationOf, rotationTeamOf, rotationWeekIndex, rotationPlanIdOn, swapCandidates,
  swapDateAllowed, swapRoleOf, swapConflict, setApprovedSwaps, clearApprovedSwaps, isSwappedOn
} from '../js/lib/rotation.js';

let pass = 0, fail = 0;
const eq = (name, expected, actual) => {
  const e = JSON.stringify(expected), a = JSON.stringify(actual), ok = e === a;
  ok ? pass++ : fail++;
  console.log(`  ${ok ? '\x1b[32m✓\x1b[0m' : '\x1b[31m✗\x1b[0m'} ${name}`
    + (ok ? '' : `\n      توقّعنا ${e}\n      وجاء   ${a}`));
};

const days = (type, start, end) => Object.fromEntries([0, 1, 2, 3, 4].map((d) => [d, { type, start, end }])
  .concat([[5, { type: 'off', start: '', end: '' }], [6, { type, start, end }]]));
const am = { id: 'plan_am', name: 'صباحي', active: true, days: days('morning', '09:00', '18:00') };
const pm = { id: 'plan_pm', name: 'مسائي', active: true, days: days('evening', '14:00', '22:00') };
const own = { id: 'plan_own', name: 'خاصة', active: true, days: days('morning', '07:00', '15:00') };
const rotation = {
  planA: 'plan_am', planB: 'plan_pm', startWeek: '2026-12-06',
  members: { a1: { team: 'A', name: 'سالم' }, a2: { team: 'A', name: 'بدر' },
    b1: { team: 'B', name: 'خالد' }, b2: { team: 'B', name: 'أحمد' } }
};
const sales = { id: 'sales', name: 'المبيعات', managerUid: 'mgr', shiftPlanId: 'plan_own', rotation };
const base = {
  shifts: {}, shiftPlans: [am, pm, own], defaultShiftPlanId: '',
  departments: [sales, { id: 'fin', name: 'المالية', shiftPlanId: 'plan_own' }],
  dateExceptions: [{ date: '2026-12-10', type: 'off', label: 'عطلة' }]
};
setSettings(base);
const emp = (id, extra = {}) => ({ id, department: 'المبيعات', ...extra });
const sh = (date, e) => {
  const s = resolveShift(date, new Date(`${date}T00:00:00Z`).getUTCDay(), e.department, e);
  return `${s.src}:${s.start || s.type}`;
};

console.log('\n── الدورة: الشكل ──');
eq('دورة صالحة تُقرأ', true, !!rotationOf(sales));
eq('بلا rotation → null', null, rotationOf({ name: 'x' }));
eq('خطتان متطابقتان → null', null, rotationOf({ rotation: { ...rotation, planB: 'plan_am' } }));
eq('بداية ليست أحداً → null', null, rotationOf({ rotation: { ...rotation, startWeek: '2026-12-07' } }));
eq('بلا أعضاء → null', null, rotationOf({ rotation: { ...rotation, members: null } }));
eq('فريق الموظف', 'B', rotationTeamOf(sales, emp('b1')));
eq('فريق عبر uid قديم', 'A', rotationTeamOf(sales, emp('new', { previousUids: ['a2'] })));
eq('موظف خارج الدورة', null, rotationTeamOf(sales, emp('zz')));
eq('فريق غير صالح يُتجاهل', null,
  rotationTeamOf({ rotation: { ...rotation, members: { q: { team: 'C' } } } }, emp('q')));

console.log('\n── الدورة: الأسابيع ──');
eq('أسبوع البداية = ٠', 0, rotationWeekIndex('2026-12-06', '2026-12-09'));
eq('سبت نفس الأسبوع = ٠', 0, rotationWeekIndex('2026-12-06', '2026-12-12'));
eq('الأحد التالي = ١', 1, rotationWeekIndex('2026-12-06', '2026-12-13'));
eq('بعد ٥ أسابيع', 5, rotationWeekIndex('2026-12-06', '2027-01-10'));
eq('قبل البداية → null', null, rotationWeekIndex('2026-12-06', '2026-12-05'));
eq('A في أسبوع البداية على planA', 'plan_am', rotationPlanIdOn(sales, emp('a1'), '2026-12-07'));
eq('B في أسبوع البداية على planB', 'plan_pm', rotationPlanIdOn(sales, emp('b1'), '2026-12-07'));
eq('A الأسبوع الثاني على planB', 'plan_pm', rotationPlanIdOn(sales, emp('a1'), '2026-12-14'));
eq('B الأسبوع الثاني على planA', 'plan_am', rotationPlanIdOn(sales, emp('b1'), '2026-12-14'));
eq('A الأسبوع الثالث يرجع planA', 'plan_am', rotationPlanIdOn(sales, emp('a1'), '2026-12-21'));
eq('تبديل يقلب الفريق', 'plan_pm', rotationPlanIdOn(sales, emp('a1'), '2026-12-07', true));
eq('قبل البداية لا خطة', '', rotationPlanIdOn(sales, emp('a1'), '2026-12-03'));
/* أول يوم للدورة وسط أسبوع البداية: دورة الرواتب تبدأ ٢٦ والأسبوع الأحد */
const midWeek = { ...sales, rotation: { ...rotation, from: '2026-12-09' } };
eq('قبل أول يوم للدورة لا خطة ولو في أسبوع البداية', '', rotationPlanIdOn(midWeek, emp('a1'), '2026-12-08'));
eq('ومن أول يوم تعمل', 'plan_am', rotationPlanIdOn(midWeek, emp('a1'), '2026-12-09'));
eq('وعدّ الأسابيع من أسبوع البداية لا من أول يوم', 'plan_pm', rotationPlanIdOn(midWeek, emp('a1'), '2026-12-13'));
eq('from غير صالح كأنه غير موجود', 'plan_am',
  rotationPlanIdOn({ ...sales, rotation: { ...rotation, from: 'x' } }, emp('a1'), '2026-12-07'));

console.log('\n── resolveShift ──');
eq('عضو A أسبوع البداية → صباحي من الدورة', 'rotation:09:00', sh('2026-12-07', emp('a1')));
eq('عضو B أسبوع البداية → مسائي من الدورة', 'rotation:14:00', sh('2026-12-07', emp('b1')));
eq('عضو A الأسبوع الثاني → مسائي', 'rotation:14:00', sh('2026-12-14', emp('a1')));
eq('الجمعة راحة في الخطتين', 'rotation:off', sh('2026-12-11', emp('a1')));
eq('الدورة تتقدّم على خطة الموظف', 'rotation:09:00', sh('2026-12-07', emp('a1', { shiftPlanId: 'plan_own' })));
eq('خارج الدورة → خطة القسم كما كان', 'deptPlan:07:00', sh('2026-12-07', emp('zz')));
eq('قبل بداية الدورة → خطة القسم كما كان', 'deptPlan:07:00', sh('2026-12-03', emp('a1')));
eq('العطلة الرسمية فوق الدورة', 'exception:off', sh('2026-12-10', emp('a1')));
eq('نداء بلا موظف لا يلمس الدورة', 'deptPlan',
  resolveShift('2026-12-07', 1, 'المبيعات').src);
eq('قسم بلا دورة لا يتغيّر', 'deptPlan:07:00', sh('2026-12-07', { id: 'a1', department: 'المالية' }));
setSettings({ ...base, shiftPlans: [{ ...am, active: false }, pm, own] });
eq('خطة معطّلة في الدورة تسقط للطبقة التالية', 'deptPlan:07:00', sh('2026-12-07', emp('a1')));
setSettings(base);

setApprovedRosterEntries([{ weekStart: '2026-12-06', employeeUid: 'a1', departmentId: 'sales',
  department: 'المبيعات', approvedDays: { 1: { kind: 'rest' } } }]);
eq('الجدول الأسبوعي المعتمد فوق الدورة', 'weeklyRoster:off', sh('2026-12-07', emp('a1')));
clearApprovedRosterEntries();

console.log('\n── التبديل المعتمد ──');
setApprovedSwaps([
  { date: '2026-12-08', requesterUid: 'a1', partnerUid: 'b1', status: 'approved' },
  { date: '2026-12-09', requesterUid: 'a2', partnerUid: 'b2', status: 'pendingManager' },
  { date: '2026-12-09', requesterUid: 'a1', partnerUid: 'b2', status: 'rejected' }
]);
eq('الطالب يأخذ وردية الزميل', 'swap:14:00', sh('2026-12-08', emp('a1')));
eq('الزميل يأخذ وردية الطالب', 'swap:09:00', sh('2026-12-08', emp('b1')));
eq('تسمية التبديل', 'تبديل مع زميل · مسائي',
  resolveShift('2026-12-08', 2, 'المبيعات', emp('a1')).exLabel);
eq('اليوم التالي يرجع طبيعي', 'rotation:09:00', sh('2026-12-09', emp('a1')));
eq('المعلّق لا يغيّر شيئاً', 'rotation:09:00', sh('2026-12-09', emp('a2')));
eq('المرفوض لا يغيّر شيئاً', 'rotation:14:00', sh('2026-12-09', emp('b2')));
eq('isSwappedOn عبر uid قديم', true, isSwappedOn({ id: 'new', previousUids: ['b1'] }, '2026-12-08'));
setApprovedSwaps([
  { date: '2026-12-08', requesterUid: 'a1', partnerUid: 'b1', status: 'approved' },
  { date: '2026-12-08', requesterUid: 'a1', partnerUid: 'b2', status: 'approved' }
]);
eq('تبديلان معتمدان لا يرجعانه لفريقه', 'swap:14:00', sh('2026-12-08', emp('a1')));
clearApprovedSwaps();
eq('بعد المسح يرجع طبيعي', 'rotation:09:00', sh('2026-12-08', emp('a1')));

console.log('\n── الطلب ──');
eq('المرشّحون من الفريق الآخر فقط', ['أحمد', 'خالد'], swapCandidates(sales, emp('a1')).map((x) => x.name));
eq('خارج الدورة لا مرشّحين', [], swapCandidates(sales, emp('zz')));
eq('اليوم نفسه مسموح', true, swapDateAllowed('2026-12-03', '2026-12-03'));
eq('أمس ممنوع', false, swapDateAllowed('2026-12-02', '2026-12-03'));
eq('بعد ٦٠ يوماً مسموح', true, swapDateAllowed('2027-02-01', '2026-12-03'));
eq('بعد ٦١ يوماً ممنوع', false, swapDateAllowed('2027-02-02', '2026-12-03'));
eq('دور الطالب', 'requester', swapRoleOf({ requesterUid: 'a1', partnerUid: 'b1' }, emp('a1')));
eq('دور الزميل', 'partner', swapRoleOf({ requesterUid: 'a1', partnerUid: 'b1' }, emp('b1')));
eq('ليس طرفاً', null, swapRoleOf({ requesterUid: 'a1', partnerUid: 'b1' }, emp('a2')));
const list = [
  { date: '2026-12-08', requesterUid: 'a1', partnerUid: 'b1', status: 'pendingPartner' },
  { date: '2026-12-09', requesterUid: 'a2', partnerUid: 'b2', status: 'cancelled' }
];
eq('تعارض مع طلب قائم للزميل', true, !!swapConflict(list, '2026-12-08', ['a2', 'b1']));
eq('المسحوب لا يعارض', false, !!swapConflict(list, '2026-12-09', ['a2', 'b2']));

setSettings({});
console.log(`\n${pass} ناجح، ${fail} فاشل`);
if (fail) process.exit(1);
