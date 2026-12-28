// bosta-orders-shipped-scanner — Cloudflare Worker
// Account : ecommoda-dev (Ecommoda.dev@gmail.com)
// Auth/D1 tool value : bosta_tracker | Types: login / logout  (unchanged — Universal D1 Auth)
// Status-write log    : tool = metafields_change | type = update
//                       (extra.sourceTool = "bosta_orders_shipped_scanner" — see §CONSTANTS)
//                       extra.result = 'success' | 'warning' | 'error'
//                       ⚠️ v3.4.0: `update` بقى معناه **"لمس شوبيفاي"** مش
//                       "نجح" — محاولة كتابة شوبيفاي رفضتها بتتسجّل هنا بـ
//                       result='error'. أي عدّ للنجاح لازم يفلتر على result.
// Rejected log        : tool = metafields_change | type = rejected  (v3.3.0 — no Shopify write)
//                       extra.result = 'rejected' | 'already'  (v3.4.0 — "خلاص اتعمل" حالة مستقلة)
//                       extra.stage  = 'lookup' | 'write'      (v3.4.0 — اترفض من الاستعلام ولا اتوقف وقت الكتابة)
//
// v3.6.0 — §UPDATE::whereaboutsAfterWrite (قرار أحمد 15-09-2026): بعد نجاح
//   كتابة S1/S2 = Shipped، الـ Worker بقى بيكتب `custom.package_whereabouts_s1`
//   أو `_s2` (حسب الماكينة اللي اتكتبت) بقيمة `Courier` — عهدة الطرد بقت مع
//   بوسطة فعليًا (ecommoda-order-lifecycle §17 · Rule 17). نداء `metafieldsSet`
//   منفصل عن كتابة الحالة، best-effort زي فلفلمنت بالحرف: فشله warning على
//   الصف (`extra.packageWhereabouts` في D1) مش rollback على حالة الشحن.
//   ⚠️ ده أول استخدام للحقل ده على قناة بوسطة — المهارة (order-lifecycle
//   §package-whereabouts.md §2) كانت بتوصفه محصور في مناديب/شو روم بس، وقرار
//   أحمد ده وسّع النطاق ليشمل بوسطة كمان. `Orders-Packing-Checker` (كتابة
//   `Warehouse` وقت التغليف) و`Bosta-Orders-Returned-Scanner` (كتابة
//   `Warehouse` وقت الاستلام) طرفان تلاتة من نفس القرار — راجع CLAUDE.md.
//
// v3.4.0 — مراجعة شاملة (07-09-2026). ستة بنود، كلهم من عيلة "الفشل الصامت":
//   ① §SHOPIFY::fetchShopifyOrdersByNames كانت **مش بتتأكد إن الأوردر الراجع
//      من البحث هو المطلوب**، وكانت بتنضّف الاسم بصمت (`replace(/[^a-zA-Z0-9-]/g,'')`)
//      وتحفظ النتيجة تحت الاسم **الأصلي**. يعني اسم فيه أي حرف غير مسموح كان
//      بيتحوّل لبحث باسم تاني والنتيجة تترد كأنها بتاعت الأول — كتابة Shipped
//      وفلفلمنت على **أوردر غلط**. أداة المرتجعات عندها الحارسين من v3.2.0،
//      والأداة دي ماكانش عندها ولا واحد.
//   ② حارس تكرار الأوردر في الدفعة (`seenOrders`) — رقمين تتبع لنفس الأوردر
//      (شحن + إعادة شحن) كانوا هيدّوا: مدخلين متطابقين في نفس الـ chunk ·
//      `perOrderMeta` بيتكتب فوق نفسه (رقم التتبع الأول بيضيع) · **صفّين في D1
//      لكتابة واحدة** (بيضخّم خط الأساس) · **`fulfillmentCreate` مرتين**
//      فالتانية بتفشل وتطلّع **تحذير أصفر كاذب** على أوردر تمام.
//   ③ الصف اللي بيفشل في التحقق **وقت الكتابة** (سباق بين موظفين) كان بيرجع
//      للواجهة و**مايسيبش أي أثر في D1** — وهي بالظبط الحالة اللي محتاجة أثر.
//      دلوقتي بيتسجّل بـ `type='rejected'` و`extra.stage='write'`.
//   ④ حالة **"خلاص اتعمل"** بقت مستقلة (`already`): "S1 ليس Ready (الحالي:
//      Shipped)" كانت ٦ من ٧ صفوف الرفض المسجّلة — والمعنى الحقيقي جملة واحدة
//      ("الأوردر ده اتشحن خلاص"). رسالة تقنية بلون رفض على أكتر حالة متكررة
//      بتخلي الموظف يبطّل يقرا الرفض أصلاً.
//   ⑤ حراسة `parseInt` في `get_logs` (كانت `NaN` بتوصل لـ D1) + سقف على حجم
//      الدفعة + ترتيب server-side بقائمة بيضاء.
//   ⑥ فلاتر السجل بقت تقبل `results[]` و`machines[]` — "وريني كل اللي فيه
//      تحذير" (أي فلفلمنت فشل) ماكانش ليها طريقة في الأداة دي أصلاً.
// v3.1.0 — إضافة Fulfill تلقائي بعد كتابة Shipped (S1 أو S2):
//   بعد نجاح metafieldsSet لأي أوردر، لو عنده fulfillmentOrders بحالة OPEN
//   بيتعمل عليهم fulfillmentCreate في نفس الخطوة (نفس الـ pattern المعتمد في
//   Order Status Updater — راجع §SHOPIFY::createFulfillment). الترتيب: كتابة
//   الميتافيلد أولاً ثم الفلفلمنت — لو الفلفلمنت فشل، حالة S1/S2 على شوبيفاي
//   تفضل مكتوبة بنجاح (مش بترجع/rollback) والفشل بيتسجل كـ warning منفصل في
//   النتيجة + في extra.fulfillment بالـ D1 log، مش كفشل كامل للصف.
//   لو مفيش fulfillmentOrders بحالة OPEN (الأوردر متعمله fulfill من قبل —
//   مثلاً إعادة شحن) بيتم تجاهل الخطوة دي بصمت وتكمل كتابة الميتافيلد عادي.
// v3.3.0 — تسجيل الأوردرات المرفوضة (type = 'rejected'):
//   الأوردر اللي الانتقال بتاعه مرفوض ما كانش بيسيب أي أثر — لا في السجل ولا
//   في ملخّص الدفعة، فسؤال "ليه الأوردر ده ما اتشحنش؟" ماكانش ليه إجابة بعد
//   ما الموظف يقفل الشاشة. دلوقتي `update` بياخد `rejected[]` جنب `items[]`،
//   بيعيد التحقق منها من شوبيفاي **وقت الكتابة** (نفس الـ fetch — مفيش نداء
//   زيادة) وبيكتب لكل واحدة صف D1 بـ `type = 'rejected'` و`extra.result =
//   'rejected'` من غير أي كتابة على شوبيفاي.
//   ⚠️ الصف اللي بقى **متوافق** بين الاستعلام والكتابة مابيتسجّلش مرفوض —
//   بيرجع بـ `becameValid` عشان الواجهة تقول للموظف يستعلم تاني. تسجيل سبب
//   قديم بقى غلط في سجل دائم = بالظبط الفشل الصامت اللي الأداة دي بتتجنّبه.
//   ⚠️ `items[]` بقت اختيارية **لو** فيه `rejected[]` — دفعة كلها مرفوضة
//   لازم تسيب أثر برضه.
// v3.2.1 — CORS اتحوّل من Option A (wildcard) لـ Option B (ALLOWED_ORIGINS)
//   على حساب EcomModa على GitHub Pages بس — قرار أحمد 03-09-2026، عشان الأداة
//   بقت بتكتب على شوبيفاي زي باقي أدوات الكتابة. ومعاه: الافتراضي في json()
//   بقى أول أصل مسموح بدل '*' (نداء ناسي الـ request كان هيسيب رسالة الخطأ
//   مقروءة من أي أصل)، وكل نداءات json في lookup/update بتمرر request.
// v3.2.0 — تطبيق عقد النداءات الخارجية (worker-builder Step 5A) بالكامل:
//   ① shopifyGQL بقت النسخة الكاملة (فحص resp.ok · رد مش JSON · data.errors ·
//      data فاضية + retry على THROTTLED) بدل `return resp.json()` — اللي كان
//      بيحوّل أي 401/429/5xx لـ "الأوردر غير موجود على شوبيفاي" كذّابة.
//   ② نداءات بوسطة بترمي بدل `if (!res.ok) continue` و`catch (_) {}` —
//      والفشل بيرجع في `bostaErrors` بدل ما يتحوّل لـ "الشحنة غير موجودة".
//   ③ نتيجة كل صف تلات حالات: success / warning / error (+ extra.result).
//   ④ فشل writeLog بيرجع `logged:false` مش بيرمي 500 على عملية تمّت فعلاً.
//   ⑤ actions بتتملي أول بأول — مش بترجع من الدالة في الآخر.
//   ⑥ assertEnv + ?action=diag + ?action=get_config.
//   ⑦ فلاتر السجل بقت قوايم (employees/types) + dateFrom/dateTo عبر
//      buildLogFilterSQL، و get_logs_export بيرجّع cap/total/truncated.
// v3.0.3 — إصلاح mutation: Metafield.owner بدل ownerId غير الموجود
// v3.0.2 — إظهار أخطاء GraphQL الحقيقية + ضم السجل القديم (tagged) لتاب السجل
// v3.0.1 — إصلاح مطابقة businessReference (راجع §HELPERS::cleanOrderName)
// v2.0.0 — تحديث شامل: استبدال tagsAdd بتحديث ميتافيلد S1/S2 مباشرة + فحص
// الحالة الحالية على شوبيفاي قبل عرض الأوردر كقابل للتحديث (راجع
// ecommoda-order-lifecycle skill — رول 10: أي كتابة manual_status/status_2_r_e
// لازم تتحقق من الـ transition الأول).
//
// Endpoints:
//   ?action=check_employee   GET
//   ?action=register_pin     POST
//   ?action=verify_employee  POST
//   ?action=log_logout       GET
//   ?action=get_employees    GET
//   ?action=lookup           POST  — Bosta search + Shopify S1/S2 batch check + transition validation
//   ?action=update           POST  — إعادة تحقق من الحالة وقت الكتابة + metafieldsSet
//                                    + fulfillmentCreate (لو فيه OPEN fulfillmentOrders) + D1 log
//                                    + rejected[] → D1 log بـ type='rejected' من غير أي كتابة
//   ?action=get_logs         GET  — server-side filters (employees/types/results/machines/search/dateFrom/dateTo)
//                                    + pagination + ترتيب server-side (sortBy/sortDir بقائمة بيضاء)
//   ?action=get_logs_count   GET  — total count matching the same filters
//   ?action=get_logs_export  GET  — full export up to LOG_EXPORT_MAX + { cap, total, truncated }
//   ?action=diag             GET  — فحص ذاتي بدون أي كتابة (أسماء وأطوال المتغيرات — مفيش قيم أسرار)
//   ?action=get_config       GET  — WORKER_VERSION عشان الواجهة تكشف Promote ناقص
//
// v3.6.2 — check-log-values.mjs اتستبدل بالنسخة المصلَّحة (بتمسك object
//   shorthand `{ tool, type }` اللي كانت بتعدّي في صمت) + تنفيذ الطبقة ٥:
//   الحارس الديناميكي لقيم اللوج (§LOG-REG) جوّه writeLog — LOG_REGISTRY
//   مبني من log-values.json، مفتاحه الزوج (tool,type)، ومفيش رفض كتابة
//   أبدًا على قيمة غير مسجّلة (extra._unregistered + UPSERT صامت في
//   log_value_alerts بعد الكتابة). صفر منطق تشغيلي اتغيّر.
//
// skills: worker-builder v4.6.1 · constants v6.5.0 · order-lifecycle v1.18.0 ·
//         shopify-graphql-helper v3.4.0 · bosta-api-helper (بلا إصدار) — 28-12-2026
//
// v3.8.0 (14-12-2026) — شكل صف `metafields_change` موحَّد (بلاغ ORDER-PRINTER-ZONE-REASSIGN-SOURCETOOL-ISSUE §7):
//   صف `update` بقى فيه `extra.metafieldKey` (بدون `custom.`) + `newValue` + `workerTimestamp` في أول مستوى
//   (§MF-SHAPE). قبل كده المفتاح كان في `extra.field = 'custom.manual_status'` والقيمة في `value_after` بس، فشرط
//   الدمج (ب) في Rule 9 ماكانش بيربط الصف بتوأم Flow (ديسمبر: 971 صف، 971 ليهم توأم). `field` فاضل للتوافق.
//   الصفوف القديمة: `fix-shipped-scanner-mfshape.sql`. صفر تغيير في المنطق التشغيلي.
//
// v3.9.0 (27-12-2026) — ترقية Shopify Admin API 2026-01 → 2026-10 (URL الـ GraphQL بس). كل مستندات GraphQL (5) اتأكدت
//   على schema 2026-10 بلا تعديل — `fulfillmentCreate` مش من الميوتيشنز اللي بقت محتاجة `@idempotent`. فلاتر الطابور
//   (manual_status/status_2_r_e/courier) كلها filterable واتجرّبت قراءة حية.
//
// v3.10.0 (28-12-2026) — مطابقة worker-builder v4.6.1: حارس WORKER_SECRET الغايب قبل فحص الـ Bearer (500 بدل قبول
//   «Bearer undefined») · ثابت `SHOPIFY_API_VERSION` واحد للنداء ولـ diag · `MAX_ATTEMPTS` بتاعة OAuth بقت
//   `OAUTH_MAX_ATTEMPTS` (نفس السلوك بالظبط) · shopifyGQL بيلتقط throttleStatus + آخر actualQueryCost · diag + 4 سطور
//   في نفس المصفوفة (التطبيق · الإصدار المطلوب ↔ الفعلي · الرصيد ℹ️ · تكلفة آخر نداء ℹ️) · check-log-values.mjs → v3.2.

// ══════════════════════════════════════════════════════════════
// §CONSTANTS
// ══════════════════════════════════════════════════════════════
const WORKER_VERSION = '3.10.0';                             // ?action=get_config — الواجهة بتقارنه بـ MIN_WORKER_VERSION
const TOOL_NAME      = 'bosta_tracker';                    // login/logout D1 logging only
const SHOPIFY_API_VERSION = '2026-10';                      // ecommoda-constants §1 · مصدر واحد لـ shopifyGQL ولـ diag
const SOURCE_TOOL     = 'bosta_orders_shipped_scanner';     // tag used in extra.sourceTool for status-write logs

