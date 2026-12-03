/* ═══════════════════════════════════════════════════════════════════════════
   الراوتر — يربط معرّف الصفحة بدالة عرضها.

   هذه الوحدة الوحيدة التي تستورد الصفحات، ولا تستوردها أي صفحة. بهذا تبقى
   شجرة الاستيراد بلا دورات: الصفحات ← المكوّنات ← lib ← الأوراق الطرفية.

   ترتيب العرض مطابق للنسخة القديمة (السطور 798-820):
     تنظيف الصفحة السابقة ← رمز عرض جديد ← الترويسة ← تفريغ ← عرض
   ═══════════════════════════════════════════════════════════════════════════ */

import { $ } from '../lib/dom.js';
import { getMe } from '../lib/state.js';
import { beginRender, onNavigate, getPage, initFromHash, go } from '../lib/nav.js';
import { cleanupPage } from '../lib/lifecycle.js';
import { setPageHeader, setActiveNav, paintBackBtn } from './shell.js';
import { canOpen } from '../config/pages.js';

import * as dashboard      from '../pages/dashboard.js';
import * as homeEmployee   from '../pages/home-employee.js';
import * as attend         from '../pages/attend.js';
import * as requestNew     from '../pages/request-new.js';
import * as requestsMine   from '../pages/requests-mine.js';
import * as inbox          from '../pages/inbox.js';
import * as employees      from '../pages/employees.js';
import * as employeeProfile from '../pages/employee-profile.js';
import * as orgChart       from '../pages/org-chart.js';
import * as myProfile      from '../pages/my-profile.js';
import * as myServices     from '../pages/my-services.js';
import * as myPerformance  from '../pages/my-performance.js';
import * as teamPerformance from '../pages/team-performance.js';
import * as myTasks       from '../pages/my-tasks.js';
import * as myDay         from '../pages/my-day.js';
import * as teamTasks     from '../pages/team-tasks.js';
import * as taskPage      from '../pages/task.js';
import * as tasksAnalytics from '../pages/tasks-analytics.js';
import * as tasksArchive  from '../pages/tasks-archive.js';
import * as teamCalendar from '../pages/team-calendar.js';
import * as announcementsPage from '../pages/announcements.js';
import * as leavePolicy   from '../pages/settings/leave-policy.js';
import * as taskTemplates from '../pages/settings/task-templates.js';
import * as attendanceLog  from '../pages/attendance-log.js';
import * as attendanceReports from '../pages/attendance-reports.js';
import * as weeklyRoster   from '../pages/weekly-roster.js';
import * as shiftSwaps     from '../pages/shift-swaps.js';
import * as payroll        from '../pages/payroll.js';
import * as monthly        from '../pages/monthly.js';
import * as reports        from '../pages/reports.js';
import * as hrDesk         from '../pages/hr-desk.js';
import * as audit          from '../pages/audit.js';
import * as setBranches    from '../pages/settings/branches.js';
import * as setOrg         from '../pages/settings/departments.js';
import * as setShifts      from '../pages/settings/shifts.js';
import * as setRequests    from '../pages/settings/leave-types.js';
import * as setPayroll     from '../pages/settings/payroll-config.js';
import * as settingsHub    from '../pages/settings-hub.js';

const RENDERERS = {
  attend:         attend.render,
  new:            requestNew.render,
  mine:           requestsMine.render,
  inbox:          inbox.render,
  employees:      employees.render,
  profile:        employeeProfile.render,
  org:            orgChart.render,
  'profile-me':   myProfile.render,
  services:       myServices.render,
  performance:    myPerformance.render,
  'team-perf':    teamPerformance.render,
  'my-tasks':     myTasks.render,
  'my-day':       myDay.render,
  'team-tasks':   teamTasks.render,
  task:           taskPage.render,
  'tasks-analytics': tasksAnalytics.render,
  'tasks-archive': tasksArchive.render,
  'team-calendar': teamCalendar.render,
  announcements:  announcementsPage.render,
  'set-leave-policy': leavePolicy.render,
  'set-task-templates': taskTemplates.render,
  attendance:     (v, t) => attendanceLog.render(v, t, { coll: 'attendance',   isDevice: false }),
  'attendance-reports': attendanceReports.render,
  'weekly-roster': weeklyRoster.render,
  swaps:          shiftSwaps.render,
  zklog:          (v, t) => attendanceLog.render(v, t, { coll: 'zkAttendance', isDevice: true  }),
  payroll:        payroll.render,
  monthly:        monthly.render,
  reports:        reports.render,
  'hr-desk':      hrDesk.render,
  audit:          audit.render,
  'set-branches': setBranches.render,
  'set-org':      setOrg.render,
  'set-shifts':   setShifts.render,
  'set-requests': setRequests.render,
  'set-payroll':  setPayroll.render,
  settings:       settingsHub.render
};

async function render() {
  const page = getPage();
  const me = getMe();
  if (!me) return;

  cleanupPage();
  const token = beginRender();
  setActiveNav();
  setPageHeader(page);
  paintBackBtn(page);

  const view = $('#view');
  view.innerHTML = '';
  /* ⚠️ #view ليست حاوية التمرير — المستند هو الذي يتمرّر، فـ view.scrollTop
     كتابة بلا أثر. الموظف كان ينتقل لصفحة الحضور فيجدها مُمرَّرة لأسفل، تحت
     زر «تسجيل حضور» مباشرة، فيظن أن الزر غير موجود. */
  window.scrollTo(0, 0);

  /* الرئيسية تختلف حسب الدور */
  let fn = (page === 'home')
    ? (me.role === 'admin' ? dashboard.render : homeEmployee.render)
    : RENDERERS[page];

  /* صفحة لا يملكها هذا الدور، أو معرّف مكتوب يدوياً في العنوان — نرجعه
     للرئيسية بدل شاشة فارغة. للترتيب فقط؛ المنع الحقيقي في firestore.rules.

     ⚠️ go() لا مجرّد استبدال الدالة: بعد أن صارت الصفحة في العنوان، ترك
     الـ hash على صفحة ممنوعة يعني أن التحديث التالي يعيد المحاولة نفسها،
     وأن الترويسة والقائمة الجانبية تشيران لصفحة غير المعروضة.

     ⚠️ replace لا دفع: الصفحة الممنوعة لا يصحّ أن تدخل مكدّس الرجوع، وإلا
     أعادنا زرّ «رجوع» إليها فحوّلنا الحارس عنها من جديد — حلقة بلا مخرج. */
  if (!fn || (page !== 'home' && !canOpen(page, me.role))) {
    go('home', '', { replace: true });
    return;
  }

  try {
    await fn(view, token);
  } catch (e) {
    console.error('render:' + page, e);
    view.innerHTML = '<div class="card"><div class="empty">تعذّر عرض هذه الصفحة. حدّث الصفحة وحاول مرة ثانية.</div></div>';
  }
}

export function startRouter() {
  onNavigate(render);
  initFromHash('home');   /* يُكمل من حيث وقف المستخدم قبل التحديث */
  render();
}
