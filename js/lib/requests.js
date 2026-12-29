/* ═══════════════════════════════════════════════════════════════════════════
   طلبات الاستئذان والإجازة — الإنشاء والموافقة والرفض وتعديل الأرصدة.
   ═══════════════════════════════════════════════════════════════════════════ */

import {
  db, doc, collection, addDoc, updateDoc, deleteDoc, getDocs, query, where,
  serverTimestamp, runTransaction, Timestamp
} from './firebase.js';
import { getMe, getSettings } from './state.js';
import { approvalEffect, revocationEffect, leaveTypeOf, overlappingLeaves } from './leave-balance.js';
import { TIME_CORRECTION_REVERSAL, reversalIdOf } from './attendance-pipeline.js';
import { hasChain, chainStep, isLastStep, ownsCurrentStep,
         CHAIN_ROLE_AR, chainRoleAr } from './perms.js';
import { toast, safeUrl } from './dom.js';
import { logAction } from './audit.js';
import { REQUEST_TYPE_AR } from './dates.js';
import { fmtDate } from './format.js';
/* ⚠️ النوافذ الزمنية في وحدة نقيّة مستقلة — هذا الملف يجرّ firebase فلا
   يُستورد في node، وإبقاؤها هنا كان يفرض نسخة ثانية داخل ملف الاختبار. */
import { PERM_BACKDATE_DAYS, permOldestDate, permWindowOpen,
         FIX_WINDOW_DAYS, FIX_MAX_PER_CYCLE, fixOldestDate, fixWindowOpen,
         fixCountInCycle, fixableAttendanceRows } from './request-windows.js';
import { attendanceUidOf, employeeUidsOf } from './permission-link.js';

/* ═══════════════════════════════════════════════════════════════════════════
   نافذة الاستئذان — ثلاثة أيام ثم تُغلق

   قرار المالك: الاستئذان يُقدَّم عن يومه أو عن ثلاثة أيام مضت على الأكثر.
   بعدها تُغلق الحالة نهائياً، ويُعتمد التأخير أو الخروج المبكر ذلك اليوم
   «بدون عذر» — يعني يبقى في الحساب ويُخصم عليه.

   ── لماذا نافذة أصلاً ──
   الاستئذان المعتمد يمحو دقائق التأخير من المسير (انظر payroll.js). فبلا
   حدّ زمني يقدر الموظف — بعد أن يرى الخصم في مسيره — أن يقدّم استئذاناً عن
   يوم في أول الشهر فيُلغيه بأثر رجعي. الحدّ يجعل العذر يُقدَّم وقته، حين
   يذكر الجميع ما جرى فعلاً، لا بعد أن يظهر الرقم.

   ⚠️ الحدّ على تاريخ الاستئذان لا على وقت التقديم: «حتى ثلاثة أيام من
   تاريخه». والمقارنة بنصوص YYYY-MM-DD لا بالطوابع الزمنية — نصوص التواريخ
   ترتّب معجمياً فتُقارن مباشرة، وحساب الفروق بالطوابع يُدخِل ساعة اليوم في
   المقارنة فتنقص النافذة يوماً كاملاً قرب منتصف الليل.

   ⚠️ نفس العدد مكرَّر في firestore.rules (permOk). الجدار الحقيقي هناك —
   هذا الملف يعطي الرسالة المفهومة قبل أن يصطدم بها الموظف. أي تغيير هنا
   يتغيّر هناك، وإلا رُفض الطلب برسالة صلاحيات غامضة.
   ═══════════════════════════════════════════════════════════════════════════ */
export const leaveClashText = (r) =>
  `عندك إجازة ${r.status === 'approved' ? 'معتمدة' : 'تحت المراجعة'} من ${fmtDate(r.startDate)} إلى ${fmtDate(r.endDate)}. اختر أيام غيرها، أو ${
    r.status === 'approved' ? 'راجع الموارد البشرية' : 'ألغِها من «طلباتي»'}`;