// §MF-SHAPE — شكل موحّد لصف `metafields_change` (v3.8.0 · ecommoda-order-lifecycle Rule 9 v1.18.0):
// `metafieldKey` بدون `custom.` + `newValue` + `workerTimestamp` في **أول مستوى** زي `order_status`/`order_cancel`،
// عشان شرط الدمج (ب) `(order_id, metafieldKey, newValue, minute)` يشتغل على صف الأداة وتوأم Flow من غير COALESCE.
// `field` (`custom.…`) فاضل جنبهم للتوافق الرجوعي. `newValue = null` لما الكتابة ما حصلتش (محاولة فاشلة).
function mfShape(field, newValue) {
  return {
    metafieldKey:    String(field || '').replace(/^custom\./, '') || null,
    newValue:        newValue ?? null,
    workerTimestamp: new Date().toISOString(),
  };
}
const SOURCE_TOOL_LIKE = `%"sourceTool":"${SOURCE_TOOL}"%`;
const BOSTA_API_BASE = 'https://app.bosta.co/api/v2';

// ─── §CONSTANTS::MAX_BATCH ───
// أكبر دفعة فعلية مقيسة من D1 = ٨٢ أوردر في نافذة عشر ثواني (01-09-2026).
// السقف هنا مش تقييد للاستخدام العادي — هو حارس ضد لصق قايمة ضخمة بالغلط:
// كل أوردر بياخد نداء fulfillmentCreate مستقل، فدفعة بـ ٥٠٠ رقم بتتحول لطلب
// Worker بمئات النداءات المتتابعة والمتصفح بيقطع الاتصال في النص — وساعتها
// الكتابة تكون حصلت والواجهة مش عارفة. الواجهة بتقسّم على ١٥ أصلاً (v3.5).
const MAX_BATCH = 200;

// §CONSTANTS::status — verbatim strings from ecommoda-order-lifecycle (casing is load-bearing)
const S1_STATUS = {
  NEW_ORDER:      'New Order',
  CONFIRMED:      'Confirmed',
  WA_CONFIRMED:   'WhatsApp-Confirmed',
  WA_CANCELLED:   'WhatsApp-CANCELLED',
  CONFIRMED_EDIT: 'Confirmed + Edit',
  PENDING_EDIT:   'Pending Edit',
  READY:          'Ready',
  SHIPPED:        'Shipped',
  IN_RETURN:      'In-Return',
  DELIVERED:      'Delivered',
  RETURNED:       'Returned',
  CANCELLED:      'Cancelled',
};

const S2_STATUS = {
  CONFIRMED_RETURN:   'Confirmed + RETURN',
  CONFIRMED_EXCHANGE: 'Confirmed + EXCHANGE',
  READY:              'Ready',
  SHIPPED:            'Shipped',
  IN_RETURN:          'In-Return',
  RETURNED:           'Returned',
};

// ── CORS (Option B — ALLOWED_ORIGINS) ─────────────────────────────────────────
// الأداة دي بتكتب على شوبيفاي (ميتافيلد + فلفلمنت) — فبتاخد القائمة الصارمة زي
// باقي أدوات الكتابة، مش الـ wildcard. قرار أحمد 03-09-2026: حساب EcomModa على
// GitHub Pages بس.
const ALLOWED_ORIGINS = [
  'https://ecommoda-dev.github.io',
];
function getCORS(request) {
  const origin  = request?.headers?.get('Origin') || '';
  const allowed = ALLOWED_ORIGINS.includes(origin) ? origin : ALLOWED_ORIGINS[0];
  return {
    'Access-Control-Allow-Origin':  allowed,
    'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type, Authorization',
    'Vary': 'Origin',
  };
}

// ══════════════════════════════════════════════════════════════
// §HELPERS
// ══════════════════════════════════════════════════════════════
// ⚠️ الافتراضي بقى **أول أصل مسموح** مش '*'. مع Option B، نداء json() ناسي
// الـ request كان هيرجّع رد بـ '*' وسط ردود مقيّدة — يعني الردود اللي فيها رسائل
// الخطأ (وهي أكتر حاجة بتتسرّب) تفضل مقروءة من أي أصل. الثغرة بتتفتح بالنسيان،
// مش بقرار، فالافتراضي نفسه اتقفل.
function json(data, status = 200, request = null) {
  const headers = { 'Content-Type': 'application/json' };
  Object.assign(headers, getCORS(request));
  return new Response(JSON.stringify(data), { status, headers });
}

