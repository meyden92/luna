/**
 * Centralized cache key constants for TanStack Query
 * Use these to ensure consistent cache key usage across the application
 */

import type { FileKind } from '@/libs/file-kinds';

export type GallerySortField = 'createdAt' | 'updatedAt' | 'name' | 'size';

export interface GalleryFilters {
  search?: string;
  startDate?: string;
  endDate?: string;
  fileType?: FileKind;
  fileTypeOperator?: 'is' | 'is not';
  folderId?: string | null;
  privacy?: 'public' | 'private';
  /** Only images that have no Analysis. */
  analysis?: 'missing';
  tags?: string[];
  tagsOperator?: 'is' | 'is not' | 'one of' | 'none of';
  excludeFoldered?: boolean;
  sortBy?: GallerySortField;
  sortDirection?: 'asc' | 'desc';
}

export const queryKeys = {
  gallery: {
    all: ['gallery'] as const,
    list: (filters?: GalleryFilters) => ['gallery', filters] as const,
    counts: ['gallery', 'count'] as const,
    count: (filters?: GalleryFilters) => ['gallery', 'count', filters] as const,
  },
  folders: {
    all: ['folders'] as const,
  },
  tags: {
    all: ['tags'] as const,
  },
  admin: {
    users: ['admin', 'users'] as const,
    usersWithFiles: (search?: Record<string, unknown>) => ['admin', 'users', 'with-files', search] as const,
    user: (id: string) => ['admin', 'user', id] as const,
    userFiles: (id: string, search: Record<string, unknown>) => ['admin', 'user', id, 'files', search] as const,
    deletedFiles: ['admin', 'deleted-files'] as const,
    syncExcludedPaths: ['admin', 'sync-excluded-paths'] as const,
    platformSettings: ['admin', 'platform-settings'] as const,
    vault: ['admin', 'vault'] as const,
    storageStatus: ['admin', 'storage-status'] as const,
  },
  adminAudit: {
    models: ['admin', 'audit', 'models'] as const,
    logs: (search: Record<string, unknown>) => ['admin', 'audit', 'logs', search] as const,
    log: (id: string) => ['admin', 'audit', 'log', id] as const,
  },
  formShares: {
    all: ['form-shares'] as const,
  },
  downloads: {
    list: ['downloads', 'list'] as const,
  },
  bins: {
    all: ['dashboard', 'bins'] as const,
    mine: ['dashboard', 'bins', 'mine'] as const,
    detail: (id: string) => ['dashboard', 'bins', 'detail', id] as const,
  },
  tokens: {
    all: ['tokens'] as const,
  },
  nicotine: {
    entries: ['nicotine', 'entries'] as const,
  },
  sync: {
    compare: ['sync', 'compare'] as const,
  },
  storage: {
    usage: ['storage', 'usage'] as const,
  },
  health: {
    all: ['health'] as const,
  },
  files: {
    all: ['files'] as const,
    list: (filters?: Record<string, unknown>) => ['files', filters] as const,
    detail: (id: string) => ['files', id] as const,
  },
  user: {
    profile: ['user', 'profile'] as const,
    settings: ['user', 'settings'] as const,
    theme: ['user', 'theme'] as const,
    session: ['user', 'session'] as const,
    sessions: ['user', 'sessions'] as const,
    locale: ['user', 'locale'] as const,
    sharex: ['user', 'sharex-config'] as const,
  },
  adminTasks: {
    all: ['admin', 'tasks'] as const,
    detail: (id: string) => ['admin', 'tasks', id] as const,
    logs: (id?: string) => (id ? (['admin', 'tasks', id, 'logs'] as const) : (['admin', 'tasks', 'logs'] as const)),
    functions: ['admin', 'tasks', 'functions'] as const,
    stats: (period: string) => ['admin', 'task-stats', period] as const,
    recentExecutions: ['admin', 'task-executions', 'recent'] as const,
    execution: (id: string | null) => ['admin', 'task-execution', id] as const,
    manager: ['tasks'] as const,
  },
  studio: {
    status: ['studio', 'status'] as const,
    generation: (id: string) => ['studio', 'generation', id] as const,
    catalog: ['studio', 'catalog'] as const,
    budget: ['studio', 'budget'] as const,
    unseen: ['studio', 'unseen'] as const,
    generationsAll: ['studio', 'generations'] as const,
    generations: (filters: Record<string, unknown>) => ['studio', 'generations', filters] as const,
  },
  assistant: {
    status: ['assistant', 'status'] as const,
  },
  automations: {
    runs: (flowId: string) => ['flow-runs', flowId] as const,
  },
  adminAssistant: {
    settings: ['admin', 'assistant', 'settings'] as const,
  },
  adminStudio: {
    categories: ['admin', 'studio', 'categories'] as const,
    models: ['admin', 'studio', 'models'] as const,
    model: (id: string) => ['admin', 'studio', 'models', id] as const,
    templates: ['admin', 'studio', 'templates'] as const,
    template: (id: string) => ['admin', 'studio', 'templates', id] as const,
    templateDraft: (generationId: string) => ['admin', 'studio', 'template-draft', generationId] as const,
    catalog: (search: Record<string, unknown>) => ['admin', 'studio', 'catalog', search] as const,
    overview: ['admin', 'studio', 'overview'] as const,
    hub: ['admin', 'studio', 'hub'] as const,
    settings: ['admin', 'studio', 'settings'] as const,
    userBudget: (userId: string) => ['admin', 'studio', 'user-budget', userId] as const,
  },
  adminVersion: {
    info: ['admin', 'version'] as const,
  },
  adminClientIp: {
    diagnosis: ['admin', 'client-ip'] as const,
  },
  adminSources: {
    status: ['admin', 'sources', 'status'] as const,
  },
  adminRbac: {
    userGroups: (userId: string) => ['admin', 'rbac', 'users', userId, 'groups'] as const,
    currentUserIsAdmin: ['admin', 'rbac', 'current-user-is-admin'] as const,
  },
  platform: {
    file: (id: string) => ['platform', 'file', id] as const,
    formShare: (id: string) => ['platform', 'form-share', id] as const,
  },
  dashboard: {
    playerFiles: ['dashboard', 'player', 'files'] as const,
    settingsOverview: ['dashboard', 'settings-overview'] as const,
    previewSelection: (search: Record<string, unknown>) => ['dashboard', 'preview', 'selection', search] as const,
    profile: (id: string) => ['dashboard', 'profile', id] as const,
    calendarEvents: (year: number, month: number) => ['calendar-events', year, month] as const,
  },
  landing: {
    stats: ['landing-stats'] as const,
  },
} as const;
