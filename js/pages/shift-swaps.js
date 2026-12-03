/* ═══════════════════════════════════════════════════════════════════════════
   تبديل الورديات — يوم معيّن بين زميلين من فريقين مختلفين.

   الدورة: الموظف يطلب ← الزميل يقبل ← مدير القسم يعتمد (قرار المالك
   ٢٠٢٦-١٢-٠٣). صفحة واحدة للأدوار الثلاثة، وكل دور يرى ما يخصّه فقط.

   ⚠️ إخفاء الأزرار هنا تجميل. الحماية في firestore.rules (match /shiftSwaps):
   الفريقان من الإعدادات، والزميل وحده يقبل، والمدير المسمّى وحده يعتمد.
   ═══════════════════════════════════════════════════════════════════════════ */

import { el, esc, toast, openModal } from '../lib/dom.js';
import { getMe, getSettings } from '../lib/state.js';
import { ymdKsa, AR_DAYS } from '../lib/dates.js';
import { card, empty, sectionHead, button, callout, pill } from '../lib/ui.js';
import { resolveShift, shiftText, deptOf } from '../lib/shifts.js';
import {
  SWAP_STATUS, SWAP_STATUS_LABEL, SWAP_MAX_AHEAD_DAYS, TEAM_LABEL,
  rotationOf, rotationTeamOf, swapCandidates, swapDateAllowed, swapRoleOf, swapConflict,
  employeeUidsOf
} from '../lib/rotation.js';
import { getSwaps, createSwap, respondSwap, cancelSwap, reviewSwap } from '../lib/shift-swaps-io.js';
import { managedRosterDepartment } from '../lib/weekly-roster.js';

const dowOf = (date) => new Date(`${date}T00:00:00Z`).getUTCDay();
const dayText = (date) => `${AR_DAYS[dowOf(date)]} ${date}`;
const STATUS_PILL = {
  pendingPartner: 'pending', pendingManager: 'pending', approved: 'approved',
  rejected: 'rejected', declined: 'rejected', cancelled: 'cancelled'
};
const statusPill = (s) => pill(STATUS_PILL[s] || 'pending', SWAP_STATUS_LABEL[s] || s);

/* ⚠️ لا نمرّر الوصف لـ card(): قاعدة `.card>h3+p.desc` تسحبه لفوق بهامش سالب
   يفترض فراغاً بين العناصر غير موجود، فيركب الوصف على العنوان. */
function box(title, desc, ico) {
  const c = card(title, null, ico);
  if (desc) c.appendChild(el('div', 'help mb-3', esc(desc)));
  return c;
}

/* وردية شخص في يوم كما يحسبها المسير — للعرض قبل الطلب، حتى لا يطلب أحد
   تبديلاً لا يغيّر شيئاً (يوم راحة للاثنين، أو قبل بداية الدورة). */
function shiftOn(date, uid, department) {
  return resolveShift(date, dowOf(date), department, { id: uid, department });
}
/* shiftText تعرض exLabel ليوم الراحة («خطة صباحي») — فتبدو جمعتان راحة
   مختلفتين. هنا الراحة راحة، إلا العطلة الرسمية باسمها. */
const offText = (sh) => (sh?.src === 'exception' && sh.exLabel ? sh.exLabel : 'راحة');
const dayShiftText = (sh) => (!sh || sh.type === 'off' ? offText(sh) : shiftText(sh));

function swapRow(s, actions = []) {
  const row = el('div', 'list-row');
  row.innerHTML = `
    <div class="grow">
      <b>${esc(dayText(s.date))}</b> · ${esc(s.requesterName)} ⇄ ${esc(s.partnerName)}
      <div class="cell-sub">${esc(s.department)}${s.note ? ' · ' + esc(s.note) : ''}${
        s.rejectReason ? ' · السبب: ' + esc(s.rejectReason) : ''}</div>
    </div>
    <div>${statusPill(s.status)}</div>`;
  if (actions.length) {
    const box = el('div', 'actions-cell');
    box.append(...actions);
    row.appendChild(box);
  }
  return row;
}

