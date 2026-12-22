# Відео в Base Player: план і спека (2026-12-23)

Нічна робота за рішеннями Олександра від 23.12. Звідки взялись пункти: розбір RideTube
(JustAnotherPU/ridetube) і myAirPlay (aurelmarius/bmw-apps) проти Base Player; коротко — у розділі «Факти».

## Рішення (затверджено 23.12)

| # | Рішення |
|---|---|
| D1 | Швидкі зміни (W1–W2) виходять у Store звичайним релізом. GPU-декодування (W4) і YouTube (W5) лежать у гілках до ранкової перевірки, у Store не йдуть. |
| D2 | Ідентичність AppleTV5,4 / 366.0 за замовчуванням; у налаштуваннях можна повернути стару AppleTV3,2 / 220.68 (окремий device id). |
| D3 | Відео **не** блокується під час руху: дивиться пасажир, водій бачить карту на щитку. Блокування з розбору (пункт 3) не робимо. |
| D4 | YouTube — окремий застосунок за зразком RideTube, з посиланням на авторів. Base Player і Web TV не змінюються. |
| D5 | Base Player безкоштовний, для себе. Код RideTube (GPL-3), myAirPlay (GPL-3 у native) і дані SponsorBlock (CC BY-NC-SA) беремо з атрибуцією. |
| D6 | GPU-декодер беремо з їхнього коду з посиланням (походження: waze-on-cluster Р. Нісіпяну → Moonride → RideTube/myAirPlay). |

## Обмеження (незмінні правила)

- НІКОЛИ `systemctl stop/restart carplay`; не вбивати процеси застосунків; без постійних змін системи поза нашим сервісом.
- Не чіпати кодування, DME, підписи ECU.
- Push у `main` = публікація в Store. Тому в `main` іде лише W1–W3; W4/W5 — тільки гілки, збірка гілки через `workflow_dispatch` (той самий CI, без публікації).
- Машини вночі немає: усе перевіряється тестами й збіркою в CI; поведінку на машині перевіряє Олександр зранку.
- Питання, що виникнуть уночі, — у `docs/OPEN-FOR-ALEX.md` з рішенням за замовчуванням, не блокуватися.

## Факти (прочитано в коді; звірено критиком 23.12)

- F1. Наш UxPlay — 1.73.7 (`df67c21`), `lib/global.h:21-22`: `GLOBAL_MODEL "AppleTV3,2"`, `GLOBAL_VERSION "220.68"`; заголовок `Server` — конкатенація літералів `"AirTunes/"GLOBAL_VERSION` (`lib/raop.c:487`), тож значення з env потребує функції, а не макросу-літерала.
- F2. myAirPlay ставить AppleTV5,4 / 366.0 і пише, що з AppleTV3,2 під час CarPlay iOS 27 налаштовує лише звук. Це висновок з порівняння з іншим приймачем (iCarCast), **а не перевірка їхньої збірки в машині**; у машині вони перевірили лише `playlistInsert` для YouTube. Для «classic» вони дають **інший device id** (останній біт) і ім'я, бо iOS пам'ятає поведінку за id. `-hls` додає біти video/HLS, і вони застерігають, що й це може впливати на дзеркалення під час CarPlay.
- F3. Фільтр `-custom` з'явився в UxPlay 1.74 (`35bc295`, `d4b7373`). На чистий `df67c21` коміт не накладається (`git apply --check` падає на 7 з 9 файлів). Місце для фільтра в нашій ревізії — `store_master_playlist` / `select_master_playlist_language` у `lib/airplay_video.c:296,415`.
- F4. Приймач: `-s 1280x720@30 -fps 30 -avdec`, `-hls 2` лише з інтернетом (`apps/base_player/receiver.js:162-167`). Ліміт ядра **вже стоїть** у коді: `RLIMIT_CORE {1,1}` у `airplay/native/backend_launch.c:44` і `airplay_launch.c:13-14`, а mgu-deploy додає `LimitCORE=1` drop-in до юнітів інструментів (коментар у `jap-ridetube-d.service:29-31`).
- F5. GPU: ytdec лінкується зі стабами `libmfxhw64`, `libva`, `libva-drm`, зібраними в Ubuntu 18.04 через Docker; потребує `/dev/dri/renderD128`; видає NV12. Походження коду: waze-on-cluster Роберта Нісіпяну (robertnisipeanu/idrive-apps) → Moonride → RideTube / myAirPlay. У myAirPlay GPU-шлях у машині не перевірений.
- F6. CI на гілках через `workflow_dispatch` лише збирає (publish тільки на `refs/heads/main`, `store-release.yml:225`). Build-job працює в `container: debian:12` без Docker.
- F7. RideTube: `jap_ridetube` + root-сервіс `jap-ridetube-d` (вимагає `jap-node22`, `mgu-python`, `mgu-deploy`, `mgu-render`) + `ytdec` + необов'язковий `mgu-render-id7-touch`, який робить `systemctl try-restart` системних рендерерів — **його не беремо**. Ідентифікатори `jap-ridetube`/`jap_ridetube`/`mgu-video-ridetube` трапляються ~326 разів у 38 файлах. Збірка ytdec вимагає Docker, `build.sh` — `MGU_STORE`.

## Роботи

Кожна закінчується зеленими тестами й збіркою CI, інакше відкат і запис в OPEN-FOR-ALEX. **На машині не перевірено нічого** — це позначається в звіті й у описі релізу.

### W1. Ідентичність AppleTV5,4 (у Store)

