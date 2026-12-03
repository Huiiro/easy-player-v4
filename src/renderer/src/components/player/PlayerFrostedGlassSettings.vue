<script setup lang="ts">
import { computed } from 'vue'
import { useI18n } from 'vue-i18n'
import BaseButton from '@/components/ui/BaseButton.vue'
import BaseDisclosure from '@/components/ui/BaseDisclosure.vue'
import {
  DEFAULT_PLAYER_FROSTED_GLASS_SETTINGS,
  PLAYER_FROSTED_GLASS_RANGES,
  type PlayerFrostedGlassSettings
} from '@/constants'
import { useUIStore } from '@/stores/ui/uiStore'
import PlayerAppearanceSlider from './PlayerAppearanceSlider.vue'

const ui = useUIStore()
const { t } = useI18n()
const controls = [
  { key: 'brightness', label: 'playerPanel.frostedGlassBrightness' },
  { key: 'frost', label: 'playerPanel.frostedGlassFrost' },
  { key: 'emboss', label: 'playerPanel.frostedGlassEmboss' },
  { key: 'wire', label: 'playerPanel.frostedGlassWire' },
  { key: 'disturbance', label: 'playerPanel.frostedGlassDisturbance' },
  { key: 'speed', label: 'playerPanel.frostedGlassSpeed' }
] as const

const customized = computed(() =>
  controls.some(
    ({ key }) => ui.playerFrostedGlassSettings[key] !== DEFAULT_PLAYER_FROSTED_GLASS_SETTINGS[key]
  )
)

function updateSetting(key: keyof PlayerFrostedGlassSettings, value: number): void {
  ui.setPlayerFrostedGlassSettings({ ...ui.playerFrostedGlassSettings, [key]: value })
}
</script>

<template>
  <BaseDisclosure
    class="player-frosted-glass-settings rounded-lg px-3"
    :label="t('playerPanel.frostedGlassSettings')"
  >
    <div class="space-y-3 py-3">
      <div>
        <PlayerAppearanceSlider
          v-for="{ key, label } in controls"
          :key="key"
          v-bind="PLAYER_FROSTED_GLASS_RANGES[key]"
          :label="t(label)"
          :model-value="ui.playerFrostedGlassSettings[key]"
          :value-text="`${ui.playerFrostedGlassSettings[key]}%`"
          @update:model-value="updateSetting(key, $event)"
        />
      </div>
      <BaseButton
        size="sm"
        variant="secondary"
        :disabled="!customized"
        @click="ui.setPlayerFrostedGlassSettings(DEFAULT_PLAYER_FROSTED_GLASS_SETTINGS)"
      >
        {{ t('settings.restoreDefault') }}
      </BaseButton>
    </div>
  </BaseDisclosure>
</template>