/* ── إنشاء طلب ──
   الحقول التعريفية (الاسم، القسم، الرقم الوظيفي) تُقرأ من ملف الموظف نفسه.
   القاعدة على السيرفر تتحقق أنها تطابق الملف فعلاً، فما عاد الموظف يقدر
   يرسل قسماً غير قسمه ليوجّه طلبه لمدير أسهل. */
export async function submitRequest(data) {
  const me = getMe();
  /* ⚠️ الحارس هنا لا في النموذج وحده: النموذج يضبط min على حقل التاريخ،
     لكن الحقل يُعدَّل من أدوات المطوّر، والصفحة قد تبقى مفتوحة عبر منتصف
     الليل فيصير التاريخ الذي كان مقبولاً خارج النافذة. */
  if (data.type === 'permission' && !permWindowOpen(data.date)) {
    toast(`أُغلقت نافذة الاستئذان عن ${data.date} — تُقبل حتى ${PERM_BACKDATE_DAYS} أيام من تاريخه`, 'err');
    return false;
  }
  if (data.type === 'permission' &&
      (typeof data.note !== 'string' || !data.note.trim())) {
    toast('أدخل تفاصيل الطلب', 'err');
    return false;
  }
  /* الرابط يُنظَّف قبل الحفظ. القاعدة ترفض أي بروتوكول غير http/https أصلاً،
     لكن التنظيف هنا يعطي الموظف رسالة مفهومة بدل رفض غامض من Firestore. */
  if (data.attachmentLink) {
    const clean = safeUrl(data.attachmentLink);
    if (!clean) { toast('رابط المرفق غير صالح — لازم يبدأ بـ https', 'err'); return false; }
    data.attachmentLink = clean;
  }
  try {
    /* ⚠️ استعلام جديد لا الطلبات المحفوظة في الذاكرة: ذاكرة المدير تحمل
       طلبات قسمه الحالي، وإجازته المسجَّلة تحت قسم سابق ليست فيها.
       ⚠️ والمنع في الواجهة وحدها — القاعدة لا تستعلم عن طلبات أخرى. من
       يتجاوزه يظهر تداخله لمن يعتمد (openApprove). */
    if (data.type === 'leave') {
      const [clash] = overlappingLeaves(data, await requestsOfUser(me), me);
      if (clash) { toast(leaveClashText(clash), 'err'); return false; }
    }
    await addDoc(collection(db, 'requests'), {
      ...data,
      employeeUid:   me.id,
      employeeName:  me.name,
      employeeEmpId: me.empId || '',
      department:    me.department || '',
      status: 'pending',
      rejectReason: '',
      reviewedBy: '',
      reviewedAt: null,
      createdAt: serverTimestamp()
    });
    toast('تم تقديم الطلب بنجاح', 'ok');
    return true;
  } catch (e) {
    console.error(e);
    toast(e.code === 'permission-denied'
      ? 'رُفض الطلب — تأكد أن بياناتك في النظام مكتملة'
      : 'تعذّر تقديم الطلب', 'err');
    return false;
  }
}

/* ═══════════════════════════════════════════════════════════════════════════
   طلب تصحيح بصمة (المرحلة ١٠)

   الموظف الذي نسي بصمة الانصراف يقدّم طلباً بسبب مكتوب، ويمرّ بنفس سلسلة
   الاعتماد القائمة، والأدمن في الخطوة الأخيرة هو من يكتب التصحيح فعلاً.

   ── ثلاثة حدود، وأين يُفرض كلٌّ منها ──

   ١) **نافذة سبعة أيام** — مفروضة في `fixOk()` على السيرفر. تصحيح شهر مضى
      يعني إعادة حساب مسير رواتب صُرِف فعلاً.

   ٢) **السبب ≥ ١٠ أحرف** — مفروض على السيرفر كذلك. «نسيت» لا تشرح شيئاً لمن
      سيعتمد الطلب.

   ٣) ⚠️ **السقف الشهري (٣ في الدورة)** — **في الواجهة وحدها**، ولا يمكن
      فرضه في قاعدة: عدّ طلبات الموظف الأخرى يحتاج استعلاماً داخل القاعدة
      وFirestore لا يقدر عليه. فلا تقرأه على أنه ضمان من السيرفر. من يتجاوزه
      بأدوات المطوّر يقدّم طلباً رابعاً — لكنه يظهر للأدمن الذي يعتمده،
      والعدّاد معروض في تحليلات الموارد البشرية.

   ولماذا سقف أصلاً: بلا حدّ يصير التصحيح باباً خلفياً يُلغي معنى البصمة. */
