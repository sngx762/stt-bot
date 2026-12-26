import { createHmac } from 'node:crypto';

const { BOT_TOKEN: t } = process.env;
const fileBase = 'https://api.telegram.org/file/bot' + t + '/';
const secret = t && createHmac('sha256', t).update('telegram-webhook').digest('hex');

async function tg(method, data) {
  const r = await fetch('https://api.telegram.org/bot' + t + '/' + method, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(data),
  });
  const j = await r.json();
  if (!j.ok) throw new Error(j.description);
  return j.result;
}

let modelPromise = null;
async function getModel() {
  if (!modelPromise) {
    const { pipeline, env } = await import('@huggingface/transformers');
    env.cacheDir = '/tmp/hf-cache';
    modelPromise = pipeline('automatic-speech-recognition', 'Xenova/whisper-base', { dtype: 'q8' }).catch(error => { modelPromise = null; throw error; });
  }
  return modelPromise;
}

export default async function handler(req, res) {
  if (!t) return res.status(503).json({ ok: false });
  if (req.method === 'GET') return res.json({ ok: true });
  if (req.method !== 'POST' || req.headers['x-telegram-bot-api-secret-token'] !== secret)
    return res.status(403).end();

  const m = req.body?.message;
  if (!m || m.chat?.type !== 'private') return res.json({ ok: true });

  const send = (text) =>
    tg('sendMessage', {
      chat_id: m.chat.id,
      text,
      reply_parameters: { message_id: m.message_id, allow_sending_without_reply: true },
    });

  try {
    const forced = /^\/(uz|ru|en)$/i.exec(m.text?.trim())?.[1]?.toLowerCase();
    const source = forced ? m.reply_to_message : m;
    const a = source?.voice || source?.audio;
    if (!a || (source.audio && a.mime_type !== 'audio/ogg')) {
      await send('Пришли голосовое до 10 минут и 20 МБ. Автоматически выбираю русский или узбекский. Для повторной расшифровки ответь на голосовое командой /ru, /uz или /en.\n\nOvozli xabar yuboring. Til avtomatik aniqlanadi. O‘zbekcha matn olish uchun ovozli xabarga /uz deb javob bering.');
      return res.json({ ok: true });
    }
    if (a.file_size > 20000000 || (a.duration && a.duration > 600)) {
      await send('Голосовое до 10 минут и 20 МБ.');
      return res.json({ ok: true });
    }

    await tg('sendChatAction', { chat_id: m.chat.id, action: 'typing' }).catch(() => {});

    const { file_path } = await tg('getFile', { file_id: a.file_id });
    const r = await fetch(fileBase + file_path, { signal: AbortSignal.timeout(60000) });
    if (!r.ok) throw new Error('download failed: ' + r.status);
    const bytes = new Uint8Array(await r.arrayBuffer());

    const { OggOpusDecoder } = await import('ogg-opus-decoder');
    const decoder = new OggOpusDecoder({ sampleRate: 16000 });
    let audio;
    try {
      await decoder.ready;
      audio = await decoder.decodeFile(bytes);
    } finally {
      decoder.free();
    }

    const model = await getModel();
    let language = forced;
    if (!language) {
      const { Tensor } = await import('@huggingface/transformers');
      const config = model.model.generation_config;
      const features = await model.processor(audio.channelData[0].subarray(0, 30 * 16000));
      const { logits } = await model.model({
        input_features: features.input_features,
        decoder_input_ids: new Tensor('int64', BigInt64Array.of(BigInt(config.decoder_start_token_id)), [1, 1]),
      });
      language = Object.entries(config.lang_to_id)
        .filter(([tag]) => ["<|ru|>", "<|uz|>"].includes(tag))
        .sort((a, b) => logits.data[b[1]] - logits.data[a[1]])[0][0].slice(2, -2);
    }
    const out = await model(audio.channelData[0], { language, task: 'transcribe', no_repeat_ngram_size: 4, chunk_length_s: 30, stride_length_s: 5 });
    const text = (out.text || '').trim() || 'Не удалось разобрать речь.';

    const chars = Array.from(text);
    for (let i = 0; i < chars.length; i += 3900) {
      await send(chars.slice(i, i + 3900).join(''));
    }
  } catch (e) {
    console.error('processing error:', e.name);
    try {
      await send('Не смог обработать запись. Попробуй позже.');
    } catch (e2) {}
  }
  return res.json({ ok: true });
}