// ─── §HELPERS::cleanOrderName ───
// المفتاح الموحّد لأي اسم أوردر داخل هذا الـ Worker: بدون '#' وبدون مسافات.
// ⚠️ Bosta بيرجّع businessReference بالـ '#' (معيار إلزامي — راجع bosta-api-helper)،
// فأي مطابقة بين قيمة جاية من بوسطة ومفتاح ماب مبني من أسماء أوردرات لازم تعدّي
// من هنا. عدم استخدامها هو اللي سبّب باج v2.0.0 (كل الأوردرات كانت تُرفض بـ
// "الأوردر غير موجود على شوبيفاي" لأن المفتاح كان "#51154" والماب فيه "51154").
function cleanOrderName(v) {
  return String(v ?? '').replace(/^#/, '').trim();
}

// ════════════════════════════════════════════════════════════
// §LOG-REG — الحارس الديناميكي لقيم اللوج (الطبقة ٥ · worker-builder Step 7-ج)
// ════════════════════════════════════════════════════════════
// قطعة الأداة دي بس من log-values.json اللي جنبها — بتتحدّث معاه في نفس
// الـ commit. مفتاحه الزوج (tool, type) مش type لوحده — الأداة دي بتكتب
// تحت اسمين مختلفين: bosta_tracker (login/logout) و metafields_change
// (update/rejected — السجل المشترك بين ٦ أدوات).
const LOG_REGISTRY = {
  bosta_tracker:     new Set(['login', 'logout']),
  metafields_change: new Set(['update', 'rejected']),
};

const isRegisteredLogValue = (tool, type) => !!LOG_REGISTRY[tool]?.has(type);

// UPSERT على (source_tool, tool, type) — صف واحد لكل قيمة، hits بيعدّ.
// الحدث الكامل مش بيضيع: الصف الأصلي موجود في logs وعليه _unregistered،
// والجدول ده فهرس مش سجل تاني — عشان كده dedupe مش صف لكل حدث.
const LOG_ALERT_SQL = `
  INSERT INTO log_value_alerts
    (source_tool, tool, type, first_seen, last_seen, hits,
     worker_version, sample_order_name, sample_employee, sample_notes)
  VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  ON CONFLICT(source_tool, tool, type) DO UPDATE SET
    last_seen         = excluded.last_seen,
    hits              = log_value_alerts.hits + excluded.hits,
    worker_version    = excluded.worker_version,
    sample_order_name = excluded.sample_order_name,
    sample_employee   = excluded.sample_employee,
    sample_notes      = excluded.sample_notes,
    status            = CASE WHEN log_value_alerts.status = 'ignored'
                             THEN 'ignored' ELSE 'open' END
`;

// فشل التنبيه ممنوع يأثر على أي حاجة — try/catch صامت. بتجمّع التكرار
// جوّه نفس الدفعة في صف واحد (hits) قبل ما تكتب.
async function noteUnregisteredLogValues(db, entries) {
  const byPair = new Map();
  for (const e of entries) {
    const key = `${e.tool}\u0000${e.type}`;
    const acc = byPair.get(key);
    if (acc) { acc.hits++; continue; }
    byPair.set(key, { entry: e, hits: 1 });
  }
  const now = new Date().toISOString();
  for (const { entry, hits } of byPair.values()) {
    try {
      await db.prepare(LOG_ALERT_SQL).bind(
        SOURCE_TOOL, entry.tool ?? '(بدون tool)', entry.type ?? '(بدون type)',
        now, now, hits, WORKER_VERSION ?? null,
        entry.orderName ?? null, entry.employee ?? null,
        entry.notes ? String(entry.notes).slice(0, 200) : null,
      ).run();
    } catch (e) { /* متعمّد: التنبيه فهرس، وفشله أهون من تعطيل الأداة */ }
  }
}

// ══════════════════════════════════════════════════════════════
// §SHARED: Auth & Logging Functions — EcomModa D1 Pattern v1.2.0
// Copy this block VERBATIM into every Worker — no modifications
// ══════════════════════════════════════════════════════════════

async function verifyEmployee(db, username, pin) {
  const row = await db.prepare(
    'SELECT display_name, is_active FROM employees WHERE username = ? AND pin = ?'
  ).bind(username, pin).first();

  if (!row) return null;

  if (!row.is_active) {
    throw new Error('الحساب موقوف — تواصل مع المسؤول');
  }

  db.prepare('UPDATE employees SET last_login = ? WHERE username = ?')
    .bind(new Date().toISOString(), username)
    .run()
    .catch(() => {});

  return row.display_name;
}

async function checkEmployee(db, username) {
  const row = await db.prepare(
    'SELECT is_active, pin FROM employees WHERE username = ?'
  ).bind(username).first();

  if (!row) return { exists: false, hasPin: false, isActive: false };
  return { exists: true, hasPin: !!row.pin, isActive: !!row.is_active };
}

async function registerPin(db, username, pin) {
  const row = await db.prepare(
    'SELECT pin, is_active FROM employees WHERE username = ?'
  ).bind(username).first();

  if (!row)           throw new Error('اسم المستخدم غير موجود');
  if (!row.is_active) throw new Error('الحساب موقوف — تواصل مع المسؤول');
  if (row.pin)        throw new Error('هذا المستخدم مسجّل بالفعل — تواصل مع المسؤول لإعادة الضبط');

  await db.prepare('UPDATE employees SET pin = ? WHERE username = ?')
    .bind(pin, username)
    .run();

  return true;
}

async function writeLog(db, entry) {
  // الحارس الديناميكي (§LOG-REG · worker-builder Step 7-ج) — مفيش رفض كتابة
  // أبدًا. قيمة (tool,type) مش مسجّلة بتاخد extra._unregistered وبتتسجّل في
  // log_value_alerts **بعد** الكتابة، صف اللوج نفسه بيتكتب عادي.
  const unregistered = !isRegisteredLogValue(entry.tool, entry.type);
  const extra = unregistered
    ? { ...(entry.extra || {}), _unregistered: true }
    : entry.extra;

  await db.prepare(`
    INSERT INTO logs
      (timestamp, tool, type, employee, order_id, order_name,
       sku, product_title, delta, value_before, value_after, notes, extra)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `).bind(
    entry.timestamp    ?? new Date().toISOString(),
    entry.tool,
    entry.type,
    entry.employee     ?? null,
    entry.orderId      ?? null,
    entry.orderName    ?? null,
    entry.sku          ?? null,
    entry.productTitle ?? null,
    entry.delta        ?? null,
    entry.valueBefore  ?? null,
    entry.valueAfter   ?? null,
    entry.notes        ?? null,
    extra ? JSON.stringify(extra) : null
  ).run();

  if (unregistered) await noteUnregisteredLogValues(db, [entry]);
}

const LOG_EXPORT_MAX = 2000;   // سقف التصدير — بيرجع للواجهة كـ `cap`

/**
 * بنّاء شرط الفلترة الموحّد للسجل — التلات دوال تحته بتستخدمه، فمفيش SQL
 * مكرر يتعتّق في واحدة منهم ويسيب التانية.
 *
 * ⚠️ dateFrom/dateTo بيتقارنوا بـ substr(timestamp,1,10) — يعني **UTC**،
 * والعرض بتوقيت القاهرة (UTC+3). فرق التلات ساعات ممكن يحط عملية بعد ٩ مساءً
 * بتوقيت القاهرة في يوم UTC اللي بعده. مقبول لفلتر بالأيام — بس مكتوب.
 * login/logout مستثنيين في SQL دايمًا — مش client-side.
 */
function buildLogFilterSQL(select, {
  tool      = null,
  employee  = null, employees = null,
  type      = null, types     = null,
  results   = null, machines  = null,
  search    = null,
  dateFrom  = null, dateTo    = null,
} = {}) {
  let sql = `${select} FROM logs WHERE type NOT IN ('login','logout')`;
  const b = [];

  const emps = Array.isArray(employees) && employees.length ? employees : (employee ? [employee] : []);
  const typs = Array.isArray(types)     && types.length     ? types     : (type     ? [type]     : []);

  if (tool) { sql += ' AND tool = ?'; b.push(tool); }
  if (emps.length) {
    sql += ` AND employee IN (${emps.map(() => '?').join(',')})`; b.push(...emps);
  }
  if (typs.length) {
    sql += ` AND type IN (${typs.map(() => '?').join(',')})`; b.push(...typs);
  }
  // ⚠️ v3.4.0 — `results` و`machines` بيتفلتروا على `extra` JSON. الفلترين دول
  // مش رفاهية: "وريني كل اللي فيه تحذير" = "أنهي أوردرات فلفلمنتها فشل"، وهو
  // أهم سؤال تشغيلي في الأداة دي وماكانش ليه أي طريقة قبل كده. (أداة المرتجعات
  // عندها الاتنين من v3.3.0 — ده تسوية فرق بين شقيقتين مش ميزة جديدة.)
  if (Array.isArray(results) && results.length) {
    sql += ` AND (${results.map(() => 'extra LIKE ?').join(' OR ')})`;
    b.push(...results.map(v => `%"result":"${v}"%`));
  }
  if (Array.isArray(machines) && machines.length) {
    sql += ` AND (${machines.map(() => 'extra LIKE ?').join(' OR ')})`;
    b.push(...machines.map(v => `%"machine":"${v}"%`));
  }
  if (search) {
    sql += ' AND (order_name LIKE ? OR notes LIKE ?)';
    b.push(`%${search}%`, `%${search}%`);
  }
  if (dateFrom) { sql += ' AND substr(timestamp, 1, 10) >= ?'; b.push(dateFrom); }
  if (dateTo)   { sql += ' AND substr(timestamp, 1, 10) <= ?'; b.push(dateTo); }

  return { sql, b };
}

/**
 * بيقرا فلاتر السجل من الـ query string — CSV للقوايم
 * (employees=ahmed,sara · types=update,tagged).
 * الاسم المفرد لسه مقبول للتوافق الرجعي.
 */
function logParamsFrom(url, tool) {
  const csv = (k) => (url.searchParams.get(k) || '')
    .split(',').map(s => s.trim()).filter(Boolean);
  const employees = csv('employees'), types = csv('types');
  const results   = csv('results'),   machines = csv('machines');
  return {
    tool,
    employees: employees.length ? employees : null,
    employee:  url.searchParams.get('employee') || null,
    types:     types.length ? types : null,
    type:      url.searchParams.get('type')     || null,
    results:   results.length  ? results  : null,
    machines:  machines.length ? machines : null,
    search:    url.searchParams.get('search')   || null,
    dateFrom:  url.searchParams.get('dateFrom') || null,
    dateTo:    url.searchParams.get('dateTo')   || null,
  };
}

// ─── §LOG-ENDPOINTS::orderByClause ───
// ⚠️ v3.4.0 — الترتيب بقى server-side بقائمة بيضاء مقفولة.
// قبل كده الواجهة كانت بترتّب `logRows` (١٠٠ صف الصفحة الحالية) بينما الـ
// pagination بترتيب `timestamp DESC` من السيرفر — يعني "رتّب بالموظف" على سجل
// فيه ١٢١٧ صف كان بيرتّب ١٠٠ ويسيب ١١١٧، والسهم في الترويسة شكله ترتيب عام.
// ⚠️ القايمة **مقفولة** — القيمة جاية من العميل وبتتلزق في نص SQL مباشرةً
// (ORDER BY مابيقبلش bind). أي قيمة بره القايمة بترجع للافتراضي بدون خطأ.
// ⚠️ المفاتيح هنا **لازم تطابق `data-sort-key` في الواجهة حرفيًا** — مفتاح
// مش في القايمة بيرجع للافتراضي (timestamp) في صمت، فالعمود يبان إنه اترتّب
// وهو مااترتّبش. أي عمود جديد في الجدول يتضاف هنا في نفس التسليم.
const LOG_SORT_COLUMNS = {
  date:      'timestamp',
  time:      'timestamp',
  employee:  'employee',
  orderName: 'order_name',
  machine:   `json_extract(extra, '$.machine')`,
  result:    `json_extract(extra, '$.result')`,
  tn:        `json_extract(extra, '$.trackingNumber')`,
  orderType: `json_extract(extra, '$.orderType')`,
};

function orderByClause(sortBy, sortDir) {
  const col = LOG_SORT_COLUMNS[String(sortBy || '')] || 'timestamp';
  const dir = String(sortDir || '').toLowerCase() === 'asc' ? 'ASC' : 'DESC';
  // timestamp دايمًا كسر تعادل ثانوي — من غيره صفوف نفس الموظف بترتيب عشوائي
  // بين الصفحات، والصف الواحد ممكن يظهر في صفحتين أو ما يظهرش خالص.
  return col === 'timestamp'
    ? ` ORDER BY timestamp ${dir}`
    : ` ORDER BY ${col} ${dir}, timestamp DESC`;
}

// ══════════════════════════════════════════════════════════════
// END §SHARED BLOCK
// ══════════════════════════════════════════════════════════════

// ── §LOG-ENDPOINTS helpers — this tool's writes live under tool='metafields_change' ──
// Filtered by extra.sourceTool so this tool's log tab shows only its own entries,
// even though other EcomModa tools write to the same 'metafields_change' bucket.
//
// ⚠️ السجل التاريخي: قبل v2.0.0 كانت الأداة بتسجل تحت tool='bosta_tracker'
// و type='tagged' (نظام التاجات القديم). الشرط تحت بيضم النوعين مع بعض عشان
// السجل القديم يفضل ظاهر بعد التحديث — من غيره تاب السجل بيبان فاضي تمامًا.
// ⚠️ `type = 'rejected'` (v3.3.0) لازم يفضل جوّه النطاق ده — الصفوف دي بتتكتب
// تحت نفس الـ tool ونفس الـ sourceTool، ولو النطاق فضل `type = 'update'` بس
// الأداة تبقى بتكتب صفوف السجل بيرفض يعرضها: كتابة صامتة في اتجاه معكوس.
// ⚠️ وخط الأساس في CLAUDE.md بيعدّ `type = 'update'` **بس** — عشان كده الرفض
// اتحط في نوع مستقل مش في `update` بعلم: عدّاد الكتابة الفعلية يفضل نضيف.
const LOG_SCOPE_SQL = `(
     (tool = 'metafields_change' AND type IN ('update','rejected') AND extra LIKE ?)
  OR (tool = 'bosta_tracker'     AND type = 'tagged')
)`;

// §SHARED مكتوب فوقه "copy verbatim" — فالنطاق الخاص بالأداة دي بيتضاف من بره
// عن طريق الغلاف ده بدل ما نعدّل buildLogFilterSQL. كل شروط buildLogFilterSQL
// متضامّة بـ AND، فإضافة الشرط في الآخر آمنة.
// ⚠️ ما بنمرّرش `tool` للبنّاء — النطاق هنا بيغطي اداتين (metafields_change
// الحالية + bosta_tracker/tagged القديمة) والبنّاء بيقبل قيمة واحدة بس.
function buildScopedLogSQL(select, filters = {}) {
  const { sql, b } = buildLogFilterSQL(select, { ...filters, tool: null });
  return { sql: `${sql} AND ${LOG_SCOPE_SQL}`, b: [...b, SOURCE_TOOL_LIKE] };
}

async function getScopedLogs(db, { limit = 100, offset = 0, sortBy = null, sortDir = null, ...filters } = {}) {
  const { sql, b } = buildScopedLogSQL('SELECT *', filters);
  const q = sql + orderByClause(sortBy, sortDir) + ' LIMIT ? OFFSET ?';
  return (await db.prepare(q)
    .bind(...b, Math.min(limit, 100), Math.max(offset, 0)).all()).results;
}

async function getLogsCount(db, { sortBy, sortDir, ...filters } = {}) {
  const { sql, b } = buildScopedLogSQL('SELECT COUNT(*) as total', filters);
  const row = await db.prepare(sql).bind(...b).first();
  return row?.total ?? 0;
}

// ⚠️ بتقص عند LOG_EXPORT_MAX في السكوت — فالـ endpoint إلزامي يرجّع
// cap/total/truncated معاها، وإلا التصدير المقصوص بيوصل بعلامة ✓ خضرا.
async function getLogsExport(db, { sortBy, sortDir, ...filters } = {}) {
  const { sql, b } = buildScopedLogSQL('SELECT *', filters);
  const q = sql + ' ORDER BY timestamp DESC LIMIT ?';
  return (await db.prepare(q).bind(...b, LOG_EXPORT_MAX).all()).results;
}

// ══════════════════════════════════════════════════════════════
// §BOSTA
// ══════════════════════════════════════════════════════════════

const STATE_MAP = {
  10:  'Pickup requested',
  11:  'Waiting for route',
  20:  'Route Assigned',
  21:  'Picked up from business',
  22:  'Picking up from consignee',
  23:  'Picked up from consignee',
  24:  'Received at warehouse',
  25:  'Fulfilled',
  30:  'In transit between Hubs',
  40:  'Picking up',
  41:  'Picked up',
  45:  'Delivered',
  46:  'Returned to business',
  47:  'Exception',
  48:  'Terminated',
  49:  'Canceled',
  60:  'Returned to stock',
  100: 'Lost',
  101: 'Damaged',
  102: 'Investigation',
  103: 'Awaiting your action',
  104: 'Archived',
  105: 'On hold',
};

// ─── §BOSTA::bostaSearch ───
// ⚠️ Step 5A ⑥: `if (!res.ok) continue;` و`catch (_) {}` ممنوعين هنا. الاتنين
// بيحوّلوا "مفتاح غلط / بوسطة واقعة" لـ **"الشحنة غير موجودة"** — رسالة كاذبة
// بتخلي الموظف يفتكر إن الشحنة مش موجودة أصلاً ويسيبها. الفشل بيترمي، والنداء
// بيرجع بعلامة واضحة والأرقام المتأثرة بتترسم "تعذّر الاستعلام" مش "غير موجود".
async function bostaSearch(env, trackingNumbers) {
  let res, text;
  try {
    res = await fetch(`${BOSTA_API_BASE}/deliveries/search`, {
      method:  'POST',
      headers: { Authorization: env.BOSTA_API_KEY, 'Content-Type': 'application/json' }, // ✅ no "Bearer"
      body: JSON.stringify({ trackingNumbers: trackingNumbers.map(String), limit: trackingNumbers.length }),
    });
    text = await res.text();
  } catch (e) {
    throw new Error(`فشل الاتصال ببوسطة — ${e.message}`);
  }

  if (!res.ok) {
    throw new Error(
      `بوسطة ردّت HTTP ${res.status}` +
      (res.status === 401 || res.status === 403 ? ' (مفتاح BOSTA_API_KEY غلط أو منتهي)' : '') +
      ` — ${text.slice(0, 160)}`
    );
  }

  let data;
  try { data = JSON.parse(text); }
  catch { throw new Error(`رد بوسطة مش JSON صالح — ${text.slice(0, 160)}`); }

  return extractDeliveries(data);
}

function extractDeliveries(raw) {
  if (Array.isArray(raw?.data?.deliveries)) return raw.data.deliveries;
  if (Array.isArray(raw?.data))             return raw.data;
  if (Array.isArray(raw?.deliveries))       return raw.deliveries;
  if (raw?.trackingNumber)                  return [raw];
  return [];
}

// ─── §HELPERS::assertEnv ───
// متغير ناقص لازم يوقف العملية **برسالة باسمه** بدل ما يتحوّل لفشل صامت:
// SHOP_DOMAIN ناقصة بتدّي `"error code: 1003" is not valid JSON`، و
// BOSTA_API_KEY ناقصة بتدّي "كل الشحنات غير موجودة".
// (الأداة دي مش أداة مخزون — مفيش LOCATION_ID مطلوب.)
const ENV_REQUIRED = {
  shopify: ['SHOP_DOMAIN', 'CLIENT_ID', 'CLIENT_SECRET'],
  bosta:   ['BOSTA_API_KEY'],
};

function assertEnv(env, ...groups) {
  const missing = [];
  for (const g of groups) {
    for (const key of (ENV_REQUIRED[g] || [])) {
      if (env[key] === undefined || env[key] === null || String(env[key]).trim() === '') missing.push(key);
    }
  }
  if (!env.DB) missing.push('DB (D1 binding)');
  if (missing.length) {
    throw new Error(
      `متغيرات ناقصة في الـ Worker: ${missing.join('، ')} — ضِفها من ` +
      `Dashboard → Settings → Variables ثم Promote النسخة. (شغّل ?action=diag)`
    );
  }
}

// ══════════════════════════════════════════════════════════════
// §SHOPIFY
// ══════════════════════════════════════════════════════════════

// 🔴 **retry/backoff — نفس انضباط `shopifyGQL` بالحرف (قرار أحمد 19-09-2026 ·
//    §٨② في `docs/query-cost-experiment.md` بريبو الهب `Warehouse-Operations-
//    Center`).** كانت محاولة واحدة بس، بينما `shopifyGQL` عندها ٣ محاولات
//    وbackoff. السبب: الخمس Workers (الطابعة · التغليف · تسليمات بوسطة ·
//    تسليمات المكتب · استلام المرتجعات) بتشارك **نفس الـ Custom App** —
//    قرار ثابت. لما الشاشة الرئيسية بتحمّل الخمس طوابير بالتوازي، الخمسة
//    بيطلبوا توكن OAuth **متزامن**، وفشل ٤٢٩ لحظي عابر كان بيتحوّل فورًا
//    لفشل كامل بدل ما يتعافى.
// v3.10.0 — الثابت بقى باسمه (`OAUTH_MAX_ATTEMPTS`، worker-builder ⑯ ②) عشان وصفة الجرد تشوفه؛ السلوك هو هو.
const OAUTH_MAX_ATTEMPTS = 3;

async function getAccessToken(env) {
  let lastErr = null;

  for (let attempt = 1; attempt <= OAUTH_MAX_ATTEMPTS; attempt++) {
    let resp, text;
    try {
      resp = await fetch(`https://${env.SHOP_DOMAIN}/admin/oauth/access_token`, {
        method:  'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          client_id:     env.CLIENT_ID,
          client_secret: env.CLIENT_SECRET,
          grant_type:    'client_credentials',
        }),
      });
      text = await resp.text();
    } catch (e) {
      lastErr = new Error(`OAuth: فشل الاتصال بشوبيفاي — ${e.message}`);
      if (attempt < OAUTH_MAX_ATTEMPTS) { await new Promise(r => setTimeout(r, 400 * attempt)); continue; }
      throw lastErr;
    }

    if (!resp.ok) {
      const retriable = resp.status === 429 || resp.status >= 500;
      lastErr = new Error(`OAuth failed: ${resp.status} — ${text.slice(0, 180)}`);
      if (retriable && attempt < OAUTH_MAX_ATTEMPTS) { await new Promise(r => setTimeout(r, 700 * attempt)); continue; }
      throw lastErr;
    }

    let data;
    try { data = JSON.parse(text); }
    catch { throw new Error(`OAuth: رد شوبيفاي مش JSON صالح — ${text.slice(0, 180)}`); }
    if (!data.access_token) throw new Error('No access_token in response');
    return data.access_token;
  }
  throw lastErr || new Error('OAuth: فشل غير معروف');
}

// ─── §SHOPIFY::shopifyGQL — العقد الإلزامي (worker-builder Step 5A ①) ───
// أي فشل بيترمي. مفيش رد بيعدّي وهو فاشل:
//   ① فشل شبكة  ② HTTP status  ③ رد مش JSON  ④ data.errors  ⑤ data فاضية
// ⚠️ ④ هو الخطير: لما ميوتيشن تترفض على مستوى الحقل (صلاحية ناقصة مثلاً)
// شوبيفاي بترد {"errors":[…],"data":null} — والـ userErrors بتبقى [] لأن مفيش
// payload أصلاً. كود بيفحص userErrors بس بيقرا ده **نجاح**.
// ⚠️ وفي الأداة دي تحديدًا، النسخة القديمة (`return resp.json()`) كانت بتحوّل
// أي 401/429/5xx لـ `resp.data === undefined` → كل أوردر بيترفض بـ
// "الأوردر غير موجود على شوبيفاي" — رسالة كاذبة بتخلي الموظف يصدّق إن الأوردر
// مش موجود أصلاً بدل ما يشوف إن الاتصال هو اللي فشل.
// v3.10.0 (⑮) — آخر رصيد (throttleStatus) وآخر تكلفة (actualQueryCost) — للعرض في diag بس، صفر اعتماد من الواجهة.
let _lastThrottle = null, _lastQueryCost = null;

