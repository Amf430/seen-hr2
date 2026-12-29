/* ═══════════════════════════════════════════════════════════════════════════
   نوافذ المراجعة — موافقة، رفض، إلغاء موافقة، سحب طلب.
   كانت مكرّرة بنفس البنية ثلاث مرات في الملف القديم.
   ═══════════════════════════════════════════════════════════════════════════ */

import { openModal, toast, esc } from '../lib/dom.js';
import { approve, reject, revokeApproval, withdraw } from '../lib/requests.js';
import { getRequests, getUsers } from '../lib/state.js';
import { overlappingLeaves } from '../lib/leave-balance.js';
import { fmtDate, plural } from '../lib/format.js';
import { STATUS_AR } from '../lib/dates.js';

/* نافذة تطلب سبباً نصياً إلزامياً ثم تنفّذ */
function reasonModal({ title, help, placeholder, confirmLabel, busyLabel, run }) {
  const m = openModal(`
    <h3>${esc(title)}</h3>
    ${help ? `<div class="help">${help}</div>` : ''}
    <div class="field">
      <label for="rmReason">السبب (يظهر للموظف) *</label>
      <textarea id="rmReason" maxlength="500" placeholder="${esc(placeholder)}"></textarea>
    </div>
    <div class="err" id="rmErr"></div>
    <div class="row">
      <button class="btn ghost" id="rmCancel">تراجع</button>
      <button class="btn danger" id="rmOk">${esc(confirmLabel)}</button>
    </div>`);

  m.$('#rmCancel').onclick = m.close;
  m.$('#rmOk').onclick = async () => {
    const reason = m.$('#rmReason').value.trim();
    if (!reason) { m.$('#rmErr').textContent = 'اكتب السبب أولاً'; m.$('#rmReason').focus(); return; }
    const btn = m.$('#rmOk');
    btn.disabled = true; btn.textContent = busyLabel;
    try { await run(reason); m.close(); }
    catch (e) {
      console.error(e);
      m.$('#rmErr').textContent = 'تعذّر التنفيذ — تحقّق من الإنترنت وحاول مرة ثانية';
      btn.disabled = false; btn.textContent = confirmLabel;
    }
  };
}

/* الموافقة، وقبلها تنبيه لو تداخلت الإجازة مع إجازة ثانية لنفس الموظف.
   ⚠️ تنبيه لا منع: قد تكون الثانية تمديداً يعرفه من يعتمد. والمنع مكانه عند
   التقديم (submitRequest).

   → true لو اعتُمد، و false لو تراجع المراجِع. ويرمي خطأ approve كما هو. */
export function openApprove(r) {
  const clashes = r.type !== 'leave' ? [] : overlappingLeaves(r, getRequests(),
    getUsers().find((u) => u.id === r.employeeUid) || r.employeeUid);
  if (!clashes.length) return approve(r).then(() => true);

  return new Promise((resolve, rejectWith) => {
    let going = false;
    const m = openModal(`
      <h3>إجازة لنفس الأيام</h3>
      <p>طلب ${esc(r.employeeName)} من ${fmtDate(r.startDate)} إلى ${fmtDate(r.endDate)} يتداخل مع:</p>
      <div class="callout callout--warn">${clashes.map((c) =>
        `<div>${esc(c.categoryLabel)} من ${fmtDate(c.startDate)} إلى ${fmtDate(c.endDate)} (${esc(STATUS_AR[c.status])})</div>`).join('')}</div>
      <div class="help">الأيام المشتركة تنحسب في كل إجازة لحالها، فراجع الاثنتين قبل الموافقة.</div>
      <div class="row">
        <button class="btn ghost" id="apCancel">تراجع</button>
        <button class="btn" id="apOk">موافقة رغم التداخل</button>
      </div>`, () => { if (!going) resolve(false); });
    m.$('#apCancel').onclick = m.close;
    m.$('#apOk').onclick = () => {
      going = true;
      m.close();
      approve(r).then(() => resolve(true), rejectWith);
    };
  });
}

