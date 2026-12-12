-- Сверка экрана «События» с активными событиями одной учебной фермы.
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
WHERE a.status IN ('OPEN', 'ACKNOWLEDGED')
ORDER BY a.opened_at DESC, a.id DESC;
