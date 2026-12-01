#!/usr/bin/env node
/**
 * Reproducible, idempotent patch for @whiskeysockets/baileys@7.0.0
 * Adds native WhatsApp Sound Sticker protobuf & transport support:
 *   1. Message field 134: optional FutureProofMessage soundStickerMessage = 134
 *   2. StickerMessage fields 24, 25, 26:
 *      - field 24: optional uint32 soundStickerFlags = 24
 *      - field 25: optional string emoji = 25
 *      - field 26: optional Message.AudioMessage audioMessage = 26
 *   3. normalizeMessageContent() unwraps soundStickerMessage
 *   4. relayMessage() resolves mediatype="sticker" through normalized content
 *   5. reporting-utils includes field 134 FutureProofMessage token extraction
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const projectRoot = path.resolve(__dirname, '..');
const baileysRoot = path.join(projectRoot, 'node_modules', '@whiskeysockets', 'baileys');

function applyReplacements(filePath, marker, replacements, label) {
  if (!fs.existsSync(filePath)) {
    throw new Error(`Baileys file not found: ${filePath}`);
  }
  let content = fs.readFileSync(filePath, 'utf8');
  if (content.includes(marker)) {
    return { status: 'already_patched', label };
  }

  for (const { find, replace, description } of replacements) {
    if (!content.includes(find)) {
      throw new Error(`Patch anchor not found in ${label} (${description})`);
    }
    const occurrences = content.split(find).length - 1;
    if (occurrences !== 1) {
      throw new Error(`Patch anchor in ${label} (${description}) matched ${occurrences} times (expected 1)`);
    }
    content = content.replace(find, replace);
  }

  fs.writeFileSync(filePath, content, 'utf8');
  return { status: 'patched', label };
}

export function applyBaileysSoundStickerPatch() {
  if (!fs.existsSync(baileysRoot)) {
    console.warn('[patch-baileys] @whiskeysockets/baileys not installed yet; skipping');
    return [];
  }

  const pkg = JSON.parse(fs.readFileSync(path.join(baileysRoot, 'package.json'), 'utf8'));
  if (pkg.version !== '7.0.0') {
    throw new Error(`Expected @whiskeysockets/baileys@7.0.0, found ${pkg.version}`);
  }

  const results = [];

  // 1. WAProto/WAProto.proto
  results.push(
    applyReplacements(
      path.join(baileysRoot, 'WAProto', 'WAProto.proto'),
      'optional FutureProofMessage soundStickerMessage = 134;',
      [
        {
          description: 'Add Message field 134 soundStickerMessage',
          find: '    optional PollResultSnapshotMessage pollResultSnapshotMessageV3 = 114;\n    message AlbumMessage {',
          replace:
            '    optional PollResultSnapshotMessage pollResultSnapshotMessageV3 = 114;\n' +
            '    optional FutureProofMessage soundStickerMessage = 134;\n' +
            '    message AlbumMessage {',
        },
        {
          description: 'Add StickerMessage fields 24, 25, 26',
          find: '        optional string accessibilityLabel = 22;\n        optional Message.MediaKeyDomain mediaKeyDomain = 23;\n    }\n\n    message StickerPackMessage {',
          replace:
            '        optional string accessibilityLabel = 22;\n' +
            '        optional Message.MediaKeyDomain mediaKeyDomain = 23;\n' +
            '        optional uint32 soundStickerFlags = 24;\n' +
            '        optional string emoji = 25;\n' +
            '        optional Message.AudioMessage audioMessage = 26;\n' +
            '    }\n\n    message StickerPackMessage {',
        },
      ],
      'WAProto/WAProto.proto'
    )
  );

  // 2. WAProto/index.d.ts
  results.push(
    applyReplacements(
      path.join(baileysRoot, 'WAProto', 'index.d.ts'),
      'soundStickerMessage?: (proto.Message.IFutureProofMessage|null);',
      [
        {
          description: 'IMessage.soundStickerMessage',
          find:
            '        newsletterFollowerInviteMessageV2?: (proto.Message.INewsletterFollowerInviteMessage|null);\n' +
            '        pollResultSnapshotMessageV3?: (proto.Message.IPollResultSnapshotMessage|null);\n    }',
          replace:
            '        newsletterFollowerInviteMessageV2?: (proto.Message.INewsletterFollowerInviteMessage|null);\n' +
            '        pollResultSnapshotMessageV3?: (proto.Message.IPollResultSnapshotMessage|null);\n' +
            '        soundStickerMessage?: (proto.Message.IFutureProofMessage|null);\n    }',
        },
        {
          description: 'Message.soundStickerMessage',
          find:
            '        public newsletterFollowerInviteMessageV2?: (proto.Message.INewsletterFollowerInviteMessage|null);\n' +
            '        public pollResultSnapshotMessageV3?: (proto.Message.IPollResultSnapshotMessage|null);',
          replace:
            '        public newsletterFollowerInviteMessageV2?: (proto.Message.INewsletterFollowerInviteMessage|null);\n' +
            '        public pollResultSnapshotMessageV3?: (proto.Message.IPollResultSnapshotMessage|null);\n' +
            '        public soundStickerMessage?: (proto.Message.IFutureProofMessage|null);',
        },
        {
          description: 'IStickerMessage fields 24, 25, 26',
          find:
            '            accessibilityLabel?: (string|null);\n' +
            '            mediaKeyDomain?: (proto.Message.MediaKeyDomain|null);\n' +
            '        }\n\n        class StickerMessage implements IStickerMessage {',
          replace:
            '            accessibilityLabel?: (string|null);\n' +
            '            mediaKeyDomain?: (proto.Message.MediaKeyDomain|null);\n' +
            '            soundStickerFlags?: (number|null);\n' +
            '            emoji?: (string|null);\n' +
            '            audioMessage?: (proto.Message.IAudioMessage|null);\n' +
            '        }\n\n        class StickerMessage implements IStickerMessage {',
        },
        {
          description: 'StickerMessage class fields 24, 25, 26',
          find:
            '            public accessibilityLabel?: (string|null);\n' +
            '            public mediaKeyDomain?: (proto.Message.MediaKeyDomain|null);\n' +
            '            public static create(properties?: proto.Message.IStickerMessage): proto.Message.StickerMessage;',
          replace:
            '            public accessibilityLabel?: (string|null);\n' +
            '            public mediaKeyDomain?: (proto.Message.MediaKeyDomain|null);\n' +
            '            public soundStickerFlags?: (number|null);\n' +
            '            public emoji?: (string|null);\n' +
            '            public audioMessage?: (proto.Message.IAudioMessage|null);\n' +
            '            public static create(properties?: proto.Message.IStickerMessage): proto.Message.StickerMessage;',
        },
      ],
      'WAProto/index.d.ts'
    )
  );

  // 3. WAProto/index.js
  results.push(
    applyReplacements(
      path.join(baileysRoot, 'WAProto', 'index.js'),
      'Message.prototype.soundStickerMessage = null;',
      [
        {
          description: 'Message.prototype.soundStickerMessage',
          find: '        Message.prototype.pollResultSnapshotMessageV3 = null;\n\n        let $oneOfFields;',
          replace:
            '        Message.prototype.pollResultSnapshotMessageV3 = null;\n' +
            '        Message.prototype.soundStickerMessage = null;\n\n' +
            '        let $oneOfFields;',
        },
        {
          description: 'Message virtual oneof _soundStickerMessage',
          find:
            '        Object.defineProperty(Message.prototype, "_pollResultSnapshotMessageV3", {\n' +
            '            get: $util.oneOfGetter($oneOfFields = ["pollResultSnapshotMessageV3"]),\n' +
            '            set: $util.oneOfSetter($oneOfFields)\n' +
            '        });\n\n' +
            '        Message.create = function create(properties) {',
          replace:
            '        Object.defineProperty(Message.prototype, "_pollResultSnapshotMessageV3", {\n' +
            '            get: $util.oneOfGetter($oneOfFields = ["pollResultSnapshotMessageV3"]),\n' +
            '            set: $util.oneOfSetter($oneOfFields)\n' +
            '        });\n' +
            '        Object.defineProperty(Message.prototype, "_soundStickerMessage", {\n' +
            '            get: $util.oneOfGetter($oneOfFields = ["soundStickerMessage"]),\n' +
            '            set: $util.oneOfSetter($oneOfFields)\n' +
            '        });\n\n' +
            '        Message.create = function create(properties) {',
        },
        {
          description: 'Message.encode field 134',
          find:
            '            if (m.pollResultSnapshotMessageV3 != null && Object.hasOwnProperty.call(m, "pollResultSnapshotMessageV3"))\n' +
            '                $root.proto.Message.PollResultSnapshotMessage.encode(m.pollResultSnapshotMessageV3, w.uint32(914).fork()).ldelim();\n' +
            '            return w;',
          replace:
            '            if (m.pollResultSnapshotMessageV3 != null && Object.hasOwnProperty.call(m, "pollResultSnapshotMessageV3"))\n' +
            '                $root.proto.Message.PollResultSnapshotMessage.encode(m.pollResultSnapshotMessageV3, w.uint32(914).fork()).ldelim();\n' +
            '            if (m.soundStickerMessage != null && Object.hasOwnProperty.call(m, "soundStickerMessage"))\n' +
            '                $root.proto.Message.FutureProofMessage.encode(m.soundStickerMessage, w.uint32(1074).fork()).ldelim();\n' +
            '            return w;',
        },
        {
          description: 'Message.decode case 134',
          find:
            '                case 114: {\n' +
            '                        m.pollResultSnapshotMessageV3 = $root.proto.Message.PollResultSnapshotMessage.decode(r, r.uint32());\n' +
            '                        break;\n' +
            '                    }\n' +
            '                default:\n' +
            '                    r.skipType(t & 7);\n' +
            '                    break;\n' +
            '                }\n' +
            '            }\n' +
            '            return m;\n' +
            '        };\n\n' +
            '        Message.fromObject = function fromObject(d) {',
          replace:
            '                case 114: {\n' +
            '                        m.pollResultSnapshotMessageV3 = $root.proto.Message.PollResultSnapshotMessage.decode(r, r.uint32());\n' +
            '                        break;\n' +
            '                    }\n' +
            '                case 134: {\n' +
            '                        m.soundStickerMessage = $root.proto.Message.FutureProofMessage.decode(r, r.uint32());\n' +
            '                        break;\n' +
            '                    }\n' +
            '                default:\n' +
            '                    r.skipType(t & 7);\n' +
            '                    break;\n' +
            '                }\n' +
            '            }\n' +
            '            return m;\n' +
            '        };\n\n' +
            '        Message.fromObject = function fromObject(d) {',
        },
        {
          description: 'Message.fromObject soundStickerMessage',
          find:
            '            if (d.pollResultSnapshotMessageV3 != null) {\n' +
            '                if (typeof d.pollResultSnapshotMessageV3 !== "object")\n' +
            '                    throw TypeError(".proto.Message.pollResultSnapshotMessageV3: object expected");\n' +
            '                m.pollResultSnapshotMessageV3 = $root.proto.Message.PollResultSnapshotMessage.fromObject(d.pollResultSnapshotMessageV3);\n' +
            '            }\n' +
            '            return m;\n' +
            '        };\n\n' +
            '        Message.toObject = function toObject(m, o) {',
          replace:
            '            if (d.pollResultSnapshotMessageV3 != null) {\n' +
            '                if (typeof d.pollResultSnapshotMessageV3 !== "object")\n' +
            '                    throw TypeError(".proto.Message.pollResultSnapshotMessageV3: object expected");\n' +
            '                m.pollResultSnapshotMessageV3 = $root.proto.Message.PollResultSnapshotMessage.fromObject(d.pollResultSnapshotMessageV3);\n' +
            '            }\n' +
            '            if (d.soundStickerMessage != null) {\n' +
            '                if (typeof d.soundStickerMessage !== "object")\n' +
            '                    throw TypeError(".proto.Message.soundStickerMessage: object expected");\n' +
            '                m.soundStickerMessage = $root.proto.Message.FutureProofMessage.fromObject(d.soundStickerMessage);\n' +
            '            }\n' +
            '            return m;\n' +
            '        };\n\n' +
            '        Message.toObject = function toObject(m, o) {',
        },
        {
          description: 'Message.toObject soundStickerMessage',
          find:
            '            if (m.pollResultSnapshotMessageV3 != null && m.hasOwnProperty("pollResultSnapshotMessageV3")) {\n' +
            '                d.pollResultSnapshotMessageV3 = $root.proto.Message.PollResultSnapshotMessage.toObject(m.pollResultSnapshotMessageV3, o);\n' +
            '                if (o.oneofs)\n' +
            '                    d._pollResultSnapshotMessageV3 = "pollResultSnapshotMessageV3";\n' +
            '            }\n' +
            '            return d;\n' +
            '        };\n\n' +
            '        Message.prototype.toJSON = function toJSON() {',
          replace:
            '            if (m.pollResultSnapshotMessageV3 != null && m.hasOwnProperty("pollResultSnapshotMessageV3")) {\n' +
            '                d.pollResultSnapshotMessageV3 = $root.proto.Message.PollResultSnapshotMessage.toObject(m.pollResultSnapshotMessageV3, o);\n' +
            '                if (o.oneofs)\n' +
            '                    d._pollResultSnapshotMessageV3 = "pollResultSnapshotMessageV3";\n' +
            '            }\n' +
            '            if (m.soundStickerMessage != null && m.hasOwnProperty("soundStickerMessage")) {\n' +
            '                d.soundStickerMessage = $root.proto.Message.FutureProofMessage.toObject(m.soundStickerMessage, o);\n' +
            '                if (o.oneofs)\n' +
            '                    d._soundStickerMessage = "soundStickerMessage";\n' +
            '            }\n' +
            '            return d;\n' +
            '        };\n\n' +
            '        Message.prototype.toJSON = function toJSON() {',
        },
        {
          description: 'StickerMessage.prototype fields 24, 25, 26',
          find:
            '            StickerMessage.prototype.accessibilityLabel = null;\n' +
            '            StickerMessage.prototype.mediaKeyDomain = null;\n\n' +
            '            let $oneOfFields;\n\n' +
            '            // Virtual OneOf for proto3 optional field\n' +
            '            Object.defineProperty(StickerMessage.prototype, "_url", {',
          replace:
            '            StickerMessage.prototype.accessibilityLabel = null;\n' +
            '            StickerMessage.prototype.mediaKeyDomain = null;\n' +
            '            StickerMessage.prototype.soundStickerFlags = null;\n' +
            '            StickerMessage.prototype.emoji = null;\n' +
            '            StickerMessage.prototype.audioMessage = null;\n\n' +
            '            let $oneOfFields;\n\n' +
            '            // Virtual OneOf for proto3 optional field\n' +
            '            Object.defineProperty(StickerMessage.prototype, "_url", {',
        },
        {
          description: 'StickerMessage virtual oneofs',
          find:
            '            Object.defineProperty(StickerMessage.prototype, "_mediaKeyDomain", {\n' +
            '                get: $util.oneOfGetter($oneOfFields = ["mediaKeyDomain"]),\n' +
            '                set: $util.oneOfSetter($oneOfFields)\n' +
            '            });\n\n' +
            '            StickerMessage.create = function create(properties) {\n' +
            '                return new StickerMessage(properties);\n' +
            '            };',
          replace:
            '            Object.defineProperty(StickerMessage.prototype, "_mediaKeyDomain", {\n' +
            '                get: $util.oneOfGetter($oneOfFields = ["mediaKeyDomain"]),\n' +
            '                set: $util.oneOfSetter($oneOfFields)\n' +
            '            });\n' +
            '            Object.defineProperty(StickerMessage.prototype, "_soundStickerFlags", {\n' +
            '                get: $util.oneOfGetter($oneOfFields = ["soundStickerFlags"]),\n' +
            '                set: $util.oneOfSetter($oneOfFields)\n' +
            '            });\n' +
            '            Object.defineProperty(StickerMessage.prototype, "_emoji", {\n' +
            '                get: $util.oneOfGetter($oneOfFields = ["emoji"]),\n' +
            '                set: $util.oneOfSetter($oneOfFields)\n' +
            '            });\n' +
            '            Object.defineProperty(StickerMessage.prototype, "_audioMessage", {\n' +
            '                get: $util.oneOfGetter($oneOfFields = ["audioMessage"]),\n' +
            '                set: $util.oneOfSetter($oneOfFields)\n' +
            '            });\n\n' +
            '            StickerMessage.create = function create(properties) {\n' +
            '                return new StickerMessage(properties);\n' +
            '            };',
        },
        {
          description: 'StickerMessage.encode fields 24, 25, 26',
          find:
            '                if (m.mediaKeyDomain != null && Object.hasOwnProperty.call(m, "mediaKeyDomain"))\n' +
            '                    w.uint32(184).int32(m.mediaKeyDomain);\n' +
            '                return w;\n' +
            '            };\n\n' +
            '            StickerMessage.decode = function decode(r, l, e) {',
          replace:
            '                if (m.mediaKeyDomain != null && Object.hasOwnProperty.call(m, "mediaKeyDomain"))\n' +
            '                    w.uint32(184).int32(m.mediaKeyDomain);\n' +
            '                if (m.soundStickerFlags != null && Object.hasOwnProperty.call(m, "soundStickerFlags"))\n' +
            '                    w.uint32(192).uint32(m.soundStickerFlags);\n' +
            '                if (m.emoji != null && Object.hasOwnProperty.call(m, "emoji"))\n' +
            '                    w.uint32(202).string(m.emoji);\n' +
            '                if (m.audioMessage != null && Object.hasOwnProperty.call(m, "audioMessage"))\n' +
            '                    $root.proto.Message.AudioMessage.encode(m.audioMessage, w.uint32(210).fork()).ldelim();\n' +
            '                return w;\n' +
            '            };\n\n' +
            '            StickerMessage.decode = function decode(r, l, e) {',
        },
        {
          description: 'StickerMessage.decode cases 24, 25, 26',
          find:
            '                    case 23: {\n' +
            '                            m.mediaKeyDomain = r.int32();\n' +
            '                            break;\n' +
            '                        }\n' +
            '                    default:\n' +
            '                        r.skipType(t & 7);\n' +
            '                        break;\n' +
            '                    }\n' +
            '                }\n' +
            '                return m;\n' +
            '            };\n\n' +
            '            StickerMessage.fromObject = function fromObject(d) {',
          replace:
            '                    case 23: {\n' +
            '                            m.mediaKeyDomain = r.int32();\n' +
            '                            break;\n' +
            '                        }\n' +
            '                    case 24: {\n' +
            '                            m.soundStickerFlags = r.uint32();\n' +
            '                            break;\n' +
            '                        }\n' +
            '                    case 25: {\n' +
            '                            m.emoji = r.string();\n' +
            '                            break;\n' +
            '                        }\n' +
            '                    case 26: {\n' +
            '                            m.audioMessage = $root.proto.Message.AudioMessage.decode(r, r.uint32());\n' +
            '                            break;\n' +
            '                        }\n' +
            '                    default:\n' +
            '                        r.skipType(t & 7);\n' +
            '                        break;\n' +
            '                    }\n' +
            '                }\n' +
            '                return m;\n' +
            '            };\n\n' +
            '            StickerMessage.fromObject = function fromObject(d) {',
        },
        {
          description: 'StickerMessage.fromObject fields 24, 25, 26',
          find:
            '                case "BOT":\n' +
            '                case 4:\n' +
            '                    m.mediaKeyDomain = 4;\n' +
            '                    break;\n' +
            '                }\n' +
            '                return m;\n' +
            '            };\n\n' +
            '            StickerMessage.toObject = function toObject(m, o) {',
          replace:
            '                case "BOT":\n' +
            '                case 4:\n' +
            '                    m.mediaKeyDomain = 4;\n' +
            '                    break;\n' +
            '                }\n' +
            '                if (d.soundStickerFlags != null) {\n' +
            '                    m.soundStickerFlags = d.soundStickerFlags >>> 0;\n' +
            '                }\n' +
            '                if (d.emoji != null) {\n' +
            '                    m.emoji = String(d.emoji);\n' +
            '                }\n' +
            '                if (d.audioMessage != null) {\n' +
            '                    if (typeof d.audioMessage !== "object")\n' +
            '                        throw TypeError(".proto.Message.StickerMessage.audioMessage: object expected");\n' +
            '                    m.audioMessage = $root.proto.Message.AudioMessage.fromObject(d.audioMessage);\n' +
            '                }\n' +
            '                return m;\n' +
            '            };\n\n' +
            '            StickerMessage.toObject = function toObject(m, o) {',
        },
        {
          description: 'StickerMessage.toObject fields 24, 25, 26',
          find:
            '                if (m.mediaKeyDomain != null && m.hasOwnProperty("mediaKeyDomain")) {\n' +
            '                    d.mediaKeyDomain = o.enums === String ? $root.proto.Message.MediaKeyDomain[m.mediaKeyDomain] === undefined ? m.mediaKeyDomain : $root.proto.Message.MediaKeyDomain[m.mediaKeyDomain] : m.mediaKeyDomain;\n' +
            '                    if (o.oneofs)\n' +
            '                        d._mediaKeyDomain = "mediaKeyDomain";\n' +
            '                }\n' +
            '                return d;\n' +
            '            };\n\n' +
            '            StickerMessage.prototype.toJSON = function toJSON() {',
          replace:
            '                if (m.mediaKeyDomain != null && m.hasOwnProperty("mediaKeyDomain")) {\n' +
            '                    d.mediaKeyDomain = o.enums === String ? $root.proto.Message.MediaKeyDomain[m.mediaKeyDomain] === undefined ? m.mediaKeyDomain : $root.proto.Message.MediaKeyDomain[m.mediaKeyDomain] : m.mediaKeyDomain;\n' +
            '                    if (o.oneofs)\n' +
            '                        d._mediaKeyDomain = "mediaKeyDomain";\n' +
            '                }\n' +
            '                if (m.soundStickerFlags != null && m.hasOwnProperty("soundStickerFlags")) {\n' +
            '                    d.soundStickerFlags = m.soundStickerFlags;\n' +
            '                    if (o.oneofs)\n' +
            '                        d._soundStickerFlags = "soundStickerFlags";\n' +
            '                }\n' +
            '                if (m.emoji != null && m.hasOwnProperty("emoji")) {\n' +
            '                    d.emoji = m.emoji;\n' +
            '                    if (o.oneofs)\n' +
            '                        d._emoji = "emoji";\n' +
            '                }\n' +
            '                if (m.audioMessage != null && m.hasOwnProperty("audioMessage")) {\n' +
            '                    d.audioMessage = $root.proto.Message.AudioMessage.toObject(m.audioMessage, o);\n' +
            '                    if (o.oneofs)\n' +
            '                        d._audioMessage = "audioMessage";\n' +
            '                }\n' +
            '                return d;\n' +
            '            };\n\n' +
            '            StickerMessage.prototype.toJSON = function toJSON() {',
        },
      ],
      'WAProto/index.js'
    )
  );

  // 4. lib/Utils/messages.js (normalizeMessageContent unwraps soundStickerMessage & lottieStickerMessage)
  results.push(
    applyReplacements(
      path.join(baileysRoot, 'lib', 'Utils', 'messages.js'),
      'message?.soundStickerMessage',
      [
        {
          description: 'Unwrap soundStickerMessage in normalizeMessageContent',
          find:
            '            message?.groupStatusMessage ||\n' +
            '            message?.groupStatusMessageV2);',
          replace:
            '            message?.groupStatusMessage ||\n' +
            '            message?.groupStatusMessageV2 ||\n' +
            '            message?.lottieStickerMessage ||\n' +
            '            message?.soundStickerMessage);',
        },
      ],
      'lib/Utils/messages.js'
    )
  );

  // 5. lib/Socket/messages-send.js (ensure relayMessage sets mediatype="sticker" even when wrapped in soundStickerMessage)
  results.push(
    applyReplacements(
      path.join(baileysRoot, 'lib', 'Socket', 'messages-send.js'),
      'getMediaType(normalizeMessageContent(message) || message)',
      [
        {
          description: 'Resolve mediaType from normalized content in relayMessage',
          find: '            const mediaType = getMediaType(message);',
          replace: '            const mediaType = getMediaType(normalizeMessageContent(message) || message);',
        },
      ],
      'lib/Socket/messages-send.js'
    )
  );

  // 6. lib/Utils/reporting-utils.js (include field 134 FutureProofMessage reporting token extraction)
  results.push(
    applyReplacements(
      path.join(baileysRoot, 'lib', 'Utils', 'reporting-utils.js'),
      '{ f: 134, s: [{ f: 1, m: true }] }',
      [
        {
          description: 'Add field 134 reporting config',
          find: '    { f: 94, s: [{ f: 1, m: true }] }\n];',
          replace: '    { f: 94, s: [{ f: 1, m: true }] },\n    { f: 134, s: [{ f: 1, m: true }] }\n];',
        },
      ],
      'lib/Utils/reporting-utils.js'
    )
  );

  return results;
}

if (process.argv[1] && path.resolve(process.argv[1]) === __filename) {
  const res = applyBaileysSoundStickerPatch();
  for (const r of res) {
    console.log(`[patch-baileys] ${r.label}: ${r.status}`);
  }
}
