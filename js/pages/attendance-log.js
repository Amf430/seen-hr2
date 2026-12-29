import { el, esc, toast, openModal } from '../lib/dom.js';
import { icon } from '../lib/icons.js';
import { db, doc, getDoc } from '../lib/firebase.js';
import { getUsers, getRequests } from '../lib/state.js';
import { refreshUsers } from '../lib/users.js';
import { recentCyclesList, ymd, AR_DAYS } from '../lib/dates.js';
import { fmtDur, hm, fmtDT, fmtDist, tsToDate, decimalHoursHHMM } from '../lib/format.js';
import { fetchAttendance, buildDailyStatus } from '../lib/attendance.js';
import { attendanceExport } from '../lib/excel.js';
import { locCell, openDayDetail, openSessionDetail } from '../components/location-view.js';
import {
  dayPunches, punchPlace, punchPlaceText, punchesAt, sourceSessionRows
} from '../lib/attendance-sources.js';
import { penaltyTarget } from '../lib/attendance-pipeline.js';
import { isStale, rerender } from '../lib/nav.js';
import { photoUsage, purgePhotosBefore } from '../lib/photo.js';
import {
  adjustedUnifiedAttendance, adjustmentsInRange, missingPunchPenaltyState
} from '../lib/adjustments.js';
import { openMissingPunchPenalty } from '../components/adjust-modal.js';
import { openTypedConfirm } from '../components/review-modals.js';
import { logAction } from '../lib/audit.js';
import { card, empty, tableWrap, sectionHead, button, callout, pageHead } from '../lib/ui.js';
import { requestCard } from '../components/request-card.js';
import { readBridgeStatus } from '../lib/bridge-status.js';
import { attendanceDerivedSourcesReady, attendanceExportAvailable } from '../lib/attendance-export-state.js';
import { attendancePresentation } from '../lib/attendance-presentation.js';

/* ⚠️ سجل واحد لا تبويبان (قرار المالك ٢٠٢٦-١٢-٢٩): بصمة الجوال معتمدة إثبات
   حضور مثل جهاز المكتب، فاليوم يُقرأ منهما معاً — أول دخول وآخر خروج. كانت
   الشاشة تفصلهما، فيظهر من دخل بالجوال وطلع من الجهاز ناقصاً في الاثنين.

   ⚠️ الدمج قراءة لا كتابة: المجموعتان تبقيان مستقلّتين، وقاعدة zkAttendance
   تمنع الكتابة على السيرفر (`allow write: if false`). ولذلك يبقى مصدر كل بصمة
   ومكانها ظاهرين للأدمن هنا — الجوال وحده يحمل موقعاً وصورة. */
const PUNCH_COLLS = ['zkAttendance', 'attendance'];

/* خلية «من أين سجّل»: المصدر، والفرع، ورابط الخريطة، ووسم الصورة. */
function placeCell(punch) {
  const p = punchPlace(punch);
  if (!p) return '<span class="muted">—</span>';
  /* علامة التصحيح — الأصل مُصحَّح، والقارئ يجب أن يعرف */
  return `<span class="cell-sub">${esc(punchPlaceText(punch))}${
    p.adjusted ? ' <span class="adj-mark" title="صُحِّح يدوياً">مُصحَّح</span>' : ''}${
    p.outside ? ' <span class="pill pill--dot missing">خارج النطاق</span>' : ''}${
    p.loc ? ' ' + locCell(p.loc, p.dist) : ''}${
    p.photo ? ' <span class="pill pill--dot active">صورة</span>' : ''}</span>`;
}

