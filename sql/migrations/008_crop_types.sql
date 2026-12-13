ALTER TABLE crops ADD COLUMN crop_type text NOT NULL DEFAULT 'Прочие'
    CHECK (crop_type = btrim(crop_type) AND length(crop_type) BETWEEN 1 AND 100);

CREATE FUNCTION seed_crop_varieties() RETURNS void LANGUAGE sql AS $$
    UPDATE crops SET crop_type = name WHERE name IN ('Томаты', 'Огурцы', 'Салат');
    INSERT INTO crops (crop_type, name, growth_days, yield_kg_m2,
                       moisture_min, moisture_target, moisture_max, temp_min, temp_target, temp_max)
    VALUES ('Томаты', 'Де Барао Царский', 115, 3.8, 55, 66, 77, 19, 24, 29),
           ('Томаты', 'Белая вишня', 85, 3.2, 55, 64, 75, 20, 25, 29),
           ('Огурцы', 'Зозуля F1', 48, 4.8, 61, 73, 84, 20, 25, 30),
           ('Огурцы', 'Герман F1', 43, 4.2, 60, 72, 83, 21, 26, 30),
           ('Салат', 'Айсберг', 60, 2.6, 52, 65, 77, 14, 18, 22),
           ('Салат', 'Лолло Росса', 36, 1.8, 50, 63, 76, 15, 19, 23),
           ('Редис', 'Сора', 27, 2.3, 53, 65, 76, 13, 17, 22),
           ('Перец', 'Агаповский', 105, 3.6, 55, 67, 78, 20, 25, 30)
    ON CONFLICT (name) DO NOTHING;
$$;

SELECT seed_crop_varieties() WHERE EXISTS (SELECT FROM simulation_state);
