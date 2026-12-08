'use strict';

// 精通任务：读取存档中的公会任务进度，把可挂机的未完成任务一键规划至行动列队。
let masteryCatalog;
let masterySkill = '';
let masteryShowDone = false;
let masteryStock = true;
let masteryPlannable = false;
let masteryTargetIndex = null;
// 档位折叠状态（技能+档位为键），重渲染与切换技能后保持。
const masteryCollapsed = new Set();

// 六档显示顺序与名称。
const masteryTiers = [
  ['Novice', '初学'], ['Easy', '简单'], ['Adept', '熟练'],
  ['Intermediate', '中级'], ['Hard', '困难'], ['Expert', '专家']
];

// 条件型任务（ConditionGoal）的类型标签。
const masteryConditionLabels = {
  Level: '等级条件', PetUnlocked: '宠物条件', AstrologyMinorNodeUnlockCount: '星象小节点',
  AstrologyMajorNodeUnlockCount: '星象大节点', ValueStatistic: '数值统计', ItemStatistic: '物品统计',
  RanchingAnimalStatistic: '畜牧统计', SlayerMasterStatistic: '屠杀者统计',
  AgilityTechniqueLevel: '灵巧技巧等级', AgilityCourseStatistic: '灵巧跑道统计',
  AstrologyEventStatistic: '星象事件统计', HuntingMaxLevelAnimals: '满级动物'
};

// 计数型目标 → 行动列队步骤的映射。
// recipes 类次数精确；item/spent 类以产出或消耗近似动作次数，通常每动作一份，仅双倍类加成会造成少量偏差。
// 药水组/药水类别/目标类别等"任选累计"型不在列（v2 规划候选）；Farming 保留映射以显示"技能不支持挂机"。
const masteryQueuePlan = {
  WoodcuttingCutTree: { goal: 'item', pick: 'output' },
  MiningMineRock: { goal: 'item', pick: 'output' },
  FishingFishRecipe: { goal: 'item', pick: 'output' },
  HuntingTrapAnimal: { goal: 'item', pick: 'output' },
  HuntingTrapAnimalLocation: { goal: 'item', pick: 'output' },
  FiremakingBurnRecipe: { goal: 'spent', pick: 'material' },
  ThievingPickpocketTargetType: { goal: 'item', pick: 'output' },
  FarmingHarvestRecipe: { goal: 'item', pick: 'output' },
  CookRecipe: { goal: 'recipes' },
  // 制作任务计数是"任选累计"：类别型（Recipe 为空）折算为类别下最优配方 × 剩余次数。
  ArtisanCreateRecipe: { goal: 'recipes' },
  // 药水组/目标类别同为任选累计；完成制作步骤按所选配方步数折算成制作次数。
  HerbloreBrewPotionGroup: { goal: 'recipes' },
  ArtisanCreateRecipeGoalCategory: { goal: 'recipes' },
  ArtisanCompleteStep: { goal: 'recipes', perSteps: true },
  // 行动收益累计（物品变体）：任务指定目标物品，任选产出行动按产物计数；金币变体队列无对应目标类型，暂不支持。
  ActionGainItemValue: { goal: 'item', pick: 'output' }
};

// 战斗风格 / 战斗效果 / 货币的显示名（词条走 language.js）。
const masteryCombatStyles = { Melee: '近战', Ranged: '远程', Magic: '魔法' };
const masteryCombatEffects = {
  Stun: '眩晕', Bleed: '流血', Poison: '中毒', Burning: '燃烧',
  Freezing: '冰冻', Shock: '感电', Decay: '腐化', Weakness: '虚弱'
};
const masteryCurrencies = { GoldPieces: '金币', SlayerCoins: '屠杀者硬币', PrayerPoints: '祝祭点数' };

function initMastery(catalog) {
  masteryCatalog = catalog;
  masterySkill = Object.keys(catalog.mastery ?? {})[0] ?? '';
  byId('masterySkill').addEventListener('change', () => {
    masterySkill = byId('masterySkill').value;
    renderMastery();
  });
  byId('masteryShowDone').addEventListener('change', () => {
    masteryShowDone = byId('masteryShowDone').checked;
    renderMastery();
  });
  byId('masteryStock').addEventListener('change', () => {
    masteryStock = byId('masteryStock').checked;
    renderMastery();
  });
  byId('masteryPlannable').addEventListener('change', () => {
    masteryPlannable = byId('masteryPlannable').checked;
    renderMastery();
  });
  window.addEventListener('calculator-language', () => {
    if (masteryCatalog && !byId('masteryPage').hidden) renderMastery();
  });
}

