# 领域文档

工程 skill 探索代码库时,如何消费本仓库的领域文档。

## 探索前先读

- 根目录 **`GLOSSARY.md`**;或
- 根目录存在 **`GLOSSARY-MAP.md`** 时:它指向每个上下文一份 `GLOSSARY.md`,读与主题相关的那些。
- **`docs/adr/`**:读与即将工作的区域相关的 ADR。多上下文仓库还要看 `src/<context>/docs/adr/` 的上下文内决策。

这些文件不存在时**静默继续**:不要提示缺失,不要预先建议创建。`/domain-modeling`(经 `/grill-with-docs`、`/improve-codebase-architecture` 到达)会在术语或决策真正落定时惰性创建它们。

## 文件结构

单上下文(本仓库,大多数仓库如此):

```
/
├── GLOSSARY.md
├── docs/adr/
│   ├── 0001-xxx.md
│   └── 0002-yyy.md
└── src/
```

多上下文(根目录存在 `GLOSSARY-MAP.md` 时):

```
/
├── GLOSSARY-MAP.md
├── docs/adr/                          ← 系统级决策
└── src/
    ├── ordering/
    │   ├── GLOSSARY.md
    │   └── docs/adr/                  ← 上下文内决策
    └── billing/
        ├── GLOSSARY.md
        └── docs/adr/
```

## 使用词汇表的术语

输出中出现领域概念(issue 标题、重构提案、假设、测试名)时,用 `GLOSSARY.md` 定义的术语,不用它明确规避的同义词。

需要的概念不在词汇表里,这是一个信号:要么你在发明项目没在用的语言(重新考虑),要么存在真实缺口(记给 `/domain-modeling`)。

## 标记 ADR 冲突

输出与现有 ADR 矛盾时,显式标出而非静默覆盖:

> _与 ADR-0007(事件溯源订单)矛盾,但值得重开,因为……_