export async function render(view, token) {
  const cycles = recentCyclesList(12);

  view.appendChild(pageHead('سجلات الحضور',
    'سجل واحد من جهاز البصمة والجوال — أول دخول وآخر خروج، ومع كل بصمة من أين سُجّلت.'));

  const head = card('');

  /* ⚠️ الشهر باسمه لا بمدى الدورة. كانت القائمة تقول «26 يوليو ← 25 أغسطس
     2026 (الحالية)» — ٣٠ محرفاً تشرح تعريف الدورة في كل خيار، بينما الأدمن
     يبحث عن شهر. تعريف الدورة مكتوب مرّةً تحت الاختيار لمن يحتاجه.
     cycleName يأخذ اسم الشهر الذي **تنتهي** فيه الدورة: دورة ٢٦ يوليو ←
     ٢٥ أغسطس هي «أغسطس» عند من يديرها، لا «يوليو». */
  const cycleName = (c) => {
    const e = new Date(c.end);
    return e.toLocaleDateString('ar-SA-u-ca-gregory', { month: 'long', year: 'numeric' });
  };

  const controls = el('div', 'filters filters--tidy');
  controls.innerHTML = `
    <div class="field"><label for="atCyc">الشهر</label>
      <select id="atCyc">${cycles.map((c, i) =>
        `<option value="${i}">${esc(cycleName(c))}${i === 0 ? ' — الحالي' : ''}</option>`).join('')}</select></div>
    <div class="field"><label for="atEmp">الموظف</label><select id="atEmp"><option value="">كل الموظفين</option></select></div>
    <div class="field"><label for="atStatus">الحالة</label>
      <select id="atStatus">
        <option value="">كل الحالات</option>
        <option value="present">حاضر</option><option value="late">متأخر</option>
        <option value="absent">غائب</option><option value="leave">إجازة</option>
        <option value="missing">نسيان بصمة الخروج</option>
        <option value="missingIn">نسيان بصمة الحضور</option>
      </select></div>
    <div class="field grow"><label for="atSearch">بحث</label><input id="atSearch" placeholder="اسم أو رقم وظيفي…"></div>`;
  head.appendChild(controls);

  /* الصفّ الثاني: ما يُستعمل أقلّ — طريقة العرض ويوم محدّد والاختصارات */
  const more = el('div', 'filters filters--tidy filters--sub');
  more.innerHTML = `
    <div class="field"><label for="atMode">طريقة العرض</label>
      <select id="atMode">
        <option value="daily">التقرير اليومي</option>
        <option value="sessions">كل البصمات بالتفصيل</option>
      </select></div>
    <div class="field"><label for="atDate">يوم محدّد</label><input id="atDate" type="date"></div>`;
  const quick = el('div', 'chipbar');
  const bToday = button('اليوم', 'btn sm ghost', null, 'calendar');
  const bYest  = button('أمس', 'btn sm ghost', null, 'calendar');
  const bClear = button('مسح الفرز', 'btn sm ghost', null, 'x');
  quick.append(bToday, bYest, bClear);
  more.appendChild(quick);
  head.appendChild(more);
  head.appendChild(el('p', 'help',
    'الدورة الشهرية من ٢٦ إلى ٢٥ — الشهر المعروض هو الذي تُقفل فيه الدورة.'));
  view.appendChild(head);

  /* ⚠️ توقّف الجسر يُقال فوق الجدول لا تحته: بصمات الجهاز تغيب عن السجل
     الموحّد بصمت، فيظهر من بصم في المكتب غائباً وكأن السجل كامل. */
  const bridgeAlert = el('div', '');
  const host = el('div', '');
  view.append(bridgeAlert, host);
  bridgeStatusCard(view, bridgeAlert);
  photoUsageCard(view, cycles);

  /* ⚠️ الحقول موزّعة على صفّين (controls و more) بعد ترتيب الفرز — البحث في
     head يشملهما معاً. البحث في controls وحده كان يُرجع null لحقلَي «طريقة
     العرض» و«يوم محدّد» فتسقط الصفحة عند أول قراءة لقيمتهما. */
  const $c = (s) => head.querySelector(s);
  const ddCyc = $c('#atCyc'), ddMode = $c('#atMode'), ddEmp = $c('#atEmp'),
        inDate = $c('#atDate'), ddStat = $c('#atStatus'), search = $c('#atSearch');

  let recs = [], loadedKey = '', adjustmentsUnavailable = false;

  function fillEmps() {
    const cur = ddEmp.value;
    const list = [...getUsers()].filter((u) => u.role !== 'admin')
      .sort((a, b) => (a.name || '').localeCompare(b.name || ''));
    ddEmp.innerHTML = '<option value="">كل الموظفين</option>' +
      list.map((u) => `<option value="${esc(u.id)}">${esc(u.name)}${u.empId ? ' — ' + esc(u.empId) : ''}</option>`).join('');
    ddEmp.value = cur;
  }
  const matchQ = (name, empId) => {
    const q = search.value.trim();
    if (!q) return true;
    return (name || '').includes(q) || String(empId || '').includes(q);
  };

  function dailyRows(cyc) {
    /* صفحة أدمن — التعويض يُطبَّق هنا ولا يُطبَّق في «أدائي» عند الموظف */
    let rows = buildDailyStatus(cyc, getUsers(), getRequests(), recs, { compensate: true });
    if (ddEmp.value)  rows = rows.filter((r) => r.u.id === ddEmp.value);
    if (inDate.value) rows = rows.filter((r) => r.dateStr === inDate.value);
    if (ddStat.value) rows = rows.filter((r) => r.cls === ddStat.value);
    return rows.filter((r) => matchQ(r.u.name, r.u.empId));
  }
  function sessRows() {
    let rows = sourceSessionRows(recs);
    if (ddEmp.value)  rows = rows.filter((x) => x.uid === ddEmp.value);
    if (inDate.value) rows = rows.filter((x) => x.r.date === inDate.value);
    return rows.filter((x) => matchQ(x.r.employeeName, x.r.employeeEmpId));
  }

  async function draw() {
    const idx = +ddCyc.value, cyc = cycles[idx];
    const key = String(idx);
    if (key !== loadedKey) {
      host.innerHTML = '<div class="card"><div class="empty"><span class="spinner"></span> جارٍ التحميل…</div></div>';
      try {
        await refreshUsers();
        /* ⚠️ المصدران معاً أو لا شيء: سقوط أحدهما وحده يحوّل أيام حاضرة إلى
           غياب في سجل يبدو كاملاً. */
        const [physical, mobile] = await Promise.all(PUNCH_COLLS.map((coll) => fetchAttendance(cyc, coll)));
        let adjs = [];
        adjustmentsUnavailable = false;
        /* ── التصحيحات تُقرأ فوق الأصل ──
           ⚠️ بدون هذا كان السجل يعرض الوقت الخاطئ بعد تصحيحه: القيد يُحفظ
           فعلاً ويُطبَّق في المسير، لكن الشاشة التي صحّح منها الأدمن تبقى على
           حالها — فيظنّ أن الحفظ فشل ويكرّره. المسير كان الشاشة الوحيدة
           التي تطبّقها (payroll.js). */
        try {
          adjs = await adjustmentsInRange(ymd(cyc.start), ymd(cyc.end));
        } catch (e) {
          console.error('adjustments', e);
          adjustmentsUnavailable = true;
        }
        recs = adjustedUnifiedAttendance(getUsers(), physical, mobile, adjs);
        /* لا نثبت دورة ناقصة في الكاش: تغيير العرض أو الفلتر بعد خطأ مؤقت
           يجب أن يعيد محاولة التصحيحات، لا أن يعيد رسم الأوقات الخام للأبد. */
        loadedKey = attendanceDerivedSourcesReady({
          requestsReady: true,
          adjustmentsReady: !adjustmentsUnavailable
        }) ? key : '';
        fillEmps();
      } catch (e) {
        console.error(e);
        host.innerHTML = '<div class="card"><div class="empty">تعذّر التحميل — تأكد من نشر قواعد الأمان المحدّثة</div></div>';
        return;
      }
    }
    if (isStale(token)) return;

    host.innerHTML = '';
    if (adjustmentsUnavailable) {
      host.appendChild(callout('warn', 'الأوقات المعروضة خام وغير مصحّحة',
        'تعذّرت قراءة تصحيحات الحضور لهذه الدورة؛ لا تعتمد هذا العرض كحقيقة نهائية قبل إعادة المحاولة.'));
    }
    const isDaily = ddMode.value === 'daily';
    ddStat.disabled = !isDaily;
    const rows = isDaily ? dailyRows(cyc) : sessRows();

    const c = card('');
    const canExport = attendanceExportAvailable({
      mode: isDaily ? 'daily' : 'sessions',
      requestsReady: true,
      adjustmentsReady: !adjustmentsUnavailable
    });
    c.appendChild(sectionHead(
      `${isDaily ? 'التقرير اليومي' : 'كل البصمات'} — ${cyc.label}`,
      canExport ? button('تصدير المعروض (Excel)', 'btn sm',
        () => attendanceExport(cyc, isDaily ? rows : null, isDaily ? null : rows)) : null));

    const bits = [];
    if (ddEmp.value) { const u = getUsers().find((x) => x.id === ddEmp.value); bits.push('الموظف: ' + (u ? u.name : '—')); }
    if (inDate.value) bits.push('اليوم: ' + inDate.value);
    if (isDaily && ddStat.value) bits.push('الحالة: ' + ddStat.options[ddStat.selectedIndex].text);
    c.appendChild(el('p', 'desc', `${rows.length} نتيجة${bits.length ? ' · فرز: ' + bits.join(' · ') : ''}`));

    if (!rows.length) c.appendChild(empty('لا بيانات مطابقة للفرز الحالي', isDaily ? 'calendar' : 'clock'));
    else if (isDaily) {
      /* ── التقرير اليومي قابل للنقر أيضاً ──
         هنا وحده تظهر الحالة (حاضر/متأخر/غائب/نسيان بصمة)، فهنا يكتشف الأدمن
         الخطأ. كان التصحيح متاحاً في العرض التفصيلي فقط — أي أن الشاشة التي
         تُظهر المشكلة غير الشاشة التي تحلّها، ولا شيء يربطهما.

         ⚠️ «غائب» بلا سجل إطلاقاً لا يُفتح: لا جلسة تُصحَّح. تسجيل حضور لم
         يُبصم أصلاً عملٌ آخر، ولو فُتحت النافذة لعرضت جلسة فارغة بلا معنى. */
      const wrap = tableWrap(`
        <table>
          <thead><tr><th>الموظف</th><th class="num">الرقم الوظيفي</th><th class="num">التاريخ</th><th>اليوم</th><th>الحالة</th><th class="num">الدخول الرسمي</th><th>مكان الدخول</th><th class="num">الخروج الرسمي</th><th>مكان الخروج</th><th class="num">الساعات</th><th>ملاحظة</th><th>إجراء</th></tr></thead>
          <tbody>${rows.map((r, i) => {
            const can = dayPunches(r.rec).length > 0;
            const p = attendancePresentation(r);
            const penalty = missingPunchPenaltyState(r.rec);
            const missingField = penaltyFieldOf(r, penalty);
            const actions = [
              p.hasApproved ? `<span class="pill pill--dot present">استئذان معتمد</span>
                ${p.deductibleLateMinutes ? `<span class="pill pill--dot missing">${p.deductibleLateMinutes} د تأخير خاضعة للخصم</span>` : ''}
                ${p.uncoveredEarlyMinutes ? `<span class="pill pill--dot missing">${p.uncoveredEarlyMinutes} د خروج غير مغطاة</span>` : ''}
                ${p.uncoveredMidMinutes ? `<span class="pill pill--dot missing">${p.uncoveredMidMinutes} د أثناء الدوام غير مغطاة</span>` : ''}
                <button class="btn ghost sm" type="button" data-permission="${i}" aria-label="تفاصيل الاستئذان">التفاصيل</button>` : '',
              missingField ? `${penalty.minutes
                ? `<span class="pill pill--dot missing">خصم ${decimalHoursHHMM(penalty.minutes / 60)}</span>` : ''}
                <button class="btn ghost sm" type="button" data-penalty="${i}">ساعات الخصم</button>` : ''
            ].filter(Boolean).join('');
            return `<tr${can ? ` data-daily="${i}" class="is-clickable"` : ''}>
            <td><b>${esc(r.u.name)}</b></td><td class="num">${esc(r.u.empId || '—')}</td>
            <td class="num nowrap">${esc(r.dateStr)}</td><td>${AR_DAYS[r.dow]}</td>
            <td><span class="pill pill--dot ${esc(r.cls)}">${esc(r.status)}</span></td>
            <td class="num text-green">${p.officialIn ? hm(p.officialIn) : '—'}</td>
            <td>${placeCell(punchesAt(r.rec, r.firstIn)[0])}</td>
            <td class="num text-red">${p.officialOut ? hm(p.officialOut) : '—'}</td>
            <td>${placeCell(punchesAt(r.rec, r.lastOut)[0])}</td>
            <td class="num">${r.secs > 0 ? fmtDur(r.secs) : '—'}</td>
            <td class="cell-note"><div class="truncate" title="${esc(p.note)}">${esc(p.note)}</div></td>
            <td>${actions ? `<div class="actions-cell" style="flex-wrap:wrap">${actions}</div>`
              : '<span class="muted">—</span>'}</td></tr>`;
          }).join('')}</tbody>
        </table>`);
      wrap.querySelectorAll('button[data-permission]').forEach((b) => {
        b.onclick = (e) => {
          e.stopPropagation();
          const r = rows[+b.dataset.permission];
          const p = attendancePresentation(r);
          const m = openModal('<h3>الاستئذان المرتبط بسجل الحضور</h3>');
          const body = m.modal.querySelector('.modal__body');
          const times = el('p', 'desc');
          times.textContent = `البصمات الفعلية: ${p.actualIn ? hm(p.actualIn) : '—'} ← ${p.actualOut ? hm(p.actualOut) : '—'} · ` +
            `الوقت الرسمي: ${p.officialIn ? hm(p.officialIn) : '—'} ← ${p.officialOut ? hm(p.officialOut) : '—'} · ` +
            `الساعات المحتسبة: ${r.secs > 0 ? fmtDur(r.secs) : '—'}`;
          body.appendChild(times);
          if (r.note) {
            const audit = el('p', 'help');
            audit.textContent = r.note;
            body.appendChild(audit);
          }
          r.permissions.forEach((p) => body.appendChild(requestCard(p, false)));
        };
      });
      wrap.querySelectorAll('button[data-penalty]').forEach((b) => {
        b.onclick = (e) => {
          e.stopPropagation();
          const r = rows[+b.dataset.penalty];
          const field = penaltyFieldOf(r, missingPunchPenaltyState(r.rec));
          const t = penaltyTarget(r.rec, field, r);
          if (t) openMissingPunchPenalty(t.rec, t.sessionIdx, t.coll, field);
        };
      });
      wrap.querySelectorAll('tr[data-daily]').forEach((tr) => {
        tr.onclick = () => {
          openDayDetail(rows[+tr.dataset.daily]);
        };
      });
      c.appendChild(wrap);
      c.appendChild(el('p', 'help',
        'اضغط أي صف لعرض كل بصماته ومواقعها وتصحيحه يدوياً. الصفوف بلا أي بصمة لا تُفتح.'));
    }
    else {
      /* صفّ لكل جلسة كما سجّلها مصدرها، بلا دمج — هنا يُراجَع اليوم المختلف عليه.
         ⚠️ «دخول» و«خروج» هنا دور البصمة في مصدرها لا في اليوم: كل مصدر يحفظ
         أول بصمة يراها «دخولاً»، والتقرير اليومي هو الذي يحسم الدور. */
      const wrap = tableWrap(`
        <table>
          <thead><tr><th>الموظف</th><th class="num">الرقم الوظيفي</th><th class="num">التاريخ</th><th>اليوم</th><th>المصدر</th><th class="num">#</th><th class="num">أول بصمة</th><th>مكانها</th><th class="num">آخر بصمة</th><th>مكانها</th><th class="num">المدة</th></tr></thead>
          <tbody>${rows.map((row, i) => {
            const s = row.s || {};
            const dur = (s.in && s.out) ? fmtDur((tsToDate(s.out) - tsToDate(s.in)) / 1000)
                      : (s.in ? '<span class="text-green">مفتوحة</span>' : '—');
            const punch = (field) => s[field]
              ? { coll: row.coll, rec: row.r, sessionIdx: row.idx, field, session: s } : null;
            return `<tr data-row="${i}" class="is-clickable">
              <td><b>${esc(row.r.employeeName)}</b></td><td class="num">${esc(row.r.employeeEmpId || '—')}</td>
              <td class="num nowrap">${esc(row.r.date)}</td><td>${AR_DAYS[row.r.dow] || ''}</td>
              <td class="nowrap">${row.coll === 'zkAttendance' ? 'جهاز البصمة' : 'الجوال'}</td>
              <td class="num">${row.idx + 1}</td>
              <td class="num text-green">${s.in ? hm(s.in) : '—'}</td>
              <td>${placeCell(punch('in'))}</td>
              <td class="num text-red">${s.out ? hm(s.out) : '—'}</td>
              <td>${placeCell(punch('out'))}</td>
              <td class="num">${dur}</td></tr>`;
          }).join('')}</tbody>
        </table>`);

      /* الصف كله يفتح التفصيل — عدا ضغط رابط الخريطة نفسه. */
      wrap.querySelectorAll('tr[data-row]').forEach((tr) => {
        tr.onclick = (e) => {
          if (e.target.closest('a')) return;
          openSessionDetail(rows[+tr.dataset.row]);
        };
      });
      c.appendChild(wrap);
    }
    host.appendChild(c);
  }

  const setDate = (d) => { inDate.value = ymd(d); draw(); };
  bToday.onclick = () => setDate(new Date());
  bYest.onclick  = () => { const d = new Date(); d.setDate(d.getDate() - 1); setDate(d); };
  bClear.onclick = () => { ddEmp.value = ''; inDate.value = ''; ddStat.value = ''; search.value = ''; draw(); };

  [ddCyc, ddMode, ddEmp, inDate, ddStat].forEach((x) => { x.onchange = draw; });
  search.oninput = draw;
  await draw();
}

