import type { BotConfig, BotEmojiLevel, BotPersonality } from '../../shared/types';

function applyEmojiPolicy(text: string, level: BotEmojiLevel, serious = false): string {
  if (level === 'none' || serious) {
    // Strip leading decorative emojis for clean serious/no-emoji replies
    return text.replace(/^[\p{Extended_Pictographic}\uFE0F\u200D]+\s*/gu, '').trim();
  }
  if (level === 'low') {
    // Allow at most 1-2 emojis total across the whole message
    let seen = 0;
    return text.replace(/[\p{Extended_Pictographic}]/gu, (match) => {
      seen += 1;
      return seen <= 2 ? match : '';
    });
  }
  return text;
}

function resolveTone(cfg: BotConfig): {
  isEn: boolean;
  isCasualId: boolean;
  isFormal: boolean;
  emojiLevel: BotEmojiLevel;
  personality: BotPersonality;
} {
  const isEn = cfg.language === 'en';
  const personality: BotPersonality =
    cfg.communicationStyle === 'formal' ? 'formal' : cfg.personality || 'casual_id';
  const isFormal = personality === 'formal';
  const isCasualId = !isEn && personality === 'casual_id';
  return {
    isEn,
    isCasualId,
    isFormal,
    emojiLevel: cfg.emojiLevel || 'low',
    personality,
  };
}

export const AUTO_STARTINFO_NOTICE_ID =
  'Info update bot aktif otomatis, ya. Kalau suatu saat nggak mau menerima pengumuman, ketik *stopinfo*.';

export const AUTO_STARTINFO_NOTICE_EN =
  'Bot update announcements are enabled automatically. You can type *stopinfo* anytime to opt out.';

export function formatWelcomeNoticeSuffix(cfg: BotConfig): string {
  const { isEn, isFormal } = resolveTone(cfg);
  if (isEn) return AUTO_STARTINFO_NOTICE_EN;
  if (isFormal) {
    return 'Penerimaan info pembaruan bot aktif secara otomatis. Ketik *stopinfo* kapan saja jika ingin menonaktifkannya.';
  }
  return AUTO_STARTINFO_NOTICE_ID;
}

export function isBotIdentityQuestion(rawText: string): boolean {
  const clean = rawText.trim().toLowerCase();
  if (!clean || clean.length > 90) return false;
  return (
    /^(kamu|lu|lo|anda)\s+(bot|robot|ai|manusia|orang|siapa)/.test(clean) ||
    /^(ini|apakah\s+ini)\s+(bot|manusia|admin)/.test(clean) ||
    clean === 'siapa kamu' ||
    clean === 'siapa ini' ||
    clean === 'bot ya' ||
    clean === 'are you a bot'
  );
}

export function formatBotIdentityReply(cfg: BotConfig, version: string): string {
  const { isEn, isFormal, emojiLevel } = resolveTone(cfg);
  if (isEn) {
    return applyEmojiPolicy(
      `I'm *${cfg.botName}* (v${version}), an automated WhatsApp sticker bot — not a human. Send me a video, photo, or supported link to make stickers, or type *menu* to see commands.`,
      emojiLevel
    );
  }
  if (isFormal) {
    return applyEmojiPolicy(
      `Saya *${cfg.botName}* (v${version}), bot otomatis pembuat stiker WhatsApp. Silakan kirim video, foto, atau tautan yang didukung untuk membuat stiker, atau ketik *menu* untuk melihat daftar perintah.`,
      emojiLevel
    );
  }
  return applyEmojiPolicy(
    `Aku *${cfg.botName}* (v${version}), bot otomatis buat bikin stiker WhatsApp, bukan manusia ya. Tinggal kirim aja video, foto, atau link yang didukung — atau ketik *menu* kalau mau lihat daftar fitur.`,
    emojiLevel
  );
}