/* onDone اختيارية: تُستدعى بعد نجاح الرفض ليحدّث المستدعي عرضه في مكانه.
   المستدعون القدامى يمرّرون معاملاً واحداً ويعملون كما هم. */
export function openReject(r, onDone) {
  reasonModal({
    title: 'رفض الطلب',
    placeholder: 'اكتب سبب الرفض…',
    confirmLabel: 'تأكيد الرفض',
    busyLabel: 'جارٍ الرفض…',
    run: async (reason) => { await reject(r, reason); onDone?.(); }
  });
}

/* ما يرجع مع الإلغاء. الطلبات المعتمدة قبل حفظ «كم انخصم» يُنبَّه عليها:
   يرجع لها عدد أيام الطلب، وقد يكون المخصوم أقل. */
function revokeEffectText(r) {
  if (r.type === 'attendanceFix') return ' وترجع بصمة ذلك اليوم كما كانت قبل التصحيح';
  if (r.type !== 'leave' || !r.deduct) return '';
  if (r.deductedDays === 0) return '، ولا يتغيّر الرصيد لأن الموافقة لم تخصم منه شيئاً';
  const days = (n) => plural(n, ['يوم', 'يومين', 'أيام']);
  return r.deductedDays == null
    ? ` ويرجع ${days(r.days)} لرصيد الموظف. هذا الطلب اعتُمد قبل ما يحفظ النظام كم انخصم، فراجع الرصيد بعد الإلغاء`
    : ` ويرجع ${days(r.deductedDays)} لرصيد الموظف`;
}

export function openRevoke(r, onDone) {
  reasonModal({
    title: 'إلغاء الموافقة',
    help: `سيتحول الطلب إلى «مرفوض»${revokeEffectText(r)}.`,
    placeholder: 'اكتب سبب إلغاء الموافقة…',
    confirmLabel: 'تأكيد إلغاء الموافقة',
    busyLabel: 'جارٍ التنفيذ…',
    run: async (reason) => { await revokeApproval(r, reason); onDone?.(); }
  });
}

export function openWithdraw(r) {
  const m = openModal(`
    <h3>إلغاء الطلب</h3>
    <div class="help">سيظل الطلب ظاهراً في سجلك بحالة «ملغي».</div>
    <div class="row">
      <button class="btn ghost" id="wdCancel">تراجع</button>
      <button class="btn danger" id="wdOk">تأكيد الإلغاء</button>
    </div>`);
  m.$('#wdCancel').onclick = m.close;
  m.$('#wdOk').onclick = async () => {
    m.$('#wdOk').disabled = true;
    await withdraw(r);
    m.close();
  };
}

/* تأكيد نصّي: يجب كتابة كلمة بعينها — للإجراءات التي لا رجعة فيها */
export function openTypedConfirm({ title, body, phrase, confirmLabel, run }) {
  const m = openModal(`
    <h3>${esc(title)}</h3>
    <div class="callout callout--danger">${body}</div>
    <div class="field">
      <label for="tcInput">للتأكيد اكتب «${esc(phrase)}»</label>
      <input id="tcInput" autocomplete="off" placeholder="${esc(phrase)}">
    </div>
    <div class="err" id="tcErr"></div>
    <div class="row">
      <button class="btn ghost" id="tcCancel">تراجع</button>
      <button class="btn danger" id="tcOk" disabled>${esc(confirmLabel)}</button>
    </div>`);

  const input = m.$('#tcInput'), ok = m.$('#tcOk');
  input.oninput = () => { ok.disabled = input.value.trim() !== phrase; };
  m.$('#tcCancel').onclick = m.close;
  ok.onclick = async () => {
    ok.disabled = true; ok.textContent = 'جارٍ التنفيذ…';
    try { await run(); m.close(); }
    catch (e) {
      console.error(e);
      m.$('#tcErr').textContent = 'تعذّر إكمال العملية';
      ok.disabled = false; ok.textContent = confirmLabel;
    }
  };
}

export { toast };
