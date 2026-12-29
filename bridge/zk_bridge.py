#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
════════════════════════════════════════════════════════════════════════
 جسر ZKTeco → Firebase   |   سين العقارية - إدارة الموارد البشرية
════════════════════════════════════════════════════════════════════════
 يقرأ البصمات من جهاز ZKTeco على الشبكة المحلية ويرفعها إلى Firestore
 في مجموعة منفصلة تماماً:  zkAttendance   (سجل الجهاز)
 بينما تسجيل الحضور من الموقع يبقى في:    attendance     (سجل الموقع)
 → لا يتعارضان أبداً، ولا يقفل أحدهما جلسة الآخر.

 طريقة التشغيل:
   python zk_bridge.py            التشغيل العادي (حلقة مستمرة)
   python zk_bridge.py --debug    اختبار: يطبع البصمات الخام بلا رفع  ← ابدأ بهذا
   python zk_bridge.py --once     دورة واحدة فقط ثم يخرج
   python zk_bridge.py --reset    يصفّر المؤشّر (يعيد قراءة كل السجل)
   python zk_bridge.py --days 7   يرفع بصمات آخر 7 أيام فقط (مع --reset)
════════════════════════════════════════════════════════════════════════
"""

import argparse
import ctypes
import datetime
import json
import os
import sys
import time
import traceback


# ════════════════════════════════════════════════════════════════════
#  منع نوم ويندوز
# ════════════════════════════════════════════════════════════════════
#  ⚠️ هذا أهم إصلاح لمشكلة «كل ما نام الجهاز توقف الجسر».
#
#  تشغيل الجسر كخدمة ويندوز يجعله يبدأ مع الإقلاع ويعيد تشغيل نفسه عند
#  التعطّل — لكنه لا يمنع النوم إطلاقاً. الجهاز ينام، فتُعلَّق العملية،
#  ويُطفأ كرت الشبكة، ويتوقّف الرفع حتى يوقظه أحد.
#
#  SetThreadExecutionState تخبر ويندوز: «هذه العملية تحتاج النظام مستيقظاً».
#  ES_SYSTEM_REQUIRED يمنع نوم النظام، و ES_CONTINUOUS يجعل الطلب دائماً لا
#  لمرة واحدة. الشاشة تُترك تنام (ES_DISPLAY_REQUIRED غير مستعمل عمداً) —
#  إطفاء الشاشة لا يوقف الجسر، ولا داعي لإبقائها مضاءة طوال الليل.
#
#  ملاحظة: يبقى ضبط powercfg مطلوباً كطبقة ثانية — انظر setup-power.bat.
#  الاثنان معاً لأن سياسة المجموعة قد تتجاوز أحدهما.
ES_CONTINUOUS      = 0x80000000
ES_SYSTEM_REQUIRED = 0x00000001


def prevent_sleep():
    """يمنع نوم النظام ما دام الجسر يعمل. يُرجع True إن نجح."""
    if os.name != "nt":
        return False          # ليس ويندوز — لا شيء نفعله
    try:
        ok = ctypes.windll.kernel32.SetThreadExecutionState(
            ES_CONTINUOUS | ES_SYSTEM_REQUIRED)
        return bool(ok)
    except Exception:
        return False


def allow_sleep():
    """يرفع المنع عند الخروج — حتى لا يبقى الجهاز مستيقظاً بلا سبب."""
    if os.name != "nt":
        return
    try:
        ctypes.windll.kernel32.SetThreadExecutionState(ES_CONTINUOUS)
    except Exception:
        pass

# ── مكتبات خارجية ───────────────────────────────────────────────────
try:
    from zk import ZK
except ImportError:
    print("❌ مكتبة pyzk غير مثبتة. نفّذ:  pip install pyzk")
    sys.exit(1)

try:
    import firebase_admin
    from firebase_admin import credentials, firestore
except ImportError:
    print("❌ مكتبة firebase-admin غير مثبتة. نفّذ:  pip install firebase-admin")
    sys.exit(1)


# ════════════════════════════════════════════════════════════════════
#  الإعدادات — عدّلها حسب جهازك
# ════════════════════════════════════════════════════════════════════
ZK_IP        = "192.168.1.201"   # IP جهاز البصمة
ZK_PORT      = 4370              # البورت (افتراضي 4370)
ZK_PASSWORD  = 0                 # كلمة مرور اتصال الجهاز (0 إن لا يوجد)
ZK_FORCE_UDP = False             # جرّب True لو تعذّر الاتصال

POLL_SECONDS  = 60               # كل كم ثانية يقرأ الجهاز
CACHE_SECONDS = 900              # كل كم ثانية يُحدّث الموظفين/الإعدادات (15 دقيقة)
                                 # ⚠️ لا تُنزّلها — كانت السبب في استهلاك الحصة المجانية

# أقل فاصل زمني بين بصمتين لنفس الموظف حتى تُحسب بصمة جديدة (ثانية).
# البصمات المتكررة داخل هذه الفترة تُعتبر تكراراً وتُتجاهل.
MIN_GAP_SECONDS = 120

# بصمة رقمٍ لم يُضَف لموظف بعد تُحفظ وتُرفع حين يُضاف — ضمن هذه المهلة فقط.
# ⚠️ لماذا مهلة: الرقم قد يُعطى لموظف جديد بعد أن ترك صاحبه الشركة، وبلا حدّ
# تُنسب بصمات السابق للجديد. ٤٥ يوماً = دورة رواتب كاملة وزيادة.
WAITING_DAYS = 45

# بصمة وقتها بعد وقت الخادم بأكثر من هذا = ساعة الجهاز متقدّمة (نفس حدّ --debug).
FUTURE_TOLERANCE_MIN = 10
# كم يوماً يبقى التنبيه عنها ظاهراً للأدمن
FUTURE_ALERT_DAYS = 7

SERVICE_ACCOUNT_FILE = "serviceAccountKey.json"
STATE_FILE           = "zk_state.json"

# توقيت السعودية = UTC+3 ثابت (لا توقيت صيفي) — بلا أي مكتبة خارجية
TZ = datetime.timezone(datetime.timedelta(hours=3))

COLL_DEVICE = "zkAttendance"     # مجموعة سجل الجهاز (منفصلة عن سجل الموقع)
BRIDGE_DOC  = ("bridge", "status")


# ════════════════════════════════════════════════════════════════════
#  أدوات
# ════════════════════════════════════════════════════════════════════
def log(msg):
    ts = datetime.datetime.now(TZ).strftime("%Y-%m-%d %H:%M:%S")
    print(f"[{ts}] {msg}", flush=True)


def aware(dt):
    """يضيف المنطقة الزمنية للأوقات القادمة من الجهاز (naive = توقيت محلي).

    هذا أهم إصلاح في الملف: بدونه يخزّن Firestore الوقت كأنه UTC،
    فتظهر بصمة الساعة 08:00 في النظام الساعة 11:00 صباحاً.
    """
    if dt is None:
        return None
    if dt.tzinfo is None:
        return dt.replace(tzinfo=TZ)
    return dt.astimezone(TZ)


def load_state():
    if os.path.exists(STATE_FILE):
        try:
            with open(STATE_FILE, "r", encoding="utf-8") as f:
                return json.load(f)
        except Exception:
            log("⚠️ ملف الحالة تالف — سيُعاد إنشاؤه.")
    return {"last_ts": None}


def reset_pointer():
    """يعيد قراءة سجل الجهاز من أوله.

    ⚠️ المؤشّر وحده لا الملف كله: قائمة «future» لو انمسحت، تُقرأ البصمة ذات
    التاريخ الخاطئ من جديد وتُحسب حضوراً إن كان تاريخها قد حلّ.
    """
    state = load_state()
    state["last_ts"] = None
    save_state(state)


def save_state(state):
    tmp = STATE_FILE + ".tmp"
    with open(tmp, "w", encoding="utf-8") as f:
        json.dump(state, f, ensure_ascii=False)
    os.replace(tmp, STATE_FILE)          # كتابة ذرّية — لا يتلف الملف لو توقّف البرنامج


def init_firebase():
    if not os.path.exists(SERVICE_ACCOUNT_FILE):
        log(f"❌ ملف المفتاح {SERVICE_ACCOUNT_FILE} غير موجود في نفس مجلد السكربت.")
        sys.exit(1)
    cred = credentials.Certificate(SERVICE_ACCOUNT_FILE)
    firebase_admin.initialize_app(cred)
    return firestore.client()


# ════════════════════════════════════════════════════════════════════
#  الاتصال بالجهاز
# ════════════════════════════════════════════════════════════════════
def _read_once():
    """محاولة قراءة واحدة. يرجع (قائمة البصمات, رسالة الخطأ)."""
    # ⚠️ ommit_ping=True مقصود ويصلح أكثر أعطال هذا الجسر شيوعاً.
    #
    #   pyzk يرسل ping (ICMP) قبل كل اتصال، ويرفض المحاولة إن لم يردّ.
    #   لكن كثيراً من أجهزة ZKTeco لا تردّ على ICMP أصلاً، وجدار حماية
    #   ويندوز يحجبه افتراضياً. النتيجة:
    #       ZKNetworkError: can't reach device (ping 192.168.1.201)
    #   بينما الجهاز يعمل ومنفذ 4370 مفتوح ومستجيب تماماً.
    #
    #   بتخطّي الـping نجرّب الاتصال الحقيقي مباشرةً — وهو الفحص الوحيد
    #   الذي يعني شيئاً. فشلُه خطأ حقيقي، لا خطأ ICMP.
    zk = ZK(ZK_IP, port=ZK_PORT, password=ZK_PASSWORD,
            timeout=20, force_udp=ZK_FORCE_UDP, ommit_ping=True)
    conn = None
    try:
        conn = zk.connect()
        # ملاحظة: لا نستخدم disable_device() — كان يمنع الموظفين من البصم
        # أثناء كل دورة قراءة (حتى 16% من وقت الدوام).
        logs = conn.get_attendance() or []
        return logs, None
    except Exception as e:
        return [], f"{type(e).__name__}: {e}"
    finally:
        if conn:
            try:
                conn.disconnect()
            except Exception:
                pass


# كم محاولة داخل الدورة الواحدة قبل اعتبارها فشلاً، وكم ثانية بينها.
READ_ATTEMPTS = 3
READ_BACKOFF  = 5


def read_device():
    """يرجع (قائمة البصمات, رسالة الخطأ) بعد عدة محاولات.

    ⚠️ المحاولة الواحدة كانت تعني أن أي تعثّر لحظي (الجهاز مشغول ببصمة
    موظف، أو الشبكة تعيد التفاوض) يُسقط الدورة كاملةً ويُظهر الجسر
    «منقطعاً» في اللوحة — ثم ينجح تلقائياً بعد دقيقة. ثلاث محاولات
    متباعدة تبتلع هذا كله بلا أن يراه أحد.
    """
    last_err = None
    for attempt in range(1, READ_ATTEMPTS + 1):
        logs, err = _read_once()
        if not err:
            if attempt > 1:
                log(f"↻ نجح الاتصال بالجهاز في المحاولة {attempt}.")
            return logs, None
        last_err = err
        if attempt < READ_ATTEMPTS:
            log(f"… محاولة {attempt}/{READ_ATTEMPTS} فشلت ({err}) — إعادة بعد {READ_BACKOFF}ث")
            time.sleep(READ_BACKOFF)
    return [], last_err


# ════════════════════════════════════════════════════════════════════
#  كاش الموظفين والإعدادات (توفير القراءات)
# ════════════════════════════════════════════════════════════════════
_cache = {"users": None, "settings": None, "server_at": None, "at": 0.0}


def build_user_map(db):
    """يطابق User ID في جهاز البصمة مع حقل empId في مجموعة users."""
    umap, dupes = {}, []
    for doc in db.collection("users").stream():
        d = doc.to_dict() or {}
        emp_id = str(d.get("empId", "")).strip()
        if not emp_id:
            continue
        if emp_id in umap:
            dupes.append(emp_id)
        umap[emp_id] = {
            "uid": doc.id,
            "name": d.get("name", ""),
            "empId": emp_id,
            "department": d.get("department", ""),
        }
    if dupes:
        log(f"⚠️ أرقام وظيفية مكرّرة (ستُنسب البصمة لآخر موظف): {sorted(set(dupes))}")
    return umap


def get_cached(db, force=False):
    if force or _cache["users"] is None or (time.monotonic() - _cache["at"]) > CACHE_SECONDS:
        _cache["users"] = build_user_map(db)
        doc = db.collection("settings").document("config").get()
        _cache["settings"] = (doc.to_dict() or {}) if doc.exists else {}
        _cache["server_at"] = aware(doc.read_time) or datetime.datetime.now(TZ)
        _cache["at"] = time.monotonic()
        log(f"↻ تحديث البيانات: {len(_cache['users'])} موظف لهم رقم وظيفي.")
    return _cache["users"], _cache["settings"]


def server_now():
    """الوقت من خادم Firestore لا من ساعة هذا الكمبيوتر.

    ⚠️ البصمة المتقدّمة تُتجاهل نهائياً، فلو تأخّرت ساعة الكمبيوتر (بطارية
    اللوحة، أو منطقة زمنية خاطئة) لبدت كل بصمة صحيحة «في المستقبل» وضاعت.
    يُؤخذ مع تحديث الكاش — بلا قراءة إضافية — ويُضاف إليه ما مضى بعدّاد لا
    يتأثّر بتغيير الساعة.
    """
    return _cache["server_at"] + datetime.timedelta(seconds=time.monotonic() - _cache["at"])


def shift_label(settings, dow):
    shifts = (settings or {}).get("shifts", {}) or {}
    s = shifts.get(str(dow)) or shifts.get(dow) or {}
    t = s.get("type")
    if not t or t == "off":
        return "راحة"
    kind = "مسائي" if t == "evening" else "صباحي"
    return f"{kind} {s.get('start','')}–{s.get('end','')}"


# ════════════════════════════════════════════════════════════════════
#  رفع بصمة واحدة
# ════════════════════════════════════════════════════════════════════
def push_punch(db, settings, user, punch_dt, punch_flag):
    """يرجع (تم_الرفع, سبب_التجاهل).

    منطق دخول/خروج: نعتمد على "التبديل" (toggle) لأن حقل الجهاز غير موثوق
    بين الموديلات — إن كانت هناك جلسة مفتوحة فهذه البصمة خروج، وإلا فهي دخول.
    حقل الجهاز (punch) يُستخدم كمرجّح فقط عند عدم وجود جلسة مفتوحة.
    """
    punch_dt = aware(punch_dt)
    date_str = punch_dt.strftime("%Y-%m-%d")
    dow = int(punch_dt.strftime("%w"))          # 0 = الأحد (مطابق لـ getDay في الواجهة)

    ref = db.collection(COLL_DEVICE).document(f"{user['uid']}_{date_str}")
    snap = ref.get()
    data = snap.to_dict() if snap.exists else None
    sessions = list((data or {}).get("sessions", []) or [])

    # آخر جلسة مفتوحة (دخول بلا خروج)
    open_idx = None
    for i in range(len(sessions) - 1, -1, -1):
        if not sessions[i].get("out"):
            open_idx = i
            break

    # ── منع التكرار: مقارنة صحيحة مع مراعاة المنطقة الزمنية ──
    for s in sessions:
        for key in ("in", "out"):
            prev = s.get(key)
            if not prev:
                continue
            prev = aware(prev if isinstance(prev, datetime.datetime) else None)
            if prev and abs((punch_dt - prev).total_seconds()) < MIN_GAP_SECONDS:
                return False, f"تكرار (فرق أقل من {MIN_GAP_SECONDS} ثانية)"

    if open_idx is not None:
        # جلسة مفتوحة → هذه البصمة خروج
        sessions[open_idx]["out"] = punch_dt
        sessions[open_idx]["outPunch"] = punch_flag
        action = "خروج"
    else:
        # لا جلسة مفتوحة → دخول جديد
        sessions.append({
            "in": punch_dt,
            "out": None,
            "inPunch": punch_flag,
            "source": "device",
        })
        action = "دخول"

    ref.set({
        "employeeUid": user["uid"],
        "employeeName": user["name"],
        "employeeEmpId": user["empId"],
        "department": user["department"],
        "date": date_str,
        "dow": dow,
        "shiftLabel": shift_label(settings, dow),
        "source": "device",
        "sessions": sessions,
        "updatedAt": firestore.SERVER_TIMESTAMP,
    }, merge=True)
    return True, action


# ════════════════════════════════════════════════════════════════════
#  دورة واحدة
# ════════════════════════════════════════════════════════════════════
def write_heartbeat(db, **fields):
    """نبض الجسر — لوحة الأدمن تعرض تحذيراً إن توقّف."""
    try:
        db.collection(BRIDGE_DOC[0]).document(BRIDGE_DOC[1]).set({
            "lastRun": firestore.SERVER_TIMESTAMP,
            "deviceIp": f"{ZK_IP}:{ZK_PORT}",
            **fields
        }, merge=True)
    except Exception as e:
        log(f"⚠️ تعذّر كتابة النبض: {e}")


def run_once(db, days_limit=None):
    users, settings = get_cached(db)

    logs, err = read_device()
    if err:
        log(f"❌ تعذّر الاتصال بالجهاز {ZK_IP}:{ZK_PORT} — {err}")
        write_heartbeat(db, deviceOk=False, error=err, newCount=0)
        return

    if not logs:
        log("⚠️ الاتصال بالجهاز نجح لكن سجل البصمات فارغ تماماً.")

    now = server_now()
    state = load_state()
    parse = datetime.datetime.fromisoformat

    last_ts = None
    if state.get("last_ts"):
        try:
            last_ts = aware(parse(state["last_ts"]))
        except Exception:
            last_ts = None
    limit = now + datetime.timedelta(minutes=FUTURE_TOLERANCE_MIN)
    if last_ts and last_ts > limit:
        # نسخة سابقة من الجسر رفعت بصمة متقدّمة فسبق المؤشّر الوقت، وكل بصمة
        # بعدها تُعدّ قديمة. الإعادة آمنة: المرفوع سابقاً يُعدّ مكرّراً.
        log(f"⚠️ المؤشّر متقدّم على الوقت ({last_ts:%Y-%m-%d %H:%M}) — إعادة قراءة آخر 3 أيام.")
        last_ts = now - datetime.timedelta(days=3)

    floor_ts = None
    if days_limit:
        floor_ts = now - datetime.timedelta(days=days_limit)

    # {(الرقم، الوقت): قيمة} — القاموس يمنع تكرار البصمة لو أُعيدت قراءتها
    waiting = {(i, ts): flag for i, ts, flag in state.get("waiting", [])}
    future = {(i, ts): seen for i, ts, seen in state.get("future", [])}
    wait_floor = now - datetime.timedelta(days=WAITING_DAYS)

    # ── ما يُعالَج في هذه الدورة: المعلَّق سابقاً ثم الجديد ──
    # ⚠️ بترتيب الوقت لا بترتيب الوصول: push_punch تُبدّل دخولاً وخروجاً، فبصمة
    # الصباح المعلَّقة لازم تُرفع قبل بصمة المساء لنفس الموظف.
    queue = [(aware(parse(ts)), i, flag) for (i, ts), flag in waiting.items()]
    for rec in logs:
        ts = aware(rec.timestamp)
        emp_id = str(rec.user_id).strip()
        key = (emp_id, ts.isoformat())
        if (last_ts and ts <= last_ts) or (floor_ts and ts < floor_ts):
            continue
        if key in waiting or key in future:
            continue
        if ts > limit:
            future[key] = now.isoformat()
            log(f"⚠️ بصمة {emp_id} بتاريخ متقدّم {ts:%Y-%m-%d %H:%M} — لن تُحسب. صحّح ساعة جهاز البصمة.")
            continue
        # pyzk: rec.punch = دخول/خروج ، rec.status = نوع التحقق (بصمة/كارت)
        # الكود القديم كان يقرأ status بالخطأ — وهذا سبب "لا بصمات جديدة"
        punch_flag = getattr(rec, "punch", None)
        if punch_flag is None:
            punch_flag = getattr(rec, "status", 0)
        queue.append((ts, emp_id, punch_flag))
    queue.sort(key=lambda q: q[0])

    # ── العدّادات: صريحة حتى لا تظهر رسالة "لا بصمات جديدة" مضلّلة ──
    n_ok = n_dup = 0
    ok_upto = last_ts           # لا نُقدّم المؤشّر إلا على ما نجح فعلاً
    # ⚠️ إلا ما استُثني بـ --days: لو بقي المؤشّر فارغاً، رفعت الدورة التالية السجل كله
    if floor_ts and (last_ts is None or floor_ts > last_ts):
        ok_upto = floor_ts
    stop = False

    for ts, emp_id, punch_flag in queue:
        key = (emp_id, ts.isoformat())
        user = users.get(emp_id)

        if not user:
            if ts >= wait_floor:
                waiting[key] = punch_flag
            else:
                waiting.pop(key, None)
        else:
            try:
                ok, why = push_punch(db, settings, user, ts, punch_flag)
            except Exception as e:
                # فشل حقيقي (شبكة/صلاحيات) → نتوقّف ولا نُقدّم المؤشّر،
                # فتُعاد المحاولة في الدورة القادمة ولا تضيع أي بصمة.
                log(f"❌ فشل رفع بصمة {emp_id} @ {ts:%Y-%m-%d %H:%M} — {e}")
                log("   ⏸️ سيُعاد المحاولة في الدورة القادمة (لم تُفقد البصمة).")
                stop = True
                break
            waiting.pop(key, None)
            if ok:
                n_ok += 1
                log(f"✔ {user['name']} ({emp_id}) — {why} {ts:%Y-%m-%d %H:%M}")
            else:
                n_dup += 1
                log(f"↷ {user['name']} ({emp_id}) — تُجوهلت: {why}")

        # ⚠️ المؤشّر لا يسبق الوقت: بصمة متقدّمة دقائق مقبولة، لكن لو قُدّم إليها
        # ثم ضُبطت ساعة الجهاز، ضاعت بصمات الدقائق بينهما. إعادتها تُعدّ مكرّرة.
        # ولا يرجع: المعلَّق أقدم منه.
        upto = min(ts, now)
        if ok_upto is None or upto > ok_upto:
            ok_upto = upto

    new_state = {
        "last_ts": ok_upto.isoformat() if ok_upto else None,
        "waiting": [[i, ts, flag] for (i, ts), flag in waiting.items()],
        "future": [[i, ts, seen] for (i, ts), seen in future.items()],
    }
    if new_state != state:
        save_state(new_state)

    # ── تقرير واضح لا يكذب ──
    unknown_ids = sorted({i for i, _ in waiting})
    alert_from = now - datetime.timedelta(days=FUTURE_ALERT_DAYS)
    recent_future = [
        {"empId": i, "at": parse(ts), "seen": parse(seen)}
        for (i, ts), seen in future.items() if parse(seen) >= alert_from
    ]
    log(f"📊 قُرئ من الجهاز: {len(logs)} | رُفعت: {n_ok} | مكرّرة: {n_dup}"
        f" | معلَّقة لأرقام مجهولة: {len(waiting)} | بتاريخ متقدّم: {len(recent_future)}"
        + ("  ⏸️(توقّف مؤقت)" if stop else ""))
    if unknown_ids:
        log(f"⚠️ أرقام وظيفية غير موجودة في النظام: {unknown_ids}")
        log("   بصماتها محفوظة. أضِف الرقم الوظيفي للموظف في «الموظفون» وتُرفع خلال ربع ساعة.")

    write_heartbeat(
        db, deviceOk=True, error="",
        readCount=len(logs), newCount=n_ok, dupCount=n_dup,
        unknownIds=unknown_ids[:20], waitingCount=len(waiting),
        futurePunches=recent_future[-20:],
        employeeCount=len(users),
    )


# ════════════════════════════════════════════════════════════════════
#  وضع التشخيص — يطبع البصمات الخام بلا أي رفع
# ════════════════════════════════════════════════════════════════════
def debug_dump():
    print("═" * 68)
    print(f" وضع التشخيص — قراءة {ZK_IP}:{ZK_PORT} بلا رفع أي شيء")
    print("═" * 68)
    logs, err = read_device()
    if err:
        print(f"\n❌ تعذّر الاتصال: {err}\n")
        print("جرّب:")
        print(f"  • ping {ZK_IP}   من نفس الكمبيوتر")
        print("  • تأكد أن الكمبيوتر والجهاز على نفس الشبكة/الراوتر")
        print("  • غيّر ZK_FORCE_UDP = True في أعلى الملف")
        print("  • تأكد من ZK_PASSWORD (كلمة مرور الاتصال في إعدادات الجهاز)")
        return
    print(f"\n✅ الاتصال نجح. عدد السجلات في الجهاز: {len(logs)}\n")
    if not logs:
        print("⚠️ الجهاز متصل لكن سجل البصمات فارغ. تأكد أن بصمتك سُجّلت فعلاً")
        print("   (يظهر اسمك/رقمك على شاشة الجهاز عند البصم).")
        return

    logs.sort(key=lambda r: r.timestamp)
    print("آخر 25 بصمة (كما هي من الجهاز):")
    print("-" * 68)
    print(f"{'الرقم':>8} | {'الوقت':^19} | {'punch':>5} | {'status':>6}")
    print("-" * 68)
    for r in logs[-25:]:
        p = getattr(r, "punch", "—")
        s = getattr(r, "status", "—")
        print(f"{str(r.user_id):>8} | {r.timestamp:%Y-%m-%d %H:%M:%S} | {str(p):>5} | {str(s):>6}")
    print("-" * 68)

    newest = aware(logs[-1].timestamp)
    now = datetime.datetime.now(TZ)
    drift = (newest - now).total_seconds() / 60.0
    print(f"\n🕐 أحدث بصمة في الجهاز : {newest:%Y-%m-%d %H:%M:%S}")
    print(f"🕐 وقت هذا الكمبيوتر   : {now:%Y-%m-%d %H:%M:%S}")
    if drift > 10:
        print(f"\n⚠️ ساعة الجهاز متقدّمة ~{int(drift)} دقيقة عن الكمبيوتر.")
        print("   صحّح التاريخ والوقت في إعدادات جهاز البصمة. البصمات المتقدّمة لا تُحسب،")
        print("   فأضِفها يدوياً من «سجلات الحضور».")
    elif drift < -10:
        print(f"\n⚠️ ساعة الجهاز متأخرة ~{int(-drift)} دقيقة عن الكمبيوتر.")
        print("   صحّح التاريخ والوقت في إعدادات جهاز البصمة.")
    else:
        print("\n✅ ساعة الجهاز مضبوطة.")

    st = load_state()
    print(f"\n📌 آخر بصمة رُفعت سابقاً (zk_state.json): {st.get('last_ts') or 'لا شيء'}")
    if st.get("last_ts"):
        try:
            lt = aware(datetime.datetime.fromisoformat(st["last_ts"]))
            fresh = [r for r in logs if aware(r.timestamp) > lt]
            print(f"   → عدد البصمات الأحدث منها: {len(fresh)}")
            if not fresh:
                print("   ⚠️ لا توجد بصمة أحدث. إن كنت بصمت للتو فساعة الجهاز خطأ،")
                print("      أو المؤشّر تقدّم بالخطأ. نفّذ:  python zk_bridge.py --reset --days 3")
        except Exception:
            pass

    ids = sorted({str(r.user_id).strip() for r in logs})
    print(f"\n👥 أرقام المستخدمين الموجودة في الجهاز: {ids[:40]}")
    print("   لازم يكون كل رقم منها مكتوباً في حقل «الرقم الوظيفي» لموظف في النظام.")
    print("\n" + "═" * 68)


# ════════════════════════════════════════════════════════════════════
#  main
# ════════════════════════════════════════════════════════════════════
def main():
    ap = argparse.ArgumentParser(description="جسر ZKTeco → Firebase")
    ap.add_argument("--debug", action="store_true", help="طباعة البصمات الخام بلا رفع")
    ap.add_argument("--once",  action="store_true", help="دورة واحدة ثم الخروج")
    ap.add_argument("--reset", action="store_true", help="إعادة قراءة السجل من أوله")
    ap.add_argument("--days",  type=int, default=None, help="مع --reset: ارفع آخر N يوم فقط")
    args = ap.parse_args()

    if args.debug:
        debug_dump()
        return

    if args.reset:
        reset_pointer()
        log("🧹 تم تصفير المؤشّر.")

    log("🚀 بدء جسر ZKTeco → Firebase")
    log(f"   الجهاز: {ZK_IP}:{ZK_PORT} | كل {POLL_SECONDS} ثانية")
    log(f"   المجموعة: {COLL_DEVICE} (منفصلة عن سجل الموقع)")

    db = init_firebase()

    if args.once:
        run_once(db, days_limit=args.days)
        return

    if prevent_sleep():
        log("🌙 نوم النظام ممنوع ما دام الجسر يعمل (الشاشة تنام عادياً).")
    elif os.name == "nt":
        log("⚠️ تعذّر منع نوم النظام — طبّق setup-power.bat كمسؤول.")

    fails = 0
    try:
        while True:
            try:
                # ⚠️ يُعاد الطلب كل دورة: ويندوز يُسقط طلب البقاء مستيقظاً
                # عند بعض تغييرات خطة الطاقة أو بعد عودة من نوم أُجبر عليه.
                prevent_sleep()
                run_once(db, days_limit=args.days)
                fails = 0
            except KeyboardInterrupt:
                log("👋 إيقاف بناءً على طلب المستخدم.")
                return
            except Exception as e:
                fails += 1
                log(f"❌ خطأ عام ({fails}): {e}")
                traceback.print_exc()
            # تباطؤ تدريجي عند تكرار الأخطاء حتى لا يُغرق الشبكة والسجل
            time.sleep(min(POLL_SECONDS * max(1, fails), 600))
    finally:
        allow_sleep()


if __name__ == "__main__":
    main()