export function formatVideoChoicePrompt(params: {
  cfg: BotConfig;
  hasOriginalAudio: boolean;
  ttlMinutes: number;
  maxDuration: number;
  cropMode: string;
  qualityPreset: string;
}): string {
  const { isEn, isFormal, emojiLevel } = resolveTone(params.cfg);
  const audioHint = params.hasOriginalAudio
    ? ''
    : isEn
      ? '\n_(Note: this video has no original audio — pick 1 for Animated Sticker or 3 to add new audio.)_\n'
      : '\n_(Video ini nggak punya suara asli, jadi pilih 1 buat Animated Sticker atau 3 buat tambahin audio baru ya.)_\n';

  const body = isEn
    ? `🎬 *VIDEO BERHASIL DITERIMA!*\n\n` +
      `What sticker would you like to make?\n\n` +
      `1. *Animated Sticker* — silent animated sticker\n` +
      `2. *Sound Sticker* — keeps original audio${params.hasOriginalAudio ? '' : ' _(unavailable — silent video)_'}\n` +
      `3. *Sound Sticker + Audio Baru* — replace sound with your own audio\n` +
      audioHint +
      `\nReply *1*, *2*, or *3*.\n` +
      `_Optional before choosing: potong 00:02-00:05 · crop fit/fill/center · kualitas small/balanced/high_\n` +
      `_Active: Crop ${params.cropMode} · Quality ${params.qualityPreset} · Max ${params.maxDuration}s · Valid ${params.ttlMinutes} min._\n` +
      `Type *batal* to cancel.`
    : isFormal
      ? `🎬 *VIDEO BERHASIL DITERIMA!*\n\n` +
        `Pilih jenis stiker yang diinginkan:\n\n` +
        `1. *Animated Sticker* — stiker animasi tanpa suara\n` +
        `2. *Sound Sticker* — menggunakan suara asli video${params.hasOriginalAudio ? '' : ' _(tidak tersedia — tanpa suara)_'}\n` +
        `3. *Sound Sticker + Audio Baru* — ganti suara dengan audio yang Anda kirim\n` +
        audioHint +
        `\nBalas angka *1*, *2*, atau *3*.\n` +
        `_Opsional sebelum memilih: potong 00:02-00:05 · crop fit/fill/center · kualitas small/balanced/high_\n` +
        `_Setelan aktif: Crop ${params.cropMode} · Kualitas ${params.qualityPreset} · Maks ${params.maxDuration}s · Berlaku ${params.ttlMinutes} menit._\n` +
        `Ketik *batal* untuk membatalkan.`
      : `🎬 *VIDEO BERHASIL DITERIMA!*\n\n` +
        `Mau aku bikinin jadi stiker yang mana?\n\n` +
        `1. *Animated Sticker* — stiker gerak tanpa suara\n` +
        `2. *Sound Sticker* — pakai suara asli videonya${params.hasOriginalAudio ? '' : ' _(nggak ada suara asli)_'}\n` +
        `3. *Sound Sticker + Audio Baru* — ganti suaranya pakai audio dari kamu\n` +
        audioHint +
        `\nBalas angka *1*, *2*, atau *3* aja.\n` +
        `_Opsional sebelum milih: potong 00:02-00:05 · crop fit/fill/center · kualitas small/balanced/high_\n` +
        `_Setelan aktif: Crop ${params.cropMode} · Kualitas ${params.qualityPreset} · Maks ${params.maxDuration}s · Berlaku ${params.ttlMinutes} menit._\n` +
        `Kalau mau batal, ketik *batal*.`;

  return applyEmojiPolicy(body, emojiLevel);
}

