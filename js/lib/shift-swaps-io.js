/* ═══════════════════════════════════════════════════════════════════════════
   قراءة وكتابة طلبات تبديل يوم بين زميلين (shiftSwaps).

   الحساب لا يستعلم من Firestore: هذه الوحدة تحمّل التبديلات وتضع المعتمد
   منها في كاش rotation.js، ثم resolveShift يقرأه محلياً مثل الجدول الأسبوعي.
   ═══════════════════════════════════════════════════════════════════════════ */

import {
  db, doc, collection, query, where, addDoc, updateDoc, onSnapshot, serverTimestamp
} from './firebase.js';
import { getMe, getSettings } from './state.js';
import { rosterDepartmentById } from './weekly-roster.js';
import { SWAP_STATUS, setApprovedSwaps, clearApprovedSwaps } from './rotation.js';

let SWAPS = [];
export const getSwaps = () => SWAPS;

/* كل استعلام يطابق فرعاً من قاعدة القراءة حرفياً:
     أدمن   ← المجموعة كاملة
     مدير   ← department == قسمه
     موظف   ← parties array-contains uid
   ⚠️ المدير ليس طرفاً عادةً، والموظف لا يرى طلبات غيره. لا نضيف status في
   استعلام الموظف: array-contains مع مساواة تحتاج فهرساً مركّباً، والحجم صغير
   (طلبات شخص واحد) فالفرز في الذاكرة أرخص من فهرس ينسى أحدٌ نشره. */
function swapsQuery(me = getMe()) {
  if (!me?.id) return null;
  const c = collection(db, 'shiftSwaps');
  if (me.role === 'admin') return c;
  if (me.role === 'manager' && me.department) return query(c, where('department', '==', me.department));
  return query(c, where('parties', 'array-contains', me.id));
}

export function subscribeShiftSwaps(onChange) {
  const q = swapsQuery();
  if (!q) { SWAPS = []; clearApprovedSwaps(); if (onChange) onChange([]); return () => {}; }
  return onSnapshot(q, (snap) => {
    SWAPS = snap.docs.map((d) => ({ id: d.id, ...d.data() }))
      .sort((a, b) => (b.date || '').localeCompare(a.date || ''));
    setApprovedSwaps(SWAPS);
    if (onChange) onChange(SWAPS);
  }, (e) => console.error('shiftSwaps', e));
}

export function clearShiftSwaps() { SWAPS = []; clearApprovedSwaps(); }

export async function createSwap({ date, partner, note }) {
  const me = getMe();
  const dep = (getSettings().departments || []).find((d) => d?.name === me.department);
  const ref = dep ? rosterDepartmentById(getSettings(), dep.id) : null;
  if (!ref) throw new Error('no-department');
  return addDoc(collection(db, 'shiftSwaps'), {
    date,
    departmentId: ref.departmentId, departmentIndex: ref.departmentIndex, department: ref.department,
    requesterUid: me.id, requesterName: me.name,
    partnerUid: partner.uid, partnerName: partner.name,
    parties: [me.id, partner.uid],
    note: String(note || '').slice(0, 200),
    status: SWAP_STATUS.PENDING_PARTNER,
    createdAt: serverTimestamp(), updatedAt: serverTimestamp(), partnerAt: null,
    reviewedByUid: '', reviewedByName: '', reviewedAt: null, rejectReason: ''
  });
}

export function respondSwap(id, accept) {
  return updateDoc(doc(db, 'shiftSwaps', id), {
    status: accept ? SWAP_STATUS.PENDING_MANAGER : SWAP_STATUS.DECLINED,
    partnerAt: serverTimestamp(), updatedAt: serverTimestamp()
  });
}

export function cancelSwap(id) {
  return updateDoc(doc(db, 'shiftSwaps', id), {
    status: SWAP_STATUS.CANCELLED, updatedAt: serverTimestamp()
  });
}

export function reviewSwap(id, approve, reason = '') {
  const me = getMe();
  return updateDoc(doc(db, 'shiftSwaps', id), {
    status: approve ? SWAP_STATUS.APPROVED : SWAP_STATUS.REJECTED,
    reviewedByUid: me.id, reviewedByName: me.name, reviewedAt: serverTimestamp(),
    rejectReason: approve ? '' : String(reason || '').slice(0, 200),
    updatedAt: serverTimestamp()
  });
}