// 行动 key 与 action-queue 的 queueTargets 一致（公会任务不涉及 GrainMill/Agility 的路径感知 key）。
function masteryTargets() {
  if (!masteryTargetIndex) {
    masteryTargetIndex = new Map();
    for (const [key, target] of actionQueue.targets) {
      if (target.skill !== 'Combat') masteryTargetIndex.set(target.skill + ':' + target.id, key);
    }
  }
  return masteryTargetIndex;
}

// 按产出物品反查行动：条件型任务（累计获得某物品）需要定位生产该物品的挂机行动。
// 单品产物行动优先（如大气符文行动），避免被多产物行动抢先匹配
// （如沙尘符文包行动产物含空气+大地符文，但语义是"开出两种符文"而非"制造大气符文"）。
let masteryProductIndex = null;
function masteryProductKey(skill, item) {
  if (!masteryProductIndex) {
    masteryProductIndex = new Map();
    const targets = [...actionQueue.targets].filter(([, target]) => target.skill !== 'Combat');
    for (const single of [true, false]) {
      for (const [key, target] of targets) {
        const outputs = target.action.outputItems ?? [];
        if ((outputs.length === 1) !== single) continue;
        for (const output of outputs) {
          const id = target.skill + ':' + output;
          if (!masteryProductIndex.has(id)) masteryProductIndex.set(id, key);
        }
      }
    }
  }
  return masteryProductIndex.get(skill + ':' + item) ?? null;
}

// 按区域反查行动：偷窃/狩猎的区域型任务（在某个区域内累计 N 次）定位该区域的任一行动。
let masteryAreaIndex = null;
function masteryAreaKey(skill, location) {
  if (!masteryAreaIndex) {
    masteryAreaIndex = new Map();
    for (const [key, target] of actionQueue.targets) {
      if (target.skill === 'Combat' || !target.category) continue;
      const id = target.skill + ':' + String(target.category).split(':').at(-1);
      if (!masteryAreaIndex.has(id)) masteryAreaIndex.set(id, key);
    }
  }
  return masteryAreaIndex.get(skill + ':' + String(location).split(':').at(-1)) ?? null;
}

// 类别/药水组/目标类别/行动次数型任务的候选索引：行动自带类别归属，按技能分组收集。
let masteryActionIndex = null;
function masteryCandidates(skill) {
  if (!masteryActionIndex) {
    masteryActionIndex = new Map();
    for (const [key, target] of actionQueue.targets) {
      const action = target.action;
      if (target.skill === 'Combat' || !action?.category) continue;
      if (!masteryActionIndex.has(target.skill)) masteryActionIndex.set(target.skill, []);
      masteryActionIndex.get(target.skill).push(key);
    }
  }
  return masteryActionIndex.get(skill) ?? [];
}

// 候选排序：当前可解锁优先，再按经验效率（XP/秒）、动作耗时挑最优折算配方。
function masteryBestKey(keys) {
  const ranked = keys.map(key => {
    const target = actionQueue.targets.get(key);
    const { baseXp = 0, seconds = 1 } = target?.action ?? {};
    return target && { key, target, locked: queueAccess(target).state === 'locked', rate: baseXp / seconds };
  }).filter(Boolean)
    .sort((a, b) => (a.locked - b.locked) || (b.rate - a.rate) ||
      (a.target.action.seconds - b.target.action.seconds));
  return ranked[0]?.key ?? null;
}

function masteryCategoryKey(skill, task) {
  if (!task.category && !task.subcategory && !task.potionGroup && !task.goalCategory) return null;
  // 类别/子类别/药水组按任务字段与行动归属分别匹配（交集）；目标类别按配方 GoalCategories 引用匹配。
  return masteryBestKey(masteryCandidates(skill).filter(key => {
    const action = actionQueue.targets.get(key)?.action ?? {};
    if (task.category && action.category !== task.category) return false;
    if (task.subcategory && action.subcategory !== task.subcategory) return false;
    if (task.potionGroup && action.subcategory !== task.potionGroup) return false;
    if (task.goalCategory && !(action.goalCategories ?? []).includes(task.goalCategory)) return false;
    return true;
  }));
}

