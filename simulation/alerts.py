def reconcile(db, farm_id, zone_id, code, active, at, severity="WARNING"):
    if active:
        db.execute("""
            INSERT INTO alerts (farm_id, zone_id, code, severity, opened_at)
            SELECT %s::bigint, %s::bigint, %s::text, %s::text, %s::timestamptz
            WHERE NOT EXISTS (SELECT FROM alerts WHERE farm_id = %s AND zone_id IS NOT DISTINCT FROM %s::bigint
                              AND code = %s AND status <> 'RESOLVED')
            """, (farm_id, zone_id, code, severity, at, farm_id, zone_id, code))
    else:
        db.execute("""
            UPDATE alerts SET status = 'RESOLVED', resolved_at = %s
            WHERE farm_id = %s AND zone_id IS NOT DISTINCT FROM %s::bigint AND code = %s AND status <> 'RESOLVED'
            """, (at, farm_id, zone_id, code))
