"""
اختبار جسر البصمة بلا جهاز ولا Firebase: الجهاز قائمة، وقاعدة البيانات قاموس.
يشغّل run_once و push_punch الحقيقيتين كما هما.

    python3 bridge.test.py        (من داخل test/)
"""
import datetime as dt
import json
import os
import sys
import tempfile
import types

sys.dont_write_bytecode = True


class Stub(types.ModuleType):
    def __getattr__(self, name):
        if name.startswith("__"):
            raise AttributeError(name)
        return type(name, (), {})


for m in ("firebase_admin", "firebase_admin.credentials", "firebase_admin.firestore", "zk"):
    sys.modules[m] = Stub(m)

sys.path.insert(0, os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "bridge"))
import zk_bridge as b  # noqa: E402

KSA = dt.timezone(dt.timedelta(hours=3))
passed = failed = 0


def eq(name, want, got):
    global passed, failed
    if want == got:
        passed += 1
        print(f"  \033[32m✓\033[0m {name}")
    else:
        failed += 1
        print(f"  \033[31m✗ {name}\033[0m\n      المتوقع {want}\n      الناتج  {got}")


def t(s):
    return dt.datetime.fromisoformat(s).replace(tzinfo=KSA)


class Snap:
    def __init__(self, data, now):
        self.data, self.exists, self.read_time = data, data is not None, now

    def to_dict(self):
        return json.loads(json.dumps(self.data, default=str)) if self.data is not None and "sessions" not in self.data \
            else (dict(self.data, sessions=[dict(s) for s in self.data["sessions"]]) if self.data else None)


class Ref:
    def __init__(self, world, coll, id):
        self.w, self.coll, self.id = world, coll, id

    def get(self):
        return Snap(self.w.docs.get((self.coll, self.id)), self.w.now.astimezone(dt.timezone.utc))

    def set(self, data, merge=False):
        if self.coll == b.COLL_DEVICE and self.w.offline_at == self.w.uploads:
            raise ConnectionError("الشبكة مقطوعة")
        if self.coll == b.COLL_DEVICE:
            self.w.uploads += 1
        old = self.w.docs.get((self.coll, self.id)) if merge else None
        self.w.docs[(self.coll, self.id)] = {**(old or {}), **data}


class World:
    """جهاز وقاعدة بيانات وساعة خادم — وحالة الجسر في ملف حقيقي."""

    def __init__(self, now):
        self.now, self.log, self.docs = t(now), [], {}
        self.uploads, self.offline_at = 0, None
        b.STATE_FILE = os.path.join(tempfile.mkdtemp(), "zk_state.json")
        self.add_user("1", "قديم")

    def add_user(self, emp_id, name):
        self.docs[("users", "u" + emp_id)] = {"empId": emp_id, "name": name, "department": "قسم"}

    def collection(self, coll):
        w = self

        class Coll:
            def document(self, id):
                return Ref(w, coll, id)

            def stream(self):
                for (c, id), data in list(w.docs.items()):
                    if c == coll:
                        s = Snap(data, w.now)
                        s.id = id
                        yield s
        return Coll()

    def punch(self, emp_id, when):
        self.log.append(types.SimpleNamespace(user_id=emp_id, timestamp=dt.datetime.fromisoformat(when), punch=0, status=0))

    def cycle(self, now=None, days=None):
        if now:
            self.now = t(now)
        b._cache["users"] = None
        b.read_device = lambda: (list(self.log), None)
        b.run_once(self, days_limit=days)

    def day(self, emp_id, date):
        d = self.docs.get((b.COLL_DEVICE, f"u{emp_id}_{date}"))
        hm = lambda x: x.strftime("%H:%M") if x else None
        return [(hm(s.get("in")), hm(s.get("out"))) for s in d["sessions"]] if d else []

    @property
    def beat(self):
        return self.docs.get(b.BRIDGE_DOC, {})


b.log = lambda *a: None
b.firestore = types.SimpleNamespace(SERVER_TIMESTAMP="الآن")

print("\n\033[1m═══ جسر البصمة: السلوك المعتاد ═══\033[0m")
w = World("2026-12-14T09:01")
w.punch("1", "2026-12-14T09:00"); w.cycle()
w.punch("1", "2026-12-14T18:00"); w.cycle("2026-12-14T18:01")
eq("دخول وخروج في جلسة واحدة", [("09:00", "18:00")], w.day("1", "2026-12-14"))
w.cycle("2026-12-14T18:02")
eq("ودورة بلا جديد لا تكتب شيئاً", 2, w.uploads)
w.punch("1", "2026-12-15T09:00"); w.punch("1", "2026-12-15T09:01"); w.cycle("2026-12-15T09:02")
eq("وبصمتان خلال دقيقتين بصمة واحدة", [("09:00", None)], w.day("1", "2026-12-15"))
w.punch("1", "2026-12-15T18:00"); w.offline_at = w.uploads; w.cycle("2026-12-15T18:01")
eq("انقطاع الشبكة: لا تُكتب", [("09:00", None)], w.day("1", "2026-12-15"))
w.offline_at = None; w.cycle("2026-12-15T18:02")
eq("وتُرفع حين تعود", [("09:00", "18:00")], w.day("1", "2026-12-15"))

