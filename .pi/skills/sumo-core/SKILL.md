---
name: sumo-core
description: 操作完全基于 libsumo 的纯 SUMO 底层仿真平台（场景加载、拥堵检测、信号配时读写与同起点对照、活动链错峰实证），彻底独立于 A/B Street。
---

# 纯 SUMO 底层仿真平台技能

当用户希望在**纯 SUMO 仿真内核**上开展拥堵诊断、信号配时优化、同起点对照实验或活动链错峰实证时，严格使用 `sumo-core` MCP 工具链（**不要**调用 A/B Street 的 `detect_congestion` 或 `traffic-demo` 工具）：

1. **查看与加载场景**：调用 `sumo_list_scenarios` 与 `sumo_load_scenario`（内置 `arterial-grid` 多路口信控干道与 `xinlian-highway` 新联高速，或用户指定的 `.net.xml` + `.rou.xml`）。
2. **拥堵诊断**：调用 `sumo_detect_congestion` 读取真实 `libsumo` 路段排队、累计等待、平均车速与占有率。
3. **信号配时优化与同起点对照**：
   - 先调用 `sumo_get_signal_plan` 读取目标路口相位与周期；
   - 提出候选相位方案后，调用 `sumo_compare_scenarios`（底层通过 `libsumo.simulation.saveState / loadState` 保证同起点同种子对照）验证效果；
   - 仅在用户确认保留后，调用 `sumo_update_signal_plan` 写入当前运行态。
4. **活动链错峰实证**：调用 `sumo_apply_stagger_scenario` 在真实 `libsumo` 中跑配对种子错峰对照，明确区分「SUMO 实证结果」与「解析预估」。
