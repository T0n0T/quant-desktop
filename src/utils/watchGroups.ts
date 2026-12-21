// src/utils/watchGroups.ts — 分组删除的影响面计算

/** 计算所需的最小分组形状。WatchGroup 结构上满足它。 */
export interface GroupLike {
  id: number;
  name: string;
  watch_ids: number[];
}

export interface GroupRemovalImpact {
  /**
   * 只属于这个分组的自选 id，按组内顺序 —— 删组后会被并入兜底分组。
   * 给出 id 而不只是数量：确认框要把「哪几只」列出来，一个光秃秃的数字
   * 对「删了会不会丢东西」这个判断帮不上忙。
   */
  orphanIds: number[];
  /** 还留在其它分组里的自选 id，按组内顺序 —— 不受影响 */
  keptIds: number[];
}

/**
 * 算删掉某个分组会影响到哪些自选。
 *
 * 结果直接决定确认框里列出的名单，而用户对「删分组」的默认预期往往是
 * 「数据没了」—— 分错一只就会让人以为要丢东西。名单全部来自快照里已有的
 * `groups[].watch_ids`，不需要额外的预览 IPC。
 *
 * 两处按 `Set` 去重：同组内重复的 watch_id，以及同一只股票在多个分组里重复出现。
 * 分组归属表的 `PRIMARY KEY (group_id, watch_id)` 保证这两者都不会发生，但这段
 * 逻辑要经得起坏数据 —— 靠它得出的名单是要展示给用户做删除决策的。
 */
export function computeGroupRemovalImpact(
  groups: GroupLike[],
  targetGroupId: number,
): GroupRemovalImpact {
  const target = groups.find((g) => g.id === targetGroupId);
  if (!target) return { orphanIds: [], keptIds: [] };

  const membership = new Map<number, number>();
  for (const g of groups) {
    for (const id of new Set(g.watch_ids)) {
      membership.set(id, (membership.get(id) ?? 0) + 1);
    }
  }

  const orphanIds: number[] = [];
  const keptIds: number[] = [];
  const seen = new Set<number>();
  for (const id of target.watch_ids) {
    if (seen.has(id)) continue;
    seen.add(id);
    if ((membership.get(id) ?? 0) <= 1) orphanIds.push(id);
    else keptIds.push(id);
  }
  return { orphanIds, keptIds };
}

// ── 多选批量编辑分组（三态增量语义） ──

export type BatchGroupInitialState = 'all' | 'some' | 'none';
export type BatchGroupAction = 'keep' | 'add' | 'remove';

export interface BatchGroupSummary {
  groupId: number;
  name: string;
  totalCount: number;
  memberCount: number;
  initialState: BatchGroupInitialState;
}

export interface BatchGroupChanges {
  addGroupIds: number[];
  removeGroupIds: number[];
  /** 提交后将不属于任何现存分组的标的 id（前端即时拦住并提示） */
  orphanWatchIds: number[];
  /** 实际会发生分组增减的标的数量 */
  affectedWatchCount: number;
  hasChanges: boolean;
}

/** 汇总已选标的在各分组中的初始归属分布（all / some / none）。 */
export function summarizeBatchGroupMembership(
  groups: GroupLike[],
  targetWatchIds: number[],
): BatchGroupSummary[] {
  const uniqueIds = Array.from(new Set(targetWatchIds));
  const totalCount = uniqueIds.length;
  return groups.map((g) => {
    const members = new Set(g.watch_ids);
    let memberCount = 0;
    for (const id of uniqueIds) {
      if (members.has(id)) memberCount++;
    }
    const initialState: BatchGroupInitialState =
      totalCount > 0 && memberCount === totalCount
        ? 'all'
        : memberCount > 0
          ? 'some'
          : 'none';
    return {
      groupId: g.id,
      name: g.name,
      totalCount,
      memberCount,
      initialState,
    };
  });
}

/**
 * 单击某分组行时的三态循环：
 * - 全部都在（all）：保持 ↔ 移出
 * - 全都不在（none）：保持 ↔ 加入
 * - 部分在（some）：保持 → 全部加入 → 全部移出 → 保持原样
 */
export function nextBatchGroupAction(
  initialState: BatchGroupInitialState,
  currentAction: BatchGroupAction,
): BatchGroupAction {
  if (initialState === 'all') {
    return currentAction === 'remove' ? 'keep' : 'remove';
  }
  if (initialState === 'none') {
    return currentAction === 'add' ? 'keep' : 'add';
  }
  if (currentAction === 'keep') return 'add';
  if (currentAction === 'add') return 'remove';
  return 'keep';
}

/** 计算待提交的增量分组集合、孤儿风险名单与实际受影响标的数量。 */
export function computeBatchGroupChanges(
  groups: GroupLike[],
  targetWatchIds: number[],
  actions: Record<number, BatchGroupAction | undefined>,
): BatchGroupChanges {
  const uniqueIds = Array.from(new Set(targetWatchIds));
  const addGroupIds: number[] = [];
  const removeGroupIds: number[] = [];
  const addSet = new Set<number>();
  const removeSet = new Set<number>();
  const memberSets = new Map<number, Set<number>>();

  for (const g of groups) {
    const members = new Set(g.watch_ids);
    memberSets.set(g.id, members);
    const action = actions[g.id] ?? 'keep';
    if (action === 'add') {
      addGroupIds.push(g.id);
      addSet.add(g.id);
    } else if (action === 'remove') {
      removeGroupIds.push(g.id);
      removeSet.add(g.id);
    }
  }

  const orphanWatchIds: number[] = [];
  let affectedWatchCount = 0;

  for (const watchId of uniqueIds) {
    let remaining = 0;
    let changed = false;
    for (const g of groups) {
      const wasMember = memberSets.get(g.id)!.has(watchId);
      const willBeMember = addSet.has(g.id)
        ? true
        : removeSet.has(g.id)
          ? false
          : wasMember;
      if (willBeMember) remaining++;
      if (willBeMember !== wasMember) changed = true;
    }
    if (changed) affectedWatchCount++;
    if (remaining === 0) orphanWatchIds.push(watchId);
  }

  return {
    addGroupIds,
    removeGroupIds,
    orphanWatchIds,
    affectedWatchCount,
    hasChanges: addGroupIds.length > 0 || removeGroupIds.length > 0,
  };
}
