# Архив Картахены

В `Cartagena_comp0_raw.csv.gz` лежит [исходный минутный CSV секции 0](https://github.com/SmartGreenHouses/NUTRICONTROL_datasets/blob/V1.0.0/Cartagena_data/raw_data/Cartagena_comp0_raw.csv) из *Multi-Site Greenhouse Climate Dataset (Spain)*, версия 1.0.0. Авторы публикации на Zenodo — jaimecl208 и José M. Cecilia. [DOI 10.5281/zenodo.21037154](https://doi.org/10.5281/zenodo.21037154) · [Creative Commons Attribution 4.0 International](https://creativecommons.org/licenses/by/4.0/).

Единственное изменение файла — сжатие gzip без потерь. SHA-256 исходного CSV равен `4f8b8d5ab6849fe5fb062928cd2cf44addddcd0d5b8d084d2e9be465d19cc5cc`. При импорте используются имена столбцов SmartFarm, пустые поля становятся SQL NULL. Время берётся из каждой строки. Первая по времени запись в опубликованном файле находится среди последних строк.

[Загрузка и повторная проверка](../../docs/cartagena-archive-import.md) · [Как работает отчёт](../../docs/climate-archive-report.md)
