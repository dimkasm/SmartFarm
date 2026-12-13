CREATE PROCEDURE finish_planting(p_planting_id bigint, p_at timestamptz)
LANGUAGE plpgsql AS $$
DECLARE target_zone bigint;
BEGIN
    SELECT zone_id INTO target_zone FROM plantings WHERE id = p_planting_id AND status = 'ACTIVE';
    IF NOT FOUND THEN
        RAISE check_violation USING MESSAGE = 'Planting is not active';
    END IF;
    UPDATE equipment_runs SET ended_at = p_at, end_reason = 'PLANTING_FINISHED'
        WHERE planting_id = p_planting_id AND ended_at IS NULL;
    UPDATE equipment SET manual_requested = false WHERE zone_id = target_zone AND manual_requested;
    UPDATE plantings SET status = 'FINISHED', finished_at = p_at WHERE id = p_planting_id;
    UPDATE alerts SET status = 'RESOLVED', resolved_at = p_at
        WHERE zone_id = target_zone AND status <> 'RESOLVED' AND code IN ('LOW_MOISTURE', 'HIGH_TEMP');
END $$;
