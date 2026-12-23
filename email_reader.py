"""Reads an email pasted into the dashboard and suggests the ticket fields.

Simple Arabic and English keyword rules. It runs on this server only, saves
nothing and does not connect to any mailbox.
"""
import re

import db


def norm(s):
    """Lower-case and fold Arabic letter variants so one spelling matches all."""
    s = re.sub(r"[\u064B-\u0652\u0640]", "", s.lower())
    s = re.sub("[أإآ]", "ا", s).replace("ى", "ي").replace("ة", "ه")
    return s.replace("\u2019", "'")


def words(*items):
    """English matches whole words; Arabic matches anywhere, since it takes prefixes."""
    parts = []
    for w in items:
        w = norm(w)
        parts.append(re.escape(w) if re.search("[\u0600-\u06FF]", w) else rf"\b{w}\b")
    return re.compile("|".join(parts))


PROBLEM = words(
    r"not work(ing)?", r"(does|do|did|is|are)n'?t work(ing)?", r"stopped( working)?", "offline",
    r"(is|are|went|goes|still) down", "broken", "damaged", "cracked", "faulty", r"errors?",
    r"issues?", r"problems?", r"(can't|cannot|can not|unable to)", "no internet", r"disconnect(s|ed|ing)?",
    r"(very |too |so )slow", "frozen", r"keeps? (freezing|restarting|crashing)", r"fail(s|ed|ing)?",
    r"won't (turn on|open|start|print|connect|charge)", "not (printing|charging|connecting|opening|responding)",
    "لا يعمل", "لا تعمل", "ما يعمل", "ما يشتغل", "ما تشتغل", "مو شغال", "مش شغال", "عطل", "معطل",
    "مشكله", "خربان", "مكسور", "متوقف", "توقف", "لا يوجد انترنت", "بطيء", "لا نستطيع", "لا استطيع")

ASK = words(
    r"please", "kindly", r"(can|could|would) you", r"(we|i|he|she|they)( would|'d)? (need|require|want|like)",
    r"needs?", r"request(s|ed|ing)?", "required?", "would like",
    "نحتاج", "احتاج", "يحتاج", "نرجو", "ارجو", "يرجي", "الرجاء", "ممكن", "مطلوب", "نطلب", "اطلب",
    "ابغي", "نبغي", "نبي ", "طلب")

ACTION = words(
    r"install(ed|ation)?", r"set ?up", r"creat(e|ing|ion)", r"add(ing)?", r"remov(e|al|ing)", r"replac(e|ement|ing)",
    r"activat(e|ion)", r"reset", r"fix", r"repair", r"updat(e|ing)", r"upgrade", r"chang(e|ing)", r"transfer",
    r"configur(e|ation)", r"provid(e|ing)", r"connect", r"disable", r"enable", r"unlock", r"order", r"move",
    r"access", r"new (laptop|device|ipad|tablet|user|account|email|printer|phone|screen|camera|line|sim)",
    r"adjust", r"check", r"deliver", r"grant",
    "تركيب", "تثبيت", "انشاء", "اضافه", "حذف", "ازاله", "استبدال", "تغيير", "تفعيل", "اصلاح", "تحديث",
    "نقل", "توفير", "صلاحيه", "فتح حساب", "جديد", "اعاده تعيين", "فحص", "صيانه")