async function act(fn, ok) {
  try { await fn(); toast(ok, 'ok'); }
  catch (e) { console.error('shiftSwaps', e); toast('تعذّر الحفظ — ' + (e.code || e.message), 'err'); }
}

function requestCardFor(me, dept, swaps) {
  const c = box('طلب تبديل يوم', `تبدّل ورديتك ليوم واحد مع زميل من الفريق الآخر. الطلب يروح لزميلك أولاً ثم لمدير القسم. حتى ${SWAP_MAX_AHEAD_DAYS} يوماً قدّام.`, 'calendar');
  const team = rotationTeamOf(dept, me);
  const others = swapCandidates(dept, me);
  if (!others.length) {
    c.appendChild(empty('ما فيه زملاء في الفريق الآخر — راجع الموارد البشرية.', 'people'));
    return c;
  }
  const today = ymdKsa();
  const form = el('div', '');
  form.innerHTML = `
    <div class="field"><label>فريقك</label><div><span class="tag">${esc(TEAM_LABEL[team])}</span></div></div>
    <div class="field"><label for="swDate">اليوم</label>
      <input type="date" id="swDate" min="${today}" value="${today}"></div>
    <div class="field"><label for="swWith">مع الزميل</label>
      <select id="swWith">${others.map((o, i) => `<option value="${i}">${esc(o.name)}</option>`).join('')}</select></div>
    <div class="field"><label for="swNote">ملاحظة (اختياري)</label>
      <input id="swNote" maxlength="200" placeholder="مثلاً: موعد مستشفى الصبح"></div>
    <div class="help" id="swPreview"></div>
    <div class="row"><button class="btn" id="swSend">إرسال الطلب</button></div>`;
  c.appendChild(form);

  const $ = (s) => form.querySelector(s);
  const state = () => {
    const date = $('#swDate').value;
    const partner = others[Number($('#swWith').value)];
    if (!swapDateAllowed(date, today))
      return { err: `اختر يوماً من اليوم إلى ${SWAP_MAX_AHEAD_DAYS} يوماً قدّام.` };
    const mine = shiftOn(date, me.id, me.department);
    const his = shiftOn(date, partner.uid, me.department);
    const preview = `ورديتك ${dayText(date)}: <b>${esc(dayShiftText(mine))}</b> — وردية ${esc(partner.name)}: <b>${esc(dayShiftText(his))}</b>`;
    if (dayShiftText(mine) === dayShiftText(his))
      return { err: preview + '<br>الورديتان متطابقتان في هذا اليوم، فالتبديل لا يغيّر شيئاً.' };
    const clash = swapConflict(swaps, date, [...employeeUidsOf(me), partner.uid]);
    if (clash)
      return { err: preview + `<br>فيه طلب تبديل قائم في نفس اليوم (${esc(clash.requesterName)} ⇄ ${esc(clash.partnerName)}).` };
    return { date, partner, preview };
  };
  const paint = () => {
    const s = state();
    $('#swPreview').innerHTML = s.err ? `<span class="text-danger">${s.err}</span>` : s.preview;
    $('#swSend').disabled = !!s.err;
  };
  $('#swDate').onchange = paint;
  $('#swWith').onchange = paint;
  $('#swSend').onclick = async () => {
    const s = state();
    if (s.err) return paint();
    $('#swSend').disabled = true;
    await act(() => createSwap({ date: s.date, partner: s.partner, note: $('#swNote').value.trim() }),
      'أُرسل الطلب لزميلك');
    $('#swNote').value = '';
    paint();
  };
  paint();
  return c;
}