// 敌人名称（战斗类任务显示目标敌人）。combatTargets 不含副本 Boss，
// 缺失时回退到 combatEnemyNames（全部敌人的名字表）。缓存记录对象，语言切换时经 gameName 实时取译文。
let masteryEnemyIndex = null;
function masteryEnemyName(id) {
  if (!masteryEnemyIndex) {
    masteryEnemyIndex = new Map([
      ...(masteryCatalog.combatTargets ?? []).map(row => [row.id, row]),
      ...Object.entries(masteryCatalog.combatEnemyNames ?? {})
    ]);
  }
  const record = masteryEnemyIndex.get(id);
  return record ? gameName(record) : null;
}

function masteryTaskKind(task) {
  return task.goal ? 'goal' : task.trigger ? 'trigger' : 'condition';
}

function masteryRow(skill, task, state, targets, chainNext) {
  const row = { skill, task, state, kind: masteryTaskKind(task), key: null, target: null,
    reason: null, remaining: 0, access: null, productId: null };
  if (task.hasConditions) row.reason = t('任务含附加条件，暂不支持规划');
  // 物品统计型条件任务（如"累计获得 50000 个大气符文"）与队列的产出目标语义一致，可规划；
  // 其余条件型任务（等级/宠物/星象等）无对应挂机行动，仅在游戏内达成。
  const conditionPlan = !task.goal && task.conditionItem && task.conditionValue != null &&
    state?.conditionProgress ? { goal: 'item', pick: 'output' } : null;
  const plan = task.goal ? (task.type === 'ActionGainItemValue' && !task.item ? null :
    masteryQueuePlan[task.type]) : conditionPlan;
  row.plan = plan;
  if (task.goal && !row.reason && !plan) row.reason =
    (task.potionGroup || task.potency || task.goalCategory || task.subcategory || task.category) ?
    t('类别任务暂不支持自动规划') : t('此目标类型暂不支持规划');
  if (plan && !row.reason) {
    if (task.goal) {
      // 目标行动 id：配方类任务用 Recipe；狩猎等动物任务用 Animal；物品目标用 Item。
      // 先按行动 key 匹配，再退回按产物物品反查（行动 id 与物品 id 不一致时），
      // 区域型任务（偷窃/狩猎地点）按区域反查该区域任一行动。
      const goalId = task.recipe ?? task.animal ?? task.item ?? null;
      row.key = goalId ? (targets.get(skill + ':' + goalId) ??
        masteryProductKey(skill, goalId)) : null;
      if (!row.key && task.location) row.key = masteryAreaKey(skill, task.location);
      // 类别/药水组/目标类别型任务（Recipe 为空）：任一匹配行动都推进计数，折算最优配方。
      if (!row.key && (task.category || task.subcategory || task.potionGroup || task.goalCategory)) {
        row.key = masteryCategoryKey(skill, task);
      }
      // 行动收益累计（物品变体）：目标物品由任务指定，队列按产物计数。
      if (plan?.pick === 'output' && task.item) row.productId = task.item;
    } else {
      row.productId = task.conditionItem;
      row.key = masteryProductKey(skill, task.conditionItem);
    }
    row.target = row.key ? actionQueue.targets.get(row.key) : null;
    if (!row.target) row.reason = (task.subcategory || task.category || task.goalCategory ||
      task.potionGroup || task.location || task.conditionItem) ?
      t('类别任务暂不支持自动规划') : t('未找到对应的可挂机行动');
    else if (!(actionQueue.status.skills ?? masteryCatalog.queueSkills)?.includes(row.target.skill)) {
      row.reason = t('该技能暂不支持直接挂机');
    } else {
      row.access = queueAccess(row.target);
      if (row.access.state === 'locked') row.reason = row.access.description;
      else if (!chainNext) row.reason = t('完成前序任务后可规划');
      else {
        row.remaining = task.goal
          ? Math.max(0, (task.max ?? 0) - Math.max(0, state?.progress ?? 0))
          : Math.max(0, (state.conditionProgress.target ?? 0) - Math.max(0, state.conditionProgress.current ?? 0));
        if (!(row.remaining > 0)) row.reason = t('进度已达目标');
      }
    }
  } else if (task.trigger) {
    row.reason = t('触发型任务，需在游戏内达成');
  } else if (!task.goal) {
    row.reason ??= t('条件型任务，需在游戏内达成');
  }
  if (state?.complete) {
    row.done = true;
    row.reason = null;
    row.remaining = 0;
  }
  return row;
}