THING = words(
    r"printers?", r"laptops?", r"computers?", r"pcs?", r"macbooks?", r"ipads?", r"iphones?", r"tablets?", r"phones?",
    r"devices?", r"screens?", r"monitors?", r"tvs?", r"wi-?fi", "internet", "network", r"routers?", r"switch(es)?",
    r"access points?", "ap", r"cameras?", "cctv", "nvr", "pos", "kds", "foodics", "qlub", "odoo", "jisr", "goplace",
    "wati", "wave", "intune", "teams", "outlook", "onedrive", "sharepoint", "office 365", r"e-?mails?", r"accounts?",
    r"passwords?", r"users?", "software", r"app(lication)?s?", "windows", r"licen[sc]es?", "system", "server",
    r"cables?", r"chargers?", r"keyboards?", "mouse", r"scanners?", r"fingerprint", "biometric", r"access cards?",
    r"music", r"speakers?", r"extension", "vpn", "toner", "website", r"menu items?", "autodesk", "sim",
    "طابعه", "لابتوب", "كمبيوتر", "حاسب", "جهاز", "اجهزه", "ايباد", "ايفون", "تابلت", "هاتف", "جوال", "شاشه",
    "واي فاي", "وايفاي", "انترنت", "شبكه", "راوتر", "كاميرا", "كاميرات", "نقاط البيع", "نقطه البيع", "فودكس",
    "ايميل", "بريد", "حساب", "كلمه المرور", "كلمه السر", "مستخدم", "برنامج", "تطبيق", "ويندوز", "نظام",
    "شاحن", "سماعات", "بصمه", "الموسيقي", "سيرفر")

# Says the matter is only information, or is already finished.
FINISHED = words(
    r"no (further )?action (is )?(required|needed)", "for your information", "fyi", "for your reference",
    r"(is|was|are|has been|have been|been|now|issue|problem) (now )?(resolved|solved|fixed)",
    r"(is|are) (now )?working (now|fine|well|again)", r"working (fine|again) now",
    "للعلم", "تم حل", "تم الحل", "تم اصلاح", "لا يلزم", "يعمل الان", "انحلت")

PREFIXES = re.compile(r"^\s*((re|aw|fwd?|رد|إعادة توجيه|اعادة توجيه)\s*:|\[(external|ext)\]|(external|ext)\s*:)\s*", re.I)

SIGNATURE = re.compile(
    r"^\s*(--\s*$|_{5,}|(best|kind|warm|many|with)?\s*regards\b|thanks (and|&) regards|sincerely|"
    r"sent from my |get outlook for|مع (خالص )?التحي|تحياتي|وتفضلوا|أرسل من|مرسل من)", re.I)
HEADER_LINE = re.compile(r"^\s*\*?(from|sent|date|to|cc|subject|من|تاريخ الإرسال|إلى|الموضوع|نسخة)\s*:\*?", re.I)

BRANCH_WORDS = {
    "Laysen Valley": words(r"lays[ei]n( valley)?", "ليسن", "ليزن"),
    "Faisallia Tower": words(r"fais+al+i+a+h?( tower)?", "الفيصليه", "فيصليه"),
    "Lumiere": words(r"lumi[eè]re", "لوميير", "لومير"),
    "Staff Accommodation": words(r"(staff )?accomm?odations?", "staff housing", "سكن"),
    "Head Office": words("head ?office", "hq", "المكتب الرئيسي", "الاداره الرئيسيه"),
}


def clean_subject(subject):
    s = subject or ""
    while True:
        t = PREFIXES.sub("", s)
        if t == s:
            return " ".join(s.split())
        s = t


def split_forward(body):
    """(original text, original sender name) of a forwarded email, or (None, '')."""
    lines = body.splitlines()
    for i, line in enumerate(lines):
        if re.match(r"^\s*\*?(from|من)\s*:", line, re.I) and any(
                HEADER_LINE.match(x) for x in lines[i + 1:i + 4]):
            name = re.sub(r"^\s*\*?[^:]+:\*?\s*", "", line)
            name = re.sub(r"\s*[<\[(].*$", "", name).strip(" \"'*")
            j = i
            while j < len(lines) and (HEADER_LINE.match(lines[j]) or not lines[j].strip()):
                j += 1
            return "\n".join(lines[j:]), name
    return None, ""


def clean_body(body):
    """Message text without the signature and without quoted earlier emails."""
    out = []
    for line in (body or "").replace("\r", "").replace("\xa0", " ").splitlines():
        if SIGNATURE.match(line) and any(x.strip() for x in out):
            break
        if re.match(r"^\s*(-+\s*original message|on .+ wrote:\s*$)", line, re.I):
            break
        if line.lstrip().startswith(">"):
            continue
        out.append(line.rstrip())
    return re.sub(r"\n{3,}", "\n\n", "\n".join(out)).strip()