async function shopifyGQL(env, token, query, variables = {}, opName = 'shopify') {
  const MAX_ATTEMPTS = 3;
  let lastErr = null;

  for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt++) {
    let resp, text;
    try {
      resp = await fetch(`https://${env.SHOP_DOMAIN}/admin/api/${SHOPIFY_API_VERSION}/graphql.json`, {
        method:  'POST',
        headers: { 'Content-Type': 'application/json', 'X-Shopify-Access-Token': token },
        body:    JSON.stringify({ query, variables }),
      });
      text = await resp.text();
    } catch (e) {
      lastErr = new Error(`${opName}: فشل الاتصال بشوبيفاي — ${e.message}`);
      if (attempt < MAX_ATTEMPTS) { await new Promise(r => setTimeout(r, 400 * attempt)); continue; }
      throw lastErr;
    }

    if (!resp.ok) {
      const retriable = resp.status === 429 || resp.status >= 500;
      lastErr = new Error(`${opName}: شوبيفاي ردّت HTTP ${resp.status} — ${text.slice(0, 180)}`);
      if (retriable && attempt < MAX_ATTEMPTS) { await new Promise(r => setTimeout(r, 700 * attempt)); continue; }
      throw lastErr;
    }

    let data;
    try { data = JSON.parse(text); }
    catch { throw new Error(`${opName}: رد شوبيفاي مش JSON صالح — ${text.slice(0, 180)}`); }

    if (Array.isArray(data.errors) && data.errors.length) {
      const codes = data.errors.map(e => e?.extensions?.code).filter(Boolean);
      lastErr = new Error(
        `${opName}: ${data.errors.map(e => e.message).join(' | ')}` +
        (codes.length ? ` [${codes.join(',')}]` : '')
      );
      if (codes.includes('THROTTLED') && attempt < MAX_ATTEMPTS) {
        await new Promise(r => setTimeout(r, 1200 * attempt)); continue;
      }
      throw lastErr;
    }

    if (!data.data) throw new Error(`${opName}: رد شوبيفاي بدون data — ${text.slice(0, 180)}`);

    if (data.extensions?.cost) {
      const c = data.extensions.cost;
      if (c.throttleStatus) _lastThrottle = c.throttleStatus;
      _lastQueryCost = { op: opName, requested: c.requestedQueryCost ?? null, actual: c.actualQueryCost ?? null };
    }
    return data;
  }
  throw lastErr || new Error(`${opName}: فشل غير معروف`);
}

// ─── §DIAG::shopifyApp — سطرين إلزاميين في `?action=diag` (worker-builder Step 5A ⑨ · v4.6.0) ───
// ① أنهي Custom App الـ Worker واخد منه صلاحياته ② الإصدار المطلوب ↔ اللي شوبيفاي نفّذت بيه فعلًا.
// منسوخة من `templates/worker-skeleton.js` كما هي — مستقلة بنداءها، ومابترميش: الفشل سطر أحمر لوحده.
async function diagShopifyApp(env, token, apiVersion) {
  const A = 'تطبيق شوبيفاي (Custom App)', V = 'شوبيفاي API version';
  try {
    const resp = await fetch(`https://${env.SHOP_DOMAIN}/admin/api/${apiVersion}/graphql.json`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Shopify-Access-Token': token },
      body: JSON.stringify({ query: '{ currentAppInstallation { app { title apiKey } } }' }),
    });
    const served = resp.headers.get('X-Shopify-API-Version');
    const version = {
      ok: served === apiVersion, label: V,
      detail: served
        ? `المطلوب ${apiVersion} · الفعلي ${served}` + (served === apiVersion ? '' : ' — الأداة شغّالة على إصدار غير المكتوب في الكود')
        : `المطلوب ${apiVersion} · شوبيفاي ما رجّعتش الهيدر X-Shopify-API-Version`,
    };
    const data = await resp.json().catch(() => null);
    const app = data?.data?.currentAppInstallation?.app;
    const why = data?.errors?.map?.(e => e.message).join(' | ') || `HTTP ${resp.status}`;
    return [
      { ok: !!app?.title, label: A, detail: app?.title ? `${app.title} · Client ID ${app.apiKey}` : `تعذّر — ${why}` },
      version,
    ];
  } catch (e) {
    return [{ ok: false, label: A, detail: e.message }, { ok: false, label: V, detail: `المطلوب ${apiVersion} · ${e.message}` }];
  }
}

// ─── §DIAG::cost — سطرين معلومة (ℹ️ من غير ok) لـ worker-builder ⑮ ───
// الرصيد المتبقي (throttleStatus) وتكلفة آخر نداء (actualQueryCost) — رقمين مختلفين.
function diagThrottleText() {
  const t = _lastThrottle;
  return t ? `متاح ${t.currentlyAvailable} من ${t.maximumAvailable} · الاستعادة ${t.restoreRate}/ث`
           : 'شوبيفاي ما رجّعتش extensions.cost في آخر نداء';
}
function diagQueryCostText() {
  const c = _lastQueryCost;
  return c ? `${c.op}: actualQueryCost ${c.actual ?? '—'} · requestedQueryCost ${c.requested ?? '—'}`
           : 'مفيش نداء شوبيفاي ناجح لسه';
}


// ─── §SHOPIFY::fetchShopifyOrdersByNames ───
// Batches multiple `orders(query: name:#X)` lookups into ONE GraphQL call via
// aliases (o0, o1, ...) — up to 20 per call — instead of one round trip per order.
// Also pulls fulfillmentOrders(status) — needed by handleUpdate to fulfill the
// order right after writing Shipped (see §SHOPIFY::createFulfillment). Fetched
// here too (not just in handleUpdate) because handleUpdate re-fetches fresh
// state via this same function right before writing — no separate query needed.
//
// ⚠️ v3.4.0 — حارسان كانوا ناقصين هنا وموجودين في أداة المرتجعات من v3.2.0:
//
//   ① **التنظيف الصامت.** النسخة القديمة كانت بتعمل
//      `const safe = name.replace(/[^a-zA-Z0-9-]/g, '')` وتدوّر بـ `safe`،
//      وتحفظ النتيجة تحت **`name` الأصلي**. يعني اسم فيه أي حرف غير مسموح
//      (مسافة · نقطة · شرطة سفلية · حرف عربي) كان بيتحوّل لبحث **باسم تاني**
//      والنتيجة تترد كأنها بتاعته. الاسم غير الصالح دلوقتي **بيترفض صراحةً**
//      (`map[name] = null` → "الأوردر غير موجود على شوبيفاي") بدل ما يتحوّل.
//
//   ② **مطابقة الاسم الراجع.** `orders(first: 1, query: "name:#X")` بحث،
//      مش قراءة بالمفتاح — وممكن يرجّع أوردر **مقارب** مش مطابق. من غير
//      المقارنة دي الأداة بتكتب `Shipped` **وتعمل fulfillment** على أوردر
//      تاني، وتسجّله في D1 باسم الأوردر الصح. ده أخطر فشل ممكن في الأداة.
//
// ⚠️ الحارسين دول **مايتشالوش كـ"تبسيط"** — البيانات الحالية كلها أرقام صافية
// فمفيش أثر ظاهر دلوقتي، وده حظ في البيانات مش أمان في الكود.
//
// Returns { [cleanOrderName]: { orderId, orderGid, orderName, s1, s2, fulfillmentOrders } | null }
async function fetchShopifyOrdersByNames(env, token, orderNames) {
  const clean = [...new Set(
    orderNames.map(cleanOrderName).filter(Boolean)
  )];
  if (!clean.length) return {};

  const CHUNK = 20;
  const map = {};

  for (let i = 0; i < clean.length; i += CHUNK) {
    const chunk = clean.slice(i, i + CHUNK);

    // ① اسم غير صالح = مش هنبحث باسم مختلف. بيترفض هنا صراحةً.
    const usable = chunk.filter(name => {
      if (name.replace(/[^a-zA-Z0-9\-]/g, '') !== name) { map[name] = null; return false; }
      return true;
    });
    if (!usable.length) continue;

    const aliasBlocks = usable.map((name, idx) => `o${idx}: orders(first: 1, query: "name:#${name}") {
        edges { node {
          id
          legacyResourceId
          name
          s1: metafield(namespace: "custom", key: "manual_status") { value }
          s2: metafield(namespace: "custom", key: "status_2_r_e") { value }
          fulfillmentOrders(first: 20) { nodes { id status } }
        } }
      }`).join('\n');

    const resp = await shopifyGQL(env, token, `query { ${aliasBlocks} }`, {}, 'ordersByName');
    const data = resp.data || {};

    usable.forEach((name, idx) => {
      const node = data[`o${idx}`]?.edges?.[0]?.node || null;
      // ② مطابقة تامة بعد التنظيف — أي اختلاف = "غير موجود"، مش كتابة على غيره
      if (!node || cleanOrderName(node.name) !== name) { map[name] = null; return; }
      map[name] = {
        orderId:   node.legacyResourceId, // numeric — required for orderLink() on frontend
        orderGid:  node.id,
        orderName: node.name,
        s1:        node.s1?.value || null,
        s2:        node.s2?.value || null,
        fulfillmentOrders: (node.fulfillmentOrders?.nodes || []),
      };
    });
  }

  return map;
}

// ─── §SHOPIFY::validateTransition ───
// The single rule this tool enforces (confirmed by Ahmed):
//   Bosta orderType = "Send"   → requires S1 = Ready       → writes S1 = Shipped
//   Bosta orderType = anything else → requires S1 = Delivered AND S2 = Ready
//                                    → writes S2 = Shipped
// Any other current state is rejected — never written silently (order-lifecycle Rule 10).
//
// ⚠️ v3.4.0 — **"خلاص اتعمل" حالة مستقلة (`already`)، مش رفض عادي.**
// الدليل من D1: ٦ من ٧ صفوف الرفض المسجّلة كانت "S1 ليس Ready (الحالي:
// Shipped)" — يعني أوردر **اتشحن خلاص** واتسكن تاني. المعنى الحقيقي جملة
// واحدة، والأداة كانت بتقوله بلغة مهندسين وبلون رفض. النتيجة إن أكتر رسالة
// بتظهر للموظف هي أقلها إفادة، فبيتعوّد يعدّي على الرفض كله.
// الحالة دي **مش فشل ومش نجاح** — هي "مفيش حاجة مطلوبة"، وبتاخد لون محايد
// وعدّاد مستقل في الملخّص. (نفس القاعدة في أداة المرتجعات — الحالة هناك كانت
// ٥٩ من ٦١ صف فشل.)
function validateTransition(orderType, sOrder) {
  const isSend = String(orderType || '').trim().toLowerCase() === 'send';

  // ⚠️ فحص الصلاحية **قبل** فحص "خلاص اتعمل" في المسارين. النهاردة مفيش تعارض
  //    (الصلاحية بتطلب Ready والـ already بيتحقق على Shipped)، بس لو حد وسّع
  //    القاعدة بعدين، **الصلاحية لازم تغلب** بدل ما تتحجب في صمت.
  if (isSend) {
    if (sOrder.s1 === S1_STATUS.READY) {
      return { valid: true, machine: 'S1', targetField: 'custom.manual_status', targetValue: S1_STATUS.SHIPPED };
    }
    if (sOrder.s1 === S1_STATUS.SHIPPED) {
      return { valid: false, already: true, machine: 'S1',
               reason: 'الأوردر ده اتشحن خلاص قبل كده (S1 = Shipped) — مفيش حاجة مطلوبة' };
    }
    return { valid: false, reason: `S1 ليس Ready (الحالي: ${sOrder.s1 || '—'})` };
  }

  if (sOrder.s1 === S1_STATUS.DELIVERED && sOrder.s2 === S2_STATUS.READY) {
    return { valid: true, machine: 'S2', targetField: 'custom.status_2_r_e', targetValue: S2_STATUS.SHIPPED };
  }
  if (sOrder.s2 === S2_STATUS.SHIPPED) {
    return { valid: false, already: true, machine: 'S2',
             reason: 'الشحنة دي اترفعت خلاص قبل كده ([S-2] = Shipped) — مفيش حاجة مطلوبة' };
  }
  if (sOrder.s1 !== S1_STATUS.DELIVERED) {
    return { valid: false, reason: `S1 ليس Delivered (الحالي: ${sOrder.s1 || '—'})` };
  }
  return { valid: false, reason: `S2 ليس Ready (الحالي: ${sOrder.s2 || '—'})` };
}

// ══════════════════════════════════════════════════════════════
// §READY-QUEUE — «جاهز لتسليم بوسطة» (v3.5.0 · قرار أحمد 13-09-2026)
// ══════════════════════════════════════════════════════════════
// طابور قراءة بحتة: الأوردرات اللي **الطرد بتاعها موجود فعلاً في المخزن
// ومستني يتسلّم لبوسطة**. قراءة شوبيفاي بس — صفر كتابة، صفر نداء بوسطة،
// صفر صف في D1.
//
// 🔴 **الشروط الأربعة — وكل واحد فيهم بيمنع رقم كذّاب:**
//
//   ① `custom.courier = 'Bosta'` — **مش `custom.zone`**. القرار ده مقصود
//      ومقيس: `zone` بيقول «مين المفروض يشحنه» و`courier` بيقول «مين
//      بيشحنه فعلاً»، وفيه **١٤٩ أوردر** على المتجر بـ`zone = Cairo+Giza`
//      وبيروحوا مع بوسطة عادي (قياس حي 13-09-2026). الفلترة بالزون كانت
//      هتسقّطهم من الطابور **في صمت** — والموظف واقف ماسك الطرد.
//      ⚠️ النهاردة الحقلين متفقين على أوردرات `Ready` (٣٠ = ٣٠)، وده
//      **صدفة في البيانات مش ضمانة في الحقل** — متبدّلش الشرط.
//
//   ② الحالة تسمح بالانتقال — نفس `validateTransition` بالحرف:
//      `S1 = Ready` (الشحنة الأصلية) · أو `S1 = Delivered + S2 = Ready`
//      (دورة استبدال/استرجاع). الصفّان في **نفس القايمة بلا علامة مميزة**
//      (قرار أحمد) — الموظف بيسكن الملصق زي ما هو في الحالتين.
//
//   ③ **اتطبع واتغلّف** — الطرد لازم يكون موجود فعلاً. أوردر اتطبع ولسه
//      ما اتغلّفش **لسه في طابور التغليف**، وعدّه هنا بيدّي وعد بطرد
//      مش موجود على الرف.
//
//   ④ 🔴 **وقت التغليف بعد وقت الطباعة — مش قبله.** وقت الطباعة
//      **بيتدهس** مع كل إعادة طباعة (§REPRINT في الطابعة)، يعني
//      `printed > packed` معناها **إعادة طباعة بعد التغليف** = الأوردر
//      اتعدّل، والفاتورة اللي جوّه الطرد لاغية، والطرد لازم **يتفتح
//      ويتغلّف من أول**. تسليمه لبوسطة كده بيخرّج من المخزن طرد بمحتوى
//      غلط، و**مفيش أي رسالة خطأ في المسار ده** — الشرط ده هو الحارس
//      الوحيد عليه.
//      ⚠️ التساوي بالثانية **مش استبعاد** — «بعد» و«قبل» بالمعنى الحرفي،
//      والتساوي مش قبل.
//
// ⚠️ **الطابور مالوش أي أثر على `lookup`/`update`.** الموظف بيسكن زي ما
//    هو بالظبط، والقايمة **عرض بحت** (قرار أحمد). يعني أوردر مش في
//    الطابور لسه بيتسكن عادي والـ Worker هو اللي بيحكم عليه — الطابور
//    **مش حارس** ومش مسموح يتحوّل لواحد.
//
// 🟡 **بند مفتوح مقصود — `custom.bosta_tracking_number`:** الحقل ده
//    **بيتوقف** ومحلّه حقلان جداد (`..._s1` · `..._s2`) لسه فاضيين على
//    كل الأوردرات (قياس 13-09-2026). الدالة بتقرا **التلاتة** وبتفضّل
//    الجديد حسب المسار، وبترجع للقديم لو الجديد فاضي. ورقم التتبع
//    **مش شرط أهلية دلوقتي** بقرار أحمد — بيتعرض بس. لما الحقلين
//    الجديدين يتملّوا، يتحوّل لشرط في تمريرة منفصلة.
const READY_QUEUE_PAGE      = 50;    // مقيس: 50 × ١٥ ميتافيلد عدّى من غير MAX_COST_EXCEEDED
const READY_QUEUE_MAX_PAGES = 10;    // حارس حلقة — مش سقف بيانات. لو اتضرب، `truncated` بيتقال صراحةً
const READY_QUEUE_MACHINES  = [
  { machine: 'S1',
    q: `metafields.custom.manual_status:'${S1_STATUS.READY}' AND metafields.custom.courier:'Bosta'` },
  { machine: 'S2',
    q: `metafields.custom.manual_status:'${S1_STATUS.DELIVERED}' AND ` +
       `metafields.custom.status_2_r_e:'${S2_STATUS.READY}' AND metafields.custom.courier:'Bosta'` },
];

