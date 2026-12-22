# Импорт климатического архива Картахены

Миграция `013_climate_archive.sql` создаёт `archive.climate_sources` и `archive.climate_measurements`, а также регистрирует источник `cartagena_comp0`. Метки времени хранятся как `timestamp without time zone`, метаданные `timezone` содержат SQL `NULL`. Метаданные источника — Картахена, Испания, секция `0`, лицензия CC BY 4.0. [Carlavilla-Lázaro et al., Multi-Site Greenhouse Climate Dataset (Spain)](https://doi.org/10.5281/zenodo.21037154)

## Встроенный архив

При запуске через Docker Compose скрипт `scripts/start_backend.sh` после миграций и seed загружает [сжатый исходный файл](../sql/data/README.md) в пустой архив. Сеть и доступ к лабораторной БД для этого не нужны. При повторном старте существующие записи сохраняются. Если импорт не удался, обычные отчёты остаются доступны. Причину можно увидеть через `docker compose logs backend`.

Для сверки всех строк и дозагрузки отсутствующих записей выполните команду в работающем проекте.

```sh
docker compose exec backend python -m scripts.import_cartagena_archive --bundled
```

При локальном запуске без Compose используйте `python -m scripts.import_cartagena_archive --bundled` после миграций с настроенным `DATABASE_URL`. Для отдельной целевой БД можно задать `CARTAGENA_DEST_DSN`. Уберите `CARTAGENA_SOURCE_DSN`, если он задан. Импорт проверяет SHA-256 исходного CSV перед фиксацией транзакции. При расхождении существующих значений операция откатывается.

## Альтернативный импорт из лабораторной БД

Выполните из корня репозитория в окружении с зависимостями SmartFarm и PostgreSQL 16. Для подключения используйте сервисы libpq в `~/.pg_service.conf` и храните пароль в `~/.pgpass` с правами `0600`. Ниже использованы условные имена сервисов. Лабораторному подключению достаточно `USAGE` на `lab` и `SELECT` на `lab.cartagena_measurements`. Импорт в целевую БД выполняет владелец архива, например роль, применившая миграцию.

```sh
DATABASE_URL='service=smartfarm_archive_target' python -m scripts.migrate

CARTAGENA_SOURCE_DSN='service=smartfarm_lab_ro' \
CARTAGENA_DEST_DSN='service=smartfarm_archive_target' \
  python scripts/import_cartagena_archive.py
```

Импорт сам включает режим read-only на соединении с источником. PostgreSQL передаёт типизированные строки через клиентский `COPY` во временную таблицу назначения. Импорт проверяет уникальность времени и полный минутный диапазон с `2024-03-06 17:51:00` по `2026-03-03 17:48:00` включительно. Сверка и вставка идут в одной транзакции под блокировкой записи архивной таблицы. Параллельное чтение архива доступно.

Первый запуск должен показать `scanned=1046878 inserted=1046878 unchanged=0`, повторный — `scanned=1046878 inserted=0 unchanged=1046878`. Расхождение в любом из 13 сигналов, в том числе `NULL` вместо значения, или лишняя метка в архиве приводит к откату. При конфликте сравните указанную метку в исходной и целевой БД и выясните происхождение расхождения перед повтором.

## Импорт из локальной выгрузки

При отсутствии доступа к лабораторной БД у среды импорта сначала подготовьте нормализованную выгрузку на машине с доступом на чтение. `psql` записывает CSV на клиенте, а `\N` обозначает SQL `NULL`. Порядок и имена колонок проверяются при загрузке. Команда `mktemp` создаёт приватный файл.

```sh
archive_csv=$(mktemp "${TMPDIR:-/tmp}/cartagena-normalized.XXXXXXXX")

psql -Xw 'service=smartfarm_lab_ro' -q -v ON_ERROR_STOP=1 >"$archive_csv" <<'SQL'
BEGIN READ ONLY;
SET LOCAL DateStyle TO 'ISO, YMD';
COPY (
    SELECT recorded_at, vapor_pressure_deficit_kpa, air_water_deficit_g_m3,
           absolute_air_humidity_g_m3, relative_air_humidity_pct,
           wet_bulb_temperature_0_c, air_temperature_0_c, wet_bulb_temperature_1_c,
           circulation_fan_signal, ventilation_setpoint_c,
           window_0_position_pct, window_1_position_pct, window_2_position_pct,
           air_temperature_1_c
    FROM lab.cartagena_measurements
    ORDER BY recorded_at
) TO STDOUT (FORMAT csv, HEADER, NULL E'\\N');
COMMIT;
SQL

env -u CARTAGENA_SOURCE_DSN CARTAGENA_DEST_DSN='service=smartfarm_archive_target' \
  python scripts/import_cartagena_archive.py --csv "$archive_csv"
```

Запускайте импорт файла после успешного завершения `psql`. Выгрузку храните локально. Для `--csv` используется нормализованный формат из примера. Исходный файл `Cartagena_comp0_raw.csv` имеет заголовки набора данных, единицы и преобразования которого зафиксированы в лабораторной подготовке `prepare_cartagena.sql`.

## Контракт для отчётов

`archive.climate_sources` содержит `source_key`, `site_name`, `compartment`, `source_doi`, `license` и `timezone`. Первичный ключ измерений `(source_key, recorded_at)` одновременно служит B-tree индексом для запросов по источнику и периоду `[from, to)`. `source_key` ссылается на справочник источников.

| Поле измерения | Единица |
| --- | --- |
| `vapor_pressure_deficit_kpa` | кПа |
| `air_water_deficit_g_m3`, `absolute_air_humidity_g_m3` | г/м³ |
| `relative_air_humidity_pct` | % |
| `wet_bulb_temperature_0_c`, `wet_bulb_temperature_1_c` | °C |
| `air_temperature_0_c`, `air_temperature_1_c` | °C |
| `ventilation_setpoint_c` | °C |
| `window_0_position_pct`, `window_1_position_pct`, `window_2_position_pct` | % |
| `circulation_fan_signal` | Исходный сигнал. `0` и `1` — состояния, `0.5` сохраняется без интерпретации. |

Все сигналы имеют тип `numeric` и допускают `NULL`. Для чтения отдельной прикладной ролью выдайте ей `USAGE` на `archive` и `SELECT` на обе архивные таблицы.
