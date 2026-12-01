## 简体中文

- 修复铁钢板甲胸甲的产线估算，正确计入基础产量和翻倍加成
- 桌面和网页均显示行动列队当前步骤的剩余时间，按目标结束的步骤会随进度估算剩余时间
- 网页账号新增角色同步开关和手动刷新，旧存档不会覆盖账号里同一角色的更新存档
- 修复发布包缺少桥接校验值导致的误报不兼容，以及未读档时列队初始化失败的问题。本地服务遇到请求错误时可继续响应
- 自动挂机优先载入游戏识别到的最新存档，发现手动选择的存档比云端旧时会提示重新读档
- 补齐灵巧课程的技能经验、挑战状态、成功率和失败伤害汉化

## English

- Fixed Ironsteel Platebody production estimates by applying the base yield and doubling bonus correctly
- Desktop and web show the remaining time for the current queue step. Goal-based steps estimate time remaining from observed progress
- The web account panel now has character sync controls and manual refresh. An older save cannot overwrite a newer save for the same character
- Fixed a packaging error that incorrectly reported an incompatible game, and a queue initialization error before the save finished loading. The local server now keeps responding after request errors
- Auto-start chooses the latest save recognized by the game and prompts for a reload when a manually selected save is older than the cloud copy
- Filled Chinese translation gaps in Agility course XP, obstacle status, success chance, and damage on failure