/* ═══ ما يكتبه القرار خارج وثيقة الطلب ═══

   اعتماد إجازة يخصم الرصيد، وإلغاؤها يُرجع ما خُصم. واعتماد تصحيح بصمة يكتب
   قيده، وإلغاؤه يكتب القيد العكسي. ومكانها واحد لأن الطلب يُعتمد من طريقين
   (بسلسلة وبدونها)، ونسختان تعطيان رقمين لنفس الإجازة حسب الطريق.

   ⚠️ كل القراءات هنا، والكتابة في الدالة المُرجَعة: Firestore يرفض أي قراءة
   بعد أول كتابة في المعاملة.

   → { fields: ما يُضاف على وثيقة الطلب, write: يكتب الباقي } */
async function decisionEffect(tx, cur, decision, reason = '') {
  const nothing = { fields: {}, write: () => {} };

  if (cur.type === 'leave') {
    const type = leaveTypeOf(cur, getSettings().leaveTypes);
    /* ⚠️ نوع غير موجود لا يُعتمد: لا يُعرف هل ينخصم ولا هل هو مدفوع، والجواب
       الوحيد المتاح هو ما كتبه جهاز الموظف على الطلب. */
    if (decision === 'approve' && !type) throw new Error('leave-type-gone');
    const touches = decision === 'approve' ? type.deduct : cur.deduct;
    const uref = doc(db, 'users', cur.employeeUid);
    const usnap = touches ? await tx.get(uref) : null;
    const user = usnap && usnap.exists() ? usnap.data() : null;
    const approved = decision === 'approve' ? approvalEffect(user, cur, type) : null;
    const patch = approved ? approved.user : revocationEffect(user, cur, type);
    return {
      fields: approved ? approved.request : {},
      /* ⚠️ الحقلان معاً في **نفس المعاملة** — مرحلة انتقالية مقصودة.
         `balances` هو ما تقرؤه الشاشات القديمة، و`leaveUsed` هو ما يقرؤه
         النموذج الجديد (leave-balance.js). كتابة أحدهما دون الآخر تجعل
         شاشتين تعرضان رقمين مختلفين لنفس الموظف في نفس اللحظة.

         ولا تُفصَل عن تغيير الحالة أبداً — اقرأ التعليق فوق reviewRequest:
         الفصل كان يترك طلباً معتمَداً برصيد لم يُخصم.

         الحذف يكون بعد تحوّل كل الشاشات، في تنظيف منفصل ومقصود. */
      write: () => { if (patch) tx.update(uref, patch); }
    };
  }

  if (cur.type === 'attendanceFix') {
    const me = getMe();
    const adj = fixAdjustment(cur, me);
    if (!adj) return nothing;
    const ref = (id) => doc(db, 'attendanceAdjustments', id);
    /* ⚠️ تصحيح البصمة يُكتب في **نفس المعاملة** مع الاعتماد النهائي.
       الفصل يترك طلباً معتمَداً بلا تعديل مطبَّق — وهو نفس الدرس المكتوب
       فوق reviewRequest. والكتابة على الأدمن وحده: قاعدة
       attendanceAdjustments تشترط isAdmin()، والتعديل يمسّ المسير. */
    if (decision === 'approve')
      return { fields: {}, write: () => tx.set(ref(adj.id), adj.data) };
    const original = await tx.get(ref(adj.id));
    if (!original.exists()) return nothing;
    return { fields: {}, write: () => tx.set(ref(reversalIdOf(adj.id)),
      fixReversal(adj.id, original.data(), me, reason)) };
  }

  return nothing;
}