const READY_QUEUE_QUERY = `
  query readyQueue($q: String!, $after: String) {
    orders(first: ${READY_QUEUE_PAGE}, query: $q, after: $after, sortKey: CREATED_AT, reverse: true) {
      pageInfo { hasNextPage endCursor }
      nodes {
        id
        legacyResourceId
        name
        createdAt
        cancelledAt
        displayFulfillmentStatus
        currentSubtotalLineItemsQuantity
        currentTotalPriceSet { shopMoney { amount } }
        customer { displayName }
        s1:         metafield(namespace: "custom", key: "manual_status")          { value }
        s2:         metafield(namespace: "custom", key: "status_2_r_e")           { value }
        zone:       metafield(namespace: "custom", key: "zone")                   { value }
        courier:    metafield(namespace: "custom", key: "courier")                { value }
        printedS1:  metafield(namespace: "custom", key: "printing_time_s1")       { value }
        packedS1:   metafield(namespace: "custom", key: "s1_packing_date_time")   { value }
        packedByS1: metafield(namespace: "custom", key: "s1_packed_by")           { value }
        printedS2:  metafield(namespace: "custom", key: "printing_time_s2")       { value }
        packedS2:   metafield(namespace: "custom", key: "s2_packing_date_time")   { value }
        packedByS2: metafield(namespace: "custom", key: "s2_packed_by")           { value }
        tnS1:       metafield(namespace: "custom", key: "bosta_tracking_number_s1") { value }
        tnS2:       metafield(namespace: "custom", key: "bosta_tracking_number_s2") { value }
        tnLegacy:   metafield(namespace: "custom", key: "bosta_tracking_number")  { value }
      }
    }
  }
`;

// ⚠️ الوقت بيتقارن كـ **لحظة زمنية** مش كنص. الميتافيلدات دي مكتوبة بشكلين
//    (`…Z` و`…+00:00` — الاتنين موجودين حيًا على نفس المتجر)، والمقارنة
//    النصّية بتخلّي `2026-09-13T09:00:00+00:00` تبان **أكبر** من
//    `2026-09-13T11:00:00Z` لأن `+` أصغر من `Z` في ترتيب الحروف. يعني
//    أوردر سليم يترفض أو أوردر معاد طباعته يعدّي — الاتنين في صمت.
function readyQueueTime(value) {
  if (!value) return null;
  const t = Date.parse(String(value));
  return Number.isFinite(t) ? t : null;
}

// بيحوّل صف شوبيفاي لصف طابور، أو يرجّع سبب الاستبعاد.
// ⚠️ السبب بيترجع **مسمّى** مش `false` — الواجهة مابتعرضهوش النهاردة
//    (قرار أحمد: المتغلّف بس من غير أي ذكر للباقي)، بس «الأوردر ده فين؟»
//    سؤال بيتسأل، والرد عليه من غير السبب معناه فتح الأوردر بالإيد.
function shapeReadyQueueRow(node, machine) {
  const isS2       = machine === 'S2';
  const printedRaw = isS2 ? node.printedS2?.value : node.printedS1?.value;
  const packedRaw  = isS2 ? node.packedS2?.value  : node.packedS1?.value;
  const printedAt  = readyQueueTime(printedRaw);
  const packedAt   = readyQueueTime(packedRaw);

  let skip = null;
  if (node.cancelledAt)                      skip = 'cancelled';
  else if (!printedRaw || printedAt === null) skip = 'not_printed';
  else if (!packedRaw  || packedAt  === null) skip = 'not_packed';
  else if (printedAt > packedAt)              skip = 'reprinted_after_pack';

  return {
    skip,
    row: {
      orderId:    node.legacyResourceId,
      orderName:  node.name,
      machine,                                   // S1 | S2 — للعرض والتشخيص، مش بادج (قرار أحمد)
      createdAt:  node.createdAt,
      customer:   node.customer?.displayName || null,
      itemsQty:   node.currentSubtotalLineItemsQuantity ?? null,
      total:      node.currentTotalPriceSet?.shopMoney?.amount ?? null,
      s1:         node.s1?.value || null,
      s2:         node.s2?.value || null,
      zone:       node.zone?.value || null,
      courier:    node.courier?.value || null,
      printedAt:  printedRaw || null,
      packedAt:   packedRaw  || null,
      packedBy:   (isS2 ? node.packedByS2?.value : node.packedByS1?.value) || null,
      // 🟡 الجديد الأول والقديم احتياطي — البند المفتوح فوق
      tracking:   (isS2 ? node.tnS2?.value : node.tnS1?.value) || node.tnLegacy?.value || null,
      trackingLegacy: !((isS2 ? node.tnS2?.value : node.tnS1?.value)) && !!node.tnLegacy?.value,
    },
  };
}

// ─── §READY-QUEUE::handleReadyQueue ───
// GET ?action=get_ready_to_ship
async function handleReadyQueue(request, env) {
  assertEnv(env, 'shopify');
  const token = await getAccessToken(env);

  const orders    = [];
  const skipped   = { cancelled: 0, not_printed: 0, not_packed: 0, reprinted_after_pack: 0 };
  const seen      = new Set();     // نفس حارس `seenOrders` بتاع الدفعة — أوردر واحد مرة واحدة
  let   truncated = false;

  for (const { machine, q } of READY_QUEUE_MACHINES) {
    let after = null;
    for (let page = 0; page < READY_QUEUE_MAX_PAGES; page++) {
      const resp = await shopifyGQL(env, token, READY_QUEUE_QUERY, { q, after }, 'readyQueue');
      const conn = resp.data?.orders;
      if (!conn) break;

      for (const node of (conn.nodes || [])) {
        const key = cleanOrderName(node.name);
        if (!key || seen.has(key)) continue;       // أوردر في المسارين = صف واحد
        const { skip, row } = shapeReadyQueueRow(node, machine);
        if (skip) { skipped[skip] = (skipped[skip] || 0) + 1; continue; }
        seen.add(key);
        orders.push(row);
      }

      if (!conn.pageInfo?.hasNextPage) { after = null; break; }
      after = conn.pageInfo.endCursor;
      if (page === READY_QUEUE_MAX_PAGES - 1) truncated = true;
    }
  }

  // الأحدث فوق — نفس ترتيب طابور التغليف اللي الموظف جاي منه
  orders.sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt)));

  return json({
    ok: true,
    orders,
    counts: {
      total: orders.length,
      s1:    orders.filter(o => o.machine === 'S1').length,
      s2:    orders.filter(o => o.machine === 'S2').length,
    },
    skipped,                       // ⚠️ مش معروض في الواجهة — للتشخيص («الأوردر ده فين؟»)
    truncated,
    at: new Date().toISOString(),
  }, 200, request);
}

// ─── §SHOPIFY::metafieldsSetBatch ───
// Batches metafield writes across multiple orders into chunks of 25 (Shopify
// metafieldsSet accepts multiple owners in one mutation). Matching success/failure
// back to each input is done by `${ownerId}::${key}` — not by userErrors field
// index, because that index resets per-chunk and would misalign across chunks.
//
// ⚠️ النوع `Metafield` **مفيهوش** حقل اسمه `ownerId` — ده كان بيرمي
// `Field 'ownerId' doesn't exist on type 'Metafield'` وبيفشل كل الكتابات.
// الحقل الصحيح هو `owner` (interface HasMetafields) وبنستخرج منه الـ ID
// بـ inline fragment على Order.
const METAFIELDS_SET_MUTATION = `
  mutation setMetafields($metafields: [MetafieldsSetInput!]!) {
    metafieldsSet(metafields: $metafields) {
      metafields {
        key
        value
        owner { ... on Order { id } }
      }
      userErrors { field message }
    }
  }
`;

// النجاح بيتحدد **من رد شوبيفاي** (`owner.id` الراجع فعلاً)، مش من عدد المدخلات
// — ده الفحص ③ في Step 5A، وهو اللي بيمنع "userErrors فاضية = اتنفّذت".
// كل chunk في try/catch لوحده: chunk فاشل مايوقّعش الدفعات اللي بعده، وخطأه
// بيتسجّل منسوبًا **للمفاتيح بتاعته هو** بدل ما رسالة واحدة تتنسب لكل الصفوف.
async function metafieldsSetBatch(env, token, metafieldInputs) {
  const CHUNK = 25;
  const successSet = new Set();
  const errorsList = [];
  const errorByKey = {};   // `${ownerId}::${key}` → رسالة الخطأ الخاصة بالصف ده

  const noteError = (keys, message) => {
    errorsList.push({ field: null, message });
    for (const k of keys) if (!errorByKey[k]) errorByKey[k] = message;
  };

  for (let i = 0; i < metafieldInputs.length; i += CHUNK) {
    const chunk     = metafieldInputs.slice(i, i + CHUNK);
    const chunkKeys = chunk.map(m => `${m.ownerId}::${m.key}`);

    let resp;
    try {
      resp = await shopifyGQL(env, token, METAFIELDS_SET_MUTATION, { metafields: chunk }, 'metafieldsSet');
    } catch (err) {
      // ① فشل شبكة/HTTP/top-level GraphQL — shopifyGQL بترمي بالرسالة الحقيقية
      noteError(chunkKeys, err.message);
      continue;
    }

    const result = resp.data?.metafieldsSet;
    if (!result) {
      noteError(chunkKeys, 'رد غير متوقع من شوبيفاي (metafieldsSet فاضي)');
      continue;
    }

    // ② userErrors
    for (const e of (result.userErrors || [])) {
      errorsList.push(e);
    }
    const userErrMsg = (result.userErrors || []).map(e => e.message).join(' | ');

    // ③ تأكيد الـ payload — الصف بيتحسب ناجح **بس** لو شوبيفاي رجّعت owner.id بتاعه
    for (const m of (result.metafields || [])) {
      const ownerId = m?.owner?.id;           // ← owner.id مش ownerId
      if (ownerId) successSet.add(`${ownerId}::${m.key}`);
    }
    for (const k of chunkKeys) {
      if (!successSet.has(k) && !errorByKey[k]) {
        errorByKey[k] = userErrMsg || 'شوبيفاي ما أكدتش كتابة الميتافيلد';
      }
    }
  }

  return { successSet, errorsList, errorByKey };
}

// ─── §SHOPIFY::createFulfillment ───
// ONE call covering every OPEN fulfillmentOrder on a single order. Same pattern
// confirmed working in Order Status Updater (fulfillmentCreate — not the
// deprecated fulfillmentCreateV2). notifyCustomer:false — warehouse-internal
// action, no customer-facing email wanted here.
// ⚠️ Called AFTER the metafield write succeeds, never before — if this throws,
// the S1/S2 status already written stays written (not rolled back). The caller
// (handleUpdate) catches this separately and reports it as a fulfillment
// warning on an otherwise-successful row, not as a failed status update.
const FULFILLMENT_CREATE_MUTATION = `
  mutation FulfillmentCreate($fulfillment: FulfillmentInput!) {
    fulfillmentCreate(fulfillment: $fulfillment) {
      fulfillment { id status }
      userErrors { field message }
    }
  }
`;

async function createFulfillment(env, token, openFulfillmentOrders) {
  if (!openFulfillmentOrders.length) return 0;

  // ① top-level — shopifyGQL بترمي لوحدها على فشل الشبكة/HTTP/data.errors
  const resp = await shopifyGQL(env, token, FULFILLMENT_CREATE_MUTATION, {
    fulfillment: {
      notifyCustomer: false,
      lineItemsByFulfillmentOrder: openFulfillmentOrders.map(fo => ({ fulfillmentOrderId: fo.id })),
    },
  }, 'fulfillmentCreate');

  const result = resp.data?.fulfillmentCreate;

  // ② userErrors
  const errs = result?.userErrors || [];
  if (errs.length) throw new Error('fulfillmentCreate: ' + errs.map(e => e.message).join(' | '));

  // ③ تأكيد الـ payload — userErrors فاضية معناها "مفيش اعتراض" مش "اتنفّذت"
  if (!result?.fulfillment?.id) throw new Error('fulfillmentCreate: شوبيفاي ما أكدتش إنشاء الفلفلمنت');

  return openFulfillmentOrders.length;
}

// ══════════════════════════════════════════════════════════════
// §HANDLER
// ══════════════════════════════════════════════════════════════