/* الحقل الذي يخصّه خصم البصمة الناقصة.
   ⚠️ الخصم القائم يُعرض ولو اكتمل اليوم لاحقاً من المصدر الآخر: المسير يطبّقه
   ما دام فعّالاً، وإخفاؤه مع «نسيان البصمة» يترك خصماً لا سبيل لعكسه. */
function penaltyFieldOf(r, penalty) {
  return r.cls === 'missingIn' || penalty.byField.in ? 'in'
    : r.cls === 'missing' || penalty.byField.out ? 'out' : '';
}

/* بطاقة حالة الجسر، وتنبيه فوق الجدول حين لا تصل بصمات الجهاز */
async function bridgeStatusCard(host, alertHost) {
  const c = card('');
  c.innerHTML = '<div class="empty"><span class="spinner"></span> جارٍ قراءة حالة الجسر…</div>';
  host.appendChild(c);

  const state = await readBridgeStatus(async () => {
    const snap = await getDoc(doc(db, 'bridge', 'status'));
    return snap.exists() ? snap.data() : null;
  });

  if (state.status === 'error') {
    console.error('bridge-status', state.error);
    c.innerHTML = `<h3>حالة جسر البصمة</h3>
      <div class="callout callout--danger"><b class="callout__title">تعذّرت قراءة حالة الجسر</b>
      <div class="help">لا يمكن استنتاج أن الجسر متوقّف. تحقّق من الاتصال ثم أعد المحاولة.</div></div>`;
    return;
  }

  if (state.status === 'missing') {
    warnBridgeDown(alertHost);
    c.innerHTML = `<h3>حالة جسر البصمة</h3>
      <div class="callout callout--warn"><b class="callout__title">لم يُسجّل الجسر أي نبض بعد</b>
      <div class="help">شغّل <b>zk_bridge.py</b> على الكمبيوتر المتصل بشبكة الجهاز.</div></div>`;
    return;
  }

  const d = state.data;

  const last = d.lastRun && d.lastRun.toDate ? d.lastRun.toDate() : null;
  const mins = last ? Math.round((Date.now() - last.getTime()) / 60000) : 9999;
  const alive = mins < 15;
  const unk = d.unknownIds || [];
  /* الحقلان من جسر محدَّث — وغيابهما جسرٌ قديم على جهاز المكتب */
  const waiting = d.waitingCount || 0, future = d.futurePunches || [];
  if (!alive || !d.deviceOk) warnBridgeDown(alertHost, last);
  if (future.length) warnDeviceClock(alertHost, future);

  c.innerHTML = `<h3>حالة جسر البصمة</h3>
    <div class="detail-list">
      <div class="detail-line"><span class="k">الجسر</span><span class="v ${alive ? 'text-green' : 'text-red'}">${alive ? 'يعمل' : 'متوقّف أو منقطع'}</span></div>
      <div class="detail-line"><span class="k">آخر نبض</span><span class="v">${last ? fmtDT(last) + ` (قبل ${mins} دقيقة)` : '—'}</span></div>
      <div class="detail-line"><span class="k">الاتصال بالجهاز</span><span class="v ${d.deviceOk ? 'text-green' : 'text-red'}">${d.deviceOk ? 'ناجح' : '❌ فاشل'}</span></div>
      <div class="detail-line"><span class="k">عنوان الجهاز</span><span class="v num">${esc(d.deviceIp || '—')}</span></div>
      <div class="detail-line"><span class="k">سجلات في الجهاز</span><span class="v num">${d.readCount != null ? d.readCount : '—'}</span></div>
      <div class="detail-line"><span class="k">رُفع في آخر دورة</span><span class="v num">${d.newCount != null ? d.newCount : '—'}</span></div>
      ${d.error ? `<div class="detail-line"><span class="k">آخر خطأ</span><span class="v text-red">${esc(d.error)}</span></div>` : ''}
    </div>
    ${unk.length ? `<div class="callout callout--warn mt-3">
      <b class="callout__title">أرقام بصمة غير مرتبطة بأي موظف</b>
      <div class="help"><b>${unk.map(esc).join('، ')}</b><br>
      افتح «ملفات الموظفين» واكتب الرقم في حقل «الرقم الوظيفي» للموظف الصحيح.${
        waiting ? `<br>البصمات المحفوظة: <b class="num">${waiting}</b>، وتُحسب خلال ربع ساعة من إضافة الرقم.` : ''}</div></div>` : ''}`;
}