/* ═══════════════════════════════════════════════════════════════════════════
   مراجعة طلب — تغيير الحالة وتعديل الرصيد في معاملة واحدة.

   ⚠️ لماذا معاملة واحدة، وليس نداءين متتاليين كما كان:
     1. الحالة كانت تُحدَّث أولاً ثم يُخصم الرصيد. لو انقطع الإنترنت أو أُغلق
        التبويب بينهما يبقى الطلب معتمداً والرصيد لم يُخصم — بلا أي أثر.
     2. زر «موافقة» كان بلا تعطيل، فنقرتان سريعتان تنفّذان الخصم مرتين.
        فحص `status` داخل المعاملة يجعل الثانية تفشل حتماً: لا يكفي تعطيل
        الزر، لأن تبويبين مفتوحين أو مديرين اثنين يتجاوزانه.

   ⚠️ ترتيب Firestore الإلزامي: كل القراءات قبل أي كتابة داخل المعاملة.

   decision: 'approve' · 'revoke' · وبلا قيمة للرفض: لم يُخصم شيء بعد فلا
   قراءة للمستخدم ولا كتابة. مهمّ لمدير القسم: قاعدة users لا تسمح له
   بالكتابة على ملف موظفه.
   ═══════════════════════════════════════════════════════════════════════════ */
async function reviewRequest(r, { from, to, decision, fields }) {
  const rref = doc(db, 'requests', r.id);
  await runTransaction(db, async (tx) => {
    const snap = await tx.get(rref);
    if (!snap.exists()) throw new Error('request-gone');
    if (snap.data().status !== from) throw new Error('already-reviewed');
    const effect = decision
      ? await decisionEffect(tx, { ...snap.data(), id: r.id }, decision, fields.rejectReason) : null;

    tx.update(rref, { status: to, ...fields, ...(effect ? effect.fields : {}) });
    if (effect) effect.write();
  });
}

const REVIEW_ERRORS = {
  'already-reviewed': 'هذا الطلب روجِع بالفعل — حدّث الصفحة لترى حالته الحالية',
  'step-moved':       'تقدّمت السلسلة خطوةً بينما كانت الصفحة مفتوحة — حدّثها',
  'request-gone':     'الطلب لم يعد موجوداً',
  'leave-type-gone':  'نوع الإجازة في هذا الطلب غير موجود في الإعدادات. ارفضه واطلب من الموظف يقدمه من جديد',
  'permission-denied':'ما عندك صلاحية لمراجعة هذا الطلب'
};
const reviewError = (e) => REVIEW_ERRORS[e.code] || REVIEW_ERRORS[e.message] || 'تعذّر تنفيذ العملية';

/* ═══════════════════ سلسلة الموافقات ═══════════════════

   الطلب الذي يحمل حقل `chain` يمرّ بخطوات: كل معتمِد يوقّع خطوته، والطلب
   لا يصير «معتمَداً» إلا بعد آخر خطوة — وعندها فقط يُخصم الرصيد.

   ⚠️ الطلب بلا حقل chain يسلك المسار القديم حرفياً. لا ترحيل بيانات، ولا
   طلب قائم يتغيّر معناه. مطابق تماماً لما تفعله قاعدة hasChain() في
   firestore.rules.

   ⚠️ الرصيد يُخصم عند الخطوة الأخيرة وحدها. خصمه عند كل خطوة يعني خصماً
   مضاعفاً؛ وخصمه عند الأولى يعني خصماً من رصيد طلبٍ قد يُرفض لاحقاً. */
