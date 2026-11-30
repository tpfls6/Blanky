export const DATA_VIEWS = ['table', 'card', 'gallery', 'calendar', 'kanban', 'chart'] as const

export type DataView = (typeof DATA_VIEWS)[number]
