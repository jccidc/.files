import { create } from 'zustand';
import { persist } from 'zustand/middleware';
import type { AppSettings } from '../types';
import { loadLocalPack } from '../theme/iconPacks';
import { loadSettings, saveSettings } from '../api/settings';

let saveQueue = Promise.resolve();
function saveInOrder(settings: AppSettings) {
  const next = saveQueue.catch(() => {}).then(() => saveSettings(settings));
  saveQueue = next;
  return next;
}

const DEFAULT_SETTINGS: AppSettings = {
  theme: 'monokai-pro',
  accent_color: '#96bac0',
  font_family: 'Outfit',
  font_size: 12,
  ui_scale: 100,
  window_effect: 'acrylic',
  base_opacity: 1.0,
  blur_amount: 20,
  sidebar_opacity: 1.0,
  toolbar_opacity: 0.41,
  terminal_opacity: 1.0,
  enable_glow: true,
  enable_cursor_trail: false,
  enable_animations: true,
  animation_speed: 1.0,
  border_radius: 16,
  density: 'comfortable',
  icon_theme: 'colorful',
  icon_pack: 'material-filled',
  folder_style: 'classic',
  folder_color: '',
  folder_icons: {},
  accent_secondary: '#0b69c1',
  gradient_accent: true,
  selection_glow: true,
  neon_mode: false,
  accent_tinted_text: true,
  rainbow_folders: true,
  adaptive_accent: false,
  bg_pattern: 'none',
  bg_custom_url: '',
  bg_opacity: 0.22,
  custom_css: '',
  show_hidden: true,
  show_extensions: true,
  sort_by: 'name',
  sort_asc: true,
  default_view: 'list',
  icon_scale: 100,
  show_tooltips: true,
  tooltip_delay: 600,
  peek_enabled: true,
  ignored_patterns: 'node_modules,.git,__pycache__,.DS_Store,Thumbs.db',
  column_widths: [0, 100, 140],
  sidebar_width: 220,
  terminal_shell: 'powershell',
  terminal_font_size: 13,
  terminal_cursor_style: 'block',
  terminal_scrollback: 5000,
  pinned_paths: [],
  github_pat: '',
  github_repo_paths: {},
  sidebar_section_order: ['sources', 'quick-access', 'cloud', 'git'],
  cloud_sources: [],
  custom_themes: [],
  custom_fonts: [],
  titlebar_widgets: ['verse', 'clock', 'weather'],
  footer_widgets: ['spotify', 'system', 'disk'],
  widget_alignment: 'left',
  clock_format: '12h',
  weather_zip: '',
  weather_unit: 'f',
  hidden_sidebar_folders: [],
  hidden_sidebar_sections: [],
  column_order: ['tag', 'name', 'size', 'modified', 'created', 'accessed', 'type'],
  file_tags: {},
  folder_views: {},
};

interface SettingsState {
  settings: AppSettings;
  loaded: boolean;
  saveError: string | null;
  load: () => Promise<void>;
  update: (patch: Partial<AppSettings>) => Promise<void>;
  reset: () => Promise<void>;
  exportSettings: () => string;
  importSettings: (json: string) => Promise<void>;
}

export const useSettingsStore = create<SettingsState>()(
  persist(
    (set, get) => ({
      settings: { ...DEFAULT_SETTINGS },
      loaded: false,
      saveError: null,

      load: async () => {
        try {
          const [raw] = await Promise.all([loadSettings(), loadLocalPack()]);
          // Merge with defaults so new fields get populated
          const settings = { ...DEFAULT_SETTINGS, ...raw };
          set({ settings, loaded: true });
        } catch (error) {
          set({ loaded: true, saveError: `Settings could not be loaded: ${String(error)}` });
        }
      },

      update: async (patch) => {
        const merged = { ...get().settings, ...patch };
        set({ settings: merged });
        try {
          await saveInOrder(merged);
          set({ saveError: null });
        } catch (error) {
          set({ saveError: `Settings not saved: ${String(error)}` });
        }
      },

      reset: async () => {
        set({ settings: { ...DEFAULT_SETTINGS } });
        try {
          await saveInOrder({ ...DEFAULT_SETTINGS });
          set({ saveError: null });
        } catch (error) { set({ saveError: `Reset not saved: ${String(error)}` }); }
      },

      exportSettings: () => {
        const { github_pat: _secret, ...shareable } = get().settings;
        return JSON.stringify(shareable, null, 2);
      },

      importSettings: async (json: string) => {
        const parsed = JSON.parse(json);
        // A normal settings import must neither replace nor clear credentials.
        const merged = { ...DEFAULT_SETTINGS, ...parsed, github_pat: get().settings.github_pat };
        set({ settings: merged });
        try {
          await saveInOrder(merged);
          set({ saveError: null });
        } catch (error) { set({ saveError: `Import not saved: ${String(error)}` }); }
      },
    }),
    {
      name: 'dotfiles-settings',
      partialize: (state) => ({ settings: { ...state.settings, github_pat: '' } }),
    }
  )
);