/* ⚠️ نُقلت مسنداتُ السلسلة (hasChain / chainStep / isLastStep / ownsCurrentStep)
   إلى perms.js: هي أسئلة صلاحية خالصة عن طلبٍ ومستخدم، لا عمليات كتابة.
   وبقاؤها هنا كان يجرّ firebase.js — ومعه الـCDN — إلى كل من يسألها، فيمنع
   اختبارها بـ node وحده. تُعاد تصديرها أدناه فلا يتغيّر أي مستورد. */
async function approveChainStep(r) {
  const me = getMe();
  const rref = doc(db, 'requests', r.id);
  const last = isLastStep(r);

  await runTransaction(db, async (tx) => {
    const snap = await tx.get(rref);
    if (!snap.exists()) throw new Error('request-gone');
    const cur = snap.data();
    if (cur.status !== 'pending') throw new Error('already-reviewed');
    if ((cur.step || 0) !== chainStep(r)) throw new Error('step-moved');
    const effect = last ? await decisionEffect(tx, { ...cur, id: r.id }, 'approve') : null;

    tx.update(rref, {
      step: (cur.step || 0) + 1,
      approvals: [...(cur.approvals || []),
        { byUid: me.id, byName: me.name, step: cur.step || 0, at: new Date() }],
      status: last ? 'approved' : 'pending',
      reviewedBy: me.name,
      reviewedAt: serverTimestamp(),
      rejectReason: '',
      ...(effect ? effect.fields : {})
    });
    if (effect) effect.write();
  });
}

/* ═══ بناء قيد التصحيح من طلب attendanceFix ═══
   ⚠️ يُرجع null لو تعذّر بناء الطابع الزمني — فلا يُكتب قيد نصفه صحيح.
   الطلب يبقى معتمَداً والأدمن يرى أن التعديل لم يُطبَّق، وهو أوضح من قيد
   بوقت خاطئ يدخل المسير بصمت. */
function fixAdjustment(r, me) {
  const t = String(r.claimedTime || '');
  if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(t)) return null;
  const when = new Date(`${r.date}T${t}:00`);
  if (isNaN(when)) return null;
  const field = r.field === 'in' || r.field === 'out' ? r.field
              : r.fixKind === 'missingIn' ? 'in' : 'out';
  const targetUid = attendanceUidOf(r);
  const data = {
    /* وثيقة الطلب تبقى مملوكة بـemployeeUid الحالي. قيد التصحيح وحده يتبع
       مفتاح سجل الحضور المستهدف، وقد يكون UID تاريخياً. */
    employeeUid:  targetUid,
    employeeName: r.employeeName || '',
    date:         r.date,
    /* ⚠️ zkAttendance لا attendance: المسير يُحسب على سجل الجهاز، وتصحيحٌ
       يُكتب على سجل الجوال لا يغيّر راتب أحد — فيظنّ الموظف أن طلبه نُفِّذ. */
    coll:         'zkAttendance',
    sessionIdx:   Number(r.sessionIdx) || 0,
    field,
    value:        Timestamp.fromDate(when),
    reason:       `طلب تصحيح معتمَد — ${String(r.reason || '').slice(0, 200)}`,
    byUid:        me.id,
    byName:       me.name,
    at:           serverTimestamp()
  };
  return { id: `${targetUid}_${r.date}_zkAttendance_${data.sessionIdx}_${field}_${r.id}`, data };
}

/* القيد الذي يُبطل التصحيح. حقول المكان تُنسخ من الأصل المحفوظ لا من الطلب:
   القاعدة تطابقهما، والأصل هو ما طُبِّق فعلاً. */
const fixReversal = (id, original, me, reason) => ({
  adjustmentType: TIME_CORRECTION_REVERSAL,
  reversesId:   id,
  employeeUid:  original.employeeUid,
  employeeName: original.employeeName,
  date:         original.date,
  coll:         original.coll,
  sessionIdx:   original.sessionIdx,
  field:        original.field,
  reason:       `إلغاء تصحيح — ${String(reason).slice(0, 200)}`,
  byUid:        me.id,
  byName:       me.name,
  at:           serverTimestamp()
});