function masteryRows(skill) {
  const description = masteryCatalog.mastery?.[skill];
  if (!description) return [];
  const targets = masteryTargets();
  const states = new Map((profile?.masteryTasks?.[skill] ?? []).map(row => [row.id, row]));
  const byId = new Map(description.tasks.map(task => [task.id, task]));
  const children = new Map();
  for (const task of description.tasks) {
    if (task.linked && byId.has(task.linked)) {
      if (!children.has(task.linked)) children.set(task.linked, []);
      children.get(task.linked).push(task.id);
    }
  }
  // 递进链共享统计进度：每条链只允许规划第一段未完成任务，避免队列目标重复计数。
  const chainNext = new Set();
  for (const task of description.tasks) {
    if (task.linked && byId.has(task.linked)) continue;
    for (let node = task; node;) {
      if (!states.get(node.id)?.complete) {
        chainNext.add(node.id);
        break;
      }
      node = byId.get(children.get(node.id)?.[0]);
    }
  }
  return description.tasks.map(task => masteryRow(skill, task, states.get(task.id), targets, chainNext.has(task.id)));
}

function masteryRowStep(row) {
  if (!row.key || row.reason || !(row.remaining > 0) || !row.plan) return null;
  const plan = row.plan;
  const goal = { type: plan.goal, value: plan.perSteps
    ? Math.ceil(row.remaining / (row.target?.action?.steps || 1))
    : row.remaining };
  if (plan.pick === 'output') {
    const outputs = queueGoalItems('item', row.target);
    // 条件型任务的目标物品由任务指定（row.productId），其余取行动主产物。
    goal.item = row.productId ?? outputs[0];
    if (!goal.item || !outputs.includes(goal.item)) return null;
  } else if (plan.pick === 'material') {
    const materials = queueGoalItems('spent', row.target);
    if (!materials.length) return null;
    goal.item = materials[0];
  }
  const step = { key: row.key, minutes: 0, goal };
  return validQueueStep(step) ? step : null;
}

// 复用连锁产线引擎生成备料步骤。任务计数是动作/产出次数，与库存无关：
// 目标产物必须从库存中清零，否则库存已有目标时产线会算出 0 步；前置材料可正常抵扣库存。
function masteryItemSteps(productId, quantity, useStock, clearStock) {
  if (!productId?.trim() || !(quantity > 0) || typeof planProduction !== 'function' || !productionView) return null;
  // "不使用库存"等效于空仓规划：传入空库存并固定走 useStock 路径，targetQuantity 语义保持一致。
  const stock = useStock ? { ...profile.stock } : {};
  if (clearStock) stock[productId] = 0;
  try {
    const options = { targetQuantity: Math.ceil(quantity), reservePercent: 0 };
    let planRow = planProduction(catalog, { ...profile, stock }, productionView.index, productId, 0, true,
      productionCycle, options).filter(p => p.steps).find(p => p.item === productId);
    if (planRow) {
      const steps = productionQueueSteps(planRow);
      if (steps.length && steps.every(validQueueStep)) {
        // 产线允许部分缺料：missing 材料不计入步骤，作为"需另行准备"返回。
        return { steps, external: planRow.missing ?? [] };
      }
    }
    // 严格模式无解或步骤含无法入队的行动（技能不支持挂机/未解锁）时整链不可用；
    // 按连锁产线的"条件预估"重试，提取"需另行取得材料"外部供给步骤的缺料根因（已按库存折算净量）。
    planRow = planProduction(catalog, { ...profile, stock }, productionView.index, productId, 0, true,
      productionCycle, { ...options, preview: true }).filter(p => p.steps).find(p => p.item === productId);
    const external = (planRow?.steps ?? []).filter(step => step.restrictions?.some(row => row.type === 'external'))
      .flatMap(step => step.output.map(row => [row.id, Math.ceil(row.quantity)]));
    return external.length ? { steps: [], external } : null;
  } catch {
    return null;
  }
}

function expandMaterials(row, useStock) {
  // 逐个展开可产出的前置材料；不可产出的材料列入"需另行准备"。
  const prefix = [];
  const external = [];
  for (const [id, qty] of row.target?.action?.costs ?? []) {
    const need = Math.ceil(qty * row.remaining);
    // 库存已备齐的材料无需产出；此时产线会返回零步骤，不能据此误判为缺料。
    if (useStock && (profile.stock?.[id] ?? 0) >= need) continue;
    const result = masteryItemSteps(id, qty * row.remaining, useStock, false);
    if (result) {
      prefix.push(...result.steps);
      external.push(...result.external);
    } else {
      // 产线整体不可用时按净量列缺料（扣除仓库已有部分）。
      external.push([id, Math.max(0, need - (useStock ? profile.stock?.[id] ?? 0 : 0))]);
    }
  }
  return { steps: prefix, external, direct: false };
}