- REQ-1.1. Патч `airplay/tools/patch_identity.py`: `GLOBAL_MODEL`/`GLOBAL_VERSION` — функції, що читають `MGU_MODEL`/`MGU_SRCVERS`, інакше AppleTV5,4 / 366.0; заголовок `Server` будується функцією. Кожна заміна знаходить свій текст рівно один раз, інакше збірка падає.
- REQ-1.2. Налаштування Base Player `airplayIdentity`: `new` (AppleTV5,4, за замовчуванням — рішення D2) | `classic` (AppleTV3,2 / 220.68). Для `classic` приймач отримує `MGU_MODEL`/`MGU_SRCVERS` і **інший device id** (останній біт змінено), щоб iOS бачила окремий приймач і відкат справді повертав стару поведінку.
- REQ-1.3. Зміна діє з наступного Connect.
- REQ-1.4. NOTICE.md: myAirPlay (aurelmarius/bmw-apps) — знахідка й підхід.
- Тести: аргументи/середовище й device id для обох значень; патч на тексті UxPlay@df67c21 (збирається в CI); контракт Store.
- Ризик (позначено): головна користь (картинка під час CarPlay) і відсутність регресій HLS перевіряються лише в машині.

### W2. Фільтр HLS: лише H.264, ≤720p, ≤30 к/с (у Store)

- REQ-2.1. Власний C-патч `airplay/tools/patch_hls_filter.py` у `lib/airplay_video.c` (місце, де зберігається master-плейлист): лишити варіанти з `CODECS` `avc1.*`, `RESOLUTION` висотою ≤720 і `FRAME-RATE` ≤30 (або без FRAME-RATE). Якщо нічого не лишилось — найнижчий `avc1`; якщо `avc1` немає — плейлист без змін і рядок у лог. Ідея й поведінка — за UxPlay 1.74 `-custom` (з посиланням), код свій.
- REQ-2.2. Фільтр завжди увімкнений для HLS.
- Тести: C-тест на фікстурах (avc1 1080/720/720p60/480 + hvc1 + dvh1 → лишаються avc1 ≤720 ≤30; лише hvc1 → без змін + лог; рядки `#EXT-X-MEDIA` і аудіо-групи не губляться) у нашому наборі `airplay/native/test_*.c`; наявні HLS-тести проходять.

### ~~W3. LimitCORE~~ — знято

Ліміт уже стоїть у коді й у drop-in mgu-deploy (F4). Лише кореневі `launch.js`/`network.js` без нього; це Node, не нативний код, — не чіпаємо.

### W4. GPU-декодування (гілка `gpu-decode`, не в Store) — розвідка

За ніч реалістично лише розвідка, бо без машини не перевірити ні `/dev/dri`, ні сумісність `libmfxhw64` з нашим бандлом (glibc 2.36 проти 2.27 на головному пристрої).
- REQ-4.1. У гілці: окремий процес-декодер за зразком ytdec (зібраний в Ubuntu 18.04 через Docker на runner, не в нашому debian-контейнері), що бере H.264 і пише MGVF; приймач передає йому потік замість `avdec`. Альтернатива з GStreamer-елементом відкинута: для явного `-vd` повернення на avdec немає (F3/критик п.13).
- REQ-4.2. Налаштування `videoDecoder`: `software` (за замовчуванням) | `gpu`; для `gpu` при помилці старту декодера — лог і програмний шлях з наступного Connect.
- REQ-4.3. Атрибуція: Robert Nisipeanu (waze-on-cluster), Moonride, RideTube, myAirPlay.
- Мінімум на ранок: скелет у гілці, що збирається в CI; список того, що треба перевірити на машині (доступ до `/dev/dri` для нашого uid, `MFXInitEx`, кадри в MGVF).

### W5. YouTube-застосунок (гілка `youtube-app`, не в Store)

- REQ-5.1. Окремий репозиторій-форк RideTube (а не підкаталог base-player: їхня збірка, каталог і 326 ідентифікаторів живуть своїм деревом) у `alex-base-pr`, з ліцензією, NOTICE і посиланнями на JustAnotherPU/ridetube, waze-on-cluster, Moonride, SponsorBlock (CC BY-NC-SA), yt-dlp.
- REQ-5.2. Перейменування ідентифікаторів скриптом (`jap_ridetube`→`base_tube`, `jap-ridetube-d`→`base-tube-d`, `mgu-video-ridetube`→`mgu-video-basetube`, recmgr/crashNames) з тестом, що старих імен не лишилось; поведінка без змін.
- REQ-5.3. Без `mgu-render-id7-touch` (рестартує системні рендерери — правило).
- REQ-5.4. CI-збірка на звичайному runner з Docker (ytdec), лише `workflow_dispatch`, без публікації каталогу.
- REQ-5.5. «Відео під час руху» як у RideTube (окреме ввімкнення); нічого не вмикаємо за користувача.
- Чесно: RideTube уже є в Store; власний форк має сенс лише для наших змін далі. Це питання в OPEN-FOR-ALEX.

## Порядок і релізи

1. W1 + W2 — Base Player 0.4.18. Спершу збірка гілки через `workflow_dispatch`; лише якщо зелена — merge у `main` (реліз), перевірка каталогу.
2. W4 розвідка в гілці.
3. W5 у форку, якщо лишиться час.
4. Ранковий звіт + `docs/OPEN-FOR-ALEX.md` (GPL: репо приватне, а бінарники в Store — потрібен доступ до вихідного коду для тих, хто їх отримує).

## Як перевірити на машині (зранку)

1. Base Player 0.4.18, бездротовий CarPlay увімкнений: дзеркалення iPhone на «Base Player» — має бути картинка.
2. YouTube через AirPlay (CarPlay вимкнений): відео до 720p, а не звук без картинки.
3. Якщо гірше, ніж було: Settings → ідентичність → `classic` (з'явиться як окремий приймач «Base Player» з новим id; можливо, треба вибрати його в iPhone заново).
