/* ═══════════════════════════════════════════════════════════════════════════
   عرض موقع التسجيل — الرابط والبطاقة والصورة.

   المتطلّب: «يتم إرفاق موقع تسجيل الدخول في السجل بحيث بإستطاعتي التأكد من
   موقعه أثناء تسجيل الدخول».

   ⚠️ الموقع كان مُخزَّناً منذ البداية — inLoc{lat,lng} و inAcc و inDist
   و inBranchName كلها تُكتب في كل جلسة منذ النسخة الحالية. الناقص كان العرض
   فقط: لا رابط ولا خريطة ولا طريقة لرؤيته. هذه الوحدة تُخرجه للسطح.

   ⚠️ الخريطة من OpenStreetMap لا Google Maps: بلا مفتاح API، وبلا حصّة
   استخدام، وبلا حساب فوترة — فيبقى النظام مجانياً. الرابط يفتح في تبويب
   جديد بـ rel="noopener" مثل بقية الروابط الخارجية.
   ═══════════════════════════════════════════════════════════════════════════ */

import { el, esc, openModal } from '../lib/dom.js';
import { fmtDist, fmtDT, hm } from '../lib/format.js';
import { icon } from '../lib/icons.js';
import { photosOfDate } from '../lib/photo.js';
import { isAdmin } from '../lib/perms.js';
import {
  correctionTarget, dayPunches, punchPlace, punchPlaceText, punchesAt
} from '../lib/attendance-sources.js';
import { openAdjust } from './adjust-modal.js';

/* ── الروابط ──
   نقطة على الخريطة عند تكبير ١٧ — يكفي لتمييز مبنى عن آخر.
   الإحداثيات أرقام محسوبة لا نص من المستخدم، لكن نُمرّرها عبر Number() على
   أي حال: قيمة غريبة في البيانات لا يجوز أن تبني رابطاً غريباً. */
export function mapUrl(lat, lng) {
  const a = Number(lat), b = Number(lng);
  if (!isFinite(a) || !isFinite(b)) return '';
  return `https://www.openstreetmap.org/?mlat=${a}&mlon=${b}#map=17/${a}/${b}`;
}

/* صورة خريطة ثابتة بلا مفتاح — إطار OSM المدمج */
export function mapEmbed(lat, lng, span = 0.004) {
  const a = Number(lat), b = Number(lng);
  if (!isFinite(a) || !isFinite(b)) return '';
  const bbox = [b - span, a - span / 2, b + span, a + span / 2].join(',');
  return `https://www.openstreetmap.org/export/embed.html?bbox=${bbox}&layer=mapnik&marker=${a},${b}`;
}

/* ── خلية مختصرة داخل الجدول ──
   تُرجع '' لو لا موقع — فالصف يبقى نظيفاً بلا رابط ميّت. */
export function locCell(loc, dist) {
  if (!loc || loc.lat == null || loc.lng == null) return '<span class="muted">—</span>';
  const url = mapUrl(loc.lat, loc.lng);
  if (!url) return '<span class="muted">—</span>';
  return `<a class="loc-link" href="${esc(url)}" target="_blank" rel="noopener noreferrer"
    title="فتح الموقع على الخريطة">${icon('pin')}<span class="num">${
      dist != null ? esc(fmtDist(dist)) : 'الموقع'}</span></a>`;
}

/* ═══ بصمة واحدة بكل ما سُجّل عنها ═══
   الموقع على خريطة حيّة، المسافة عن الفرع، دقّة الـ GPS، نتيجة البصمة، وصورة
   الإثبات إن وُجدت. الحقول تُقرأ بدور البصمة في مصدرها (`field`) لا بدورها في
   اليوم: خروج محفوظ «دخولاً» موقعُه في inLoc. */
function punchSide(label, punch, i) {
  if (!punch) return `<div class="loc-side"><h4>${label}</h4><p class="help">غير مسجّل.</p></div>`;
  const place = punchPlace(punch);
  const at = `${esc(hm(punch.date))}${place.adjusted ? ' <span class="adj-mark" title="صُحِّح يدوياً">مُصحَّح</span>' : ''}`;
  if (place.kind !== 'mobile') return `<div class="loc-side"><h4>${label}</h4>
    <div class="detail-list">
      <div class="detail-line"><span class="k">الوقت</span><span class="v num">${at}</span></div>
      <div class="detail-line"><span class="k">المصدر</span><span class="v">${esc(place.source)}</span></div>
    </div>
    <p class="help">البصمة من الجهاز نفسه — لا يسجّل موقعاً ولا صورة.</p></div>`;

  const s = punch.session, f = punch.field;
  const acc = s[f + 'Acc'], denied = s[f + 'GeoDenied'], bio = s[f + 'Bio'];
  return `<div class="loc-side">
    <h4>${label}</h4>
    <div class="detail-list">
      <div class="detail-line"><span class="k">الوقت</span><span class="v num">${at}</span></div>
      <div class="detail-line"><span class="k">المصدر</span><span class="v">${esc(place.source)}</span></div>
      <div class="detail-line"><span class="k">المكان</span><span class="v">${esc(place.place || '—')}</span></div>
      <div class="detail-line"><span class="k">المسافة عن الفرع</span><span class="v num">${
        place.dist != null ? esc(fmtDist(place.dist)) : '—'}</span></div>
      <div class="detail-line"><span class="k">دقّة الـ GPS</span><span class="v num">${
        acc != null ? '±' + esc(acc) + ' م' : '—'}</span></div>
      <div class="detail-line"><span class="k">وضع التسجيل</span><span class="v">${
        s[f + 'Mode'] === 'remote' ? 'من أي مكان' : 'من الفرع'}</span></div>
      <div class="detail-line"><span class="k">إذن الموقع</span><span class="v ${
        denied ? 'text-red' : 'text-green'}">${denied ? 'مرفوض' : 'مُنِح'}</span></div>
      <div class="detail-line"><span class="k">البصمة</span><span class="v ${
        bio ? 'text-green' : 'text-muted'}">${bio ? 'نجحت' : esc(s[f + 'BioReason'] || 'بدونها')}</span></div>
      <div class="detail-line"><span class="k">الإحداثيات</span><span class="v num" dir="ltr">${
        place.loc ? esc(Number(place.loc.lat).toFixed(5)) + ', ' + esc(Number(place.loc.lng).toFixed(5)) : '—'}</span></div>
    </div>
    ${place.loc ? `<iframe class="loc-map" loading="lazy" referrerpolicy="no-referrer"
        src="${esc(mapEmbed(place.loc.lat, place.loc.lng))}" title="خريطة موقع ${label}"></iframe>
      <a class="btn ghost sm" href="${esc(mapUrl(place.loc.lat, place.loc.lng))}"
         target="_blank" rel="noopener noreferrer">فتح في الخريطة</a>` : ''}
    <div class="loc-photo" data-side="${i}"></div>
  </div>`;
}