export function formatImageChoicePrompt(params: {
  cfg: BotConfig;
  ttlMinutes: number;
  cropMode: string;
  qualityPreset: string;
}): string {
  const { isEn, isFormal, emojiLevel } = resolveTone(params.cfg);
  const body = isEn
    ? `🖼️ *GAMBAR BERHASIL DITERIMA!*\n\n` +
      `Pick your output:\n\n` +
      `1. *Static Sticker* — standard WhatsApp sticker\n` +
      `2. *Sound Sticker* — add an audio file or voice note\n\n` +
      `Reply *1* or *2* (or *batal* to cancel).\n` +
      `_Settings: Crop ${params.cropMode} · Quality ${params.qualityPreset} · Valid ${params.ttlMinutes} min._`
    : isFormal
      ? `🖼️ *GAMBAR BERHASIL DITERIMA!*\n\n` +
        `Pilih jenis stiker yang diinginkan:\n\n` +
        `1. *Static Sticker* — stiker WhatsApp standar\n` +
        `2. *Sound Sticker* — tambahkan file audio atau voice note\n\n` +
        `Balas angka *1* atau *2*, atau ketik *batal* untuk membatalkan.\n` +
        `_Setelan: ${params.cropMode} / ${params.qualityPreset}, berlaku ${params.ttlMinutes} menit._`
      : `🖼️ *GAMBAR BERHASIL DITERIMA!*\n\n` +
        `Mau dijadiin apa nih?\n\n` +
        `1. *Static Sticker* — stiker WhatsApp biasa\n` +
        `2. *Sound Sticker* — stiker gambar plus suara / voice note\n\n` +
        `Balas angka *1* atau *2* ya (atau ketik *batal* kalau nggak jadi).\n` +
        `_Setelan aktif: ${params.cropMode} / ${params.qualityPreset} · berlaku ${params.ttlMinutes} menit._`;

  return applyEmojiPolicy(body, emojiLevel);
}

export function formatAwaitingAudioPrompt(cfg: BotConfig, mode: 'replace' | 'image', ttlMinutes: number): string {
  const { isEn, isFormal, emojiLevel } = resolveTone(cfg);
  if (isEn) {
    return applyEmojiPolicy(
      mode === 'replace'
        ? `🎵 Got it! Send the audio or voice note to replace the video sound. (Valid ${ttlMinutes} min, type *batal* to cancel.)`
        : `🎵 Got it! Send the audio or voice note to pair with this image. (Valid ${ttlMinutes} min, type *batal* to cancel.)`,
      emojiLevel
    );
  }
  if (isFormal) {
    return applyEmojiPolicy(
      mode === 'replace'
        ? `🎵 Silakan kirimkan file audio atau voice note untuk mengganti suara video ini. (Sesi berlaku ${ttlMinutes} menit, ketik *batal* untuk membatalkan.)`
        : `🎵 Silakan kirimkan file audio atau voice note untuk digabungkan dengan gambar ini. (Sesi berlaku ${ttlMinutes} menit, ketik *batal* untuk membatalkan.)`,
      emojiLevel
    );
  }
  return applyEmojiPolicy(
    mode === 'replace'
      ? `🎵 Sip! Sekarang kirim aja audio atau voice note pengganti suara videonya. Bisa langsung kirim atau reply pesan ini. (Berlaku ${ttlMinutes} menit, ketik *batal* kalau nggak jadi.)`
      : `🎵 Sip! Sekarang kirim aja audio atau voice note yang mau dipasang ke gambarnya. Bisa langsung kirim atau reply pesan ini. (Berlaku ${ttlMinutes} menit, ketik *batal* kalau nggak jadi.)`,
    emojiLevel
  );
}

const STAGE_VARIATIONS_CASUAL = {
  received: [
    '⏳ Sip, medianya udah masuk. Bentar ya, lagi aku siapin...',
    '⏳ Oke, lagi aku proses dulu ya. Tunggu sebentar...',
  ],
  webp: [
    '🎞️ Lagi ngubah jadi stiker animasi nih, bentar ya...',
    '🎞️ Lagi ngeracik animasi stikernya...',
  ],
  audio: [
    '🎵 Lagi nyiapin audionya ke format OGG/Opus...',
    '🎵 Audionya lagi dikonversi biar pas di stiker...',
  ],
  audioReplace: [
    '🎵 Lagi ganti suaranya pakai audio baru dari kamu...',
    '🎵 Suara barunya lagi dipasang ke stiker...',
  ],
  uploading: [
    '🧩 Lagi nyatuin stiker & audionya, sebentar lagi beres...',
    '🧩 Hampir beres, lagi di-upload ke WhatsApp...',
  ],
  sending: [
    '📤 Lagi aku kirim stikernya, bentar ya...',
    '📤 Otw kirim ke chat kamu...',
  ],
  doneStatic: ['✅ Beres! Stiker gambarnya udah jadi.', '✅ Mantap, stikernya udah terkirim ya.'],
  doneAnimated: ['✅ Beres! Animated stickernya udah jadi.', '✅ Sip, stiker geraknya udah meluncur.'],
  doneSound: ['✅ Beres! Sound Stickernya udah terkirim ya.', '✅ Mantap, Sound Stickernya udah jadi!'],
};