/* ⚠️ فوق الجدول لا في بطاقة الجسر: أصحاب هذه البصمات يظهرون غائبين. و`seen`
   وقت وصولها للجسر — يقرأ الجهاز كل دقيقة، فهو أقرب ما نعرفه لوقتها الصحيح. */
function warnDeviceClock(host, list) {
  const lines = list.map((f) =>
    `رقم ${f.empId}: وصلت ${fmtDT(f.seen.toDate())}، والجهاز كتبها ${fmtDT(f.at.toDate())}`);
  host.appendChild(callout('warn', 'ساعة جهاز البصمة متقدّمة',
    `صحّح التاريخ والوقت من إعدادات الجهاز. هذه البصمات ما انحسبت، فأضِفها بتصحيح يدوي — ${lines.join(' · ')}`));
}

function warnBridgeDown(host, last) {
  host.appendChild(callout('warn', 'بصمات جهاز المكتب لا تصل الآن',
    `${last ? `آخر اتصال ${fmtDT(last)}. ` : ''}بصمات الجهاز الجديدة ما وصلت، فيظهر أصحابها ناقصين أو غائبين حتى يعود الجسر — التفاصيل أسفل الصفحة.`));
}

/* ═══════════════════════════════════════════════════════════════════════════
   استهلاك صور إثبات الموقع.

   ⚠️ سبب وجود هذه البطاقة: الصور تُخزَّن في Firestore لا في Storage (الأخير
   يشترط خطة Blaze المدفوعة). الحدّ المجاني غيغابايت واحد، والصور تنمو بلا
   سقف طبيعي — بلا لوحة تُظهر الاستهلاك يمتلئ الحدّ بصمت ويتوقّف النظام كله
   عن الكتابة، لا الصور وحدها.

   الحذف بضغطة الأدمن لا تلقائياً: لا رجعة فيه، والقرار له لا للكود.
   ═══════════════════════════════════════════════════════════════════════════ */