async function openPunches({ title, sub, date, sides, extra = '', adjust }) {
  const m = openModal(`
    <h3>${esc(title)}</h3>
    <p class="help">${esc(sub)}</p>
    <div class="loc-grid">${sides.map(([label, punch], i) => punchSide(label, punch, i)).join('')}</div>
    ${extra}
    <div class="row">
      ${isAdmin() ? '<button class="btn ghost" id="lcFix">تصحيح يدوي</button>' : ''}
      <button class="btn ghost" id="lcClose">إغلاق</button>
    </div>`);
  m.$('#lcClose').onclick = m.close;
  const fix = m.$('#lcFix');
  if (fix) fix.onclick = () => { m.close(); openAdjust(adjust); };

  /* الصور تُجلب بعد فتح النافذة — لا تؤخّر ظهور بقية التفاصيل */
  if (!sides.some(([, punch]) => punchPlace(punch)?.photo)) return;
  try {
    const all = await photosOfDate(date);
    sides.forEach(([, punch], i) => {
      const box = m.modal.querySelector(`.loc-photo[data-side="${i}"]`);
      const ph = box && all.find((x) => x.employeeUid === punch.rec.employeeUid
        && x.sessionIdx === punch.sessionIdx && x.kind === punch.field);
      if (!ph) return;
      box.innerHTML = `<div class="loc-photo__label">صورة إثبات الموقع · ${esc(fmtDT(ph.at))}</div>
        <img src="${esc(ph.photo)}" alt="صورة موقع التسجيل" class="loc-photo__img">`;
    });
  } catch (e) {
    console.error('photos', e);
    m.modal.querySelectorAll('.loc-photo').forEach((b) => {
      b.innerHTML = '<p class="help text-red">تعذّر تحميل صورة الإثبات.</p>';
    });
  }
}

/* جلسة واحدة كما سجّلها مصدرها — من العرض التفصيلي. */
export function openSessionDetail({ coll, r: rec, idx: sessionIdx }) {
  const mine = dayPunches({ source: coll, sessions: rec.sessions, checkIn: rec.checkIn, checkOut: rec.checkOut })
    .filter((p) => p.sessionIdx === sessionIdx).map((p) => ({ ...p, coll, rec }));
  const inn = mine.find((p) => p.field === 'in'), out = mine.find((p) => p.field === 'out');
  const target = { coll, rec, sessionIdx };
  return openPunches({
    title: `تفصيل الجلسة ${sessionIdx + 1} — ${rec.employeeName || ''}`,
    sub: [rec.date, rec.shiftLabel].filter(Boolean).join(' · '),
    date: rec.date,
    sides: [['الحضور', inn], ...(out ? [['الانصراف', out]] : [])],
    adjust: { rec, firstIn: inn?.date, lastOut: out?.date, targets: { in: target, out: target } }
  });
}

/* يوم موحّد — الدخول والخروج كلٌّ من مصدره، وتحتهما كل بصمات اليوم الخام.
   ⚠️ القائمة ليست زيادة: الدمج يعرض أول بصمة وآخرها ويخفي ما بينهما، والأدمن
   الذي يراجع يوماً محلّ خلاف يحتاج أن يرى الباقي. */
export function openDayDetail(row) {
  const { rec, firstIn, lastOut } = row;
  const all = dayPunches(rec);
  return openPunches({
    title: `تفصيل اليوم — ${row.u.name || ''}`,
    sub: [row.dateStr, rec.shiftLabel, row.status].filter(Boolean).join(' · '),
    date: row.dateStr,
    sides: [['الحضور', punchesAt(rec, firstIn)[0]], ['الانصراف', punchesAt(rec, lastOut)[0]]],
    extra: `<h4 class="mt-3">كل بصمات اليوم</h4>
      <div class="detail-list">${all.map((p) => `<div class="detail-line">
        <span class="k num">${esc(hm(p.date))}</span><span class="v">${esc(punchPlaceText(p))}</span></div>`).join('')}</div>`,
    adjust: { rec, firstIn, lastOut, targets: {
      in: correctionTarget(rec, 'in', row), out: correctionTarget(rec, 'out', row) } }
  });
}