export function formatProcessingText(
  cfg: BotConfig,
  stage: keyof typeof STAGE_VARIATIONS_CASUAL,
  seed = 0
): string {
  const { isEn, isFormal, emojiLevel } = resolveTone(cfg);
  if (isEn) {
    const enMap: Record<keyof typeof STAGE_VARIATIONS_CASUAL, string> = {
      received: '⏳ Media received, starting conversion...',
      webp: '🎞️ Converting media to animated sticker...',
      audio: '🎵 Converting audio to OGG/Opus...',
      audioReplace: '🎵 Replacing video sound with your audio...',
      uploading: '🧩 Packaging Sound Sticker & uploading...',
      sending: '📤 Sending sticker...',
      doneStatic: '✅ Static sticker ready!',
      doneAnimated: '✅ Animated sticker ready!',
      doneSound: '✅ Sound Sticker delivered!',
    };
    return applyEmojiPolicy(enMap[stage], emojiLevel);
  }
  if (isFormal) {
    const formalMap: Record<keyof typeof STAGE_VARIATIONS_CASUAL, string> = {
      received: '⏳ Media diterima, sedang memulai proses...',
      webp: '🎞️ Sedang mengonversi media menjadi stiker animasi...',
      audio: '🎵 Sedang mengonversi audio ke format OGG/Opus...',
      audioReplace: '🎵 Sedang mengganti suara video dengan audio baru...',
      uploading: '🧩 Sedang menyatukan stiker dan mengunggah...',
      sending: '📤 Sedang mengirim stiker...',
      doneStatic: '✅ Stiker berhasil dibuat!',
      doneAnimated: '✅ Animated sticker berhasil dibuat!',
      doneSound: '✅ Sound Sticker berhasil dibuat!',
    };
    return applyEmojiPolicy(formalMap[stage], emojiLevel);
  }
  const choices = STAGE_VARIATIONS_CASUAL[stage];
  const picked = choices[Math.abs(seed) % choices.length];
  return applyEmojiPolicy(picked, emojiLevel);
}

export function formatStartInfoReply(cfg: BotConfig, enabled: boolean): string {
  const { isEn, isFormal, emojiLevel } = resolveTone(cfg);
  if (isEn) {
    return applyEmojiPolicy(
      enabled
        ? '✅ Bot update announcements are now enabled.'
        : '🔕 Announcements disabled. Type *startinfo* anytime to enable them again.',
      emojiLevel
    );
  }
  if (isFormal) {
    return applyEmojiPolicy(
      enabled
        ? '✅ Penerimaan pengumuman bot telah diaktifkan kembali.'
        : '🔕 Pengumuman bot dinonaktifkan. Ketik *startinfo* kapan saja untuk mengaktifkan kembali.',
      emojiLevel
    );
  }
  return applyEmojiPolicy(
    enabled
      ? '✅ Sip, info update dan pengumuman bot udah aktif lagi ya.'
      : '🔕 Oke, pengumuman bot dimatikan dulu. Kalau nanti mau nerima lagi, tinggal ketik *startinfo* aja.',
    emojiLevel
  );
}

export function formatSeriousErrorReply(cfg: BotConfig, detail: string, allowRetryHint = false): string {
  const suffix = allowRetryHint ? '\nKetik *ulangi* untuk mencoba lagi atau kirim ulang medianya.' : '';
  if (cfg.language === 'en') {
    return `Process failed: ${detail}${allowRetryHint ? '\nType *ulangi* to retry or resend your media.' : ''}`;
  }
  return `Maaf, proses belum berhasil: ${detail}${suffix}`;
}
