import { Store, Palette, History, BookOpen, CalendarDays, Library, Settings, SlidersHorizontal, StickyNote, Trash2 } from 'lucide-react'
import type { LucideIcon } from 'lucide-react'
import { iconByName } from './icons.ts'
import { ROUTES } from './routes.ts'
import type { CustomRecordType, NavPref } from '../types/records.ts'

export type NavItem = {
  id: string
  label: string
  to: string
  icon: LucideIcon
  end?: boolean
  color?: string
}

const BUILTIN: readonly NavItem[] = [
  { id: 'activity', label: 'Activity', to: ROUTES.activity, icon: History },
  { id: 'schedule', label: 'Schedule', to: ROUTES.schedule, icon: CalendarDays },
  { id: 'diary', label: 'Diary', to: ROUTES.diary, icon: BookOpen },
  { id: 'reading', label: 'Reading', to: ROUTES.reading, icon: Library },
  { id: 'memo', label: 'Memo', to: ROUTES.memo, icon: StickyNote },
]

export const CUSTOM_NAV: NavItem = {
  id: 'custom',
  label: 'Custom',
  to: ROUTES.custom,
  icon: SlidersHorizontal,
}

export const SETTINGS_NAV: NavItem = {
  id: 'settings',
  label: 'Settings',
  to: ROUTES.settings,
  icon: Settings,
}

export const TRASH_NAV: NavItem = {
  id: 'trash',
  label: '휴지통',
  to: ROUTES.trash,
  icon: Trash2,
}

const CHROME_IDS = new Set(['home', 'activity', 'schedule', 'diary', 'reading', 'memo', 'custom', 'settings', 'trash', 'store', 'themes'])

export function chromeNavLabel(id: string, translate: (key: string) => string, fallback: string): string {
  return CHROME_IDS.has(id) ? translate(`nav.${id}`) : fallback
}

export function navLabel(id: string, recordTypes: readonly CustomRecordType[], translate?: (key: string) => string): string {
  const fallback = BUILTIN.find((item) => item.id === id)?.label ?? recordTypes.find((item) => item.id === id)?.name ?? id
  return translate ? chromeNavLabel(id, translate, fallback) : fallback
}

export function visibleNav(nav: readonly NavPref[]): NavItem[] {
  return nav.flatMap((pref) => {
    if (!pref.visible) return []
    const builtin = BUILTIN.find((item) => item.id === pref.id)
    return builtin ? [builtin] : []
  })
}

export function pageNav(pages: readonly { id: string; name: string; icon: string }[]): NavItem[] {
  return pages.map((page) => ({
    id: page.id,
    label: page.name,
    to: ROUTES.page(page.id),
    icon: iconByName(page.icon),
  }))
}

export function isRecordNav(id: string): boolean {
  return id === 'activity'
}

export const STORE_NAV: NavItem = {id:'store',label:'Store',to:'/store',icon:Store}
export const THEMES_NAV: NavItem = {id:'themes',label:'내 테마',to:'/settings/themes',icon:Palette}

/** Default phone bar: these come first when visible, in the sidebar's (menu) order; the rest of the bar fills in menu order. */
export const MOBILE_CORE_IDS = ['schedule', 'diary', 'reading', 'memo'] as const
/** Most tabs a user can pin; the default bar holds the four core tabs. */
export const MOBILE_BAR_SIZE = 5
const MOBILE_DEFAULT_SIZE = MOBILE_CORE_IDS.length

/** Splits menus into the phone tab bar and the full "more" page. */
export function mobileTabs<T extends { id: string }>(items: readonly T[], preferredIds?: readonly string[]): { bar: T[]; rest: T[] } {
  if (preferredIds !== undefined) {
    const bar = [...new Set(preferredIds)].flatMap(id => items.filter(item => item.id === id)).slice(0, MOBILE_BAR_SIZE)
    // Deleted pages and hidden menus cannot strand the user with an empty bar.
    if (bar.length) return { bar, rest: items.filter(item => !bar.includes(item)) }
  }
  // Items arrive in settings.nav order, so the default bar matches the sidebar when the user reorders menus.
  const core = items.filter((item) => (MOBILE_CORE_IDS as readonly string[]).includes(item.id))
  const bar = [...core, ...items.filter((item) => !core.includes(item))].slice(0, MOBILE_DEFAULT_SIZE)
  return { bar, rest: items.filter((item) => !bar.includes(item)) }
}
