/* eslint-disable @typescript-eslint/explicit-function-return-type, @typescript-eslint/no-empty-function */
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import vm from 'node:vm'
import ts from 'typescript'
import * as Vue from 'vue'
import * as Pinia from 'pinia'
import persisted from 'pinia-plugin-persistedstate'

function load(file, mocks = {}, globals = {}) {
  const exports = {}
  vm.runInNewContext(
    ts.transpileModule(readFileSync(file, 'utf8'), {
      compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 }
    }).outputText,
    {
      exports,
      require: (name) => {
        if (!(name in mocks)) throw new Error('Unexpected dependency: ' + name)
        return mocks[name]
      },
      ...globals
    },
    { filename: file }
  )
  return exports
}
const defaults = load('src/renderer/src/utils/preferenceDefaults.ts', { vue: Vue })
const footer = load('src/renderer/src/utils/footerLayout.ts')
const shortcuts = load('src/shared/shortcuts.ts')
const themePreview = load('src/renderer/src/services/themePreview.ts')
const colors = load('src/renderer/src/components/background/songThemeColors.ts')
const appearance = load('src/renderer/src/services/appearance.ts', {
  '@/components/background/songThemeColors': colors
})
const controller = load('src/renderer/src/services/appearanceController.ts', {
  '@/components/background/songThemeColors': colors
})
const backgroundRegistry = load(
  'src/renderer/src/components/background/systemBackgroundRegistry.ts',
  { vue: Vue }
)
const constants = load(
  'src/renderer/src/constants/index.ts',
  {},
  { __APP_VERSION__: 'test', __APP_BUILD__: 'test' }
)
const liquidGlassProfile = load('src/renderer/src/services/liquidGlassProfile.ts')
const lyricsDisplay = load('src/renderer/src/utils/lyricsDisplay.ts')
const uiPreferenceMigration = load('src/renderer/src/stores/ui/uiPreferences.ts', {
  '@/components/background/systemBackgroundRegistry': backgroundRegistry,
  '@/services/liquidGlassProfile': liquidGlassProfile,
  '@/utils/lyricsDisplay': lyricsDisplay,
  '@/constants': constants
})
let savedUiPreferences = null
const uiPreferenceStorage = {
  getItem: () => savedUiPreferences,
  setItem: (_key, value) => {
    savedUiPreferences = value
  }
}
const uiModule = load(
  'src/renderer/src/stores/ui/uiStore.ts',
  {
    pinia: Pinia,
    vue: { ...Vue, watch() {} },
    '@/utils/preferenceDefaults': defaults,
    '@/utils/lyricsDisplay': lyricsDisplay,
    '@/utils/footerLayout': footer,
    '../../../../shared/shortcuts': shortcuts,
    '../../../../shared/metadataValues': load('src/shared/metadataValues.ts'),
    './uiPreferences': uiPreferenceMigration,
    '@/services/customTheme': {},
    '@/services/themePreview': themePreview,
    '@/services/pluginThemes': { connectPluginThemes: () => () => {} },
    '@/services/liquidGlassProfile': liquidGlassProfile,
    '@/services/appearance': appearance,
    '@/services/appearanceController': controller,
    '@/components/background/backgroundScene': load(
      'src/renderer/src/components/background/backgroundScene.ts'
    ),
    '@/stores/persistence': {
      playerDataStorage: uiPreferenceStorage,
      hasPersistedStore: () => false
    },
    '@/components/background/systemBackgroundRegistry': {
      ...backgroundRegistry,
      getSystemBackgroundTheme: () => ({ accentColor: '#00ff00' })
    },
    '@/constants': constants
  },
  {
    window: {
      matchMedia: () => ({ addEventListener() {}, removeEventListener() {} }),
      api: { fonts: { list: async () => ({ success: true, data: [] }) } }
    }
  }
)
Pinia.setActivePinia(Pinia.createPinia())
const ui = uiModule.useUIStore()
assert.ok(uiModule.UI_PREFERENCE_KEYS.includes('interfaceEffect'))
assert.equal(ui.interfaceEffect, 'none', 'built-in material is independently opt-in')
assert.equal(ui.liquidGlassSettings.blurRadius, liquidGlassProfile.STUDIO_BLUR_RADIUS)
for (const effect of ['none', 'frosted-glass', 'liquid-glass-studio', 'unknown', true, null]) {
  const restored = uiPreferenceMigration.deserializeUIPreferences(
    JSON.stringify({
      interfaceEffect: effect,
      systemBackground: 'plugin:builtin.theme.aurora',
      useCustomBg: true,
      customBg: { kind: 'video', url: 'easy-player-media://custom/video' }
    })
  )
  assert.equal(
    restored.interfaceEffect,
    effect === 'liquid-glass-studio' || effect === 'frosted-glass' ? effect : 'none'
  )
  assert.equal(restored.systemBackground, 'plugin:builtin.theme.aurora')
  assert.equal(restored.useCustomBg, true)
  assert.equal(restored.customBg.kind, 'video')
}
assert.ok(uiModule.UI_PREFERENCE_KEYS.includes('genreSeparator'))
assert.ok(uiModule.UI_PREFERENCE_KEYS.includes('normalizeMetadataSeparator'))
assert.ok(!uiModule.UI_PREFERENCE_KEYS.includes('normalizeGenreSeparator'))
assert.ok(!uiModule.UI_PREFERENCE_KEYS.includes('normalizeArtistSeparator'))
assert.equal(ui.genreSeparator, '/；;、,，')
assert.equal(ui.normalizeMetadataSeparator, false)
assert.ok(uiModule.UI_PREFERENCE_KEYS.includes('songListColumns'))
assert.deepEqual(JSON.parse(JSON.stringify(ui.songListColumns)), {
  genre: false,
  year: false,
  playTimes: false,
  format: false,
  sampleRate: false,
  bitrate: false,
  disableNetworkLyrics: false,
  instrumental: false,
  preference: false,
  remoteSource: false
})
assert.ok(uiModule.UI_PREFERENCE_KEYS.includes('songPlayTrigger'))
assert.equal(ui.songPlayTrigger, 'double', 'song rows retain double click by default')
assert.ok(uiModule.UI_PREFERENCE_KEYS.includes('playOnFileDrop'))
assert.equal(ui.playOnFileDrop, false, 'drops are import-only by default')
assert.ok(uiModule.UI_PREFERENCE_KEYS.includes('playerLyricsFontFamily'))
assert.equal(ui.playerLyricsFontFamily, '', 'lyrics follow interface fonts by default')
assert.ok(uiModule.UI_PREFERENCE_KEYS.includes('playerLayout'))
assert.equal(ui.playerLayout, 'classic', 'the original player layout remains the default')
assert.ok(uiModule.UI_PREFERENCE_KEYS.includes('playerLyricPosition'))
assert.equal(ui.playerLyricPosition, 25, 'highlighted lyrics retain the original anchor by default')
assert.ok(uiModule.UI_PREFERENCE_KEYS.includes('showPlayerAudioDetails'))
assert.equal(ui.showPlayerAudioDetails, true, 'song parameters remain visible by default')
assert.ok(uiModule.UI_PREFERENCE_KEYS.includes('playerLyricsFontWeight'))
assert.equal(ui.playerLyricsFontWeight, 700, 'existing lyrics keep their bold default')
ui.playerLyricsFontWeight = 400
assert.equal(ui.getPlayerLyricsFontStyle['--player-lyrics-font-weight'], 400)
ui.resetPreferences()
assert.equal(ui.playerLyricsFontWeight, 700, 'reset restores the original lyrics weight')
ui.customFontFamily = 'MiSans'
assert.equal(
  ui.getPlayerLyricsFontStyle.fontFamily,
  undefined,
  'follow mode leaves CSS inheritance intact'
)
ui.playerLyricsFontFamily = 'Noto Sans SC'
const independentFont = ui.getPlayerLyricsFontStyle.fontFamily
assert.match(independentFont, /Noto Sans SC/)
ui.customFontFamily = 'Segoe UI Variable'
assert.equal(
  ui.getPlayerLyricsFontStyle.fontFamily,
  independentFont,
  'global font changes cannot override a separate lyrics font'
)
ui.playerLyricsFontFamily = 'EasyPlayerFont-demo'
assert.match(ui.getPlayerLyricsFontStyle.fontFamily, /EasyPlayerFont-demo/)
await ui.loadCustomFonts()
assert.equal(ui.playerLyricsFontFamily, '', 'a removed imported font falls back to inheritance')
assert.equal(ui.customFontFamily, 'Segoe UI Variable')
ui.customFontFamily = ''
const copy = (value) => JSON.parse(JSON.stringify(value))
const expected = Object.fromEntries(
  uiModule.UI_PREFERENCE_KEYS.filter((key) => key !== 'customThemes').map((key) => [
    key,
    copy(ui[key])
  ])
)
for (const [key, value] of Object.entries(expected)) {
  if (typeof value === 'boolean') ui[key] = !value
  else if (typeof value === 'string') ui[key] = 'modified'
  else if (typeof value === 'number') ui[key] = value + 10
  else if (Array.isArray(value)) ui[key] = ['modified']
  else if (value && typeof value === 'object')
    for (const field of Object.keys(value)) ui[key][field] = 'modified'
}
ui.customThemes = [{ name: 'Keep theme', version: 1 }]
ui.customFonts = [{ family: 'Keep font' }]
ui.platform = 'macOS'
ui.resetPreferences()
for (const [key, value] of Object.entries(expected))
  assert.deepEqual(copy(ui[key]), value, key + ' must match its initial value')