// ══════════════════════════════════════════════════════════════
// §DONE-COUNTS — «اللي خلص النهارده / أمس» جاهز من الـ Worker (v3.7.0)
// ══════════════════════════════════════════════════════════════
// الهب (الشاشة الرئيسية · §HOME-DONE) كان بيعدّ ده في المتصفح بتصفيح get_logs.
// هنا العدّ في SQL واحد: أوردرات **مميزة** لكل يوم قاهرة.
// ⚠️ يوم القاهرة بـ Intl على Africa/Cairo (مش +3 ثابتة): مصر بترجع UTC+2 يوم 29-10-2026.
//    الحدود (بداية أمس / النهارده / بكرة) بتتحسب كلحظات UTC في JS، والـ SQL بيقارن
//    timestamp بيها مباشرةً — فمفيش أي إزاحة ثابتة جوّه الاستعلام.
//    ممنوع substr(timestamp,1,10) هنا: ده يوم UTC وبيفقد ٩م–١٢ص من يوم القاهرة.
// ⚠️ التمييز **جوّه اليوم الواحد**: نفس الأوردر أمس واليوم بيتعدّ في اليومين.
// ⚠️ read-only — صفر كتابة في D1.
const _cairoFmt = new Intl.DateTimeFormat('en-CA', {
  timeZone: 'Africa/Cairo', hourCycle: 'h23',
  year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit',
});
function cairoOffsetMs(t) {
  const o = {};
  for (const p of _cairoFmt.formatToParts(new Date(t))) if (p.type !== 'literal') o[p.type] = p.value;
  const h = o.hour === '24' ? 0 : +o.hour;     // حارس: بعض المحركات بترجّع 24
  return Date.UTC(+o.year, +o.month - 1, +o.day, h, +o.minute, +o.second) - Math.floor(t / 1000) * 1000;
}
// بداية يوم القاهرة (`YYYY-MM-DD`) كلحظة UTC بالملّي.
function cairoDayStartMs(dayStr) {
  const guess = Date.parse(`${dayStr}T00:00:00Z`);
  return guess - cairoOffsetMs(guess - cairoOffsetMs(guess));
}
function cairoDays(now = Date.now()) {
  const addDay = (d, n) => new Date(Date.parse(`${d}T00:00:00Z`) + n * 86400000).toISOString().slice(0, 10);
  const today = new Date(now + cairoOffsetMs(now)).toISOString().slice(0, 10);
  return { today, yesterday: addDay(today, -1), tomorrow: addDay(today, 1) };
}

async function getDoneCounts(db, now = Date.now()) {
  const { today, yesterday, tomorrow } = cairoDays(now);
  const iso = d => new Date(cairoDayStartMs(d)).toISOString();
  const rows = await db.prepare(
    `SELECT CASE WHEN timestamp >= ? THEN 'today' ELSE 'yesterday' END AS bucket,
            COUNT(DISTINCT REPLACE(TRIM(order_name), '#', '')) AS n
       FROM logs
      WHERE tool = 'metafields_change' AND type = 'update' AND extra LIKE ?
        AND (CASE WHEN extra IS NOT NULL AND json_valid(extra)
                  THEN COALESCE(json_extract(extra, '$.result'), '') ELSE '' END) IN ('success','warning')
        AND order_name IS NOT NULL AND TRIM(order_name) <> ''
        AND timestamp >= ?
        AND timestamp < ?
      GROUP BY bucket`
  ).bind(iso(today), SOURCE_TOOL_LIKE, iso(yesterday), iso(tomorrow)).all();
  const out = { today: 0, yesterday: 0 };
  for (const r of rows.results || []) if (r.bucket in out) out[r.bucket] = r.n;
  return { today, yesterday, counts: out };
}

export default {
  async fetch(request, env) {
    // 1. CORS Preflight — always first
    if (request.method === 'OPTIONS')
      return new Response(null, { status: 204, headers: getCORS(request) });

    // 2. v3.10.0 — حارس السر الغايب (worker-builder Step 8): من غيره سر ناقص بيخلّي
    //    الفحص اللي تحت يقبل الهيدر الحرفي «Bearer undefined».
    if (typeof env.WORKER_SECRET !== 'string' || !env.WORKER_SECRET.trim())
      return json({ ok: false, error: 'WORKER_SECRET غير مضبوط على الـ Worker', step: 'env' }, 500, request);

    // 3. WORKER_SECRET check
    const auth = request.headers.get('Authorization');
    if (!auth || auth !== `Bearer ${env.WORKER_SECRET}`)
      return new Response(JSON.stringify({ error: 'Unauthorized' }), {
        status: 401, headers: getCORS(request),
      });

    const url    = new URL(request.url);
    const action = url.searchParams.get('action') || '';

    try {
      // ─── §AUTH ──────────────────────────────────────────────────────────

      if (action === 'check_employee') {
        const username = url.searchParams.get('username');
        if (!username) return json({ ok: false, error: 'username مطلوب' }, 400, request);
        const result = await checkEmployee(env.DB, username);
        return json({ ok: true, ...result }, 200, request);
      }

      if (action === 'register_pin') {
        if (request.method !== 'POST') return json({ error: 'POST required' }, 405, request);
        const { username, pin } = await request.json().catch(() => ({}));
        if (!username || !pin) return json({ ok: false, error: 'username و pin مطلوبان' }, 400, request);
        await registerPin(env.DB, username, pin);
        return json({ ok: true }, 200, request);
      }

      if (action === 'verify_employee') {
        if (request.method !== 'POST') return json({ error: 'POST required' }, 405, request);
        const { username, pin } = await request.json().catch(() => ({}));
        if (!username || !pin) return json({ ok: false, error: 'username و pin مطلوبان' }, 400, request);
        const displayName = await verifyEmployee(env.DB, username, pin);
        if (!displayName) return json({ ok: false, error: 'PIN خطأ أو المستخدم غير موجود' }, 401, request);
        await writeLog(env.DB, {
          tool:     TOOL_NAME,
          type:     'login',
          employee: username,
          notes:    `دخول: ${displayName}`,
        });
        return json({ ok: true, displayName }, 200, request);
      }

      if (action === 'log_logout') {
        const username = url.searchParams.get('username');
        if (username) {
          await writeLog(env.DB, {
            tool:     TOOL_NAME,
            type:     'logout',
            employee: username,
            notes:    `خروج: ${username.replace(/_/g, ' ')}`,
          });
        }
        return json({ ok: true }, 200, request);
      }

      if (action === 'get_employees') {
        const { results } = await env.DB.prepare(
          'SELECT username, display_name FROM employees WHERE is_active = 1 ORDER BY display_name'
        ).all();
        return json({ ok: true, employees: results }, 200, request);
      }

      // ─── §LOOKUP / §UPDATE ──────────────────────────────────────────────

      if (action === 'lookup') {
        if (request.method !== 'POST') return json({ error: 'POST required' }, 405, request);
        return handleLookup(request, env);
      }

      if (action === 'update') {
        if (request.method !== 'POST') return json({ error: 'POST required' }, 405, request);
        return handleUpdate(request, env);
      }

      // ─── §READY-QUEUE ───────────────────────────────────────────────────
      // قراءة بحتة — صفر كتابة على شوبيفاي وصفر صف في D1.
      if (action === 'get_ready_to_ship') {
        return handleReadyQueue(request, env);
      }

      // ─── §DONE-COUNTS ─────────────────────────────────────────
      if (action === 'get_done_counts') {
        const r = await getDoneCounts(env.DB);
        return json({ ok: true, version: WORKER_VERSION, ...r }, 200, request);
      }

      // ─── §LOG-ENDPOINTS ─────────────────────────────────────────────────

      // get_logs — server-side filtering + pagination. Only this tool's writes
      // (tool='metafields_change' AND extra.sourceTool = SOURCE_TOOL) + السجل
      // القديم (bosta_tracker/tagged). login/logout مستثنيين في SQL.
      // ⚠️ التلاتة بيقروا الفلاتر من **نفس المصدر** (logParamsFrom) — endpoint
      // بيفلتر بشكل مختلف عن اللي جنبه هو بالظبط اللي بيخلي التصدير ينزّل
      // غير المعروض على الشاشة.
      if (action === 'get_logs') {
        const p = logParamsFrom(url, null);
        // ⚠️ v3.4.0 — حراسة الأرقام: `parseInt('abc')` بيدّي NaN، و`Math.min(NaN,100)`
        // بيفضل NaN، وبيوصل لـ D1 كـ bind فيرجّع خطأ غامض. (أداة المرتجعات
        // أصلحتها في v3.2.0 — ده تسوية فرق بين شقيقتين.)
        const limitRaw  = parseInt(url.searchParams.get('limit')  || '100', 10);
        const offsetRaw = parseInt(url.searchParams.get('offset') || '0',   10);
        const limit  = Number.isFinite(limitRaw)  ? Math.min(Math.max(limitRaw, 1), 100) : 100;
        const offset = Number.isFinite(offsetRaw) ? Math.max(offsetRaw, 0) : 0;
        const entries = await getScopedLogs(env.DB, {
          ...p, limit, offset,
          sortBy:  url.searchParams.get('sortBy')  || null,
          sortDir: url.searchParams.get('sortDir') || null,
        });
        return json({ ok: true, entries }, 200, request);
      }

      if (action === 'get_logs_count') {
        const total = await getLogsCount(env.DB, logParamsFrom(url, null));
        return json({ ok: true, total }, 200, request);
      }

      // ⚠️ الصفوف **والحقيقة** مع بعض — ممنوع يرجّع entries لوحدها. الدالة
      // بتقص عند LOG_EXPORT_MAX في السكوت، فمن غير cap/total/truncated الواجهة
      // بتقول "تم تصدير 2000 عملية ✓" على ملف ناقص.
      if (action === 'get_logs_export') {
        const p = logParamsFrom(url, null);
        const [entries, total] = await Promise.all([
          getLogsExport(env.DB, p),
          getLogsCount(env.DB, p),          // نفس الفلاتر بالظبط
        ]);
        return json({ ok: true, entries, cap: LOG_EXPORT_MAX, total,
                      truncated: total > LOG_EXPORT_MAX }, 200, request);
      }

      // ─── §DIAG ──────────────────────────────────────────────────────────
      // get_config — الواجهة بتقارن الرقم ده بـ MIN_WORKER_VERSION عندها،
      // فبيكشف Promote ناقص أو rollback أو Worker شبح.
      if (action === 'get_config') {
        return json({ ok: true, version: WORKER_VERSION, tool: SOURCE_TOOL }, 200, request);
      }

      if (action === 'diag') return handleDiag(request, env);

      return json({ error: 'Unknown action' }, 404, request);
    } catch (err) {
      return json({ error: err.message }, 500, request);
    }
  },
};

// ─── §DIAG::handleDiag ───
// فحص ذاتي **بدون أي كتابة**. بيكشف: متغير ناقص أو باسم فيه مسافة مخفية ·
// صلاحيات تطبيق شوبيفاي · بوسطة · D1 · الـ Origin.
// ⚠️ ممنوع يرجّع قيمة أي سر — **الأسماء والأطوال بس**.
async function handleDiag(request, env) {
  const checks = [];
  const add = (name, ok, detail, hint = null) => checks.push({ name, ok, detail, hint });

  // ① المتغيرات — الاسم والطول فقط (الطول بيكشف المسافة المخفية في القيمة)
  const envKeys = Object.keys(env)
    .filter(k => typeof env[k] === 'string')
    .sort()
    .map(k => ({ key: k, length: String(env[k]).length }));
  const bindings = Object.keys(env).filter(k => typeof env[k] !== 'string').sort();

  for (const [group, keys] of Object.entries(ENV_REQUIRED)) {
    for (const key of keys) {
      const raw = env[key];
      const present = raw !== undefined && raw !== null && String(raw).trim() !== '';
      const padded  = present && String(raw) !== String(raw).trim();
      add(
        `متغير ${key} (${group})`,
        present && !padded,
        present ? (padded ? `موجود بطول ${String(raw).length} — وفيه مسافة زايدة في أوله أو آخره` : `موجود بطول ${String(raw).length}`) : 'مفقود',
        present ? (padded ? 'امسح المسافة من قيمة المتغير في الداشبورد ثم Promote' : null)
                : 'Dashboard → Settings → Variables ثم Promote النسخة'
      );
    }
  }
  add('متغير WORKER_SECRET', !!env.WORKER_SECRET,
      env.WORKER_SECRET ? `موجود بطول ${String(env.WORKER_SECRET).length}` : 'مفقود',
      env.WORKER_SECRET ? null : 'ضِفه كـ Secret ثم Promote');

  // ② D1
  try {
    const row = await env.DB.prepare('SELECT COUNT(*) as n FROM employees WHERE is_active = 1').first();
    add('D1 (ecommoda-dev-logs)', true, `متصلة — ${row?.n ?? 0} موظف نشط`);
  } catch (e) {
    add('D1 (ecommoda-dev-logs)', false, e.message, 'راجع binding اسمه DB في wrangler.toml');
  }

  // ③ شوبيفاي — التوكن + صلاحيات التطبيق
  let token = null;
  try {
    token = await getAccessToken(env);
    add('شوبيفاي — OAuth', true, 'التوكن اتجاب بنجاح');
  } catch (e) {
    add('شوبيفاي — OAuth', false, e.message, 'راجع CLIENT_ID / CLIENT_SECRET / SHOP_DOMAIN');
  }

  if (token) {
    try {
      const d = await shopifyGQL(env, token,
        `query { currentAppInstallation { accessScopes { handle } } }`, {}, 'diagScopes');
      const scopes = (d.data?.currentAppInstallation?.accessScopes || []).map(x => x.handle);
      const needed = ['read_orders', 'write_orders', 'read_merchant_managed_fulfillment_orders', 'write_merchant_managed_fulfillment_orders'];
      const missing = needed.filter(n => !scopes.includes(n));
      add('شوبيفاي — الصلاحيات', missing.length === 0,
          missing.length ? `ناقص: ${missing.join('، ')}` : `${scopes.length} صلاحية — الكتابة والفلفلمنت متاحين`,
          missing.length ? 'ضِف الصلاحيات دي للتطبيق في شوبيفاي وأعد التثبيت' : null);

      // ⚠️ v3.4.0 — `read_all_orders` **مش** ضمن المطلوب فوق، لكن غيابها بيدّي
      // فشل صامت من نوع خاص: شوبيفاي بتخفي الأوردرات الأقدم من ٦٠ يوم عن أي
      // تطبيق مالوش الصلاحية دي، فالبحث بيرجّع **صفر نتيجة** والأداة بتقول
      // "الأوردر غير موجود على شوبيفاي" — وهي رسالة كاذبة تمامًا. الأوردرات
      // الحالية أحدث من ٣٠ يوم فالحالة ماظهرتش، بس الفحص هنا بيجاوب السؤال
      // قبل ما يتحوّل لعطل (شحنة بتترجع بعد شهرين مثلاً).
      add('شوبيفاي — read_all_orders (أوردرات أقدم من ٦٠ يوم)',
          scopes.includes('read_all_orders'),
          scopes.includes('read_all_orders')
            ? 'موجودة — الأوردرات القديمة تقدر تتقري'
            : 'مش موجودة — أي أوردر أقدم من ٦٠ يوم هيبان "غير موجود على شوبيفاي"',
          scopes.includes('read_all_orders') ? null
            : 'مش عطل حالي (الأوردرات المستخدمة أحدث من كده) — بس لو ظهرت شحنة قديمة بتترفض بـ"غير موجود"، السبب هنا');
    } catch (e) {
      add('شوبيفاي — الصلاحيات', false, e.message);
    }

    // v3.10.0 (worker-builder ⑨ · v4.6.0) — اسم الـ Custom App + الإصدار المطلوب ↔ الفعلي (فحصين بـ ok)،
    // و(⑮) الرصيد المتبقي وتكلفة آخر نداء كمعلومة ℹ️ (من غير ok). نفس المصفوفة — الواجهة بتقرا label ?? name.
    checks.push(...await diagShopifyApp(env, token, SHOPIFY_API_VERSION));
    checks.push({ label: 'شوبيفاي — throttleStatus (الرصيد المتبقي)', detail: diagThrottleText() });
    checks.push({ label: 'شوبيفاي — actualQueryCost (آخر نداء)',     detail: diagQueryCostText() });
  }

  // ④ بوسطة — نداء بحث فاضي بيتأكد من المفتاح من غير ما يغيّر أي حاجة
  try {
    await bostaSearch(env, ['0']);
    add('بوسطة — المفتاح', true, 'النداء رجع بنجاح');
  } catch (e) {
    add('بوسطة — المفتاح', false, e.message, 'راجع BOSTA_API_KEY (بدون بادئة Bearer)');
  }

  return json({
    ok: checks.every(c => c.ok !== false),   // v3.10.0 — سطور المعلومة (من غير ok) مابتحسبش فشل
    version: WORKER_VERSION,
    origin:  request.headers.get('Origin') || '(بدون Origin)',
    checks,
    env: { vars: envKeys, bindings },   // ← أسماء وأطوال فقط — مفيش أي قيمة سر
  }, 200, request);
}