print("\n\033[1m═══ رقم لم يُضَف لموظف بعد ═══\033[0m")
w = World("2026-12-14T09:01")
w.punch("99", "2026-12-14T09:00"); w.cycle()
eq("الرقم يظهر للأدمن", (["99"], 1), (w.beat.get("unknownIds"), w.beat.get("waitingCount")))
w.punch("1", "2026-12-14T09:30"); w.cycle("2026-12-14T09:31")
eq("⚠️ ويبقى ظاهراً في الدورات التالية", ["99"], w.beat.get("unknownIds"))
w.add_user("99", "جديد"); w.punch("99", "2026-12-14T18:00"); w.cycle("2026-12-14T18:01")
eq("⚠️ بعد إضافة الرقم: بصمة ٠٩:٠٠ دخول و١٨:٠٠ خروج", [("09:00", "18:00")], w.day("99", "2026-12-14"))
eq("ولا يبقى رقم معلَّق", ([], 0), (w.beat.get("unknownIds"), w.beat.get("waitingCount")))
n = w.uploads; w.cycle("2026-12-14T18:05")
eq("ولا تُرفع مرتين", n, w.uploads)

w = World("2026-12-14T09:01")
w.punch("99", "2026-12-14T09:00"); w.cycle(); w.punch("99", "2026-12-14T18:00"); w.cycle("2026-12-14T18:01")
w.log.clear(); w.add_user("99", "جديد"); w.cycle("2026-12-16T08:00")
eq("ولو انمسح سجل الجهاز: بصماته محفوظة عندنا", [("09:00", "18:00")], w.day("99", "2026-12-14"))

w = World("2026-12-14T09:01")
w.punch("99", "2026-12-14T09:00"); w.cycle(); w.punch("99", "2026-12-14T18:00"); w.cycle("2026-12-14T18:01")
w.add_user("99", "جديد"); w.punch("1", "2026-12-15T09:00"); w.offline_at = 1; w.cycle("2026-12-15T09:01")
eq("انقطاع في منتصف الإعادة: وصلت الأولى وحدها", [("09:00", None)], w.day("99", "2026-12-14"))
w.offline_at = None; w.cycle("2026-12-15T09:02")
eq("والباقي يصل بعد عودتها", ([("09:00", "18:00")], [("09:00", None)]),
   (w.day("99", "2026-12-14"), w.day("1", "2026-12-15")))

w = World("2026-09-01T09:01")
w.punch("99", "2026-09-01T09:00"); w.cycle(); w.cycle("2026-12-14T08:00")
w.add_user("99", "أخذ رقم موظف سابق"); w.cycle("2026-12-14T09:00")
eq("⚠️ بصمات أقدم من المهلة لا تُنسب لمن أخذ الرقم بعد شهور", [], w.day("99", "2026-09-01"))

print("\n\033[1m═══ ساعة الجهاز متقدّمة ═══\033[0m")
w = World("2026-12-14T09:01")
w.punch("1", "2027-12-14T09:00"); w.cycle()
eq("بصمة بعد سنة لا تُكتب", [], w.day("1", "2027-12-14"))
eq("والأدمن يرى رقمها ووقت وصولها", [("1", "2026-12-14T09:01")],
   [(f["empId"], f["seen"].strftime("%Y-%m-%dT%H:%M")) for f in w.beat.get("futurePunches", [])])
w.punch("1", "2026-12-15T09:00"); w.cycle("2026-12-15T09:01")
eq("⚠️ ولا توقف البصمات التي بعدها", [("09:00", None)], w.day("1", "2026-12-15"))
eq("والتنبيه باقٍ في الدورة التالية", 1, len(w.beat.get("futurePunches", [])))
w.cycle("2026-12-23T09:00")
eq("ويزول بعد أسبوع", 0, len(w.beat.get("futurePunches", [])))
w.cycle("2027-12-14T09:01")
eq("⚠️ ولا تُحسب حين يحلّ تاريخها الخاطئ", [], w.day("1", "2027-12-14"))

w = World("2026-12-14T09:01")
w.punch("1", "2026-12-14T09:05"); w.cycle()
eq("تقدّم دقائق قليلة مقبول", [("09:05", None)], w.day("1", "2026-12-14"))
w.punch("1", "2026-12-14T09:03"); w.add_user("2", "ثانٍ"); w.punch("2", "2026-12-14T09:03"); w.cycle("2026-12-14T09:03")
eq("وبعد ضبط الساعة لا تضيع بصمة وقتها أبكر", [("09:03", None)], w.day("2", "2026-12-14"))

w = World("2026-12-14T09:01")
b.save_state({"last_ts": "2027-12-14T09:00:00+03:00"})
w.punch("1", "2026-12-14T09:00"); w.cycle()
eq("⚠️ جسر توقّف من قبل ببصمة متقدّمة يعود بعد التحديث", [("09:00", None)], w.day("1", "2026-12-14"))

print("\n\033[1m═══ إعادة القراءة --reset ═══\033[0m")
w = World("2026-12-14T09:01")
w.punch("1", "2026-12-16T09:00"); w.punch("99", "2026-12-14T09:00"); w.cycle()
getattr(b, "reset_pointer", lambda: os.path.exists(b.STATE_FILE) and os.remove(b.STATE_FILE))()
w.cycle("2026-12-17T09:00", days=7)
eq("⚠️ البصمة الخاطئة تبقى متجاهَلة بعد إعادة القراءة", [], w.day("1", "2026-12-16"))
w.add_user("99", "جديد"); w.cycle("2026-12-17T09:05")
eq("والمعلَّقة تُحسب مرة واحدة", [("09:00", None)], w.day("99", "2026-12-14"))

w = World("2026-12-20T09:00")
w.punch("1", "2026-12-01T09:00"); w.cycle(days=3); w.cycle("2026-12-20T09:01")
eq("⚠️ --days 3 بلا بصمات حديثة: الدورة التالية لا ترفع السجل القديم", [], w.day("1", "2026-12-01"))

print(f"\n\033[1m═══ النتيجة: {passed} ناجح، {failed} فاشل ═══\033[0m\n")
sys.exit(1 if failed else 0)