function masteryProductionSteps(row, useStock) {
  const plan = row.plan;
  // 制作次数任务（recipes）统一按材料展开：目标产物的"可产性"由各材料独立规划，
  // 避免"不用库存"模式下整链规划把无法产出的材料误判为可产。
  if (plan.goal === 'recipes') return expandMaterials(row, useStock);
  const productId = row.productId ?? (plan.pick === 'material' ? queueGoalItems('spent', row.target)[0] :
    row.target?.action?.outputItems?.[0]);
  const direct = masteryItemSteps(productId, row.remaining, useStock, true);
  if (direct) return { ...direct, direct: true };
  return expandMaterials(row, useStock);
}

const masteryExternalLabel = external => external.map(([id, qty]) =>
  `${gameName(masteryCatalog.items[id]) ?? id} × ${fullNumber(qty)}`).join('、');

function masteryRowQueueSteps(row, useStock) {
  // 结果按库存开关缓存：状态判定、汇总与行内按钮共用同一份生成结果。
  if (row.planCache?.key === useStock) return row.planCache.value;
  const step = masteryRowStep(row);
  if (!step) return null;
  const result = masteryProductionSteps(row, useStock);
  // 整链模式的产线末步是目标任务本身，替换为任务的精确目标（次数/产出/消耗），前置步骤保留；
  // 材料级展开与消耗类任务（如烧原木）的所有产线步骤都是前置，直接追加任务目标步骤。
  // 产线展开失败时回退单步，但保留"需另行准备"提示。
  const prefix = result?.steps.length && result.direct &&
    row.plan.pick !== 'material' ? result.steps.slice(0, -1) : result?.steps ?? [];
  const value = { steps: [...prefix, step], external: result?.external ?? [] };
  row.planCache = { key: useStock, value };
  return value;
}

// 目标类型的中文动词，用于生成任务要求描述。
const masteryGoalVerbs = {
  WoodcuttingCutTree: '砍伐', MiningMineRock: '开采', FishingFishRecipe: '捕捞',
  HuntingTrapAnimal: '捕获', HuntingTrapAnimalLocation: '捕获', FiremakingBurnRecipe: '燃烧',
  HerbloreBrewPotionGroup: '调配药剂', HerbloreBrewPotionCategory: '调配药剂类别',
  ArtisanCreateRecipe: '制作', ArtisanCompleteStep: '完成制作步骤', ArtisanCreateRecipeGoalCategory: '制作类别',
  CookRecipe: '烹饪', ActionGainItemValue: '累计获得', SpendPrayerCurrency: '花费祝祭点数',
  ThievingPickpocketTargetType: '偷窃', FarmingHarvestRecipe: '收获',
  CombatKillEnemy: '击杀怪物', CombatDamageEnemy: '攻击怪物', CombatEvadeAttacks: '闪避攻击',
  CombatSingleHitDamage: '单次打击伤害', CombatKillEnemyTime: '限时击杀', CombatHealFromAutoEat: '自动进食回复',
  CombatStealHitpoints: '汲取生命', CombatDamageDealtByEffect: '效果造成伤害', CombatApplyEffect: '施加效果',
  CombatDamageNegatedByWard: '守护抵挡伤害', PreserveHerbloreItem: '保留药剂', ArtisanPreserveItem: '保留制品',
  PreserveCookingItem: '保留食物', WoodcuttingDamageTree: '砍伐受伤', WoodcuttingInstantCut: '瞬砍',
  MiningEarlyBreak: '提前破坏', ArtisanSkipStep: '跳过步骤', RanchingPetAnimal: '抚摸动物'
};

