# tatAI Code IDE — Coding Agent MVP  
## Definition of Done (المصدر الوحيد للحقيقة)

> **الميزة الأساسية الوحيدة:** Coding Agent يحوّل GitHub Issue → كود + Tests + PR.  
> أي ميزة خارج هذا المسار = خارج النطاق حتى ينجح الـMVP.

---

## الهدف النهائي

المستخدم يربط GitHub، يختار Issue مثل:

> **"Add password reset functionality."**

والمنتج ينفّذ:

```text
GitHub Issue
     ↓
فهم المشروع
     ↓
البحث في Codebase
     ↓
خطة التنفيذ
     ↓
تعديل الملفات
     ↓
كتابة Tests
     ↓
تشغيل Tests / Linter
     ↓
إصلاح الأخطاء
     ↓
عرض Diff
     ↓
موافقة المستخدم
     ↓
Create Pull Request
```

---

## فرق التنفيذ + Definition of Done

### Backend / Agent

| # | المهمة | Done عندما |
|---|--------|------------|
| 1 | **Agent Engine** — loop: مهمة → context → tool calls → تنفيذ → نتائج → توقف | Agent ينفّذ مهمة بسيطة من البداية للنهاية |
| 2 | **OpenAI Integration** — provider abstraction, auth, streaming, model select, timeout/retry, usage | تغيير الموديل من config بدون لمس الـAgent |
| 3 | **Tools** — `list_files`, `read_file`, `search_code`, `create_file`, `apply_patch`, `delete_file`, `run_command`, `run_tests`, `git_status`, `git_diff` | Agent يستخدمها بأمان |
| 4 | **Agent Safety** — sandbox path، command approval، منع أوامر خطيرة، timeout، log لكل tool call | يمكن معرفة كل شيء فعله الـAgent |

### Code Intelligence

| # | المهمة | Done عندما |
|---|--------|------------|
| 5 | **Repository Indexer** — discovery، ignore (`.git`, `node_modules`, `dist`, `build`, `vendor`, `.env`, secrets)، chunk/index | فهرسة repo عند الفتح |
| 6 | **Code Search** — keyword + semantic + path + symbol | سؤال "أين يُنشأ المستخدم؟" يجد الملفات الصحيحة |
| 7 | **Context Engine** — request + ملفات/دوال ذات صلة + هيكل + git + tests (بدون إغراق) | مهمة على مشروع متوسط بدون overflow للـcontext |

### Desktop / IDE

| # | المهمة | Done عندما |
|---|--------|------------|
| 8 | **Main IDE** — Explorer \| Editor \| Agent \| Terminal + open/tabs/search/edit/save/shortcuts | IDE أساسي يعمل |
| 9 | **Agent UI** — خطوات مرئية: Analyzing → Searching → Reading → Editing → Tests → Fix → Completed | المستخدم يرى التقدم |
| 10 | **Diff Viewer** — before/after + Accept / Reject / Accept file / Reject file | لا يُطبَّق شيء بدون مراجعة |

### Testing

| # | المهمة | Done عندما |
|---|--------|------------|
| 11 | **Test Runner** — `npm test` / `pytest` (Node+TS و Python أولاً) | Agent يشغّل الاختبارات |
| 12 | **Auto Fix Loop** — fail → agent → تعديل → إعادة تشغيل، حد أقصى **5** محاولات | لا يوجد loop لا نهائي |
| 13 | **Gates قبل PR** — tests + lint + build تظهر للمستخدم | نتيجة واضحة قبل الموافقة |

### GitHub

| # | المهمة | Done عندما |
|---|--------|------------|
| 14 | **Git** — clone/open، branch، status، diff، commit | git محلي يعمل من الـAgent |
| 15 | **GitHub** — OAuth → repo → Issue → Agent → branch → impl → tests → commit → PR | المسار الكامل مربوط |
| 16 | **PR** — Title, Description, Files, Tests, AI summary — **فقط بعد موافقة المستخدم في MVP** | لا PR صامت |

### UI/UX — 7 شاشات فقط

1. Login (GitHub)  
2. Repository selection  
3. Issue selection  
4. Agent workspace (Files | Code | Agent + Terminal)  
5. Plan + **Start Implementation**  
6. Diff / Review Changes  
7. Create Pull Request  

**لا 30 شاشة.**

### Security (أساسي)

- لا يقرأ الـAI: `.env`, API keys, passwords, credentials  
- تشفير أسرار، لا مفاتيح في logs  
- منع path traversal و arbitrary FS  
- command allow/deny، rate limits، authz  

### Billing (بعد عمل المنتج)

| Plan | Agent tasks/month |
|------|-------------------|
| Free | 5 |
| Pro $15 | 100 |
| Pro+ $30 | 300 |

لا Unlimited في البداية. Backend يتتبع: user → plan → requests → tokens → cost → remaining.

### Analytics

Users, active, tasks started/completed/failed, tests passed, PRs, time saved, AI cost/user, revenue/user.

**KPI الأهم:** نسبة من يبدأون Agent task ويُكملونها بنجاح.

---

## ترتيب التنفيذ (Sprints)

### Sprint 1
- Backend: OpenAI + Agent loop + Tools  
- Code: file search + repo indexing  
- Desktop: Electron + Monaco + Explorer  
- UI: Main IDE  

### Sprint 2
- Context engine, patches, terminal  
- Agent panel + diff viewer  
- Test runner + error loop  

### Sprint 3
- GitHub OAuth, repos, Issues, branches, PR  
- Security: sandbox, secrets, permissions  

### Sprint 4
اربط المسار الكامل ثم أعطِه لـ **10–20 مطوّرًا حقيقيًا**.

---

## Definition of Done النهائي للمنتج

لا نقول "انتهينا" حتى مستخدم جديد يفعل التالي **بدون مساعدة**:

1. يسجّل الدخول بـGitHub  
2. يختار repository  
3. يختار Issue  
4. يضغط Start  
5. الـAgent يفهم المشروع  
6. يبحث عن الملفات  
7. يكتب خطة  
8. يعدّل الكود  
9. يكتب Tests  
10. يشغّل Tests  
11. يصلح الأخطاء  
12. يعرض Diff  
13. المستخدم يوافق  
14. ينشئ Branch  
15. ينشئ Commit  
16. ينشئ Pull Request  

**إذا نجح هذا المسار بموثوقية → MVP قابل للاختبار التجاري.**  
بعدها فقط: autocomplete، chat عام، refactoring، collaboration، إلخ.
