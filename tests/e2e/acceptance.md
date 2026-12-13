# Браузерная приёмка SmartFarm

13.12.2026. Chrome, React из FastAPI, PostgreSQL 16 и отдельный воркер Compose.

- **Live.** Health без токена. Запросы чтения и команды без действующего Bearer возвращают 401. Прямой вход на защищённый URL восстанавливает маршрут, выход и перезагрузка очищают сессию. Одиночный шаг обновил время с 11:00 до 11:05. Проверены отчёт, фильтры ресурсов и событий, подтверждение события и возврат на вход после перемотки браузерных часов.
- **Тесты с подстановкой REST-ответов.** 13 проверок покрывают клавиатурную навигацию при 768 px, 503 и восстановление, отсутствие перекрывающихся опросов, повтор UUID, оборудование, посадки и сборы, таблицы и контрольные числа E12.
- **Сервер.** Отдельные тесты проверяют истёкший токен, алгоритм, тип, issuer, audience, subject, подпись, обязательные claims, 429 и отсутствие предметной операции при отказе. SQL и worker проверены на изолированной PostgreSQL.

[Вход](../../docs/screenshots/login.png) · [Обзор](../../docs/screenshots/dashboard.png) · [Зона](../../docs/screenshots/zone.png) · [Ресурсы](../../docs/screenshots/resources.png) · [События](../../docs/screenshots/alerts.png) · [Отчёты](../../docs/screenshots/reports.png) · [Мобильные отчёты](../../docs/screenshots/reports-mobile.png)

## Повторить

```sh
npm --prefix frontend exec -- playwright install chromium
npm --prefix frontend run test:e2e
npm --prefix frontend run test:e2e:live
```

Задайте локальные `SMARTFARM_E2E_USERNAME` и `SMARTFARM_E2E_PASSWORD` для живого прогона. По умолчанию тесты обращаются к `http://127.0.0.1:8000`. Для установленного Chrome можно добавить `PLAYWRIGHT_CHROME_CHANNEL=chrome`.

Проверка шага меняет данные. Запускайте её с `SMARTFARM_E2E_ALLOW_MUTATIONS=1` и `SMARTFARM_E2E_URL` на отдельном проекте Compose с чистым seed. Пароль, видео и трассировку живой сессии результаты не сохраняют.

[Автоматика](../../docs/evidence/us1.md) · [Посадки и сборы](../../docs/evidence/us2.md) · [Ресурсы, события и отчёты](../../docs/evidence/us3.md)