function masteryTaskName(row) {
  const { task } = row;
  const max = task.max ? ' × ' + fullNumber(task.max) : '';
  // 条件型任务始终按任务要求命名（"累计获得 · 大气符文"），不用反查到的行动名覆盖。
  if (row.kind === 'condition' && task.conditionItem) {
    return `${t('累计获得')} · ${gameName(masteryCatalog.items[task.conditionItem]) ?? task.conditionItem}` +
      ` × ${fullNumber(task.conditionValue ?? 0)}`;
  }
  // 类别/药水组/目标类别/行动次数型任务保留任务要求名（"制作 · 石制装备 · 近战武器"），所选折算配方由渲染追加为副行。
  const categoryPlanned = !task.recipe && row.target &&
    Boolean(task.category || task.subcategory || task.potionGroup || task.goalCategory ||
      task.type === 'ActionGainItemValue');
  if (row.target && gameName(row.target.action) && !categoryPlanned) {
    return gameName(row.target.action) + max;
  }
  const categorySubject = task.categoryName && task.subcategoryName ?
    `${localizedName(task.categoryNames, task.categoryName)} · ` +
    `${localizedName(task.subcategoryNames, task.subcategoryName)}` : null;
  const subject = (task.recipe && gameName(masteryCatalog.items[task.recipe])) ||
    (task.item && gameName(masteryCatalog.items[task.item])) ||
    (task.animal && gameName(masteryCatalog.items[task.animal])) ||
    (task.potionGroup && localizedName(task.subcategoryNames, task.potionGroup)) ||
    categorySubject ||
    (task.subcategoryName && localizedName(task.subcategoryNames, task.subcategoryName)) ||
    (task.categoryName && localizedName(task.categoryNames, task.categoryName)) ||
    (task.goalCategoryName && localizedName(task.goalCategoryNames, task.goalCategoryName)) ||
    (task.type === 'ActionGainItemValue' && skillName(row.skill, masteryCatalog.xpSkills)) || null;
  // 战斗类目标细节：优先敌人名（限时/单次伤害附注），其次战斗风格、战斗效果。
  let detail = null;
  if (task.enemy) {
    detail = masteryEnemyName(task.enemy) ?? task.enemy;
    if (task.timeMs) detail += `${t('（限时')} ${Math.round(task.timeMs / 1000)} ${t('秒')}）`;
    if (task.minDamage != null) detail += `${t('（单次伤害 ≥')} ${fullNumber(task.minDamage)}）`;
  } else if (task.style) detail = t(masteryCombatStyles[task.style] ?? task.style);
  else if (task.effect) detail = t(masteryCombatEffects[task.effect] ?? task.effect);
  else if (task.currency) detail = t(masteryCurrencies[task.currency] ?? task.currency);
  if (detail) {
    const verb = masteryGoalVerbs[task.type];
    return verb ? `${t(verb)} · ${detail}${max}` : `${detail}${max}`;
  }
  // 药水组任务附加药效档位（Potency1/2/3 → 药效 I/II/III）。
  if (task.potency) {
    const tier = Number(task.potency.at(-1));
    const potency = Number.isInteger(tier) && tier >= 1 && tier <= 3 ?
      `${t('药效')} ${['I', 'II', 'III'][tier - 1]}` : null;
    const verb = masteryGoalVerbs[task.type];
    if (subject && potency) return `${t(verb ?? '调配药剂')} · ${potency}${subject}${max}`;
    if (subject) return `${t(verb ?? '调配药剂')} · ${subject}${max}`;
  }
  const verb = masteryGoalVerbs[task.type];
  if (verb && subject) return `${t(verb)} · ${subject}${max}`;
  if (verb) return t(verb) + max;
  if (row.kind === 'trigger') return t('触发任务');
  if (row.kind === 'condition') {
    // 条件型任务显示游戏内要求：物品统计型显示"累计获得 · 物品 × 目标值"，等级型显示等级要求。
    if (task.conditionItem) {
      return `${t('累计获得')} · ${gameName(masteryCatalog.items[task.conditionItem]) ?? task.conditionItem}` +
        ` × ${fullNumber(task.conditionValue ?? 0)}`;
    }
    if (task.conditionTechnique && task.conditionValue != null) {
      return `${localizedName(task.conditionTechniqueNames, task.conditionTechniqueName) ?? t('灵巧技巧')}` +
        ` ${t('达到')} ${fullNumber(task.conditionValue)} ${t('级')}`;
    }
    if (task.conditionType === 'MelvorBase:Level' && task.conditionValue != null) {
      return `${skillName(row.skill, masteryCatalog.xpSkills)} ${t('达到')} ${fullNumber(task.conditionValue)} ${t('级')}`;
    }
    return t(masteryConditionLabels[task.conditionType] ?? '条件任务');
  }
  return task.id;
}