function rejectModal(s) {
  const m = openModal(`
    <h3>رفض تبديل ${esc(dayText(s.date))}</h3>
    <div class="field"><label for="rjWhy">السبب (اختياري)</label>
      <input id="rjWhy" maxlength="200"></div>
    <div class="row"><button class="btn ghost" id="rjNo">تراجع</button>
      <button class="btn danger" id="rjOk">رفض</button></div>`);
  m.$('#rjNo').onclick = m.close;
  m.$('#rjOk').onclick = async () => {
    await act(() => reviewSwap(s.id, false, m.$('#rjWhy').value.trim()), 'رُفض الطلب');
    m.close();
  };
}

export function render(view) {
  const me = getMe();
  const S = getSettings();
  const swaps = getSwaps();
  const dept = deptOf(me.department);
  const inRotation = !!rotationTeamOf(dept, me);
  const isReviewer = me.role === 'admin' || !!managedRosterDepartment(me, S);

  /* ── المراجع: بانتظار اعتمادك ── */
  if (isReviewer) {
    const mineIds = employeeUidsOf(me);
    const waiting = swaps.filter((s) => s.status === SWAP_STATUS.PENDING_MANAGER
      && !mineIds.includes(s.requesterUid) && !mineIds.includes(s.partnerUid));
    const c = box('بانتظار اعتمادك', 'وافق عليها الزميلان. الاعتماد يغيّر ورديتهما ذاك اليوم في الحضور والمسير.', 'inbox');
    if (!waiting.length) c.appendChild(empty('ما فيه طلبات تبديل بانتظارك', 'check'));
    waiting.forEach((s) => c.appendChild(swapRow(s, [
      button('اعتماد', 'btn sm', () => act(() => reviewSwap(s.id, true), 'اعتُمد التبديل')),
      button('رفض', 'btn sm danger', () => rejectModal(s))
    ])));
    view.appendChild(c);
  }

  /* ── الموظف في الدورة ── */
  if (inRotation) {
    const incoming = swaps.filter((s) => s.status === SWAP_STATUS.PENDING_PARTNER
      && swapRoleOf(s, me) === 'partner');
    if (incoming.length) {
      const c = box('زملاء يطلبون التبديل معك', 'قبولك يرسل الطلب لمدير القسم.', 'people');
      incoming.forEach((s) => c.appendChild(swapRow(s, [
        button('قبول', 'btn sm', () => act(() => respondSwap(s.id, true), 'قبلت — أُرسل للمدير')),
        button('اعتذار', 'btn sm ghost', () => act(() => respondSwap(s.id, false), 'اعتذرت عن الطلب'))
      ])));
      view.appendChild(c);
    }
    view.appendChild(requestCardFor(me, dept, swaps));
  } else if (!isReviewer) {
    view.appendChild(callout('info', 'قسمك ما عليه دورة شفتات',
      'تبديل الورديات للأقسام اللي فيها فريقان يتناوبان. لو تحتاج تبديلاً كلّم مديرك.'));
    return;
  }

  /* ── السجل ── */
  const mine = swaps.filter((s) => swapRoleOf(s, me));
  const history = isReviewer ? swaps : mine;
  const c = card('');
  c.appendChild(sectionHead(isReviewer ? 'كل طلبات التبديل' : 'طلباتي'));
  if (!history.length) c.appendChild(empty('لا طلبات بعد', 'list'));
  history.slice(0, 60).forEach((s) => {
    const canCancel = swapRoleOf(s, me) === 'requester'
      && [SWAP_STATUS.PENDING_PARTNER, SWAP_STATUS.PENDING_MANAGER].includes(s.status);
    c.appendChild(swapRow(s, canCancel
      ? [button('سحب', 'btn sm ghost', () => act(() => cancelSwap(s.id), 'سُحب الطلب'))] : []));
  });
  view.appendChild(c);

  if (me.role === 'admin' && !(S.departments || []).some((d) => rotationOf(d)))
    view.appendChild(callout('info', 'لا قسم عليه دورة بعد',
      'فعّل الدورة من الإعدادات ← الأقسام والهيكل ← «الدورة».'));
}
