-- تصحيح مرة واحدة (بلاغ ORDER-PRINTER-ZONE-REASSIGN-SOURCETOOL-ISSUE §7، قرار أحمد 14-12-2026) —
-- صفوف metafields_change/update القديمة بتاعة bosta_orders_shipped_scanner من غير metafieldKey/newValue/workerTimestamp.
-- الترتيب: ١) انشر v3.8.0  ٢) npx wrangler d1 time-travel info ecommoda-dev-logs  ٣) (أ)  ٤) (ب)  ٥) (ج) لازم 0.
-- idempotent (شرط metafieldKey IS NULL). صفوف الفشل (value_after NULL) بتاخد metafieldKey بس، من غير newValue.

-- (أ) عدّ المرشّحين
SELECT COUNT(*) AS candidates, SUM(value_after IS NULL) AS no_value_after, SUM(json_extract(extra,'$.field') IS NULL) AS no_field
FROM logs WHERE tool='metafields_change' AND type='update'
  AND json_extract(extra,'$.sourceTool')='bosta_orders_shipped_scanner' AND json_extract(extra,'$.metafieldKey') IS NULL;

-- (ب) التصحيح
UPDATE logs
SET extra = CASE WHEN value_after IS NULL
      THEN json_set(extra,'$.metafieldKey',replace(json_extract(extra,'$.field'),'custom.',''),'$.workerTimestamp',timestamp)
      ELSE json_set(extra,'$.metafieldKey',replace(json_extract(extra,'$.field'),'custom.',''),'$.newValue',value_after,'$.workerTimestamp',timestamp) END
WHERE tool='metafields_change' AND type='update'
  AND json_extract(extra,'$.sourceTool')='bosta_orders_shipped_scanner'
  AND json_extract(extra,'$.metafieldKey') IS NULL AND json_extract(extra,'$.field') IS NOT NULL;

-- (ج) تحقق — لازم 0
SELECT COUNT(*) AS still_unfixed FROM logs WHERE tool='metafields_change' AND type='update'
  AND json_extract(extra,'$.sourceTool')='bosta_orders_shipped_scanner' AND json_extract(extra,'$.metafieldKey') IS NULL;
