## 简体中文

- 适配 Steam 构建 27079290，修复桌面端和网页版无法读取新版存档的问题。后续遇到未知存档格式时，工具会尝试读取可识别的数据，并提示估算可能不完整
- 行动列队新增开工检查，提前提示预计缺料或未解锁的步骤。支持从中断的步骤继续，也可以在手机网页端远程续跑
- 技能经验新增「备料与练级计划」。选择配方和目标等级后，可查看库存缺口、备料时间和练级时间，并将步骤一起加入行动列队
- 修复从商店升级导入队列后，采集数量可能少算一批的问题
- 连锁产线会识别精通解锁的购买来源。例如达到「熟练厨师」后可在商店换取面包，计算仍计入换取材料的成本，省去烤面包的时间
- 游戏汉化优先使用官方简中译文，由工具补齐缺失内容，包括星象学的研习与解锁提示，以及奖励栏的技能经验文字

## English

- Added support for Steam build 27079290 and fixed loading the new save format on desktop and web. When a future save format is unrecognized, the calculator tries to read compatible data and warns that estimates may be incomplete
- Added a preflight check for action queues to flag steps that may run out of materials or are still locked. Resume from the interrupted step on desktop or remotely from the mobile web interface
- Added a materials and training planner to Skill XP. Select a recipe and target level to see material shortfalls, preparation time, and training time, then add the steps to the action queue together
- Fixed material counts that could fall a batch short when importing a queue from Shop Upgrades
- Production chains now account for mastery-gated shop sources. For example, Skilled Chef lets you trade for bread. The calculator includes the required materials and removes bread-baking time
- Game localization now prioritizes the official Simplified Chinese text and fills missing entries, including Astrology study and unlock messages and the Skill XP reward label