assert.equal(ui.customThemes[0].name, 'Keep theme')
assert.equal(ui.customFonts[0].family, 'Keep font')
assert.equal(ui.platform, 'macOS', 'runtime platform must not be reset')
ui.lyricSourceOrder.push('changed')
ui.resetPreferences()
assert.deepEqual(
  copy(ui.lyricSourceOrder),
  expected.lyricSourceOrder,
  'defaults must remain independent of live state'
)

const calls = []
const player = {
  smartShuffleEnabled: true,
  playbackModeChanging: false,
  resetAudioProcessingSettings: async () => ({ success: true }),
  setSmartShuffleEnabled: async (value) => {
    player.smartShuffleEnabled = value
  },
  saveRhythmVisualConfig: async () => {}
}
let enabled = false
const reset = load(
  'src/renderer/src/services/resetPreferences.ts',
  {
    vue: Vue,
    '@/stores/ui/uiStore': { useUIStore: () => ui },
    '@/stores/player/playerStore': { usePlayerStore: () => player },
    '@/stores/statistics/statisticsStore': {
      useStatisticsStore: () => ({
        setEnabled: async (value) => {
          enabled = value
        }
      })
    },
    '@/stores/persistence': { flushPlayerDataStorage: () => calls.push('flush') }
  },
  {
    window: {
      api: {
        system: {
          setCloseToTray: async () => ({ success: true }),
          setAutoStart: async () => ({ success: true })
        },
        log: { setLevel: async () => ({ success: true }) },
        database: {
          command: async (action, params) => {
            calls.push([action, params])
            return { success: true }
          }
        }
      }
    }
  }
)
ui.homeWelcomeText = 'custom welcome'
await reset.restoreDefaultPreferences()
assert.equal(ui.homeWelcomeText, '')
assert.equal(enabled, true)
assert.equal(player.smartShuffleEnabled, false)
assert.ok(calls.includes('flush'))
assert.ok(
  calls.filter(Array.isArray).every(([action]) => action === 'setSetting'),
  'reset must only persist configuration, never clear library/history/statistics tables'
)
assert.equal(ui.customThemes[0].name, 'Keep theme')
for (const [preferences, expectedNormalization] of [
  [{ normalizeArtistSeparator: true, normalizeGenreSeparator: false }, true],
  [{ normalizeArtistSeparator: false, normalizeGenreSeparator: true }, true],
  [{ normalizeArtistSeparator: false, normalizeGenreSeparator: false }, false],
  [{}, false],
  [
    {
      normalizeMetadataSeparator: false,
      normalizeArtistSeparator: true,
      normalizeGenreSeparator: true
    },
    false
  ],
  [{ normalizeMetadataSeparator: true, normalizeArtistSeparator: false }, true]
]) {
  savedUiPreferences = JSON.stringify({ ...preferences, artistSeparator: ';', genreSeparator: ',' })
  const pinia = Pinia.createPinia().use(persisted)
  const app = Vue.createSSRApp({ render: () => null })
  app.use(pinia)
  const hydrated = uiModule.useUIStore(pinia)
  assert.equal(
    hydrated.normalizeMetadataSeparator,
    expectedNormalization,
    'legacy switches migrate before picked-state hydration'
  )
  assert.equal(hydrated.artistSeparator, ';')
  assert.equal(hydrated.genreSeparator, ',')
  hydrated.$persist()
  const saved = JSON.parse(savedUiPreferences)
  assert.equal(saved.normalizeMetadataSeparator, expectedNormalization)
  assert.ok(
    !('normalizeArtistSeparator' in saved) && !('normalizeGenreSeparator' in saved),
    'only the shared normalization preference is persisted'
  )
  hydrated.resetPreferences()
  assert.equal(
    hydrated.normalizeMetadataSeparator,
    false,
    'migrated preferences reset to the original default'
  )
  Pinia.disposePinia(pinia)
}
console.log(
  'Shared separator preference: legacy hydration, explicit value precedence, persistence and reset passed'
)
for (const weight of [undefined, 300, 400, 500, 600, 700, 800, 0, 9999, 'bold', null]) {
  savedUiPreferences = JSON.stringify({ playerLyricsFontWeight: weight })
  const pinia = Pinia.createPinia().use(persisted)
  Vue.createSSRApp({ render: () => null }).use(pinia)
  const hydrated = uiModule.useUIStore(pinia)
  const expected = [300, 400, 500, 600, 700, 800].includes(weight) ? weight : 700
  assert.equal(hydrated.playerLyricsFontWeight, expected)
  assert.equal(hydrated.getPlayerLyricsFontStyle['--player-lyrics-font-weight'], expected)
  hydrated.$persist()
  assert.equal(JSON.parse(savedUiPreferences).playerLyricsFontWeight, expected)
  hydrated.resetPreferences()
  assert.equal(hydrated.playerLyricsFontWeight, 700)
  Pinia.disposePinia(pinia)
}
console.log(
  'Lyrics weight: defaults, hydration, invalid-value fallback, persistence and reset passed'
)
for (const visible of [undefined, true, false, 'false', null]) {
  savedUiPreferences = JSON.stringify({ showPlayerAudioDetails: visible })
  const pinia = Pinia.createPinia().use(persisted)
  Vue.createSSRApp({ render: () => null }).use(pinia)
  const hydrated = uiModule.useUIStore(pinia)
  assert.equal(hydrated.showPlayerAudioDetails, typeof visible === 'boolean' ? visible : true)
  hydrated.showPlayerAudioDetails = false
  hydrated.$persist()
  assert.equal(JSON.parse(savedUiPreferences).showPlayerAudioDetails, false)
  hydrated.resetPreferences()
  assert.equal(hydrated.showPlayerAudioDetails, true)
  Pinia.disposePinia(pinia)
}
{
  savedUiPreferences = JSON.stringify({ showPlayerSongTags: false })
  const pinia = Pinia.createPinia().use(persisted)
  Vue.createSSRApp({ render: () => null }).use(pinia)
  const hydrated = uiModule.useUIStore(pinia)
  assert.equal(hydrated.showPlayerSongTags, false)
  assert.equal(hydrated.showSongListTags, true)
  hydrated.showSongListTags = false
  hydrated.showPlayerSongTags = true
  hydrated.$persist()
  assert.equal(JSON.parse(savedUiPreferences).showSongListTags, false)
  assert.equal(JSON.parse(savedUiPreferences).showPlayerSongTags, true)
  hydrated.resetPreferences()
  assert.equal(hydrated.showSongListTags, true)
  assert.equal(hydrated.showPlayerSongTags, true)
  Pinia.disposePinia(pinia)
}
for (const linked of [undefined, true, false]) {
  savedUiPreferences = JSON.stringify({ linkEasyLyrics: linked })
  const pinia = Pinia.createPinia().use(persisted)
  Vue.createSSRApp({ render: () => null }).use(pinia)
  const hydrated = uiModule.useUIStore(pinia)
  assert.equal(hydrated.linkEasyLyrics, linked ?? false)
  hydrated.linkEasyLyrics = true
  hydrated.$persist()
  assert.equal(JSON.parse(savedUiPreferences).linkEasyLyrics, true)
  hydrated.resetPreferences()
  assert.equal(hydrated.linkEasyLyrics, false)
  Pinia.disposePinia(pinia)
}
{
  savedUiPreferences = '{}'
  const pinia = Pinia.createPinia().use(persisted)
  Vue.createSSRApp({ render: () => null }).use(pinia)
  const initial = uiModule.useUIStore(pinia)
  assert.equal(initial.pinAudioControlsToHeader, true)
  assert.equal(initial.pinLightweightModeToHeader, false)
  initial.pinAudioControlsToHeader = false
  initial.pinLightweightModeToHeader = true
  initial.$persist()
  Pinia.disposePinia(pinia)

  const restartedPinia = Pinia.createPinia().use(persisted)
  Vue.createSSRApp({ render: () => null }).use(restartedPinia)
  const restored = uiModule.useUIStore(restartedPinia)
  assert.equal(restored.pinAudioControlsToHeader, false)
  assert.equal(restored.pinLightweightModeToHeader, true)
  restored.resetPreferences()
  assert.equal(restored.pinAudioControlsToHeader, true)
  assert.equal(restored.pinLightweightModeToHeader, false)
  Pinia.disposePinia(restartedPinia)
}
for (const [position, expected] of [
  [undefined, 25],
  [60, 60],
  [47.4, 47],
  [-10, 15],
  [100, 75],
  ['50', 25]
]) {
  savedUiPreferences = JSON.stringify({ playerLyricPosition: position })
  const pinia = Pinia.createPinia().use(persisted)
  Vue.createSSRApp({ render: () => null }).use(pinia)
  const hydrated = uiModule.useUIStore(pinia)
  assert.equal(hydrated.playerLyricPosition, expected)
  hydrated.playerLyricPosition = 55
  hydrated.$persist()
  assert.equal(JSON.parse(savedUiPreferences).playerLyricPosition, 55)
  hydrated.resetPreferences()
  assert.equal(hydrated.playerLyricPosition, 25)
  Pinia.disposePinia(pinia)
}
for (const layout of [undefined, 'classic', 'bottom', 'unknown', null]) {
  savedUiPreferences = JSON.stringify({ playerLayout: layout })
  const pinia = Pinia.createPinia().use(persisted)
  Vue.createSSRApp({ render: () => null }).use(pinia)
  const hydrated = uiModule.useUIStore(pinia)
  assert.equal(hydrated.playerLayout, layout === 'bottom' ? 'bottom' : 'classic')
  hydrated.playerLayout = 'bottom'
  hydrated.$persist()
  assert.equal(JSON.parse(savedUiPreferences).playerLayout, 'bottom')
  hydrated.resetPreferences()
  assert.equal(hydrated.playerLayout, 'classic')
  Pinia.disposePinia(pinia)
}
for (const background of [
  'aurora',
  'ocean',
  'sunset',
  'forest',
  'matrix',
  'blackhole',
  'rainy',
  'starfield',
  'startrails',
  'dna',
  'unknown-background',
  'none',
  'solid',
  'plugin:builtin.theme.aurora'
]) {
  savedUiPreferences = JSON.stringify({ systemBackground: background, appearanceRulesVersion: 1 })
  const pinia = Pinia.createPinia().use(persisted)
  Vue.createSSRApp({ render: () => null }).use(pinia)
  const hydrated = uiModule.useUIStore(pinia)
  const expected = ['none', 'solid', 'plugin:builtin.theme.aurora'].includes(background)
    ? background
    : 'none'
  assert.equal(
    hydrated.systemBackground,
    expected,
    'removed background names hydrate to the default'
  )
  hydrated.$persist()
  assert.equal(
    JSON.parse(savedUiPreferences).systemBackground,
    expected,
    'fallback is persisted without a legacy alias'
  )
  Pinia.disposePinia(pinia)
}
console.log(
  'Removed scene names hydrate and persist as the default; current background IDs are retained'
)
savedUiPreferences = JSON.stringify({
  songListColumns: { genre: true, year: true, playTimes: true }
})
const columnsPinia = Pinia.createPinia().use(persisted)
Vue.createSSRApp({ render: () => null }).use(columnsPinia)
const columnsUi = uiModule.useUIStore(columnsPinia)
assert.deepEqual(JSON.parse(JSON.stringify(columnsUi.songListColumns)), {
  genre: true,
  year: true,
  playTimes: true,
  format: false,
  sampleRate: false,
  bitrate: false,
  disableNetworkLyrics: false,
  instrumental: false,
  preference: false,
  remoteSource: false
})
columnsUi.songListColumns.format = true
columnsUi.songListColumns.bitrate = true
columnsUi.$persist()
assert.deepEqual(JSON.parse(savedUiPreferences).songListColumns, {
  genre: true,
  year: true,
  playTimes: true,
  format: true,
  sampleRate: false,
  bitrate: true,
  disableNetworkLyrics: false,
  instrumental: false,
  preference: false,
  remoteSource: false
})
columnsUi.resetPreferences()
assert.deepEqual(JSON.parse(JSON.stringify(columnsUi.songListColumns)), {
  genre: false,
  year: false,
  playTimes: false,
  format: false,
  sampleRate: false,
  bitrate: false,
  disableNetworkLyrics: false,
  instrumental: false,
  preference: false,
  remoteSource: false
})
Pinia.disposePinia(columnsPinia)
console.log(
  'Initial preference defaults, repeat resets, resource preservation, song columns and configuration-only persistence passed'
)
savedUiPreferences = JSON.stringify({
  interfaceEffect: 'liquid-glass-studio',
  liquidGlassSettings: {
    blurRadius: 68,
    refDistance: 9,
    refFactor: '1.4',
    refFresnelRange: 0,
    blurEdge: false,
    tintColor: '#2f90f080',
    shadowOffsetY: 24
  },
  systemBackground: 'solid',
  useCustomBg: true,
  customBg: { kind: 'video', url: 'easy-player-media://background?path=example.mp4' }
})
const effectPinia = Pinia.createPinia().use(persisted)
Vue.createSSRApp({ render: () => null }).use(effectPinia)
const effectUi = uiModule.useUIStore(effectPinia)
assert.equal(effectUi.interfaceEffect, 'liquid-glass-studio')
assert.equal(effectUi.liquidGlassSettings.blurRadius, 68)
assert.equal(
  effectUi.liquidGlassSettings.refDistance,
  liquidGlassProfile.LIQUID_GLASS_CONTROLS.refDistance.max
)
assert.equal(effectUi.liquidGlassSettings.refFactor, liquidGlassProfile.STUDIO_PRESET.refFactor)
assert.equal(effectUi.liquidGlassSettings.refFresnelRange, 1)
assert.equal(effectUi.liquidGlassSettings.blurEdge, false)
assert.equal(effectUi.liquidGlassSettings.tintColor, '#2F90F080')
effectUi.interfaceEffect = 'none'
effectUi.$persist()
const savedEffect = JSON.parse(savedUiPreferences)
assert.equal(savedEffect.interfaceEffect, 'none')
assert.equal(savedEffect.liquidGlassSettings.blurRadius, 68)
assert.equal(savedEffect.liquidGlassSettings.shadowOffsetY, 24)
assert.equal(savedEffect.systemBackground, 'solid')
assert.equal(savedEffect.useCustomBg, true)
assert.equal(savedEffect.customBg.url, 'easy-player-media://background?path=example.mp4')
Pinia.disposePinia(effectPinia)
console.log(
  'Independent material effect: validation, hydration, persistence and background retention passed'
)
