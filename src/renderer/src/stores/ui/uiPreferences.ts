import { isSystemBackground } from '@/components/background/systemBackgroundRegistry'
import { resolveLiquidGlassSettings } from '@/services/liquidGlassProfile'
import { resolvePlayerLyricPosition } from '@/utils/lyricsDisplay'
import {
  resolvePlayerBgType,
  resolvePlayerBgTypeBeforeCheer,
  resolvePlayerCheerColor,
  resolvePlayerCheerColorMode,
  resolvePlayerCheerColors,
  resolvePlayerCheerLights,
  resolvePlayerFrostedGlassSettings
} from '@/constants'

export const INTERFACE_EFFECTS = ['none', 'frosted-glass', 'liquid-glass-studio'] as const
export type InterfaceEffect = (typeof INTERFACE_EFFECTS)[number]

export function resolveInterfaceEffect(value: unknown): InterfaceEffect {
  return INTERFACE_EFFECTS.find((effect) => effect === value) ?? 'none'
}

/** Migrate the former artist/genre switches before Pinia picks persisted fields. */
export function deserializeUIPreferences(value: string): Record<string, unknown> {
  const parsed: unknown = JSON.parse(value)
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {}
  const { normalizeArtistSeparator, normalizeGenreSeparator, ...preferences } = parsed as Record<
    string,
    unknown
  >
  return {
    ...preferences,
    playerBgType: resolvePlayerBgType(preferences.playerBgType),
    playerBgTypeBeforeCheer: resolvePlayerBgTypeBeforeCheer(preferences.playerBgTypeBeforeCheer),
    playerCheerColor: resolvePlayerCheerColor(preferences.playerCheerColor),
    playerCheerColorMode: resolvePlayerCheerColorMode(preferences.playerCheerColorMode),
    playerCheerColors: resolvePlayerCheerColors(preferences.playerCheerColors),
    playerCheerLights: resolvePlayerCheerLights(preferences.playerCheerLights),
    playerFrostedGlassSettings: resolvePlayerFrostedGlassSettings(
      preferences.playerFrostedGlassSettings
    ),
    playerLayout: preferences.playerLayout === 'bottom' ? 'bottom' : 'classic',
    playerLyricPosition: resolvePlayerLyricPosition(preferences.playerLyricPosition),
    showSongListTags: preferences.showSongListTags !== false,
    showPlayerSongTags: preferences.showPlayerSongTags !== false,
    showPlayerAudioDetails:
      typeof preferences.showPlayerAudioDetails === 'boolean'
        ? preferences.showPlayerAudioDetails
        : true,
    playerLyricsFontWeight:
      typeof preferences.playerLyricsFontWeight === 'number' &&
      [300, 400, 500, 600, 700, 800].includes(preferences.playerLyricsFontWeight)
        ? preferences.playerLyricsFontWeight
        : 700,
    interfaceEffect: resolveInterfaceEffect(preferences.interfaceEffect),
    liquidGlassSettings: resolveLiquidGlassSettings(preferences.liquidGlassSettings),
    autoCheckUpdates:
      typeof preferences.autoCheckUpdates === 'boolean' ? preferences.autoCheckUpdates : true,
    ignoredUpdateVersions: Array.isArray(preferences.ignoredUpdateVersions)
      ? preferences.ignoredUpdateVersions.filter(
          (version): version is string => typeof version === 'string'
        )
      : [],
    systemBackground: isSystemBackground(preferences.systemBackground)
      ? preferences.systemBackground
      : 'none',
    normalizeMetadataSeparator:
      typeof preferences.normalizeMetadataSeparator === 'boolean'
        ? preferences.normalizeMetadataSeparator
        : normalizeArtistSeparator === true || normalizeGenreSeparator === true
  }
}