// ─── §LOOKUP::handleLookup ───
// POST body: { trackingNumbers: ["123456", ...] }
// 1) Bosta /deliveries/search — unchanged batching (50/chunk)
// 2) For every found delivery, batch-fetch the matching Shopify order's S1/S2 +
//    numeric orderId via alias-batched GraphQL (fetchShopifyOrdersByNames)
// 3) Validate the S1/S2 transition per order (validateTransition) — orders that
//    don't qualify come back with valid:false + a human-readable rejectReason;
//    they are NOT written, only surfaced for the employee to see why.
async function handleLookup(request, env) {
  let body;
  try { body = await request.json(); }
  catch { return json({ error: 'Invalid JSON' }, 400, request); }

  const { trackingNumbers } = body;
  if (!Array.isArray(trackingNumbers) || trackingNumbers.length === 0)
    return json({ error: 'trackingNumbers[] مطلوب' }, 400, request);
  if (trackingNumbers.length > MAX_BATCH)
    return json({ error: `الدفعة أكبر من الحد (${trackingNumbers.length} من ${MAX_BATCH}) — قسّمها على دفعات` }, 400, request);

  assertEnv(env, 'shopify', 'bosta');

  // 1) Bosta lookup — الفشل بيتسجّل ومعاه الأرقام المتأثرة، مش بيتبلع
  const CHUNK = 50;
  const allDeliveries = [];
  const bostaErrors   = [];            // [{ message, trackingNumbers[] }]
  const bostaFailed   = new Set();     // أرقام التتبع اللي الاستعلام عنها فشل فعلاً

  for (let i = 0; i < trackingNumbers.length; i += CHUNK) {
    const chunk = trackingNumbers.slice(i, i + CHUNK);
    try {
      allDeliveries.push(...await bostaSearch(env, chunk));
    } catch (err) {
      bostaErrors.push({ message: err.message, trackingNumbers: chunk.map(String) });
      for (const tn of chunk) bostaFailed.add(String(tn));
    }
  }

  const deliveryMap = {};
  for (const d of allDeliveries) {
    const tn = String(d.trackingNumber || '');
    if (tn) deliveryMap[tn] = d;
  }

  const bostaResults = trackingNumbers.map(tn => {
    const d = deliveryMap[String(tn)];
    if (!d) {
      // ⚠️ الفرق بين الحالتين مهم: "تعذّر الاستعلام" ≠ "غير موجودة".
      // bostaFailed معناها إن النداء نفسه فشل — الشحنة ممكن تكون موجودة تمامًا.
      return {
        trackingNumber: String(tn), businessRef: null, orderType: null,
        state: null, stateCode: null, found: false,
        bostaFailed: bostaFailed.has(String(tn)),
      };
    }
    const orderType = String(d.type?.value || d.type || '');
    return {
      trackingNumber: String(tn),
      businessRef:    String(d.businessReference || ''),
      orderType,
      state:          STATE_MAP[d.state?.code] || d.state?.value || '', // ✅ STATE_MAP[code] — never state.value
      stateCode:      d.state?.code ?? null,
      found:          true,
      bostaFailed:    false,
    };
  });

  // 2) Shopify batch check — only for orders Bosta actually found
  const foundRefs = [...new Set(bostaResults.filter(r => r.found && r.businessRef).map(r => r.businessRef))];

  let shopifyMap = {};
  let shopifyError = null;
  if (foundRefs.length) {
    try {
      const token = await getAccessToken(env);
      shopifyMap = await fetchShopifyOrdersByNames(env, token, foundRefs);
    } catch (err) {
      shopifyError = err.message;
    }
  }

  // 3) Merge + validate
  const results = bostaResults.map(r => {
    if (!r.found) {
      return {
        ...r, orderId: null, s1: null, s2: null, valid: false, already: false,
        rejectReason: r.bostaFailed ? 'تعذّر الاستعلام من بوسطة — الشحنة غير مؤكَّدة' : null,
        targetField: null, targetValue: null, machine: null,
      };
    }

    if (shopifyError) {
      return { ...r, orderId: null, s1: null, s2: null, valid: false, already: false, rejectReason: `تعذر الاتصال بشوبيفاي: ${shopifyError}`, targetField: null, targetValue: null, machine: null };
    }

    // ⚠️ مفتاح الماب منظّف (بدون '#') — و r.businessRef جاي من بوسطة بالـ '#'.
    // لازم cleanOrderName() هنا وإلا كل أوردر هيترفض بـ "غير موجود على شوبيفاي".
    const sOrder = shopifyMap[cleanOrderName(r.businessRef)];
    if (!sOrder) {
      return { ...r, orderId: null, s1: null, s2: null, valid: false, already: false, rejectReason: 'الأوردر غير موجود على شوبيفاي (أو الاسم الراجع من البحث مش مطابق)', targetField: null, targetValue: null, machine: null };
    }

    const v = validateTransition(r.orderType, sOrder);
    return {
      ...r,
      orderId:      sOrder.orderId,
      s1:           sOrder.s1,
      s2:           sOrder.s2,
      valid:        v.valid,
      // ⚠️ `already` بترجع للواجهة عشان تعرضه بلون محايد وعدّاد مستقل —
      // مش أحمر وسط المرفوض. الفرق بين "ممنوع" و"مفيش حاجة مطلوبة" هو الفرق
      // بين موظف بيقرا الرفض وموظف بيعدّي عليه.
      already:      !!v.already,
      rejectReason: v.valid ? null : v.reason,
      targetField:  v.valid ? v.targetField : null,
      targetValue:  v.valid ? v.targetValue : null,
      machine:      v.valid ? v.machine : (v.machine || null),
    };
  });

  return json({ ok: true, results, bostaErrors, shopifyError }, 200, request);
}