function masteryRowProgress(row) {
  if (row.state?.conditionProgress && row.kind !== 'goal') {
    return '{current} / {total}'
      .replace('{current}', fullNumber(Math.min(row.state.conditionProgress.current, row.state.conditionProgress.target)))
      .replace('{total}', fullNumber(row.state.conditionProgress.target));
  }
  if (row.kind === 'goal') return '{current} / {total}'
    .replace('{current}', fullNumber(Math.min(row.state?.progress ?? 0, row.task.max ?? 0)))
    .replace('{total}', fullNumber(row.task.max ?? 0));
  if (row.kind === 'trigger') return row.state?.triggered ? t('已达成') : t('未达成');
  return row.state?.conditionMet ? t('已满足') : t('未满足');
}

function masteryRowStatus(row) {
  if (row.done) return t('已完成');
  const plan = masteryRowQueueSteps(row, masteryStock);
  // "可规划"与加入队列按钮完全同源：必须生成出不含缺料的完整步骤（读取存档后才可规划）。
  const plannable = Boolean(profile?.characterId) && !row.reason &&
    Boolean(plan?.steps.length) && !plan.external.length;
  if (plannable) return row.access?.state === 'unknown' ? row.access.description : t('可规划');
  // 有步骤但前置材料无法挂机获得：状态标为需备料，缺料明细显示在操作列。
  if (!row.reason && plan?.external.length) return t('需备料');
  // 步骤整体生成失败且无既有限制原因时给出兜底说明，避免状态空白。
  if (!row.reason && !plan) return t('暂无可用步骤');
  return row.reason ?? '';
}

