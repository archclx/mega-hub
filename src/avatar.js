import { Avatar, Style } from '@dicebear/core'
import pixelbot from '@dicebear/styles/pixelbot.json' with { type: 'json' }

const style = new Style(pixelbot)

// the label picks the bot (eyes, glow colour); the expression is the account's state
export const MOODS = {
  smile: { mouthVariant: 'smile' },
  focus: { mouthVariant: 'open' },
  meh: { eyesVariant: 'slim', mouthVariant: 'tiny' },
  sleep: { eyesVariant: 'soft', mouthVariant: 'flat', glowColor: ['6b7280'] },
  dead: { eyesVariant: 'wide', mouthVariant: 'flat', glowColor: ['ff5a4f'] },
  wink: { eyesVariant: 'happy', mouthVariant: 'bigSmile' }
}

export function avatarSvg (seed, mood = 'smile') {
  return new Avatar(style, { seed, ...(MOODS[mood] || MOODS.smile) }).toString()
}
