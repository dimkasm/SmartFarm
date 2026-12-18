-- Активные события одной выбранной фермы, включая WATER_EMPTY без зоны.
-- Перед SELECT в том же сеансе задайте ID, например: SET smartfarm.farm_id = 2;
-- psql -X -v ON_ERROR_STOP=1 -c 'SET smartfarm.farm_id = 2' -f docs/ui_query.sql
-- Неуказанный ID не заменяется первой фермой. Это фильтр, не авторизация.
SELECT
    a.id,
    a.code,
    a.severity,
    a.status,
    a.opened_at,
    a.acknowledged_at,
    z.id AS zone_id,
    z.name AS zone_name,
    g.name AS greenhouse_name
FROM alerts AS a
LEFT JOIN zones AS z ON z.id = a.zone_id
LEFT JOIN greenhouses AS g ON g.id = z.greenhouse_id
WHERE a.farm_id = current_setting('smartfarm.farm_id')::bigint
  AND a.status IN ('OPEN', 'ACKNOWLEDGED')
ORDER BY a.opened_at DESC, a.id DESC;