export async function approve(r) {
  const me = getMe();
  try {
    if (hasChain(r)) {
      await approveChainStep(r);
      await logAction(isLastStep(r) ? 'اعتماد نهائي لطلب' : 'اعتماد خطوة في سلسلة الموافقات',
        `${REQUEST_TYPE_AR[r.type]} — ${r.employeeName} — خطوة ${chainStep(r) + 1}/${r.chain.length}`);
      toast(isLastStep(r) ? 'اعتُمد الطلب نهائياً' : 'وُقِّعت خطوتك — انتقل الطلب للخطوة التالية', 'ok');
      return;
    }
    await reviewRequest(r, {
      from: 'pending', to: 'approved', decision: 'approve',
      fields: { reviewedBy: me.name, reviewedAt: serverTimestamp(), rejectReason: '' }
    });
  } catch (e) {
    console.error(e);
    toast(reviewError(e), 'err');
    throw e;                      /* المنادي يعيد تفعيل الزر */
  }
  await logAction('موافقة على طلب', `${REQUEST_TYPE_AR[r.type]} — ${r.employeeName}`);
  toast('تمت الموافقة على الطلب', 'ok');
}

export async function reject(r, reason) {
  const me = getMe();
  await reviewRequest(r, {
    from: 'pending', to: 'rejected',
    fields: { rejectReason: reason, reviewedBy: me.name, reviewedAt: serverTimestamp() }
  });
  await logAction('رفض طلب', `${r.employeeName} — ${reason}`);
  toast('تم رفض الطلب');
}

/* إلغاء موافقة سابقة — يُعاد الرصيد المخصوم وتُبطَل البصمة المصحَّحة مع
   تغيير الحالة، لا قبله.
   الشرط from:'approved' يمنع إعادة الرصيد مرتين لو ضُغط الزر من تبويبين. */
export async function revokeApproval(r, reason) {
  const me = getMe();
  await reviewRequest(r, {
    from: 'approved', to: 'rejected', decision: 'revoke',
    fields: { rejectReason: reason, reviewedBy: me.name, reviewedAt: serverTimestamp() }
  });
  await logAction('إلغاء موافقة',
    `${REQUEST_TYPE_AR[r.type]} — ${r.employeeName} — ${reason}`);
  toast('تم إلغاء الموافقة', 'ok');
}

/* سحب الموظف لطلبه — القاعدة تسمح فقط بـ pending ← cancelled */
export async function withdraw(r) {
  try {
    await updateDoc(doc(db, 'requests', r.id), { status: 'cancelled', reviewedAt: serverTimestamp() });
    toast('تم إلغاء الطلب');
  } catch (e) { console.error(e); toast('تعذّر الإلغاء', 'err'); }
}

/* حذف كل طلبات دورة — إجراء إداري لا رجعة فيه */
export async function deleteRequests(list) {
  let done = 0;
  for (const r of list) {
    await deleteDoc(doc(db, 'requests', r.id));
    done++;
  }
  return done;
}

export async function requestsOfUser(user) {
  const snap = await getDocs(query(collection(db, 'requests'),
    where('employeeUid', 'in', employeeUidsOf(user))));
  return snap.docs.map((d) => ({ id: d.id, ...d.data() }));
}

export { hasChain, chainStep, isLastStep, ownsCurrentStep, CHAIN_ROLE_AR, chainRoleAr };
/* تُعاد التصدير فلا يتغيّر أي مستورد قائم */
export { PERM_BACKDATE_DAYS, permOldestDate, permWindowOpen,
         FIX_WINDOW_DAYS, FIX_MAX_PER_CYCLE, fixOldestDate, fixWindowOpen,
         fixCountInCycle, fixableAttendanceRows };