function renderMastery() {
  if (!masteryCatalog) return;
  const select = byId('masterySkill');
  // 隐藏暂不支持挂机/规划价值低的技能（农务/畜牧/星象/灵巧与战斗系），避免下拉框噪音。
  const hiddenSkills = new Set(['Farming', 'Ranching', 'Astrology', 'Agility', 'Attack', 'Strength',
    'Defence', 'Hitpoints', 'Ranged', 'Magic', 'Prayer', 'Slayer']);
  const entries = Object.keys(masteryCatalog.mastery ?? {}).filter(skill => !hiddenSkills.has(skill));
  if (!entries.includes(masterySkill)) masterySkill = entries[0] ?? '';
  const optionKey = entries.join(',');
  if (select.dataset.options !== optionKey) {
    select.replaceChildren(...entries.map(skill => new Option(skillName(skill, masteryCatalog.xpSkills), skill)));
    select.dataset.options = optionKey;
  }
  select.value = masterySkill;
  const available = Boolean(profile?.characterId);
  byId('masteryProfile').textContent = available ? '' : t('读取角色存档后可查看任务进度并一键规划。');

  const rows = masteryRows(masterySkill);
  const settled = row => row.done || (row.kind === 'condition' && row.state?.conditionMet) ||
    (row.kind === 'trigger' && row.state?.triggered);
  // "可规划"统一口径：能生成不含缺料的完整入队步骤才算（状态列/计数/过滤/按钮共用）。
  const plannableRow = row => {
    if (row.done || row.reason || !available) return false;
    const plan = masteryRowQueueSteps(row, masteryStock);
    return Boolean(plan?.steps.length) && !plan.external.length;
  };
  const visible = rows.filter(row => (masteryShowDone || !settled(row)) &&
    (!masteryPlannable || plannableRow(row)));
  const plannable = available ? rows.filter(plannableRow).length : 0;
  const done = rows.filter(row => row.done).length;
  byId('masterySummary').textContent = t('已完成 {done}/{total} · 可规划 {count} 项', {
    done: fullNumber(done), total: fullNumber(rows.length), count: fullNumber(plannable)
  });

  const body = byId('masteryBody');
  // 经验收益明细表同款模式：单一滚动表格 + 吸顶表头，六档以分组标题行分隔。
  const sections = masteryTiers.map(([tier, label]) => [tier, label,
    visible.filter(row => row.task.tier === tier)]);
  if (!sections.some(([, , tierRows]) => tierRows.length)) {
    const empty = masteryPlannable ? t('本技能暂无可规划任务') :
      masteryShowDone ? t('本技能暂无任务') : t('本技能任务均已完成');
    body.replaceChildren(create('p', empty, 'status muted'));
    return;
  }
  const wrap = create('div', undefined, 'scroll mastery-scroll');
  const table = create('table', undefined, 'mastery-table');
  const head = create('tr');
  for (const label of ['任务', '进度', '状态', '']) head.append(create('th', t(label)));
  const thead = create('thead');
  thead.append(head);
  table.append(thead);
  const list = create('tbody');
  for (const [tier, label, tierRows] of sections) {
    if (!tierRows.length) continue;
    const plannableSteps = tierRows.filter(row => !row.done && !row.reason).flatMap(row => {
      const plan = masteryRowQueueSteps(row, masteryStock);
      // 前置材料有无法挂机获得的（external 非空）时禁止入队，与连锁产线的缺料限制一致。
      return plan && !plan.external.length ? plan.steps : [];
    });
    const tierHead = create('th', undefined, 'mastery-tier-row');
    tierHead.colSpan = 4;
    const tierInner = create('div', undefined, 'mastery-tier-row-inner');
    const key = masterySkill + ':' + tier;
    const collapsed = masteryCollapsed.has(key);
    const arrow = create('span', collapsed ? '▸' : '▾', 'mastery-arrow');
    tierInner.append(arrow, create('span', `${t(label)} · ${fullNumber(tierRows.length)}`));
    const planWrap = create('span');
    if (plannableSteps.length) planWrap.append(queuePlanControl(plannableSteps, '一键加入队列'));
    tierInner.append(planWrap);
    tierHead.append(tierInner);
    // 点击档位行折叠/展开该档任务行；档内按钮不触发折叠。
    const tierRow = create('tr');
    tierRow.append(tierHead);
    const toggle = () => {
      const nowCollapsed = !masteryCollapsed.has(key);
      if (nowCollapsed) masteryCollapsed.add(key); else masteryCollapsed.delete(key);
      arrow.textContent = nowCollapsed ? '▸' : '▾';
      for (const tr of tierTrs) tr.hidden = nowCollapsed;
    };
    tierRow.addEventListener('click', toggle);
    planWrap.addEventListener('click', event => event.stopPropagation());
    list.append(tierRow);
    const tierTrs = [];
    for (const row of tierRows) {
      const tr = create('tr', undefined, 'mastery-row');
      tr.toggleAttribute('data-done', row.done);
      const queuePlan = masteryRowQueueSteps(row, masteryStock);
      tr.toggleAttribute('data-plannable', available && !row.done && !row.reason &&
        Boolean(queuePlan?.steps.length) && !queuePlan.external.length);
      const name = create('td', masteryTaskName(row), 'mastery-name');
      // 类别/药水组/目标类别/行动次数型任务在任务要求名下追加所选折算配方（小字副行）。
      if (!row.task.recipe && row.target && (row.task.category || row.task.subcategory ||
          row.task.potionGroup || row.task.goalCategory || row.task.type === 'ActionGainItemValue')) {
        const recipe = gameName(row.target.action);
        // 完成制作步骤按所选配方步数折算（150 步 ÷ 每次制作 5 步 = 30 次制作）。
        const count = row.plan?.perSteps && row.remaining > 0 ?
          Math.ceil(row.remaining / (row.target?.action?.steps || 1)) : row.task.max;
        if (recipe) name.append(create('small', t('折算 · {name}',
          { name: recipe + (count ? ' × ' + fullNumber(count) : '') }), 'muted'));
      }
      const progress = create('td', masteryRowProgress(row), 'mastery-progress');
      const status = create('td', masteryRowStatus(row), 'mastery-status');
      tr.append(name, progress, status);
      const actions = create('td', undefined, 'mastery-actions');
      if (queuePlan && available && queuePlan.external.length) {
        // 前置材料有无法挂机获得的，与连锁产线一致禁止入队，直接显示缺料。
        actions.append(create('small', t('需先备齐：{items}',
          { items: masteryExternalLabel(queuePlan.external) }), 'muted'));
      } else if (queuePlan && available) {
        const button = queueButton('加入队列', () => {
          if (!appendQueuePlan(queuePlan.steps)) actions.append(create('small',
            t(queueBusy() ? '挂机中，队列已锁定。' : '队列最多可添加 200 步。'), 'muted'));
        });
        button.disabled = queueBusy();
        actions.append(button);
      }
      tr.append(actions);
      tierTrs.push(tr);
      if (collapsed) tr.hidden = true;
      list.append(tr);
    }
  }
  table.append(list);
  wrap.append(table);
  body.replaceChildren(wrap);
}