const FREE_TIER_BYTES = 1024 * 1024 * 1024;   /* ١ غيغابايت */
const mb = (b) => (b / 1048576).toFixed(1);

async function photoUsageCard(view, cycles) {
  const c = card('صور إثبات الموقع', 'تُلتقط ممن يسجّل خارج نطاق فرعه أو بوضع «من أي مكان».', 'camera');
  const host = el('div', '', '<div class="empty"><span class="spinner"></span> جارٍ حساب المساحة…</div>');
  c.appendChild(host);
  view.appendChild(c);

  let u;
  try { u = await photoUsage(); }
  catch (e) { console.error(e); host.innerHTML = '<p class="help">تعذّر قراءة مخزون الصور.</p>'; return; }

  /* أقدم دورة نُبقيها — كل ما قبلها قابل للحذف */
  const keepFrom = cycles[Math.min(2, cycles.length - 1)];
  const cutoff = ymd(keepFrom.start);
  const pct = Math.min(100, (u.bytes / FREE_TIER_BYTES) * 100);

  host.innerHTML = `
    <div class="usage">
      <div>
        <b class="num">${u.count}</b> صورة · <b class="num">${mb(u.bytes)}</b> م.ب
        <div class="help">من أصل ١٠٢٤ م.ب في الحدّ المجاني (${pct.toFixed(1)}٪)</div>
      </div>
      <div class="usage__bar"><i style="width:${Math.max(1, pct)}%"></i></div>
    </div>`;

  host.appendChild(button(`حذف الصور الأقدم من ${cutoff}`, 'btn sm ghost', () => {
    openTypedConfirm({
      title: 'حذف صور الدورات القديمة',
      body: `تُحذف كل صورة إثبات قبل <b>${esc(cutoff)}</b> — أي ما قبل الدورات الثلاث الأخيرة.<br><br>
             سجلات الحضور نفسها والمواقع الجغرافية <b>لا تُمسّ</b>. الصور وحدها.`,
      phrase: 'حذف',
      confirmLabel: 'حذف الصور القديمة',
      run: async () => {
        const n = await purgePhotosBefore(cutoff);
        await logAction('حذف صور إثبات قديمة', `${n} صورة قبل ${cutoff}`);
        toast(`حُذفت ${n} صورة`, 'ok');
        rerender();
      }
    });
  }, 'trash'));

  if (pct > 60) host.appendChild(callout('warn', 'المخزون تجاوز ٦٠٪ من الحدّ المجاني',
    'احذف الصور القديمة — امتلاء الحدّ يوقف كل كتابة في النظام لا الصور وحدها.'));
}