def rules_decide(subject, body):
    """('yes' | 'no' | 'unsure', type, reason)"""
    text = norm(f"{subject}\n{body}")
    problem, ask = PROBLEM.search(text), ASK.search(text)
    action, thing = ACTION.search(text), THING.search(text)
    kind = "problem" if problem else "request"
    if FINISHED.search(text):
        return "unsure" if (problem or ask) else "no", kind, "looks finished or for information only"
    if problem and thing:
        return "yes", "problem", f"problem ({problem.group().strip()}) with: {thing.group().strip()}"
    if ask and action and thing:
        return "yes", "request", f"asks for: {action.group().strip()} / {thing.group().strip()}"
    if problem or (ask and (action or thing)) or (action and thing):
        return "unsure", kind, "might be a task, but not clear enough"
    return "no", kind, "no IT request or problem found"


def find_branch(text):
    """The branch named in the email, or '' when none or several are named."""
    found = [b for b, rx in BRANCH_WORDS.items() if b in db.BRANCHES and rx.search(norm(text))]
    return found[0] if len(found) == 1 else ""


GREETING = re.compile(
    r"^\s*((hi|hello|hey|dear|good (morning|afternoon|evening|day)|greetings)\b[\s,]*([\w.']+[\s,]*){0,3}|"
    r"(السلام عليكم|مرحبا|اهلا|أهلا|صباح الخير|مساء الخير|عزيزي|الاخوة|الإخوة).{0,40})$", re.I)
SUBJECT_LINE = re.compile(r"^\s*\*?(subject|الموضوع)\s*:\*?\s*(.*)$", re.I)


def signed_name(text):
    """The name written under 'Best regards', if there is one."""
    lines = text.splitlines()
    for i, line in enumerate(lines):
        if i and SIGNATURE.match(line):
            for x in lines[i + 1:i + 4]:
                x = x.strip(" *,.-")
                if x:
                    ok = len(x.split()) <= 4 and len(x) <= 40 and not re.search(r"[\d@:/|]", x)
                    return x if ok else ""
    return ""


def pasted_title(body):
    for line in body.splitlines():
        line = line.strip()
        if line and not GREETING.match(line):
            line = re.split(r"(?<=[.!?؟])\s", line)[0].rstrip(" .,:،")
            return line if len(line) <= 90 else line[:87].rsplit(" ", 1)[0] + "..."
    return body.strip()[:90]


def parse_pasted(text):
    """Suggest ticket fields for email text pasted into the dashboard. Rules only; saves nothing."""
    text = text.replace("\r", "").replace("\xa0", " ").strip()
    subject = name = ""
    lines = text.splitlines()
    top = next((i for i, x in enumerate(lines) if re.match(r"^\s*\*?(from|من)\s*:", x, re.I)), None)
    original, original_name = split_forward(text) if top is not None else (None, "")
    if original is not None:
        above = "\n".join(lines[:top]).strip()
        # Text above the header is a newer message; use it only when it is the task itself.
        if above and rules_decide("", clean_body(above))[0] == "yes":
            text = above
        else:
            text, name = original, original_name
            for x in lines[top:top + 8]:
                if SUBJECT_LINE.match(x):
                    subject = clean_subject(SUBJECT_LINE.match(x).group(2))
                    break
    elif lines and SUBJECT_LINE.match(lines[0]):
        subject, text = clean_subject(SUBJECT_LINE.match(lines[0]).group(2)), "\n".join(lines[1:])
    body = clean_body(text)
    decision, kind, _ = rules_decide(subject, body)
    return {"decision": decision, "type": kind, "title": (subject or pasted_title(body))[:200],
            "description": body, "branch": find_branch(f"{subject}\n{body}"),
            "requester": (name or signed_name(text))[:80]}
