# VK Video Tools

Скачивание видео и клипов ВКонтакте: userscript с панелью выбора качества прямо
на странице и CLI `vk-dl`, который забирает поток в обход страницы — работает
даже для приватных видео и вложений из переписки.

![version](https://img.shields.io/badge/version-2.0-2a5885)
![userscript](https://img.shields.io/badge/userscript-Tampermonkey%20%7C%20Violentmonkey-green)
![cli](https://img.shields.io/badge/CLI-vk--dl-lightgrey)

| Способ | Что делает | Когда выбирать |
|---|---|---|
| **Userscript** | Панель в углу страницы: выбор потока, скачивание `.mp4` или копирование команды `yt-dlp` | Быстрое скачивание публичных видео |
| **CLI `vk-dl`** | Поток через внутренний API VK под сессией залогиненного браузера, качает `yt-dlp` | Приватные видео, вложения из переписки, когда страница не отдаёт поток |

## Userscript

### Установка

1. Установите Tampermonkey (или Violentmonkey).
2. Откройте `vk-video-tools.user.js` в браузере — расширение предложит
   установку. Либо: дашборд расширения → **Create a new script** → вставьте
   содержимое файла → Ctrl+S.

### Использование

1. Откройте страницу с видео или клипом и нажмите **Play** — скрипт перехватит
   потоки.
2. В панели справа сверху выберите поток и нажмите:
   - **Скачать** — для `.mp4` файл сохранится как `vk_<timestamp>.mp4`;
     для HLS/DASH в буфер скопируется команда `yt-dlp`;
   - **Команда** — скопировать команду `yt-dlp` без скачивания;
   - **↻** — пересканировать потоки заново.

Консольные хелперы: `vkdl()`, `vkdl.list()`, `vkdl.refresh()`.

Для HLS/DASH на машине должен быть установлен
[yt-dlp](https://github.com/yt-dlp/yt-dlp):

```bash
yt-dlp --no-playlist -f "bestvideo+bestaudio/best" \
  --merge-output-format mp4 -o "vk.%(ext)s" "<URL>"
```

### Ограничения

- HLS/DASH внутри браузера не скачиваются — только через `yt-dlp`.
- Подписанные ссылки на потоки живут ограниченное время — запускайте `yt-dlp`
  сразу после копирования.
- Если видео защищено (`content_restricted`), панель покажет причину.

## CLI: `vk-dl`

Юзерскрипт работает внутри страницы и уязвим к изменениям VK: видео играется
через DASH/MSE, ссылки подписаны и живут недолго, приватные видео странице
вообще не отдаются. `vk-dl` берёт поток в обход страницы — через внутренний API
VK `al_video.php?act=show` под сессией залогиненного браузера (через `browse`),
а качает уже `yt-dlp`.

Работает и для публичных видео, и для вложений из переписки: во втором случае
используется ключ доступа из ссылки вида `.../video<oid>_<id>/<access_key>`
(например `z=video164047669_456240026%2F61808f6406f5b725e7`).

### Требования

- `browse` — установлен и подключён к браузеру с залогиненным VK (`browse status`);
- `yt-dlp` и `ffmpeg` — скачивание и склейка;
- `python3`.

### Установка

```bash
ln -sf "$PWD/vk-dl" ~/.local/bin/vk-dl    # ~/.local/bin должен быть в PATH
```

### Использование

```bash
vk-dl 'https://vkvideo.ru/video246026474_456239394'
vk-dl 'https://vk.com/video_ext.php?oid=246026474&id=456239394&hash=...'
vk-dl 'https://vk.ru/im/...z=video164047669_456240026%2F61808f6406f5b725e7'
vk-dl -o ~/Videos 'https://vk.com/video-123_456'
```

Опции: `-o/--output-dir` (по умолчанию `~/Downloads`), `-f/--format` (селектор
формата yt-dlp, по умолчанию `bv*+ba/b`), `-b/--browser`, `-k/--keep-tab`,
`-v/--verbose`, `-h/--help`. Переменные окружения: `VKDL_OUTDIR`, `VKDL_FORMAT`,
`VKDL_BROWSER`. Сохраняет как `vkvideo_<oid>_<id>.mp4`.

### Почему так, а не проще

Обычная ссылка на приватное видео отдаёт «Автор ограничил доступ к видео», а
`yt-dlp --cookies-from-browser chromium` не проходит, если в системе нет
`python-secretstorage` — куки Chromium зашифрованы ключом gnome-keyring.
`vk-dl` обходит и то, и другое: ключ доступа плюс живая сессия браузера.

## Как это работает (userscript)

1. С `document-start` скрипт перехватывает `fetch` и `XMLHttpRequest`, читает
   `performance.getEntriesByType('resource')` и теги `<video>` — так собираются
   прямые ссылки на потоки (`.mp4`, `.m3u8`, `.mpd`).
2. Ловит `access_token` (`vk1.*`) из тела запроса и через `video.getByIds`
   подтягивает метаданные: название, длительность и флаг `content_restricted`.
3. Обогащает список потоков: для `.mpd` парсит DASH-манифест, для `.m3u8` — HLS,
   подписывает разрешение и битрейт (`DASH 1080p · 4.2Mbps`).

## Структура

```
vk-video-tools/
├── vk-video-tools.user.js   # userscript: панель в браузере
├── vk-dl                    # CLI-обёртка: browse + yt-dlp
└── README.md
```