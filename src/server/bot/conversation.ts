import type {
  AudioEditSettings,
  BotConfig,
  BotEmojiLevel,
  BotPersonality,
  MediaSessionRecord,
  SoundFavoriteRecord,
} from '../../shared/types';

function applyEmojiPolicy(text: string, level: BotEmojiLevel, serious = false): string {
  if (level === 'none' || serious) {
    return text.replace(/^[\p{Extended_Pictographic}\uFE0F\u200D]+\s*/gu, '').trim();
  }
  if (level === 'low') {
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
      `2. *Sound Sticker* — original video audio${params.hasOriginalAudio ? '' : ' _(unavailable — silent video)_'}\n` +
      `3. *Sound Sticker + Ganti Audio* — replace sound with your own audio\n` +
      `4. *Sound Sticker + Loop Audio Asli* — loop original audio to fit duration${params.hasOriginalAudio ? '' : ' _(unavailable)_'}\n` +
      `5. *Sound Sticker + Mix Audio* — mix original audio with an extra audio${params.hasOriginalAudio ? '' : ' _(unavailable)_'}\n` +
      audioHint +
      `\nReply *1*, *2*, *3*, *4*, or *5*.\n` +
      `_Optional before choosing: potong 00:02-00:05 · crop auto/fit/fill/center/circular · kualitas small/balanced/high_\n` +
      `_Active: Crop ${params.cropMode} · Quality ${params.qualityPreset} · Max ${params.maxDuration}s · Valid ${params.ttlMinutes} min._\n` +
      `Type *batal* to cancel.`
    : isFormal
      ? `🎬 *VIDEO BERHASIL DITERIMA!*\n\n` +
        `Pilih mode stiker yang diinginkan:\n\n` +
        `1. *Animated Sticker* — stiker animasi tanpa suara\n` +
        `2. *Sound Sticker* — menggunakan suara asli video${params.hasOriginalAudio ? '' : ' _(tidak tersedia — tanpa suara)_'}\n` +
        `3. *Sound Sticker + Ganti Audio* — ganti suara dengan audio yang Anda kirim\n` +
        `4. *Sound Sticker + Loop Audio Asli* — ulangi audio asli hingga durasi penuh${params.hasOriginalAudio ? '' : ' _(tidak tersedia)_'}\n` +
        `5. *Sound Sticker + Mix Audio* — gabungkan suara asli dengan audio tambahan${params.hasOriginalAudio ? '' : ' _(tidak tersedia)_'}\n` +
        audioHint +
        `\nBalas angka *1* sampai *5*.\n` +
        `_Opsional sebelum memilih: potong 00:02-00:05 · crop auto/fit/fill/center/circular · kualitas small/balanced/high_\n` +
        `_Setelan aktif: Crop ${params.cropMode} · Kualitas ${params.qualityPreset} · Maks ${params.maxDuration}s · Berlaku ${params.ttlMinutes} menit._\n` +
        `Ketik *batal* untuk membatalkan.`
      : `🎬 *VIDEO BERHASIL DITERIMA!*\n\n` +
        `Mau aku bikinin jadi stiker yang mana?\n\n` +
        `1. *Animated Sticker* — stiker gerak tanpa suara\n` +
        `2. *Sound Sticker* — pakai suara asli videonya${params.hasOriginalAudio ? '' : ' _(nggak ada suara asli)_'}\n` +
        `3. *Sound Sticker + Ganti Audio* — ganti suaranya pakai audio dari kamu\n` +
        `4. *Sound Sticker + Loop Audio Asli* — ulangi suara asli biar penuh durasinya${params.hasOriginalAudio ? '' : ' _(nggak ada suara asli)_'}\n` +
        `5. *Sound Sticker + Mix Audio* — gabungin suara asli + audio tambahan dari kamu${params.hasOriginalAudio ? '' : ' _(nggak ada suara asli)_'}\n` +
        audioHint +
        `\nBalas angka *1*, *2*, *3*, *4*, atau *5* aja.\n` +
        `_Opsional sebelum milih: potong 00:02-00:05 · crop auto/fit/fill/center/circular · kualitas small/balanced/high_\n` +
        `_Setelan aktif: Crop ${params.cropMode} · Kualitas ${params.qualityPreset} · Maks ${params.maxDuration}s · Berlaku ${params.ttlMinutes} menit._\n` +
        `Kalau mau batal, ketik *batal*.`;

  return applyEmojiPolicy(body, emojiLevel);
}

export function formatImageChoicePrompt(params: {
  cfg: BotConfig;
  ttlMinutes: number;
  cropMode: string;
  qualityPreset: string;
  inStudioMode?: boolean;
}): string {
  const { isEn, isFormal, emojiLevel } = resolveTone(params.cfg);
  if (params.inStudioMode) {
    const studioBody = isEn
      ? `🖼️ *GAMBAR BERHASIL DITERIMA!*\n\n` +
        `Photo received! Make a regular sticker or add sound too?\n\n` +
        `1. *Stiker biasa*\n` +
        `2. *Stiker + Sound*\n` +
        `3. *Batal*\n\n` +
        `_Settings: Crop ${params.cropMode} · Quality ${params.qualityPreset} · Valid ${params.ttlMinutes} min._`
      : `🖼️ *GAMBAR BERHASIL DITERIMA!*\n\n` +
        `Fotonya masuk! Mau dijadikan stiker biasa atau ditambahkan sound juga?\n\n` +
        `1. *Stiker biasa*\n` +
        `2. *Stiker + Sound*\n` +
        `3. *Batal*\n\n` +
        `_Setelan aktif: Crop ${params.cropMode} · Kualitas ${params.qualityPreset} · berlaku ${params.ttlMinutes} menit._`;
    return applyEmojiPolicy(studioBody, emojiLevel);
  }

  const body = isEn
    ? `🖼️ *GAMBAR BERHASIL DITERIMA!*\n\n` +
      `Photo received! Make a regular sticker or add sound too?\n\n` +
      `1. *Stiker biasa* — standard WhatsApp sticker\n` +
      `2. *Stiker + Sound* — send an audio or voice note right away\n` +
      `3. *Image + Sound Studio* — choose source (audio/video/link) & edit sound\n` +
      `4. *Batal*\n\n` +
      `Reply *1*, *2*, *3*, or *4*.\n` +
      `_Settings: Crop ${params.cropMode} · Quality ${params.qualityPreset} · Valid ${params.ttlMinutes} min._`
    : isFormal
      ? `🖼️ *GAMBAR BERHASIL DITERIMA!*\n\n` +
        `Fotonya masuk! Mau dijadikan stiker biasa atau ditambahkan sound juga?\n\n` +
        `1. *Stiker biasa* — stiker WhatsApp standar\n` +
        `2. *Stiker + Sound* — kirim langsung file audio atau voice note\n` +
        `3. *Image + Sound Studio* — pilih sumber audio/video/link & editor suara lengkap\n` +
        `4. *Batal*\n\n` +
        `Balas angka *1* sampai *4*.\n` +
        `_Setelan: ${params.cropMode} / ${params.qualityPreset}, berlaku ${params.ttlMinutes} menit._`
      : `🖼️ *GAMBAR BERHASIL DITERIMA!*\n\n` +
        `Fotonya masuk! Mau dijadikan stiker biasa atau ditambahkan sound juga?\n\n` +
        `1. *Stiker biasa* — stiker WhatsApp biasa\n` +
        `2. *Stiker + Sound* — langsung kirim file audio / voice note\n` +
        `3. *Image + Sound Studio* — pilih sumber (audio/video/link) & edit suaranya dulu\n` +
        `4. *Batal*\n\n` +
        `Balas angka *1*, *2*, *3*, atau *4* ya.\n` +
        `_Setelan aktif: ${params.cropMode} / ${params.qualityPreset} · berlaku ${params.ttlMinutes} menit._`;

  return applyEmojiPolicy(body, emojiLevel);
}

export function formatStudioEntryPrompt(cfg: BotConfig): string {
  const { isEn, emojiLevel } = resolveTone(cfg);
  if (isEn) {
    return applyEmojiPolicy(
      `🎨 *IMAGE + SOUND STUDIO*\n\nSend the photo/image you want to turn into a sticker, and I'll guide you step by step!`,
      emojiLevel
    );
  }
  return applyEmojiPolicy(
    `🎨 *IMAGE + SOUND STUDIO*\n\nKirim foto atau gambar yang mau dijadikan stiker sekarang ya, nanti aku pandu langkah demi langkah!`,
    emojiLevel
  );
}

export function formatStudioSourcePrompt(
  cfg: BotConfig,
  favorites: SoundFavoriteRecord[],
  ttlMinutes: number
): string {
  const { isEn, emojiLevel } = resolveTone(cfg);
  const favLines =
    favorites.length > 0
      ? `\n\n*Sound Favorite Tersimpan:*\n` +
        favorites.slice(0, 5).map((f, i) => `• *fav ${i + 1}* — ${f.name} (${f.durationSeconds.toFixed(1)}s)`).join('\n')
      : '';

  if (isEn) {
    return applyEmojiPolicy(
      `🎵 *STUDIO — PILIH SUMBER SOUND*\n\nWhere would you like to get the sound from?\n\n` +
        `1. Audio file\n` +
        `2. Voice note\n` +
        `3. Video (auto-extract audio)\n` +
        `4. TikTok link\n` +
        `5. Instagram link\n` +
        `6. YouTube link\n` +
        `7. Other media link\n` +
        `8. Batal\n\n` +
        `Reply *1-8* or send the audio, video, or link directly!${favLines}\n_Valid ${ttlMinutes} min._`,
      emojiLevel
    );
  }

  return applyEmojiPolicy(
    `🎵 *STUDIO — PILIH SUMBER SOUND*\n\nSound-nya mau ambil dari mana?\n\n` +
      `1. File audio\n` +
      `2. Voice note\n` +
      `3. Video\n` +
      `4. Link TikTok\n` +
      `5. Link Instagram\n` +
      `6. Link YouTube\n` +
      `7. Link media lainnya\n` +
      `8. Batal\n\n` +
      `Balas *1-8* atau langsung kirim file audio, video, atau link-nya ke sini ya!${favLines}\n_Berlaku ${ttlMinutes} menit._`,
    emojiLevel
  );
}

export function formatAudioEditMenu(
  cfg: BotConfig,
  edit: AudioEditSettings,
  cropMode: string,
  qualityPreset: string,
  audioDurationSeconds?: number | null
): string {
  const { emojiLevel } = resolveTone(cfg);
  const trimText =
    edit.trimStart != null && edit.trimEnd != null ? `${edit.trimStart}s - ${edit.trimEnd}s` : 'Penuh (tanpa potong)';
  const durText = audioDurationSeconds ? ` (~${audioDurationSeconds.toFixed(1)}s)` : '';

  const text =
    `🎛️ *SMART AUDIO EDITOR${durText}*\n\n` +
    `• Trim: *${trimText}*\n` +
    `• Volume: *${edit.volumePercent}%*\n` +
    `• Loop audio: *${edit.loopToFit ? 'ON' : 'OFF'}*\n` +
    `• Normalize: *${edit.normalize ? 'ON' : 'OFF'}*\n` +
    `• Fade In / Out: *${edit.fadeInSeconds}s / ${edit.fadeOutSeconds}s*\n` +
    `• Frame & Kualitas: *${cropMode}* · *${qualityPreset}*\n\n` +
    `*Perintah edit cepat:*\n` +
    `• *audioedit trim 00:01-00:05* — potong durasi audio\n` +
    `• *audioedit volume 150* — atur volume (20-300%)\n` +
    `• *audioedit loop on/off* — ulangi suara pendek\n` +
    `• *audioedit normalize on/off* — ratakan suara\n` +
    `• *audioedit fade 0.5 0.5* — fade in & fade out\n` +
    `• *audioedit reset* — reset setelan audio\n` +
    `• *crop <auto|fit|fill|center|circular>* · *kualitas <small|balanced|high>*\n\n` +
    `Ketik *preview* untuk lihat ringkasan & pratinjau, atau ketik *lanjut* untuk langsung membuat stiker!`;
  return applyEmojiPolicy(text, emojiLevel);
}

export function formatStudioPreviewSummary(
  cfg: BotConfig,
  session: MediaSessionRecord,
  favoritesCount: number
): string {
  const { emojiLevel } = resolveTone(cfg);
  const edit = session.audioEditSettings;
  const trimLabel =
    edit.trimStart != null && edit.trimEnd != null ? `${edit.trimStart}s-${edit.trimEnd}s` : 'Penuh';
  const text =
    `🧩 *STUDIO PREVIEW & KONFIRMASI*\n\n` +
    `• Sesi: *${session.sessionId}*\n` +
    `• Mode: *Image + Sound Studio (Native Single Message)*\n` +
    `• Sumber Audio: *${session.audioSource}* · ${session.durationSeconds ? `${session.durationSeconds.toFixed(1)}s` : 'siap'}\n` +
    `• Trim: ${trimLabel} · Volume: ${edit.volumePercent}% · Loop: ${edit.loopToFit ? 'ON' : 'OFF'}\n` +
    `• Normalize: ${edit.normalize ? 'ON' : 'OFF'} · Fade: ${edit.fadeInSeconds}s/${edit.fadeOutSeconds}s\n` +
    `• Frame: *${session.cropMode}* · Kualitas: *${session.qualityPreset}*\n` +
    `• Sound Favorite tersimpan: ${favoritesCount}\n\n` +
    `Pilih langkah selanjutnya:\n` +
    `1. *Lanjutkan* (atau ketik *lanjut*)\n` +
    `2. *Ubah audio*\n` +
    `3. *Ubah gambar*\n` +
    `4. *Batalkan* (atau ketik *batal*)\n\n` +
    `_Tips: ketik *audioedit* untuk edit ulang suara, atau *soundfav <nama>* untuk simpan sound ini._`;
  return applyEmojiPolicy(text, emojiLevel);
}

export function formatAwaitingAudioPrompt(
  cfg: BotConfig,
  mode: 'replace' | 'image' | 'mix',
  ttlMinutes: number
): string {
  const { isEn, isFormal, emojiLevel } = resolveTone(cfg);
  if (isEn) {
    return applyEmojiPolicy(
      mode === 'replace'
        ? `🎵 Got it! Send the audio or voice note to replace the video sound. (Valid ${ttlMinutes} min, type *batal* to cancel.)`
        : mode === 'mix'
          ? `🎵 Got it! Send the extra audio or voice note to mix with the original video sound. (Valid ${ttlMinutes} min, type *batal* to cancel.)`
          : `🎵 Got it! Send the audio or voice note to pair with this image. (Valid ${ttlMinutes} min, type *batal* to cancel.)`,
      emojiLevel
    );
  }
  if (isFormal) {
    return applyEmojiPolicy(
      mode === 'replace'
        ? `🎵 Silakan kirimkan file audio atau voice note untuk mengganti suara video ini. (Sesi berlaku ${ttlMinutes} menit, ketik *batal* untuk membatalkan.)`
        : mode === 'mix'
          ? `🎵 Silakan kirimkan file audio atau voice note untuk digabungkan (mix) dengan suara asli video ini. (Sesi berlaku ${ttlMinutes} menit, ketik *batal* untuk membatalkan.)`
          : `🎵 Silakan kirimkan file audio atau voice note untuk digabungkan dengan gambar ini. (Sesi berlaku ${ttlMinutes} menit, ketik *batal* untuk membatalkan.)`,
      emojiLevel
    );
  }
  return applyEmojiPolicy(
    mode === 'replace'
      ? `🎵 Sip! Sekarang kirim aja audio atau voice note pengganti suara videonya. Bisa langsung kirim, kirim video/link, atau reply pesan ini. (Berlaku ${ttlMinutes} menit, ketik *batal* kalau nggak jadi.)`
      : mode === 'mix'
        ? `🎵 Sip! Kirim audio atau voice note tambahan buat di-mix sama suara asli videonya ya. (Berlaku ${ttlMinutes} menit, ketik *batal* kalau nggak jadi.)`
        : `🎵 Sip! Sekarang kirim aja audio, voice note, video, atau link media yang suaranya mau dipasang ke gambarnya. (Berlaku ${ttlMinutes} menit, ketik *batal* kalau nggak jadi.)`,
    emojiLevel
  );
}

export function formatMainMenuBox(cfg: BotConfig, version: string): string {
  if (cfg.language === 'en') {
    return (
      `╭━━━ ${cfg.botName.toUpperCase()} v${version} ━━━╮\n` +
      `│\n` +
      `│ STICKER MAKER\n` +
      `│ • Send Video / Image / Link\n` +
      `│ • studio — Image + Sound Studio\n` +
      `│ • batch — Batch multiple images\n` +
      `│\n` +
      `│ AUDIO STUDIO\n` +
      `│ • audioedit — Trim, volume, loop, fade\n` +
      `│ • potong 00:02-00:05 — Trim clip\n` +
      `│\n` +
      `│ SOUND FAVORITE\n` +
      `│ • soundfav <name> — Save active audio\n` +
      `│ • soundlist — List saved favorites\n` +
      `│ • sounddelete <name> — Delete favorite\n` +
      `│\n` +
      `│ SETTINGS\n` +
      `│ • crop <auto|fit|fill|center|circular>\n` +
      `│ • kualitas <small|balanced|high>\n` +
      `│ • startinfo / stopinfo — Broadcast pref\n` +
      `│\n` +
      `│ PROCESS & SYSTEM\n` +
      `│ • progress · preview · lanjut · reset\n` +
      `│ • riwayat · ulangi · batal\n` +
      `│ • status · health · bug · !admin\n` +
      `╰━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━╯\n\n` +
      `_${cfg.footer}_`
    );
  }

  return (
    `╭━━━ ${cfg.botName.toUpperCase()} v${version} ━━━╮\n` +
    `│\n` +
    `│ STICKER MAKER\n` +
    `│ • Kirim Video / Gambar / Link\n` +
    `│ • studio — Image + Sound Studio\n` +
    `│ • batch — Mode banyak gambar sekaligus\n` +
    `│\n` +
    `│ AUDIO STUDIO\n` +
    `│ • audioedit — Trim, volume, loop, fade\n` +
    `│ • potong 00:02-00:05 — Potong durasi\n` +
    `│\n` +
    `│ SOUND FAVORITE\n` +
    `│ • soundfav <nama> — Simpan suara favorit\n` +
    `│ • soundlist — Daftar suara tersimpan\n` +
    `│ • sounddelete <nama> — Hapus favorit\n` +
    `│\n` +
    `│ SETTINGS\n` +
    `│ • crop <auto|fit|fill|center|circular>\n` +
    `│ • kualitas <small|balanced|high>\n` +
    `│ • startinfo / stopinfo — Info update bot\n` +
    `│\n` +
    `│ PROCESS & SYSTEM\n` +
    `│ • progress · preview · lanjut · reset\n` +
    `│ • riwayat · ulangi · batal\n` +
    `│ • status · health · bug · !admin\n` +
    `╰━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━╯\n\n` +
    `_${cfg.footer}_`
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

