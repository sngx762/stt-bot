import argparse
import io
import logging
import os
import time

import requests
from faster_whisper import WhisperModel


logging.basicConfig(level=logging.INFO, format="%(asctime)s %(message)s")
log = logging.getLogger("stt")
key = os.environ.get("BOT_TOKEN", "").strip()
if not key:
    raise SystemExit("Задай BOT_TOKEN")

BASE = "https://api.telegram.org/bot" + key + "/"
FILE_BASE = "https://api.telegram.org/file/bot" + key + "/"
S = requests.Session()
S.headers.update({"User-Agent": "stt-bot/1.0"})

model = None

def tg(method, **kw):
    r = S.post(BASE + method, json=kw, timeout=(10, 45))
    if r.status_code in (401, 404):
        raise SystemExit("Telegram отклонил BOT_TOKEN. Проверь токен.")
    if method == "getUpdates" and r.status_code == 409:
        raise SystemExit("Конфликт Telegram. Проверь webhook и другие запущенные копии бота.")
    r.raise_for_status()
    j = r.json()
    if not j.get("ok"):
        raise RuntimeError(j)
    return j["result"]


def load_model():
    global model
    log.info("loading whisper...")
    model = WhisperModel(os.getenv("WHISPER_MODEL", "base"), device="cpu", compute_type="int8", cpu_threads=3)
    log.info("model ready")


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--delete-webhook", action="store_true", help="Переключить бота на локальный запуск")
    args = parser.parse_args()
    try:
        if args.delete_webhook:
            tg("deleteWebhook", drop_pending_updates=False)
        elif tg("getWebhookInfo").get("url"):
            raise SystemExit("Активен webhook. Для перехода на polling запусти bot.py --delete-webhook")
    except (requests.RequestException, RuntimeError, ValueError):
        raise SystemExit("Не удалось проверить webhook. Проверь подключение к Telegram.") from None
    o = 0
    while True:
        try:
            batch = tg("getUpdates", offset=o, timeout=10, allowed_updates=["message"])
            log.info("poll ok, %d updates", len(batch))
            for u in batch:
                o = u["update_id"] + 1
                m = u.get("message", {})
                c = m.get("chat", {})
                if c.get("type") != "private":
                    continue

                def send(text):
                    tg("sendMessage", chat_id=c["id"], text=text, reply_parameters={"message_id": m["message_id"], "allow_sending_without_reply": True})

                if m.get("text") and m["text"].startswith(("/start", "/help")):
                    send("Пришли голосовое или аудио до 10 минут и 20 МБ. Для выбора языка ответь на запись командой /ru, /uz или /en.")
                    continue
                command = m.get("text", "").strip().lower()
                language = command[1:] if command in ("/ru", "/uz", "/en") else None
                source = m.get("reply_to_message", {}) if language else m
                a = source.get("voice") or source.get("audio")
                if not a or a.get("duration", 0) > 600 or a.get("file_size", 0) > 20000000:
                    send("Пришли голосовое до 10 минут и 20 МБ — верну текст.")
                    continue
                try:
                    try:
                        tg("sendChatAction", chat_id=c["id"], action="typing")
                    except Exception:
                        pass
                    p = tg("getFile", file_id=a["file_id"])["file_path"]
                    r = S.get(FILE_BASE + p, timeout=(10, 60))
                    r.raise_for_status()
                    if model is None:
                        load_model()
                    log.info("transcribing %s bytes...", len(r.content))
                    segs, _ = model.transcribe(io.BytesIO(r.content), language=language, beam_size=2, vad_filter=True)
                    text = "".join(s.text for s in segs).strip() or "Не разобрал речь."
                    for i in range(0, len(text), 3900):
                        send(text[i:i + 3900])
                except Exception as e:
                    log.warning("processing error: %s", type(e).__name__)
                    try:
                        send("Не смог обработать запись. Попробуй ещё раз.")
                    except Exception:
                        pass
        except Exception as e:
            log.warning("poll error: %s", type(e).__name__)
            time.sleep(2)


if __name__ == "__main__":
    main()
