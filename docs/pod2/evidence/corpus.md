# 语料回归结果（rules-only）

- 生成时间：2026-12-07T15:58:53.662Z
- 用例：70（含坑 35 / 规范 25 / 非租赁 10）
- 规范合同误报：**0**（要求 0）
- 非租赁误判：**0**（要求 0）
- 含坑命中：**35 / 35**
- 期望规则覆盖：**32 / 32**
- 期望规则全部覆盖

| 用例 | 类型 | 命中 | 评级 | 期望规则 | 判定 |
| --- | --- | --- | --- | --- | --- |
| pos-01 | lease-pitfall | 4 | D | 4/4 | ✓ |
| pos-02 | lease-pitfall | 1 | A | 1/1 | ✓ |
| pos-03 | lease-pitfall | 1 | A | 1/1 | ✓ |
| pos-04 | lease-pitfall | 2 | B | 2/2 | ✓ |
| pos-05 | lease-pitfall | 1 | A | 1/1 | ✓ |
| pos-06 | lease-pitfall | 2 | C | 2/2 | ✓ |
| pos-07 | lease-pitfall | 2 | B | 2/2 | ✓ |
| pos-08 | lease-pitfall | 2 | B | 2/2 | ✓ |
| neg-01 | lease-clean | 0 | A | 0/0 | ✓ |
| neg-02 | lease-clean | 0 | A | 0/0 | ✓ |
| neg-03 | lease-clean | 0 | A | 0/0 | ✓ |
| neg-04 | lease-clean | 0 | A | 0/0 | ✓ |
| neg-05 | lease-clean | 0 | A | 0/0 | ✓ |
| neg-06 | lease-clean | 0 | A | 0/0 | ✓ |
| neg-07 | lease-clean | 0 | A | 0/0 | ✓ |
| edge-01 | non-lease | 0 | ? | 0/0 | ✓ |
| edge-02 | non-lease | 0 | ? | 0/0 | ✓ |
| edge-03 | non-lease | 0 | ? | 0/0 | ✓ |
| ref-pos | lease-pitfall | 28 | D | 5/5 | ✓ |
| ref-neg | lease-clean | 0 | A | 0/0 | ✓ |
| pos-09 | lease-pitfall | 1 | A | 1/1 | ✓ |
| pos-10 | lease-pitfall | 1 | A | 1/1 | ✓ |
| pos-11 | lease-pitfall | 1 | A | 1/1 | ✓ |
| pos-12 | lease-pitfall | 1 | B | 1/1 | ✓ |
| pos-13 | lease-pitfall | 1 | A | 1/1 | ✓ |
| pos-14 | lease-pitfall | 1 | A | 1/1 | ✓ |
| pos-15 | lease-pitfall | 1 | A | 1/1 | ✓ |
| pos-16 | lease-pitfall | 1 | A | 1/1 | ✓ |
| neg-08 | lease-clean | 0 | A | 0/0 | ✓ |
| neg-09 | lease-clean | 0 | A | 0/0 | ✓ |
| neg-10 | lease-clean | 0 | A | 0/0 | ✓ |
| neg-11 | lease-clean | 0 | A | 0/0 | ✓ |
| neg-12 | lease-clean | 0 | A | 0/0 | ✓ |
| neg-13 | lease-clean | 0 | A | 0/0 | ✓ |
| neg-14 | lease-clean | 0 | A | 0/0 | ✓ |
| neg-15 | lease-clean | 0 | A | 0/0 | ✓ |
| neg-16 | lease-clean | 0 | A | 0/0 | ✓ |
| neg-17 | lease-clean | 0 | A | 0/0 | ✓ |
| neg-18 | lease-clean | 0 | A | 0/0 | ✓ |
| neg-19 | lease-clean | 0 | A | 0/0 | ✓ |
| neg-20 | lease-clean | 0 | A | 0/0 | ✓ |
| neg-21 | lease-clean | 0 | A | 0/0 | ✓ |
| neg-22 | lease-clean | 0 | A | 0/0 | ✓ |
| neg-23 | lease-clean | 0 | A | 0/0 | ✓ |
| neg-24 | lease-clean | 0 | A | 0/0 | ✓ |
| pos-17 | lease-pitfall | 1 | B | 1/1 | ✓ |
| pos-18 | lease-pitfall | 1 | B | 1/1 | ✓ |
| pos-19 | lease-pitfall | 1 | B | 1/1 | ✓ |
| pos-20 | lease-pitfall | 1 | B | 1/1 | ✓ |
| pos-21 | lease-pitfall | 1 | B | 1/1 | ✓ |
| pos-22 | lease-pitfall | 2 | B | 2/2 | ✓ |
| pos-23 | lease-pitfall | 1 | B | 1/1 | ✓ |
| pos-24 | lease-pitfall | 1 | A | 1/1 | ✓ |
| pos-25 | lease-pitfall | 1 | B | 1/1 | ✓ |
| pos-26 | lease-pitfall | 1 | B | 1/1 | ✓ |
| pos-27 | lease-pitfall | 1 | B | 1/1 | ✓ |
| pos-28 | lease-pitfall | 1 | A | 1/1 | ✓ |
| pos-29 | lease-pitfall | 2 | A | 2/2 | ✓ |
| pos-30 | lease-pitfall | 2 | B | 2/2 | ✓ |
| pos-31 | lease-pitfall | 2 | B | 2/2 | ✓ |
| pos-32 | lease-pitfall | 2 | A | 2/2 | ✓ |
| pos-33 | lease-pitfall | 2 | C | 2/2 | ✓ |
| pos-34 | lease-pitfall | 2 | A | 2/2 | ✓ |
| edge-04 | non-lease | 0 | ? | 0/0 | ✓ |
| edge-05 | non-lease | 0 | ? | 0/0 | ✓ |
| edge-06 | non-lease | 0 | ? | 0/0 | ✓ |
| edge-07 | non-lease | 0 | ? | 0/0 | ✓ |
| edge-08 | non-lease | 0 | ? | 0/0 | ✓ |
| edge-09 | non-lease | 0 | ? | 0/0 | ✓ |
| edge-10 | non-lease | 0 | ? | 0/0 | ✓ |
