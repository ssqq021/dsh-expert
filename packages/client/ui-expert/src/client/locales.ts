/** Locale bundles for the composer expert seat and its picker. */

/** Locale keys the seat and the settings experts tab render. */
export type ExpertKey =
  | 'seat' | 'seatHint' | 'unavailable' | 'exit' | 'empty' | 'emptyHint' | 'search' | 'all'
  | 'general'
  | 'teamSummary'
  | 'settingsTab' | 'intro' | 'loading' | 'error' | 'retry'
  | 'rename' | 'renameHint' | 'save' | 'cancel' | 'remove'

/** English copy. */
export const en: Record<ExpertKey, string> = {
  seat: 'Expert',
  seatHint: 'Choose an expert',
  unavailable: 'Expert capability is unavailable in this session\'s preset',
  exit: 'Exit expert',
  empty: 'No experts available',
  emptyHint: 'Tell the model a skill you find useful and it will convert it into an expert — the skill itself stays available.',
  search: 'Search experts',
  all: 'All',
  general: 'General',
  teamSummary: '专家团 · {count} members — summon the whole team',
  settingsTab: 'Experts',
  intro: 'Your expert roster: skills you converted into experts. Rename or remove them here; promoting and removing never change the skill itself.',
  loading: 'Loading experts…',
  error: 'Experts are temporarily unavailable.',
  retry: 'Retry',
  rename: 'Rename',
  renameHint: 'Enter a display name',
  save: 'Save',
  cancel: 'Cancel',
  remove: 'Remove',
}

/** Simplified Chinese copy. */
export const zh: Record<ExpertKey, string> = {
  seat: '专家',
  seatHint: '选择专家',
  unavailable: '当前会话的预设未挂载专家能力，无法选择专家',
  exit: '退出专家',
  empty: '暂无可用专家',
  emptyHint: '把你觉得好用的技能告诉模型，它会帮你把它转成专家 —— 技能本身不受影响。',
  search: '搜索专家',
  all: '全部',
  general: '通用',
  teamSummary: '专家团 · 共 {count} 位成员 —— 点击召唤全团',
  settingsTab: '专家',
  intro: '你的专家名单：由你亲手把技能转成的专家。可以在这里改名或移除；转换和移除都不会改动技能本身。',
  loading: '正在读取专家…',
  error: '暂时无法读取专家。',
  retry: '重试',
  rename: '改名',
  renameHint: '输入显示名称',
  save: '保存',
  cancel: '取消',
  remove: '移除',
}