// ─── §UPDATE::handleUpdate ───
// POST body: { employee, items: [{ orderName, trackingNumber, orderType }] }
// Re-fetches current S1/S2 right before writing (defense against state that
// changed between lookup and this click — e.g. another employee already advanced
// it) and re-runs validateTransition. Only orders still valid get written.
// After a successful metafieldsSet, also runs fulfillmentCreate on every OPEN
// fulfillmentOrder for that order (see §UPDATE::fulfillAfterWrite below) — the
// order is now genuinely leaving the warehouse, so it should leave Unfulfilled
// on Shopify too. A fulfillment failure does not undo the status write; it's
// reported per-row as a separate warning.
async function handleUpdate(request, env) {
  let body;
  try { body = await request.json(); }
  catch { return json({ error: 'Invalid JSON' }, 400, request); }

  const { employee } = body;
  const items    = Array.isArray(body.items)    ? body.items    : [];
  const rejected = Array.isArray(body.rejected) ? body.rejected : [];

  // دفعة كلها مرفوضة مالهاش `items` — ومع ذلك لازم تسيب أثر في السجل، فالشرط
  // بقى "واحدة من الاتنين على الأقل" مش "items إجباري".
  if (!items.length && !rejected.length)
    return json({ error: 'items[] أو rejected[] مطلوب' }, 400, request);
  if (items.length + rejected.length > MAX_BATCH)
    return json({ error: `الدفعة أكبر من الحد (${items.length + rejected.length} من ${MAX_BATCH}) — قسّمها على دفعات` }, 400, request);

  assertEnv(env, 'shopify');

  let token;
  try { token = await getAccessToken(env); }
  catch (err) { return json({ error: `Token error: ${err.message}` }, 500, request); }

  // المرفوض بيتقرا من **نفس** الـ fetch — إعادة التحقق وقت الكتابة مش بتكلّف
  // نداء زيادة، والسبب اللي بيتسجّل بيبقى الحالة دلوقتي مش حالة الاستعلام.
  const orderNames = [...items, ...rejected].map(it => it.orderName);
  let freshMap;
  try {
    freshMap = await fetchShopifyOrdersByNames(env, token, orderNames);
  } catch (err) {
    return json({ error: `Shopify lookup failed: ${err.message}` }, 500, request);
  }

  const results       = [];
  const toWrite        = []; // metafieldsSet inputs
  const perOrderMeta   = {}; // `${ownerId}::${key}` -> context needed for D1 log + result row

  // ⚠️ v3.4.0 — حارس التكرار. `freshMap` بتتقري **مرة واحدة قبل الحلقة**، فلو
  // رقمين تتبع بيرجعوا لنفس الأوردر (شحن + إعادة شحن بعد مرتجع — وارد فعليًا)،
  // الأوردر كان بياخد: مدخلين متطابقين في نفس الـ metafieldsSet chunk ·
  // `perOrderMeta` بيتكتب فوق نفسه فرقم التتبع الأول بيضيع من السجل ·
  // **صفّين في D1 لكتابة واحدة** (بيضخّم خط الأساس اللي CLAUDE.md بتعدّه) ·
  // و**`fulfillmentCreate` مرتين** فالتانية بتفشل وتطلّع تحذير أصفر كاذب.
  // (أداة المرتجعات ضافت نفس الحارس في v3.3.0 بعد ما الحالة حصلت فعلاً هناك.)
  const seenOrders = new Set();

  // ⚠️ v3.4.0 — الصف اللي بيخرج من الحلقة دي **قبل الكتابة** كان بيرجع للواجهة
  // ومايسيبش أي أثر في D1 — وهي بالظبط الحالة اللي محتاجة أثر (سباق بين
  // موظفين: أوردر كان متوافق وقت الاستعلام واتحرّك قبل الضغط). بيتجمّع هنا
  // وبيتسجّل تحت `type='rejected'` بـ `extra.stage='write'`.
  const writeBlocked = [];

  for (const item of items) {
    const cleanName = cleanOrderName(item.orderName);

    if (!cleanName) {
      results.push({ orderName: item.orderName, success: false, status: 'error', actions: [], error: 'اسم الأوردر ناقص' });
      continue;
    }

    if (seenOrders.has(cleanName)) {
      results.push({
        orderName: `#${cleanName}`, success: false, status: 'error', actions: [],
        error: 'الأوردر ده اتنفّذ فعلاً في نفس الدفعة (رقم تتبع تاني لنفس الأوردر) — اتخطّيناه عشان مايتكتبش مرتين',
      });
      continue;
    }
    seenOrders.add(cleanName);

    const sOrder = freshMap[cleanName];
    if (!sOrder) {
      results.push({ orderName: item.orderName, success: false, status: 'error', actions: [], error: 'الأوردر غير موجود على شوبيفاي' });
      writeBlocked.push({ ...item, _stage: 'write' });
      continue;
    }

    const v = validateTransition(item.orderType, sOrder);
    if (!v.valid) {
      results.push({
        orderName: `#${cleanName}`, success: false,
        // ⚠️ "خلاص اتعمل" مش فشل — بياخد حالته المستقلة عشان مايتعدّش في
        //    `failed` ومايتلوّنش أحمر في الجدول ولا في الملخّص.
        status: v.already ? 'already' : 'error',
        already: !!v.already, actions: [], orderId: sOrder.orderId,
        error: v.already ? v.reason : `الحالة تغيرت قبل التحديث — ${v.reason}`,
      });
      writeBlocked.push({ ...item, _stage: 'write' });
      continue;
    }

    const key      = v.targetField.split('.')[1]; // 'manual_status' | 'status_2_r_e'
    const metaKey  = `${sOrder.orderGid}::${key}`;
    const valueBefore = v.machine === 'S1' ? sOrder.s1 : sOrder.s2;

    toWrite.push({
      ownerId:   sOrder.orderGid,
      namespace: 'custom',
      key,
      type:      'single_line_text_field', // both status fields — confirmed in ecommoda-order-lifecycle skill
      value:     v.targetValue,
    });

    perOrderMeta[metaKey] = {
      orderName:      `#${cleanName}`,
      orderId:        sOrder.orderId,
      orderGid:       sOrder.orderGid,
      trackingNumber: String(item.trackingNumber || ''),
      orderType:      item.orderType || '',
      machine:        v.machine,
      field:          v.targetField,
      valueBefore,
      valueAfter:     v.targetValue,
      // Both write-paths in this tool (S1=Shipped for "Send", S2=Shipped for
      // Return/Exchange re-dispatch) target the same label "Shipped" — so
      // fulfillment is attempted after EVERY successful write here, not
      // conditioned on machine.
      openFulfillmentOrders: (sOrder.fulfillmentOrders || []).filter(fo => fo.status === 'OPEN'),
    };
  }

  if (toWrite.length) {
    let batchResult;
    try {
      batchResult = await metafieldsSetBatch(env, token, toWrite);
    } catch (err) {
      // نفس القاعدة: الدفعة اتبعتت لشوبيفاي فعلاً، فالفشل لازم يسيب أثر.
      for (const w of toWrite) {
        const meta = perOrderMeta[`${w.ownerId}::${w.key}`];
        const failMsg = `Shopify error: ${err.message}`;
        let failLogged = true, failLogError = null;
        try {
          await writeLog(env.DB, {
            tool: 'metafields_change', type: 'update', employee: employee || null,
            orderId: meta.orderId, orderName: meta.orderName,
            valueBefore: meta.valueBefore, valueAfter: null,
            notes: `فشل: ${failMsg}`,
            extra: {
              sourceTool: SOURCE_TOOL, workerVersion: WORKER_VERSION,
              trackingNumber: meta.trackingNumber, orderType: meta.orderType,
              machine: meta.machine, field: meta.field, ...mfShape(meta.field, null),
              actions: [], error: failMsg, result: 'error',
            },
          });
        } catch (e) { failLogged = false; failLogError = e.message; }
        results.push({
          orderName: meta.orderName, success: false, status: 'error', actions: [],
          orderId: meta.orderId, error: failMsg,
          logged: failLogged, logError: failLogError,
        });
      }
      batchResult = null;
    }

    if (batchResult) {
      const { successSet, errorByKey } = batchResult;
      for (const w of toWrite) {
        const metaKey = `${w.ownerId}::${w.key}`;
        const meta    = perOrderMeta[metaKey];

        if (!successSet.has(metaKey)) {
          // الخطأ منسوب **للصف ده** (errorByKey) مش أول رسالة في الدفعة كلها
          const failMsg = errorByKey[metaKey] || 'فشل تحديث الميتافيلد';

          // ⚠️ v3.4.0 — المسار ده كان **الوحيد اللي بيسيب صفر أثر في D1** على
          // أوردر وصل لشوبيفاي فعلاً: الميوتيشن اتبعتت، شوبيفاي رفضت، والصف
          // كان بيرجع للواجهة وبس. يعني سؤال "الأداة حاولت تكتب الأوردر ده
          // وفشلت؟" ماكانش ليه إجابة بعد ما الشاشة تتقفل — بينما الحالة الأقل
          // أهمية (اتوقف **قبل** أي محاولة) بقى ليها أثر. بيتسجّل تحت
          // `type='update'` مش `rejected` لأن **المحاولة حصلت فعلاً**.
          let failLogged = true, failLogError = null;
          try {
            await writeLog(env.DB, {
              tool:        'metafields_change',
              type:        'update',
              employee:    employee || null,
              orderId:     meta.orderId,
              orderName:   meta.orderName,
              valueBefore: meta.valueBefore,
              valueAfter:  null,             // ⚠️ مفيش قيمة اتكتبت — المحاولة اترفضت
              notes:       `فشل: ${failMsg}`,
              extra: {
                sourceTool:     SOURCE_TOOL,
                workerVersion:  WORKER_VERSION,
                trackingNumber: meta.trackingNumber,
                orderType:      meta.orderType,
                machine:        meta.machine,
                field:          meta.field,
                ...mfShape(meta.field, null),
                actions:        [],
                error:          failMsg,
                result:         'error',
              },
            });
          } catch (e) { failLogged = false; failLogError = e.message; }

          results.push({
            orderName: meta.orderName, success: false, status: 'error', actions: [],
            orderId: meta.orderId,
            error: failMsg,
            logged: failLogged, logError: failLogError,
          });
          continue;
        }

        // ⚠️ من هنا وطالع: الميتافيلد **اتكتب فعلاً على شوبيفاي**. أي فشل بعد
        // كده مايجوزش يتحوّل لـ "فشل" — لأن الحالة على شوبيفاي اتغيّرت فعلاً
        // ومفيش rollback. الأكشنز بتتسجّل **لحظة ما تحصل** (Step 5A ⑤) عشان
        // لو حصل استثناء بعد كده، السجل يفضل بيقول إن الكتابة تمّت.
        const actions  = [`كتابة ${meta.machine} = ${meta.valueAfter}`];
        const warnings = [];

        // ─── §UPDATE::fulfillAfterWrite ───
        // Fulfillment best-effort فوق كتابة تمّت — فشله warning على الصف،
        // مش rollback ولا فشل كامل.
        const fulfillment = { attempted: false, created: 0, error: null };
        if (meta.openFulfillmentOrders.length) {
          fulfillment.attempted = true;
          try {
            fulfillment.created = await createFulfillment(env, token, meta.openFulfillmentOrders);
            actions.push(`فلفلمنت: ${fulfillment.created}`);
          } catch (err) {
            fulfillment.error = err.message;
            warnings.push(`الفلفلمنت فشل: ${err.message}`);
          }
        }

        // ─── §UPDATE::whereaboutsAfterWrite ───
        // عهدة الطرد (order-lifecycle §17 · Rule 17) — الأوردر بقى في عهدة
        // بوسطة فعليًا بمجرد ما الحالة اتكتبت Shipped، على نفس الماكينة اللي
        // اتكتبت (S1 للشحنة الأصلية · S2 لدورة R/E). best-effort فوق كتابة
        // تمّت — فشله warning على الصف، مش rollback على حالة الشحن.
        // ⚠️ قرار أحمد 15-09-2026 وسّع الحقل ده ليشمل قناة بوسطة، بعد ما كان
        // محصور في مناديب/شو روم بس (order-lifecycle §17 §2).
        const whereaboutsKey = meta.machine === 'S1' ? 'package_whereabouts_s1' : 'package_whereabouts_s2';
        const whereabouts     = { key: whereaboutsKey, value: 'Courier', written: false, error: null };
        try {
          const waResult = await metafieldsSetBatch(env, token, [{
            ownerId: meta.orderGid, namespace: 'custom', key: whereaboutsKey,
            type: 'single_line_text_field', value: whereabouts.value,
          }]);
          const waKey = `${meta.orderGid}::${whereaboutsKey}`;
          if (waResult.successSet.has(waKey)) {
            whereabouts.written = true;
            actions.push(`عهدة الطرد: ${whereaboutsKey} = ${whereabouts.value}`);
          } else {
            whereabouts.error = waResult.errorByKey[waKey] || 'فشل غير معروف';
            warnings.push(`عهدة الطرد (${whereaboutsKey}) ما اتكتبتش: ${whereabouts.error}`);
          }
        } catch (err) {
          whereabouts.error = err.message;
          warnings.push(`عهدة الطرد (${whereaboutsKey}) فشلت: ${err.message}`);
        }

        // ⚠️ تلات حالات مش اتنين (Step 5A ④) — warning ممنوع يتحسب نجاح
        const status = warnings.length ? 'warning' : 'success';

        // ⚠️ فشل D1 بيرجع logged:false — **مش** بيرمي (Step 5A ⑦). الاستثناء
        // هنا كان بيطلع لبرّه handleUpdate ويرجّع 500 على عملية اتنفّذت فعلاً
        // على شوبيفاي: الموظف يشوف فشل كامل والحالة متغيّرة.
        let logged = true, logError = null;
        try {
          await writeLog(env.DB, {
            tool:        'metafields_change',
            type:        'update',
            employee:    employee || null,
            orderId:     meta.orderId,
            orderName:   meta.orderName,
            valueBefore: meta.valueBefore,
            valueAfter:  meta.valueAfter,
            notes:       `${meta.machine}: ${meta.valueBefore || '—'} → ${meta.valueAfter}`
                         + (fulfillment.error ? ` · فلفلمنت فشل: ${fulfillment.error}` : ''),
            extra: {
              sourceTool:     SOURCE_TOOL,
              trackingNumber: meta.trackingNumber,
              orderType:      meta.orderType,
              machine:        meta.machine,
              field:          meta.field,
              ...mfShape(meta.field, meta.valueAfter),
              fulfillment,
              packageWhereabouts: whereabouts,
              actions,
              result: status,          // ← عمود "النتيجة" في تاب السجل بيقرا ده
            },
          });
        } catch (e) {
          logged = false; logError = e.message;
        }

        results.push({
          orderName:   meta.orderName,
          success:     true,            // الكتابة الأساسية تمّت — الحكم النهائي في status
          status,
          actions,
          warning:     warnings.length ? warnings.join(' · ') : null,
          logged,
          logError,
          orderId:     meta.orderId,
          field:       meta.field,
          valueBefore: meta.valueBefore,
          valueAfter:  meta.valueAfter,
          fulfillment,
          packageWhereabouts: whereabouts,
        });
      }
    }
  }

  // ⚠️ المرفوض اللي الواجهة بعتته + الصفوف اللي اتوقفت وقت الكتابة، مع بعض.
  // والأوردر اللي اتسجّل فعلاً في `items` (نجح أو فشل) مابيتسجّلش تاني هنا —
  // من غير الشرط ده الأوردر اللي اتوقف وقت الكتابة كان هياخد صفّين في D1.
  const rejectedInput = [
    ...writeBlocked,
    ...rejected.filter(it => !seenOrders.has(cleanOrderName(it.orderName))),
  ];
  const rejectedResults = await logRejectedItems(env, employee, rejectedInput, freshMap);

  const succeeded = results.filter(r => r.status === 'success').length;
  const warned    = results.filter(r => r.status === 'warning').length;
  const failed    = results.filter(r => r.status === 'error').length;
  const already   = results.filter(r => r.status === 'already').length;
  return json({
    ok: true,
    results,
    rejected: rejectedResults,
    summary: {
      total:     items.length,
      succeeded, warned, failed,
      // "خلاص اتعمل" عدّاد مستقل — لا نجاح ولا فشل. مفيش حاجة اتحاولت ومفيش
      // حاجة كان المفروض تحصل.
      already,
      // مرفوض **مش** فشل: مفيش كتابة اتحاولت أصلاً. عدّاد لوحده عشان ما يتلمّش
      // على `failed` في الملخّص اللي الموظف بيقراه.
      // ⚠️ "مرفوض" **بيستثني** `already` — والعدّ ده لازم يفضل مطابق لأداة
      //    المرتجعات، وإلا أي تقرير بيقرا الحقل من الأداتين بيجمع تفاحتين.
      rejected:       rejectedResults.filter(r => !r.becameValid && !r.already).length,
      rejectedLogged: rejectedResults.filter(r => r.logged === true).length,
      becameValid:    rejectedResults.filter(r =>  r.becameValid).length,
      alreadyRejected: rejectedResults.filter(r => r.already).length,
    },
  }, 200, request);
}

// ─── §UPDATE::logRejectedItems ───
// الأوردر المرفوض ما بيتكتبش عليه أي حاجة — بس بيتسجّل، عشان سؤال "ليه الأوردر
// ده ما اتشحنش؟" يبقى ليه إجابة بعد ما الموظف يقفل الشاشة.
//
// ⚠️ السبب اللي بيتكتب في السجل بيتحسب من `freshMap` (حالة شوبيفاي **دلوقتي**)
// مش من السبب اللي الواجهة بعتته — ده اتقرا وقت الاستعلام وممكن يكون بقى قديم.
// ⚠️ والصف اللي بقى **متوافق** بين الاستعلام والكتابة مابيتسجّلش مرفوض خالص:
// بيرجع بـ `becameValid: true` والواجهة بتقول للموظف يستعلم تاني. صف رفض كذّاب
// في سجل دائم أسوأ من صف ناقص.
//
// ⚠️ فشل D1 هنا بيرجع `logged: false` — مابيرميش. الرفض نفسه معلومة، والدفعة
// اللي جنبه (كتابة تمّت فعلاً على شوبيفاي) ماينفعش تتحوّل لـ 500 عشان سطر سجل.
async function logRejectedItems(env, employee, rejectedItems, freshMap) {
  const out = [];
  // ⚠️ نفس الأوردر ما يتسجّلش مرتين حتى لو اتبعت مرتين (رقمين تتبع لنفس
  // الأوردر) — صف رفض مكرر في سجل دايم بيتحوّل بعدين لرقم غلط في أي تقرير.
  const seen = new Set();

  for (const item of rejectedItems) {
    const cleanName = cleanOrderName(item.orderName);
    if (cleanName) {
      if (seen.has(cleanName)) continue;
      seen.add(cleanName);
    }
    const sOrder    = cleanName ? freshMap[cleanName] : null;
    const isSend    = String(item.orderType || '').trim().toLowerCase() === 'send';
    const machine   = isSend ? 'S1' : 'S2';
    // 'lookup' = الواجهة بعتته كمرفوض من الاستعلام · 'write' = كان متوافق
    // وقت الاستعلام واتوقف وقت الكتابة (سباق). الفرق ده هو كل قيمة الصف
    // وقت التشخيص بعدين.
    const stage     = item._stage === 'write' ? 'write' : 'lookup';

    let reason, valueBefore = null, orderId = null, s1 = null, s2 = null, already = false;

    if (!sOrder) {
      // مش على شوبيفاي دلوقتي — السبب ده حقيقة حالية، مش سبب منقول من الواجهة
      reason = cleanName ? 'الأوردر غير موجود على شوبيفاي' : 'اسم الأوردر ناقص';
    } else {
      orderId = sOrder.orderId; s1 = sOrder.s1; s2 = sOrder.s2;
      const v = validateTransition(item.orderType, sOrder);
      if (v.valid) {
        out.push({
          orderName: `#${cleanName}`, orderId, becameValid: true, logged: false,
          machine: v.machine, s1, s2,
          reason: 'بقى متوافق بعد الاستعلام — ما اتسجلش كمرفوض',
        });
        continue;
      }
      reason      = v.reason;
      already     = !!v.already;
      valueBefore = machine === 'S1' ? s1 : s2;
    }

    let logged = true, logError = null;
    try {
      await writeLog(env.DB, {
        tool:        'metafields_change',
        type:        'rejected',
        employee:    employee || null,
        orderId,
        orderName:   cleanName ? `#${cleanName}` : (item.orderName || null),
        valueBefore,
        valueAfter:  null,               // ⚠️ مفيش قيمة اتكتبت — ولا حتى محاولة
        notes:       already ? `خلاص اتعمل — ${reason}` : `مرفوض — ${reason}`,
        extra: {
          sourceTool:     SOURCE_TOOL,
          workerVersion:  WORKER_VERSION,
          trackingNumber: String(item.trackingNumber || ''),
          orderType:      item.orderType || '',
          bostaState:     item.bostaState || null,
          machine,
          s1, s2,
          reason,
          stage,                          // lookup | write
          already,                        // "خلاص اتعمل" — مش رفض حقيقي
          result:         already ? 'already' : 'rejected',   // ← عمود "النتيجة" في تاب السجل بيقرا ده
        },
      });
    } catch (e) {
      logged = false; logError = e.message;
    }

    out.push({
      orderName: cleanName ? `#${cleanName}` : (item.orderName || ''),
      orderId, becameValid: false, logged, logError,
      machine, s1, s2, reason, stage, already,
      trackingNumber: String(item.trackingNumber || ''),
      orderType:      item.orderType || '',
    });
  }

  return out;
}
